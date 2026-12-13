// Closed vocabularies only. There is no generic tag or per-user field here.
export const regionValues = Object.freeze([
  "us-east-1", "us-east-2", "us-west-1", "us-west-2",
  "ca-central-1", "eu-central-1", "eu-west-1", "eu-west-2",
  "ap-south-1", "ap-northeast-1", "ap-southeast-1", "ap-southeast-2", "sa-east-1",
]);
export const runtimeValues = Object.freeze([
  "node-18", "node-20", "node-22", "node-24", "node-26",
  "python-3.10", "python-3.11", "python-3.12", "python-3.13", "python-3.14", "python-3.15",
  "java-17", "java-21", "java-25", "deno-2", "bun-1",
]);
const choices = { region: regionValues, runtime: runtimeValues };

// SDK / OTLP: project just recognized entries. No untrusted string is passed
// through unless it equals a public enum member. Raw OTLP versions never leave.
export function pickDimensions(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const result = {};
  for (const [key, allowed] of Object.entries(choices))
    if (Object.hasOwn(value, key) && allowed.includes(value[key])) result[key] = value[key];
  return Object.keys(result).length ? result : null;
}
export function validDimensions(value) {
  const result = pickDimensions(value);
  return result !== null && Object.keys(value).length === Object.keys(result).length;
}
export function otlpRuntime(name, version) {
  if (typeof name !== "string" || typeof version !== "string" || version.length > 18) return;
  const match = /^v?(\d{1,2})(?:\.(\d{1,3}))?(?:\.\d{1,3})?$/.exec(version);
  if (!match) return;
  const family = { "node.js": "node", nodejs: "node", python: "python", cpython: "python", java: "java", deno: "deno", bun: "bun" };
  const key = name.toLowerCase();
  if (!Object.hasOwn(family, key)) return;
  return family[key] + "-" + match[1] + (family[key] === "python" ? "." + match[2] : "");
}

export function sampleBreakdowns(failures, successes, cap, minimum) {
  const sides = { failed: failures.slice(0, cap), healthy: successes.slice(0, cap) };
  return Object.entries(choices).map(([field, allowed]) => {
    const buckets = new Map();
    const coverage = {};
    for (const [side, rows] of Object.entries(sides)) {
      let labeled = 0;
      rows.forEach((row, index) => {
        const value = row[field];
        if (!allowed.includes(value)) return;
        labeled++;
        if (!buckets.has(value)) buckets.set(value, { value, failed: [], healthy: [] });
        buckets.get(value)[side].push((side === "failed" ? "F" : "S") + (index + 1));
      });
      coverage[side] = { labeled, total: rows.length, missing: rows.length - labeled };
    }
    // Keep coverage visible even if observations are missing. No rates, ranking
    // or value-level contrasts when either labeled group is too small.
    const enough = Object.values(coverage).every(x => x.labeled >= minimum);
    const complete = Object.values(coverage).every(x => x.missing === 0);
    const state = !enough ? "insufficient" : complete ? "compared" : "partial";
    return { field, state, coverage, values: !enough ? [] : allowed.filter(v => buckets.has(v)).map(v => {
      const {value, failed, healthy} = buckets.get(v);
      return { value, failed: failed.length, healthy: healthy.length, refs: { failed, healthy } };
    }) };
  });
}
