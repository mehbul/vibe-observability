import { validateRedactedSentryCase } from "./sentry-case.js";

export const savedCaseSchema = "vibe.saved-sentry-case.v1";
export const savedCaseIdPattern = "^[a-f0-9]{64}$";
export const maxSavedCaseBytes = 8192;
const hex = bytes => Array.from(bytes, value => value.toString(16).padStart(2, "0")).join("");
const validId = value => typeof value === "string" && value.length === 64 && !/[^a-f0-9]/.test(value);
const invalid = () => new Error("Expected one valid redacted Vibe saved case.");

export async function caseDigest(evidence) {
  const safe = validateRedactedSentryCase(evidence);
  const bytes = new TextEncoder().encode(JSON.stringify(safe));
  return hex(new Uint8Array(await crypto.subtle.digest("SHA-256", bytes)));
}

export async function createSavedCase(evidence) {
  const safe = validateRedactedSentryCase(evidence);
  return {
    schema: savedCaseSchema,
    id: hex(crypto.getRandomValues(new Uint8Array(32))),
    evidenceSha256: await caseDigest(safe),
    evidence: safe,
  };
}

export async function parseSavedCase(raw, expectedId) {
  if (typeof raw !== "string" || new TextEncoder().encode(raw).length > maxSavedCaseBytes) throw invalid();
  let value;
  try { value = JSON.parse(raw); } catch { throw invalid(); }
  if (!value || typeof value !== "object" || Array.isArray(value) ||
      Object.keys(value).length !== 4 || value.schema !== savedCaseSchema ||
      !validId(value.id) || !validId(value.evidenceSha256) ||
      (expectedId !== undefined && value.id !== expectedId)) throw invalid();
  const evidence = validateRedactedSentryCase(value.evidence);
  if (await caseDigest(evidence) !== value.evidenceSha256) throw invalid();
  return { schema: savedCaseSchema, id: value.id, evidenceSha256: value.evidenceSha256, evidence };
}
