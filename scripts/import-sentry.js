// Offline handoff only. Never send the source event to the workspace or a model.
import { constants } from "node:fs";
import { open } from "node:fs/promises";
import { parseArgs } from "node:util";

const MAX_BYTES = 512 * 1024;
const MAX_EXCEPTIONS = 16;
const MAX_FRAMES = 1000;
const MAX_SOURCES = 16;
const USAGE = "Usage: npm run import:sentry -- EVENT.json [--source src/file.js ...] [--strip-prefix PREFIX/] [--revision FULL_SHA]";
const ERROR = {
  usage: USAGE,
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
  // The CLI only prints these fixed messages, never parser/fs errors or arguments.
  throw new ImportError(ERROR[code]);
}

class ImportError extends Error {}

function record(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function repoPath(value) {
  return typeof value === "string" && value.length <= 240 &&
    value.split("/").every(part => /^[A-Za-z0-9_]/.test(part) && !/[^A-Za-z0-9_.-]/.test(part));
}

function options() {
  let args;
  try {
    args = parseArgs({ allowPositionals: true, options: {
      help: { type: "boolean" },
      source: { type: "string", multiple: true },
      "strip-prefix": { type: "string" },
      revision: { type: "string" },
    } });
  } catch {
    reject("usage");
  }
  if (args.values.help) return { help: true };
  const { source = [], "strip-prefix": prefix, revision } = args.values;
  if (args.positionals.length !== 1 || source.length > MAX_SOURCES ||
      !source.every(repoPath) || new Set(source).size !== source.length ||
      (revision !== undefined && (revision.length !== 40 || /[^0-9a-f]/.test(revision))) ||
      (prefix !== undefined && (prefix.length > 512 || /[^\x20-\x7e]/.test(prefix) || !/[\\/]$/.test(prefix)))) {
    reject("usage");
  }
  return { file: args.positionals[0], sources: new Set(source), prefix, revision };
}

async function readEvent(file) {
  let bytes;
  try {
    // Nonblocking open lets us reject a FIFO without waiting for a writer on Unix.
    const handle = await open(file, constants.O_RDONLY | (constants.O_NONBLOCK ?? 0));
    try {
      const stat = await handle.stat();
      if (!stat.isFile()) reject("input");
      if (stat.size > MAX_BYTES) reject("size");
      const data = Buffer.alloc(MAX_BYTES + 1);
      let offset = 0;
      while (offset < data.length) {
        const { bytesRead } = await handle.read(data, offset, data.length - offset, null);
        if (!bytesRead) break;
        offset += bytesRead;
      }
      if (offset > MAX_BYTES) reject("size");
      bytes = data.subarray(0, offset);
    } finally {
      await handle.close();
    }
  } catch (error) {
    if (error instanceof ImportError) throw error;
    reject("input");
  }
  try {
    return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
  } catch {
    reject("json");
  }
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

try {
  const opts = options();
  if (opts.help) console.log(USAGE);
  else console.log(JSON.stringify(summarize(await readEvent(opts.file), opts), null, 2));
} catch (error) {
  console.error(error instanceof ImportError ? error.message : ERROR.input);
  process.exitCode = 1;
}
