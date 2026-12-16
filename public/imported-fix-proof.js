import { localFixCaseDigest, validLocalFixCase } from "./investigation.js";

const REQUEST = "vibe-imported-fix-request/v1";
const REPORT = "vibe-imported-fix-report/v1";
const exact = (value, keys) => value !== null && typeof value === "object" && !Array.isArray(value) &&
  Object.keys(value).length === keys.length && keys.every(key => Object.hasOwn(value, key));
const hex = (value, length) => typeof value === "string" && value.length === length && !/[^0-9a-f]/.test(value);

export function validImportedFixBinding(binding) {
  return exact(binding, ["caseId", "evidenceSha256", "badRevision", "candidateRevision"]) &&
    hex(binding.caseId, 64) && hex(binding.evidenceSha256, 64) && hex(binding.badRevision, 40) && hex(binding.candidateRevision, 40) &&
    binding.badRevision !== binding.candidateRevision;
}

// Revisions must be independently selected by the operator; never infer from a Sentry label.
export function createImportedFixRequest(binding, spec) {
  const request = {type: REQUEST, binding, case: spec};
  if (!validImportedFixRequest(request)) throw new Error("Use a reviewed imported-case fix request.");
  return request;
}

export function validImportedFixRequest(request) {
  return exact(request, ["type", "binding", "case"]) && request.type === REQUEST &&
    validImportedFixBinding(request.binding) && validLocalFixCase(request.case);
}

function validOutcome(report) {
  if (report.reason === "checkout_not_verified") {
    return report.state === "unverified" && report.baseline === "not_run" && report.candidate === "not_run";
  }
  if (report.reason === "checkout_changed") {
    return report.state === "unverified" && report.baseline === "unverified" &&
      ["unverified", "not_run"].includes(report.candidate);
  }
  if (report.reason !== "probe_result") return false;
  if (report.baseline === "matched") {
    return (report.state === "passed" && report.candidate === "matched") ||
      (report.state === "failed" && report.candidate === "different") ||
      (report.state === "unverified" && report.candidate === "unverified");
  }
  return report.state === "unverified" && report.candidate === "not_run" &&
    ["different", "unverified"].includes(report.baseline);
}

export async function createImportedFixReport(request, outcome) {
  if (!validImportedFixRequest(request) || !exact(outcome, ["reason", "state", "baseline", "candidate"]) ||
      !validOutcome(outcome)) throw new Error("Invalid imported-case fix report.");
  return {type: REPORT, binding: {...request.binding}, caseSha256: await localFixCaseDigest(request.case), ...outcome};
}

// Checks binding and format, not authenticity. Display uploaded reports as operator-supplied.
export async function matchesImportedFixReport(report, request) {
  return validImportedFixRequest(request) &&
    exact(report, ["type", "binding", "caseSha256", "reason", "state", "baseline", "candidate"]) &&
    report.type === REPORT && validImportedFixBinding(report.binding) &&
    Object.keys(request.binding).every(key => request.binding[key] === report.binding[key]) &&
    validOutcome(report) && report.caseSha256 === await localFixCaseDigest(request.case);
}
