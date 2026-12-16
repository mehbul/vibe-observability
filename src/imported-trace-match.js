import { pinEvidence } from "./evidence-pin.js";
import { day, InputError, requireInput, shape, traceKey } from "./model.js";

// Only failures become incidents; logs, successful requests and timing-only
// spans are deliberately not lookup sources. A trace may cover several errors.
const maxTraceEvents = 16;
export const traceMatchPath = "/api/v1/imported-cases/trace-match";

export function approveTraceMatchRequest(intent, origin, fetchSite, allowedOrigins) {
  requireInput(
    intent === "1" &&
      (!fetchSite || fetchSite === "same-origin") &&
      (!origin || allowedOrigins.includes(origin)),
    "Explicit same-origin trace match request required.",
    403,
  );
}
const notMatched = () => ({state: "no_exact_match"});

export function readTraceMatchHint(value) {
  shape(value, ["traceId"]);
  return traceKey(value.traceId);
}

function traceRows(trace, after) {
  return ["SELECT incident FROM events WHERE trace=? AND occurred>? ORDER BY occurred DESC,incident LIMIT ?",
    [trace, after, maxTraceEvents + 1]];
}

function uniqueIncident(rows) {
  if (!rows.length || rows.length > maxTraceEvents) return null;
  const id = rows[0].incident;
  if (typeof id !== "string" || !/^[0-9a-f]{24}$/.test(id)) return null;
  return rows.every(row => row.incident === id) ? id : null;
}

// Internal: the plan must be executed against the configured environment's
// database, not a request-selected DB or a telemetry label.
export function traceMatchCandidatePlan(trace, options, now) {
  requireInput(typeof trace === "string" && /^[0-9a-f]{64}$/.test(trace), "Invalid trace hint.");
  return {
    statements: [traceRows(trace, now - options.days * day)],
    result: ([rows]) => uniqueIncident(rows),
  };
}

// The second transaction revalidates uniqueness and confirms that the exact
// trace is actually included in the same newest-12 evidence as the detail pin.
export function traceMatchDetailPlan(trace, candidate, options, now, detailPlan) {
  requireInput(typeof candidate === "string" && /^[0-9a-f]{24}$/.test(candidate), "Invalid match candidate.");
  const lookup = traceMatchCandidatePlan(trace, options, now);
  const detail = detailPlan(candidate, options, now);
  const visible = [`SELECT 1 AS present FROM (
    SELECT trace FROM events WHERE incident=? AND occurred>? ORDER BY occurred DESC,id LIMIT 12
  ) WHERE trace=? LIMIT 1`, [candidate, now - options.days * day, trace]];
  return {
    statements: [...lookup.statements, visible, ...detail.statements],
    result: ([rows, witness, ...snapshotRows]) => {
      if (lookup.result([rows]) !== candidate || witness.length !== 1) return null;
      return detail.result(snapshotRows);
    },
  };
}

// Call only after reader/same-origin authorization, scope verification, and
// demo rejection. decorateSnapshot must be the ordinary incident source
// enrichment. The result never returns a raw/pseudonymous trace or hint.
export async function matchApprovedTraceHint(value, {options, now, run, detailPlan, decorateSnapshot, pinKey}) {
  const trace = readTraceMatchHint(value);
  const candidate = await run(traceMatchCandidatePlan(trace, options, now));
  if (!candidate) return notMatched();
  let detail;
  try {
    detail = await run(traceMatchDetailPlan(trace, candidate, options, now, detailPlan));
  } catch (error) {
    if (error instanceof InputError && error.status === 404) return notMatched();
    throw error;
  }
  if (!detail) return notMatched();
  const snapshot = await decorateSnapshot(detail);
  if (snapshot?.id !== candidate) return notMatched();
  return {state: "matched", incidentId: candidate, evidenceVersion: pinEvidence(snapshot, pinKey)};
}
