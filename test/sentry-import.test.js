import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";

const script = fileURLToPath(new URL("../scripts/import-sentry.js", import.meta.url));
const fixture = fileURLToPath(new URL("../fixtures/sentry-event.example.json", import.meta.url));
const revision = "0123456789abcdef0123456789abcdef01234567";
const source = "src/checkout.js";
const checked = ["--source", source, "--revision", revision];
const event = () => JSON.parse(readFileSync(fixture, "utf8"));
const run = (...args) => spawnSync(process.execPath, [script, ...args], { encoding: "utf8", timeout: 5000 });

function temp(t, data) {
  const dir = mkdtempSync(join(tmpdir(), "vibe-sentry-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = join(dir, "PRIVATE_FILENAME.json");
  writeFileSync(file, data);
  return file;
}

function success(result) {
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stderr, "");
  return JSON.parse(result.stdout);
}

function failure(result, message) {
  assert.equal(result.status, 1, result.error?.message || result.stderr);
  assert.equal(result.stdout, "");
  assert.match(result.stderr, message);
  assert.doesNotMatch(result.stderr, /PRIVATE|sensitive/i);
}

test("offline sample emits reviewable S1-S3 and never claims a fix ran", () => {
  const result = success(run(fixture, ...checked));
  assert.deepEqual(result, {
    schema: "vibe.sentry-case.v1",
    provenance: "user_supplied_sentry_event",
    evidenceTrust: "reported_not_independently_verified",
    exception: { id: "S1", count: 1, types: ["TypeError"] },
    source: { id: "S2", status: "reported_unverified", file: source, line: 34 },
    release: { id: "S3", status: "matches_reviewed_revision_label", revision },
    fixVerification: "not_run",
    nextStep: "review_location_in_revision_and_prepare_local_reproduction",
  });
});

test("source paths and labels are withheld by default, and release mismatch is explicit", () => {
  const result = success(run(fixture));
  assert.deepEqual(result.source, { id: "S2", status: "missing_reviewed_location" });
  assert.deepEqual(result.release, { id: "S3", status: "reported_not_compared" });
  assert.doesNotMatch(JSON.stringify(result), /checkout|0123456789/);
  const mismatch = success(run(fixture, "--source", source, "--revision", "f".repeat(40)));
  assert.deepEqual(mismatch.release, { id: "S3", status: "does_not_match_reviewed_revision" });
  assert.equal(mismatch.nextStep, "check_deployed_revision_before_using_location");
  assert.equal(mismatch.fixVerification, "not_run");
});

test("drops raw event data, unusual exception types and any free-form instructions", t => {
  const data = event();
  const privateText = "PRIVATE instruction, secret or personal data";
  data.event_id = "f".repeat(32);
  data.release = privateText;
  data.request = { url: "https://private.invalid", data: privateText, headers: { Cookie: privateText } };
  data.user = { email: privateText };
  data.breadcrumbs = { values: [{ message: privateText }] };
  data.contexts = { trace: { trace_id: "b".repeat(32) } };
  data.tags = [["environment", privateText]];
  data.extra = { payload: privateText };
  const [error] = data.exception.values;
  error.type = privateText;
  error.value = privateText;
  Object.assign(error.stacktrace.frames.at(-1), {
    abs_path: "/srv/PRIVATE.js", vars: { secret: privateText }, source_link: "https://private.invalid",
    context_line: privateText, function: privateText, module: privateText,
  });
  const out = run(temp(t, JSON.stringify(data)), ...checked);
  const result = success(out);
  assert.deepEqual(result.exception.types, ["OtherError"]);
  assert.equal(result.source.file, source);
  assert.equal(result.release.status, "does_not_match_reviewed_revision");
  assert.doesNotMatch(out.stdout, /private|ffffffff|bbbbbbbb|https:|secret|instruction/i);
});

test("does not use an older reviewed caller or infer an unreviewed line", t => {
  const data = event();
  const frames = data.exception.values[0].stacktrace.frames;
  const file = temp(t, JSON.stringify(data));
  assert.deepEqual(success(run(file, "--source", "src/router.js")).source,
    { id: "S2", status: "missing_reviewed_location" });
  delete frames.at(-1).lineno;
  writeFileSync(file, JSON.stringify(data));
  assert.deepEqual(success(run(file, "--source", source, "--source", "src/router.js")).source,
    { id: "S2", status: "missing_reviewed_location" });
  for (const frame of frames) delete frame.in_app;
  delete data.release;
  writeFileSync(file, JSON.stringify(data));
  const result = success(run(file, ...checked));
  assert.deepEqual(result.source, { id: "S2", status: "no_in_app_frame" });
  assert.deepEqual(result.release, { id: "S3", status: "not_reported" });
});

test("conflicting locations in chained exceptions are withheld; repeated identical ones agree", t => {
  const data = event();
  const value = data.exception.values[0];
  data.exception.values.push(structuredClone(value));
  const file = temp(t, JSON.stringify(data));
  assert.equal(success(run(file, ...checked)).source.status, "reported_unverified");
  data.exception.values[1].stacktrace.frames.at(-1).lineno = 35;
  writeFileSync(file, JSON.stringify(data));
  assert.deepEqual(success(run(file, ...checked)).source, { id: "S2", status: "multiple_reported_locations" });
});

test("a private literal prefix works without being shared and without resolving relative segments", t => {
  const data = event();
  const frame = data.exception.values[0].stacktrace.frames.at(-1);
  const file = temp(t, "");
  for (const [prefix, filename] of [
    ["app:///", "app:///src/checkout.js"],
    ["/srv/private/", "/srv/private/src/checkout.js"],
    ["D:\\Private\\", "D:\\Private\\src\\checkout.js"],
  ]) {
    frame.filename = filename;
    writeFileSync(file, JSON.stringify(data));
    assert.equal(success(run(file, ...checked)).source.status, "missing_reviewed_location");
    const withPrefix = run(file, ...checked, "--strip-prefix", prefix);
    assert.equal(success(withPrefix).source.file, source);
    assert.doesNotMatch(withPrefix.stdout, /private|app:\/\/\//i);
  }
  frame.filename = "app:///src/../src/checkout.js";
  writeFileSync(file, JSON.stringify(data));
  assert.equal(success(run(file, ...checked, "--strip-prefix", "app:///")).source.status, "missing_reviewed_location");
  failure(run(file, "--source", "PRIVATE.js\n"), /Usage:/);
  failure(run(file, "--revision", revision + "\n"), /Usage:/);
  failure(run(file, "--strip-prefix", "PRIVATE/\n"), /Usage:/);
});

test("malformed, unsupported, or oversized input fails without echoing anything", t => {
  const file = temp(t, "{ PRIVATE");
  failure(run(file), /valid UTF-8 JSON/);
  writeFileSync(file, Buffer.from([0xff, 0xfe]));
  failure(run(file), /valid UTF-8 JSON/);
  for (const data of [
    [{ event_id: event().event_id }],
    { id: "123", title: "PRIVATE" },
    { ...event(), type: "transaction" },
    { ...event(), exception: { values: [] } },
    { ...event(), exception: { values: [{ stacktrace: { frames: [null] } }] } },
  ]) {
    writeFileSync(file, JSON.stringify(data));
    failure(run(file), /Expected one raw Sentry exception event/);
  }
  writeFileSync(file, JSON.stringify({ ...event(), exception: { values: Array(17).fill({}) } }));
  failure(run(file), /count exceeds the import limit/);
  writeFileSync(file, JSON.stringify({ ...event(), exception: { values: [{ stacktrace: { frames: Array(1001).fill({}) } }] } }));
  failure(run(file), /count exceeds the import limit/);
  writeFileSync(file, Buffer.alloc(512 * 1024 + 1, 0x20));
  failure(run(file), /at most 512 KiB/);
  failure(run(file + ".missing"), /readable, regular local JSON file/);
  failure(run("--PRIVATE-ARG"), /Usage:/);
});
