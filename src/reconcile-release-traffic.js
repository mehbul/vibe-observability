import { methods, requireInput, shape } from "./model.js";

const dimensions = ["service", "route", "method", "release", "minuteStart"];
const label = /^[A-Za-z0-9][A-Za-z0-9._-]{0,62}(?![\s\S])/;
const limit = 1_000_000_000;
const count = (value, max) => Number.isSafeInteger(value) && value >= 0 && value <= max;

// The caller supplies a reviewed roster for this exact closed minute. A report
// is a finalized delta at the same counting boundary, never a cumulative counter.
export function reconcileReleaseTraffic(input, now = Date.now()) {
  shape(input, ["version", "target", "replicas", "reports"]);
  const { version, target, replicas, reports } = input;
  shape(target, dimensions);
  const { service, route, method, release, minuteStart } = target;
  const start = typeof minuteStart === "string" ? Date.parse(minuteStart) : NaN;
  requireInput(version === 1 && [service, release].every(v => typeof v === "string" && label.test(v)) &&
    typeof route === "string" && /^\/[A-Za-z0-9_/:.-]{0,159}(?![\s\S])/.test(route) && methods.includes(method),
  "Use v1 and registered service, route, method, and release labels.");
  requireInput(Number.isFinite(start) && new Date(start).toISOString() === minuteStart &&
    start % 60_000 === 0 && start + 60_000 <= now, "Use an exact, closed UTC minute.");
  requireInput(Array.isArray(replicas) && replicas.length >= 1 && replicas.length <= 32 &&
    replicas.every(id => typeof id === "string" && label.test(id)) &&
    new Set(replicas).size === replicas.length, "Use 1–32 distinct reviewed replica IDs.");
  requireInput(Array.isArray(reports) && reports.length <= replicas.length,
    "Use at most one final report per reviewed replica.");

  const expected = new Set(replicas);
  const seen = new Set();
  let totalRequests = 0, serverErrors = 0, partial = 0;
  for (const row of reports) {
    shape(row, [...dimensions, "replica", "coverage", "totalRequests", "serverErrors"]);
    requireInput(dimensions.every(key => row[key] === target[key]) &&
      expected.has(row.replica) && !seen.has(row.replica),
    "Unexpected or duplicate replica, or mismatched scope or minute.");
    requireInput(["complete", "partial"].includes(row.coverage) &&
      count(row.totalRequests, limit) && count(row.serverErrors, row.totalRequests),
    "Use final bounded request and HTTP 5xx counts.");
    seen.add(row.replica);
    totalRequests += row.totalRequests;
    serverErrors += row.serverErrors;
    partial += Number(row.coverage === "partial");
  }
  requireInput(totalRequests <= limit, "Combined count exceeds the release traffic limit.");
  const missing = expected.size - seen.size;
  const coverage = !seen.size ? "missing" : (missing || partial) ? "partial" : "complete";
  return {
    state: coverage === "complete" && totalRequests === 0 ? "measured_zero" : coverage,
    replicas: { expected: expected.size, reported: seen.size, missing, partial },
    bucket: coverage === "missing" ? null : { ...target, coverage, totalRequests, serverErrors },
  };
}
