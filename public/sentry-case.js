// Shared offline case builder used by the CLI and browser. No I/O or network.
export const MAX_BYTES = 512 * 1024;
const MAX_EXCEPTIONS = 16;
const MAX_FRAMES = 1000;
const MAX_SOURCES = 16;
const ERROR = {
  options: "Use up to 16 distinct repository-relative paths, a literal prefix ending in a slash, and a full lowercase Git SHA.",
  input: "Select a readable, regular local JSON file.",
  size: "The event must be at most 512 KiB.",
  json: "The event must be valid UTF-8 JSON.",
  format: "Expected one raw Sentry exception event, not an issue summary, API wrapper, or transaction.",
  bounds: "The exception or stack frame count exceeds the import limit.",
};
const ERROR_TYPES = new Set([
  "Error", "AggregateError", "TypeError", "RangeError", "ReferenceError", "SyntaxError",
  "URIError", "ValueError", "RuntimeError", "KeyError", "IndexError", "TimeoutError",
]);

function reject(code) {
  throw new ImportError(code);
}

export class ImportError extends Error {
  constructor(code) {
    super(ERROR[code]);
    this.code = code;
  }
}

function record(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function repoPath(value) {
  return typeof value === "string" && value.length <= 240 &&
    value.split("/").every(part => /^[A-Za-z0-9_]/.test(part) && !/[^A-Za-z0-9_.-]/.test(part));
}

export function readOptions({ sources = [], prefix, revision } = {}) {
  if (sources.length > MAX_SOURCES ||
      !sources.every(repoPath) || new Set(sources).size !== sources.length ||
      (revision !== undefined && (revision.length !== 40 || /[^0-9a-f]/.test(revision))) ||
      (prefix !== undefined && (prefix.length > 512 || /[^\x20-\x7e]/.test(prefix) || !/[\\/]$/.test(prefix)))) reject("options");
  return { sources: new Set(sources), prefix, revision };
}

export function importSentryCase(bytes, options) {
  if (bytes.byteLength > MAX_BYTES) reject("size");
  let event;
  try {
    event = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
  } catch {
    reject("json");
  }
  return summarize(event, options);
}

function summarizeSource(exceptions, { sources, prefix }) {
  const proposed = [];
  for (const exception of exceptions) {
    const frames = exception.stacktrace?.frames;
    if (frames === undefined) continue;
    if (!Array.isArray(frames)) reject("format");
    if (frames.length > MAX_FRAMES) reject("bounds");
    if (!frames.every(record)) reject("format");
    // Per Sentry, the newest frame is last. Do not skip an unreviewed newest
    // app frame in favor of an older reviewed caller.
    const frame = frames.findLast(item => item.in_app === true);
    if (!frame) continue;
    let filename = frame.filename;
    if (typeof filename === "string" && prefix !== undefined && filename.startsWith(prefix)) {
      filename = filename.slice(prefix.length);
      if (prefix.endsWith("\\")) filename = filename.replaceAll("\\", "/");
    }
    const line = frame.lineno;
    // Only the caller-approved spelling can cross the boundary.
    if (!repoPath(filename) || !sources.has(filename) ||
        !Number.isSafeInteger(line) || line < 1 || line > 1_000_000) {
      proposed.push(null);
    } else {
      proposed.push({ file: filename, line });
    }
  }
  if (!proposed.length) return { id: "S2", status: "no_in_app_frame" };
  if (proposed.includes(null)) return { id: "S2", status: "missing_reviewed_location" };
  const first = proposed[0];
  if (proposed.some(frame => frame.file !== first.file || frame.line !== first.line)) {
    return { id: "S2", status: "multiple_reported_locations" };
  }
  return { id: "S2", status: "reported_unverified", ...first };
}

function summarizeRelease(event, revision) {
  if (typeof event.release !== "string" || !event.release.trim()) {
    return { id: "S3", status: "not_reported" };
  }
  if (!revision) return { id: "S3", status: "reported_not_compared" };
  if (event.release !== revision) return { id: "S3", status: "does_not_match_reviewed_revision" };
  return { id: "S3", status: "matches_reviewed_revision_label", revision };
}

function summarize(event, options) {
  if (!record(event) || typeof event.event_id !== "string" || event.event_id.length !== 32 ||
      /[^0-9a-f]/i.test(event.event_id) ||
      ![undefined, "error", "default"].includes(event.type) ||
      !record(event.exception) || !Array.isArray(event.exception.values) ||
      !event.exception.values.length || !event.exception.values.every(record)) reject("format");
  const exceptions = event.exception.values;
  if (exceptions.length > MAX_EXCEPTIONS) reject("bounds");
  const types = [...new Set(exceptions.map(item => ERROR_TYPES.has(item.type) ? item.type : "OtherError"))];
  const source = summarizeSource(exceptions, options);
  const release = summarizeRelease(event, options.revision);
  const nextStep = source.status !== "reported_unverified" ? "review_missing_source_evidence" :
    release.status !== "matches_reviewed_revision_label" ? "check_deployed_revision_before_using_location" :
      "review_location_in_revision_and_prepare_local_reproduction";
  return {
    schema: "vibe.sentry-case.v1",
    provenance: "user_supplied_sentry_event",
    evidenceTrust: "reported_not_independently_verified",
    exception: { id: "S1", count: exceptions.length, types },
    source,
    release,
    fixVerification: "not_run",
    nextStep,
  };
}

// The browser and local MCP bridge accept only the exact minimized output
// contract, not a raw Sentry event, arbitrary instructions, or extra fields.
export function validateRedactedSentryCase(value) {
  const exact = (object, keys) => record(object) && Object.keys(object).length === keys.length &&
    keys.every(key => Object.hasOwn(object, key));
  const invalid = () => new Error("Expected redacted Vibe Sentry evidence.");
  const { exception, source, release } = record(value) ? value : {};
  if (!exact(value, ["schema", "provenance", "evidenceTrust", "exception", "source", "release", "fixVerification", "nextStep"]) ||
      value.schema !== "vibe.sentry-case.v1" || value.provenance !== "user_supplied_sentry_event" ||
      value.evidenceTrust !== "reported_not_independently_verified" || value.fixVerification !== "not_run" ||
      !exact(exception, ["id", "count", "types"]) || exception.id !== "S1" ||
      !Number.isInteger(exception.count) || exception.count < 1 || exception.count > MAX_EXCEPTIONS ||
      !Array.isArray(exception.types) || !exception.types.length || exception.types.length > exception.count ||
      new Set(exception.types).size !== exception.types.length ||
      !exception.types.every(type => type === "OtherError" || ERROR_TYPES.has(type))) throw invalid();
  let checkedSource;
  if (source?.status === "reported_unverified" && exact(source, ["id", "status", "file", "line"]) &&
      source.id === "S2" && repoPath(source.file) && Number.isInteger(source.line) && source.line >= 1 && source.line <= 1000000) {
    checkedSource = { id: "S2", status: source.status, file: source.file, line: source.line };
  } else if (exact(source, ["id", "status"]) && source.id === "S2" &&
      ["no_in_app_frame", "missing_reviewed_location", "multiple_reported_locations"].includes(source.status)) {
    checkedSource = { id: "S2", status: source.status };
  } else throw invalid();
  let checkedRelease;
  if (release?.status === "matches_reviewed_revision_label" && exact(release, ["id", "status", "revision"]) &&
      release.id === "S3" && typeof release.revision === "string" && release.revision.length === 40 && !/[^0-9a-f]/.test(release.revision)) {
    checkedRelease = { id: "S3", status: release.status, revision: release.revision };
  } else if (exact(release, ["id", "status"]) && release.id === "S3" &&
      ["not_reported", "reported_not_compared", "does_not_match_reviewed_revision"].includes(release.status)) {
    checkedRelease = { id: "S3", status: release.status };
  } else throw invalid();
  const nextStep = checkedSource.status !== "reported_unverified" ? "review_missing_source_evidence" :
    checkedRelease.status !== "matches_reviewed_revision_label" ? "check_deployed_revision_before_using_location" :
      "review_location_in_revision_and_prepare_local_reproduction";
  if (value.nextStep !== nextStep) throw invalid();
  return {
    schema: value.schema, provenance: value.provenance, evidenceTrust: value.evidenceTrust,
    exception: { id: "S1", count: exception.count, types: [...exception.types] },
    source: checkedSource, release: checkedRelease, fixVerification: "not_run", nextStep,
  };
}
