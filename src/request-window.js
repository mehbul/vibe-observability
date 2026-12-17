import { day, methods, requireInput } from "./model.js";

const minute = 60_000;
const widths = new Map([["5", 5], ["15", 15], ["30", 30], ["60", 60]]);
const keys = ["service", "route", "method", "release", "minutes"];
const optionalKeys = ["end", "targetBps"];
export const requestWindowPath = "/api/v1/request-window";

export function requestWindowCatalog({ catalog }) {
  const unique = values => [...new Set(values)].sort();
  return { service: unique(catalog.services), route: unique(catalog.routes),
    method: [...methods], release: unique(catalog.releases) };
}

// Evaluate one registered stream, independent of any deployment or incident.
// Never fill a gap or merge different releases into a request denominator.
export function requestWindowPlan(params, options, now) {
  requireInput([...params.keys()].every(key => keys.includes(key) || optionalKeys.includes(key)) &&
    keys.every(key => params.getAll(key).length === 1) && optionalKeys.every(key => params.getAll(key).length <= 1),
  "Supply service, route, method, release and minutes, with optional end and targetBps.");
  const [service, route, method, release, width] = keys.map(key => params.get(key));
  const expectedMinutes = widths.get(width);
  requireInput(options.catalog.services.includes(service) && options.catalog.routes.includes(route) &&
    methods.includes(method) && options.catalog.releases.includes(release) && expectedMinutes,
  "Use registered traffic dimensions and a 5, 15, 30 or 60 minute window.");

  const target = params.get("targetBps");
  requireInput(target === null || /^(?:9[0-9]{3}|10000)(?![\s\S])/.test(target),
    "Use targetBps as an integer from 9000 to 10000 (90% to 100%).");
  const targetBps = target === null ? null : Number(target);
  const latest = Math.floor(now / minute) * minute;
  const anchor = params.get("end");
  const end = anchor === null ? latest : Date.parse(anchor);
  requireInput(Number.isFinite(end) && end % minute === 0 && end <= latest &&
    (anchor === null || new Date(end).toISOString() === anchor),
  "Use a closed UTC minute boundary, in ISO format with milliseconds.");
  const start = end - expectedMinutes * minute;
  const metadata = {
    scope: { service, route, method, release },
    window: { from: new Date(start).toISOString(), to: new Date(end).toISOString(), expectedMinutes },
    source: "producer_reported",
  };
  function withObjective(reading) {
    if (targetBps === null) return reading;
    if (reading.state !== "measured") return { ...reading, objective: {
      targetBps, status: "unknown", reason: reading.reason ?? reading.state, budget: null,
    } };
    const { requests, serverErrors } = reading.totals;
    // One error is indivisible. The bounded max product below is 6e14,
    // under Number.MAX_SAFE_INTEGER. Never compare a rounded percentage.
    const allowed = Math.floor(requests * (10_000 - targetBps) / 10_000);
    return { ...reading, objective: {
      targetBps, status: serverErrors <= allowed ? "met" : "missed",
      budget: { allowed, used: serverErrors, remaining: Math.max(0, allowed - serverErrors),
        exceededBy: Math.max(0, serverErrors - allowed) },
    } };
  }
  const unavailable = reason => withObjective({ ...metadata, state: "unavailable", reason,
    coverage: null, totals: null, availability: null });
  if (start <= now - options.days * day)
    return { statements: [], result: () => unavailable("retention") };

  return {
    statements: [[`SELECT minute,coverage,requests,errors FROM release_traffic
      WHERE (service,route,method,release)=(?,?,?,?) AND minute>=? AND minute<?
      ORDER BY minute LIMIT ?`, [service, route, method, release, start, end, expectedMinutes]]],
    result: ([rows]) => {
      let complete = 0, partial = 0, requests = 0, serverErrors = 0;
      let previous = start - minute;
      for (const row of rows) {
        if (!Number.isSafeInteger(row.minute) || row.minute <= previous || row.minute < start || row.minute >= end ||
            row.minute % minute !== 0 || !["complete", "partial"].includes(row.coverage) ||
            !Number.isSafeInteger(row.requests) || row.requests < 0 || row.requests > 1_000_000_000 ||
            !Number.isSafeInteger(row.errors) || row.errors < 0 || row.errors > row.requests)
          return unavailable("invalid_bucket");
        previous = row.minute;
        if (row.coverage === "partial") {
          partial++;
          continue;
        }
        complete++;
        requests += row.requests;
        serverErrors += row.errors;
      }
      const missing = expectedMinutes - complete - partial;
      const state = complete === expectedMinutes ? (requests === 0 ? "measured_zero" : "measured") :
        complete + partial === 0 ? "missing" : "incomplete";
      const totals = complete === expectedMinutes ? { requests, serverErrors, non5xx: requests - serverErrors } : null;
      return withObjective({ ...metadata, state, coverage: { complete, partial, missing }, totals,
        availability: state === "measured" ? totals.non5xx / requests : null });
    },
  };
}

export async function readRequestWindow(params, { options, now, run }) {
  const plan = requestWindowPlan(params, options, now);
  return plan.statements.length ? run(plan) : plan.result([]);
}
