import assert from "node:assert/strict";
import test from "node:test";
import { getSentryEventCase, parseSentryEventLink, SentryEventReadError } from "../scripts/sentry-event-api.js";
import { importSentryCase, MAX_BYTES, readOptions } from "../public/sentry-case.js";

const eventId = "456789abcdef0123456789abcdef0123";
const revision = "a".repeat(40);
const opts = { site: "de", org: "fiction-test", issueId: "1234", eventId, token: "synthetic_read_token",
  reviewed: { sources: ["src/checkout.js"], revision } };
const marker = "PRIVATE_LITERAL_734405";
const frame = { filename: "src/checkout.js", inApp: true, lineNo: 34, vars: { secret: marker }, context: [[34, marker]] };
const fixtures = (frames = [frame]) => ({
  eventID: eventId, id: marker, groupID: opts.issueId, type: "error", title: marker, message: marker, formatted: marker,
  contexts: { secret: marker }, location: marker, user: { email: marker },
  release: { version: revision, url: marker, lastCommit: { message: marker }, lastDeploy: { name: marker } },
  entries: [
    { type: "request", data: { headers: [["Authorization", marker]], cookies: marker } },
    { type: "breadcrumbs", data: { values: [{ message: marker }] } },
    { type: "exception", data: { values: [{ type: "TypeError", value: marker,
      stacktrace: { frames }, rawStacktrace: { frames: [{ filename: marker, inApp: true, lineNo: 24 }] },
    }] } },
  ],
});
const mock = (data, status = 200) => new Response(JSON.stringify(data), { status, headers: { "Content-Type": "application/json" } });
const rejects = (promise, code) => assert.rejects(promise, error => error instanceof SentryEventReadError &&
  error.code === code && !error.message.includes(marker));

test("fetches exactly one selected event by GET and emits the offline redacted contract", async () => {
  const seen = [];
  const actual = await getSentryEventCase(opts, (url, req) => { seen.push([String(url), req]); return mock(fixtures()); });
  assert.equal(seen.length, 1);
  assert.equal(seen[0][0], "https://de.sentry.io/api/0/organizations/fiction-test/issues/1234/events/" + eventId + "/?collapse=adjacentEvents");
  assert.equal(seen[0][1].method, "GET");
  assert.equal(seen[0][1].redirect, "manual");
  assert.equal(seen[0][1].headers.Authorization, "Bearer synthetic_read_token");
  assert.equal(seen[0][1].credentials, "omit");
  const equivalent = { event_id: eventId, type: "error", release: revision, exception: { values: [
    { type: "TypeError", stacktrace: { frames: [{ filename: "src/checkout.js", in_app: true, lineno: 34 }] } },
  ] } };
  assert.deepEqual(actual, importSentryCase(new TextEncoder().encode(JSON.stringify(equivalent)), readOptions(opts.reviewed)));
  assert.equal(actual.fixVerification, "not_run");
  for (const withheld of [marker, opts.token, opts.org, eventId]) assert.ok(!JSON.stringify(actual).includes(withheld));
});

test("parses only narrow event-specific links; credential destination is never the input link", () => {
  for (const url of [
    "https://sentry.io/organizations/fiction-test/issues/1234/events/" + eventId,
    "https://fiction-test.sentry.io/issues/1234/events/" + eventId + "/?project=1234",
  ]) assert.deepEqual(parseSentryEventLink(url), { org: opts.org, issueId: opts.issueId, eventId });
  for (const url of [
    "https://fiction-test.sentry.io.evil.example/issues/1234/events/" + eventId,
    "https://sentry.io/organizations/fiction-test/issues/1234/events/latest",
    "https://fiction-test.sentry.io/issues/1234",
    "https://fiction-test.sentry.io/issues/1234/events/" + eventId + "?redirect=other",
    "https://fiction-test.sentry.io/issues/999/../1234/events/" + eventId,
    "https://fiction-test.sentry.io@evil.example/issues/1234/events/" + eventId,
  ]) assert.throws(() => parseSentryEventLink(url), { code: "selector" });
});

test("bad selectors and missing or unsafe tokens are rejected before transport", async () => {
  let requests = 0;
  const never = () => { requests++; throw new Error(); };
  for (const changes of [{ site: "https://evil.example" }, { org: "../x" }, { issueId: "1\n" }, { eventId: "latest" }]) {
    await rejects(getSentryEventCase({ ...opts, ...changes }, never), "selector");
  }
  for (const token of [undefined, "sentinel\n", "x\r\nHost:example"]) {
    await rejects(getSentryEventCase({ ...opts, token }, never), "token");
  }
  assert.equal(requests, 0);
});

test("does not follow redirects, retry error statuses, or surface vendor messages", async () => {
  for (const [status, code] of [[302, "redirect"], [401, "authentication"], [403, "authentication"],
    [404, "not_found"], [429, "throttled"], [500, "request"]]) {
    let requests = 0;
    await rejects(getSentryEventCase(opts, (_url, req) => {
      requests++;
      assert.equal(req.redirect, "manual");
      return new Response(marker, { status, headers: { Location: "https://example.invalid/" } });
    }), code);
    assert.equal(requests, 1);
  }
  await rejects(getSentryEventCase(opts, () => { throw new Error(marker); }), "request");
});

test("rejects wrong selections, ambiguous or unsupported events, and confused frame fields", async () => {
  const duplicate = fixtures();
  duplicate.entries.push(duplicate.entries[2]);
  for (const data of [
    { ...fixtures(), eventID: "f".repeat(32) }, { ...fixtures(), groupID: "2345" },
    { ...fixtures(), type: "transaction" }, { ...fixtures(), entries: [] }, duplicate,
    fixtures([{ ...frame, in_app: false }]), fixtures([{ ...frame, lineno: 37 }]),
  ]) await rejects(getSentryEventCase(opts, () => mock(data)), "response");
});

test("does not use older or raw frames, nor any metadata or release deployment fallback", async () => {
  const data = fixtures([frame, { filename: "src/other.js", inApp: true, lineNo: 38 }]);
  data.release = { lastCommit: { id: revision }, lastDeploy: { name: revision } };
  data.location = "src/checkout.js:34";
  const actual = await getSentryEventCase(opts, () => mock(data));
  assert.equal(actual.source.status, "missing_reviewed_location");
  assert.equal(actual.release.status, "not_reported");
  const unknown = await getSentryEventCase(opts, () => mock({ ...fixtures(), release: { version: marker } }));
  assert.equal(unknown.release.status, "does_not_match_reviewed_revision");
  assert.ok(!JSON.stringify(unknown).includes(marker));
});

test("caps claimed and streamed body sizes, rejects bad content and malformed UTF-8 without leakage", async () => {
  const headers = { "Content-Type": "application/json" };
  const over = new ReadableStream({ start(controller) {
    controller.enqueue(new Uint8Array(MAX_BYTES)); controller.enqueue(new Uint8Array(1)); controller.close();
  } });
  await rejects(getSentryEventCase(opts, () => new Response(over, { headers })), "size");
  await rejects(getSentryEventCase(opts, () => new Response("{}", { headers: { ...headers, "Content-Length": String(MAX_BYTES + 1) } })), "size");
  await rejects(getSentryEventCase(opts, () => new Response(new Uint8Array([0xc3, 0x28]), { headers })), "response");
  await rejects(getSentryEventCase(opts, () => new Response("{" + marker, { headers })), "response");
  await rejects(getSentryEventCase(opts, () => new Response(marker, { headers: { "Content-Type": "text/html" } })), "response");
});
