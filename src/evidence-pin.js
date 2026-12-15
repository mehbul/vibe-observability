import { createHmac } from "node:crypto";

export const validEvidenceVersion = (value) =>
  typeof value === "string" && /^[a-f0-9]{64}$/.test(value);

// Object key order is not evidence. Array order is: it determines citations.
const ordered = (_key, value) =>
  value && typeof value === "object" && !Array.isArray(value)
    ? Object.fromEntries(
        Object.keys(value).sort().map((key) => [key, value[key]]),
      )
    : value;

export function pinEvidence(detail, key) {
  const { id, title, events, context, comparison, sources, sourceDiagnosis, releaseBaseline, releaseTraffic, waterfall } = detail;
  // The retention floor can move the lower query bound every millisecond.
  // Pin the window's anchor and the actual sampled evidence; an expired or
  // new row still changes the hash whenever it changes a cited result.
  const cohort = comparison
    ? { ...comparison, window: { to: comparison.window.to } }
    : null;
  return createHmac("sha256", key)
    .update("vibe-evidence-v1\0")
    .update(JSON.stringify({ id, title, events, context, cohort, sources, sourceDiagnosis, releaseBaseline, releaseTraffic, waterfall }, ordered))
    .digest("hex");
}
