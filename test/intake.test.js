import test from "node:test";
import { DatabaseSync } from "node:sqlite";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { once } from "node:events";
import { get as httpGet } from "node:http";
import { randomUUID, randomBytes } from "node:crypto";
import { config, makeServer } from "../src/server.js";
import { capture, send } from "../src/sdk.js";
import { makeBundle, replay, day, normalize, hash } from "../src/model.js";
import { Store, migrations } from "../src/store.js";

const defaults = config({}, true);
const sample = (changes = {}) =>
  capture({
    service: "checkout-api",
    route: "/checkout",
    kind: "timeout",
    method: "POST",
    release: "v2.9.0",
    status: 504,
    durationMs: 2410,
    spans: [{ stage: "upstream", outcome: "error", durationMs: 2389 }],
    ...changes,
  });
function storeFor(t, overrides = {}) {
  const s = new Store(":memory:", { ...defaults, ...overrides });
  t.after(() => s.db.close());
  return s;
}
function temporary(t) {
  const folder = mkdtempSync(join(tmpdir(), "vibe-test-"));
  t.after(() => rmSync(folder, { force: true, recursive: true }));
  return join(folder, "events.sqlite");
}
async function listen(t, options) {
  const server = makeServer(options);
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => new Promise((r) => server.close(r)));
  return "http://127.0.0.1:" + server.address().port;
}
test("group and deduplicate while preserving evidence across releases", (t) => {
  const s = storeFor(t),
    event = sample(),
    first = s.ingest(event);
  assert.equal(first.duplicate, false);
  assert.equal(s.ingest({ ...event }).duplicate, true);
  assert.throws(() => s.ingest({ ...event, durationMs: 3000 }), {
    status: 409,
  });
  const other = s.ingest(sample({ release: "v2.8.1" }));
  assert.equal(other.incident, first.incident);
  assert.notEqual(s.ingest(sample({ method: "GET" })).incident, first.incident);
  const index = s.overview();
  assert.equal(index.incidents.length, 2);
  assert.equal(
    index.hourly.reduce((a, b) => a + b),
    3,
  );
  assert.equal(index.incidents.find((i) => i.id === first.incident).count, 2);
  const d = s.detail(first.incident);
  assert.equal(d.events.length, 2);
  for (const claim of [...d.observations, ...d.hypotheses])
    for (const ref of claim.refs) assert(d.events.some((e) => e.ref === ref));
  assert(d.observations.some((o) => o.refs.length === 2));
  assert(!JSON.stringify(d).includes(event.traceId));
});
test("quota is atomic, survives retention sweeps, and resets by UTC day", (t) => {
  let now = Date.parse("2026-09-05T12:00:00Z");
  const s = storeFor(t, { clock: () => now, days: 1, daily: 1 });
  const event = {
    ...sample(),
    occurredAt: new Date(now - day + 1000).toISOString(),
  };
  s.ingest(event);
  assert.equal(s.ingest(event).duplicate, true);
  now += 2000;
  s.prune();
  assert.equal(s.overview().incidents.length, 0);
  const next = { ...sample(), occurredAt: new Date(now).toISOString() };
  assert.throws(() => s.ingest(next), { status: 429 });
  now += day;
  s.prune();
  s.ingest({ ...next, occurredAt: new Date(now).toISOString() });
});
test("retained capacity and expiry hold independently of daily budget", (t) => {
  let now = Date.now();
  const s = storeFor(t, { capacity: 1, days: 1, clock: () => now });
  const { incident } = s.ingest(sample());
  assert.throws(() => s.ingest(sample()), { status: 429 });
  now += 2 * day;
  assert.throws(() => s.detail(incident), { status: 404 });
  s.prune();
  assert.equal(s.db.prepare("SELECT count(*) AS n FROM events").get().n, 0);
});
test("headroom uses UTC intake plus stored rows, not visible or matched incidents", (t) => {
  let now = Date.parse("2026-09-05T23:59:58Z");
  const reset = now + 2000;
  const s = storeFor(t, { clock: () => now, daily: 5, capacity: 5, days: 1 });
  const meter = () => s.overview(new URLSearchParams("q=absent"), { includeIntake: true }).intake;
  assert.equal("intake" in s.overview(), false); // packaged previews opt out
  assert.deepEqual(meter(), {
    state: "available", asOf: now, remaining: 5,
    daily: { used: 0, limit: 5, resetsAt: reset },
    retained: { used: 0, limit: 5 },
  });
  const event = { ...sample(), occurredAt: new Date(now).toISOString() };
  s.ingest(event);
  for (let i = 0; i < 3; i++) s.ingest({ ...event, eventId: randomUUID() });
  assert.equal(meter().state, "near_limit");
  assert.equal(meter().remaining, 1);
  s.ingest({ ...event, eventId: randomUUID() });
  assert.equal(s.ingest(event).duplicate, true);
  assert.throws(() => s.ingest({ ...event, eventId: randomUUID() }), { status: 429 });
  assert.equal(meter().daily.used, 5);
  assert.equal(meter().remaining, 0);
  assert.equal(meter().state, "full");
  now = reset;
  assert.deepEqual(meter().daily, { used: 0, limit: 5, resetsAt: reset + day });
  assert.equal(meter().remaining, 0);
  now += day;
  assert.equal(s.overview().incidents.length, 0);
  assert.equal(meter().retained.used, 5);
  assert.equal(meter().state, "full");
  s.prune();
  assert.equal(meter().remaining, 5);
  s.db.exec("DELETE FROM storage_meter");
  assert.deepEqual(meter(), { state: "unknown", asOf: now });
});

test("receipt freshness is scoped, minute-bounded and never claims completeness", (t) => {
  const anchor = Date.parse("2026-09-11T12:00:00Z");
  let now = anchor + 29000;
  const s = storeFor(t, { clock: () => now, days: 1, daily: 5 });
  const other = storeFor(t, { clock: () => now });
  const read = (db = s) => db.overview(new URLSearchParams("q=absent"), { includeIntake: true }).telemetryReceipts;
  assert.equal("telemetryReceipts" in s.overview(), false);
  const project = () => Object.fromEntries(read().channels.map((r) => [r.channel, r.state]));
  assert.deepEqual(project(), { failures: "not_observed", logs: "not_observed", traces: "not_observed", traffic: "not_observed" });
  const event = { ...sample(), occurredAt: new Date(anchor - 600000).toISOString() };
  s.ingest(event);
  assert.deepEqual(read().channels[0], { channel: "failures", state: "recent", receiptMinute: anchor });
  assert.equal(read(other).channels[0].state, "not_observed");
  now = anchor + 15 * 60000;
  assert.equal(s.ingest(event).duplicate, true);
  assert.throws(() => s.ingest({ ...event, durationMs: 3000 }), { status: 409 });
  const marker = { type: "deployment", eventId: randomUUID(), service: event.service,
    release: event.release, previousRelease: "v2.8.1", occurredAt: new Date(now).toISOString() };
  s.ingestSignal(marker);
  assert.deepEqual(project(), { failures: "stale", logs: "not_observed", traces: "not_observed", traffic: "not_observed" });
  now += day;
  s.prune();
  assert.equal(s.overview().incidents.length, 0);
  assert.deepEqual(read().channels[0], { channel: "failures", state: "stale", receiptMinute: anchor });
  s.db.exec("DELETE FROM telemetry_receipts WHERE channel='failures'");
  assert.equal(read().channels[0].state, "unavailable");
});

test("private inbox shows the limiting counter after two writers race for one slot", async (t) => {
  const read = randomBytes(32).toString("hex"), write = randomBytes(32).toString("hex");
  const options = config({
    VIBE_READ_TOKEN: read, VIBE_INGEST_TOKEN: write, VIBE_DB: temporary(t),
    VIBE_DAILY_LIMIT: "1", VIBE_MAX_EVENTS: "3",
  }, false);
  const url = await listen(t, options);
  const headers = (key) => ({ authorization: "Bearer " + key });
  const index = url + "/api/v1/incidents?q=absent";
  for (const auth of [{}, headers(write)]) {
    const response = await fetch(index, { headers: auth });
    assert.equal(response.status, 401);
    assert.equal("intake" in await response.json(), false);
  }
  const writes = await Promise.all([sample(), sample()].map((body) =>
    fetch(url + "/api/v1/events", {
      method: "POST", headers: { ...headers(write), "content-type": "application/json" },
      body: JSON.stringify(body),
    })));
  assert.deepEqual(writes.map((r) => r.status).sort(), [201, 429]);
  const result = await (await fetch(index, { headers: headers(read) })).json();
  assert.deepEqual(result.incidents, []);
  const { asOf } = result.intake;
  assert.deepEqual(result.intake, {
    state: "full", asOf, remaining: 0,
    daily: { used: 1, limit: 1, resetsAt: (Math.floor(asOf / day) + 1) * day },
    retained: { used: 1, limit: 3 },
  });
});

test("telemetry intake rejects free text, unknown labels, invalid values and oversized spans", (t) => {
  const s = storeFor(t);
  for (const invalid of [
    { headers: { any: "private" } },
    { route: "/checkout?customer=123" },
    { release: "private-label" },
    { kind: { toString: null } },
    { occurredAt: {} },
    { eventId: "secret" },
    { traceId: "0".repeat(32) },
    { status: 200 },
    { durationMs: -1 },
    { spans: [{ stage: "handler", durationMs: 9999, outcome: "ok" }] },
    {
      spans: [...Array(9)].map(() => ({
        stage: "handler",
        outcome: "ok",
        durationMs: 1,
      })),
    },
    {
      spans: [
        { stage: "handler", outcome: "ok", durationMs: 1, body: "private" },
      ],
    },
  ]) {
    assert.throws(() => s.ingest({ ...sample(), ...invalid }), { status: 400 });
  }
  assert.equal(s.overview().incidents.length, 0);
});
test("fixture export limits evidence and removes operator labels and identifiers", (t) => {
  const s = storeFor(t);
  const event = sample();
  let id;
  for (let i = 0; i < 14; i++)
    id = s.ingest({ ...event, eventId: randomUUID() }).incident;
  const detail = s.detail(id);
  assert.equal(detail.events.length, 12);
  const b = makeBundle(detail.events),
    json = JSON.stringify(b);
  for (const field of [
    event.release,
    event.route,
    event.service,
    event.eventId,
    event.traceId,
    id,
    event.occurredAt,
  ])
    assert(!json.includes(field));
  assert.equal(b.events[0].durationMs, 2400);
  assert.equal(b.events[0].spans[0].durationMs, 2350);
  const result = replay(b);
  assert.equal(result.events.length, 12);
  assert.deepEqual(result.observations[0].refs, ["E1"]);
  assert.throws(() => replay({ ...b, command: "irrelevant" }), { status: 400 });
  assert.throws(
    () => replay({ ...b, events: [{ ...b.events[0], ageSeconds: 1 }] }),
    { status: 400 },
  );
});
test("database migration is repeatable and newer schemas are protected", (t) => {
  const path = temporary(t);
  let s = new Store(path, defaults);
  const { incident } = s.ingest(sample());
  s.db.close();
  s = new Store(path, defaults);
  assert.equal(s.detail(incident).events.length, 1);
  s.db.exec("PRAGMA user_version=99");
  s.db.close();
  assert.throws(() => new Store(path, defaults), /newer version/);
});
test("real HTTP SDK, auth scopes, duplicates, media type, input limits and portable export", async (t) => {
  const read = randomBytes(32).toString("hex"),
    write = randomBytes(32).toString("hex");
  assert.throws(() => config({}, false), /distinct/);
  assert.throws(
    () => config({ VIBE_READ_TOKEN: read, VIBE_INGEST_TOKEN: read }, false),
    /distinct/,
  );
  const options = config(
    { VIBE_READ_TOKEN: read, VIBE_INGEST_TOKEN: write, VIBE_DB: temporary(t) },
    false,
  );
  const url = await listen(t, options);
  const event = sample();
  const auth = (key) => ({ Authorization: "Bearer " + key });
  assert.equal((await fetch(url)).status, 401);
  assert.equal((await fetch(url, { headers: auth(write) })).status, 401);
  const responses = await Promise.all(
    Array.from({ length: 5 }, () => send(url, write, event)),
  );
  assert.equal(responses.filter((r) => r.duplicate).length, 4);
  const root = url + "/api/v1/incidents/" + responses[0].incident;
  assert.equal((await fetch(root, { headers: auth(read) })).status, 200);
  assert.equal(
    (await fetch(root + "/bundle", { headers: auth(read) })).status,
    200,
  );
  assert.equal(
    (
      await fetch(url, {
        headers: {
          Authorization:
            "Basic " + Buffer.from("viewer:" + read).toString("base64"),
        },
      })
    ).status,
    200,
  );
  const post = (body, headers) =>
    fetch(url + "/api/v1/events", { method: "POST", body, headers });
  const json = { "Content-Type": "application/json", ...auth(write) };
  assert.equal((await post(JSON.stringify(event), auth(read))).status, 401);
  assert.equal(
    (await post("{}", { ...json, Origin: "http://localhost" })).status,
    403,
  );
  assert.equal((await post("{}", auth(write))).status, 415);
  assert.equal((await post("{", json)).status, 400);
  assert.equal((await post(" ".repeat(8200), json)).status, 413);
  assert.equal(
    (await post(JSON.stringify({ ...event, status: 500 }), json)).status,
    409,
  );
  await assert.rejects(send("http://example.invalid", write, event), /HTTPS/);
});
test("demo is read-only, local-host restricted, seeded and account-free", async (t) => {
  const url = await listen(t, defaults);
  const hostResponse = await new Promise((resolve, reject) => {
    httpGet(url, { headers: { Host: "untrusted.invalid" } }, (res) => {
      res.resume();
      resolve(res.statusCode);
    }).on("error", reject);
  });
  assert.equal(hostResponse, 403);
  const r = await fetch(url);
  assert.match(await r.text(), /Incident workspace/);
  assert.match(
    r.headers.get("content-security-policy"),
    /frame-ancestors 'none'/,
  );
  const index = await fetch(url + "/api/v1/incidents").then((r) => r.json());
  assert.equal(index.demo, true);
  assert.equal("intake" in index, false);
  assert.equal(index.incidents.length, 4);
  assert.equal(
    index.hourly.reduce((a, b) => a + b),
    80,
  );
  assert.equal(
    (await fetch(url + "/api/v1/events", { method: "POST" })).status,
    403,
  );
});

test("upgrade from schema v1 preserves its rows, daily budget and storage ceiling", (t) => {
  const path = temporary(t),
    db = new DatabaseSync(path),
    now = Date.now();
  db.exec(
    readFileSync(
      new URL("../migrations/001-events.sql", import.meta.url),
      "utf8",
    ),
  );
  db.exec("PRAGMA user_version=1");
  const row = normalize(sample(), defaults.catalog, now, 7);
  const digest = hash(JSON.stringify(row));
  db.prepare("INSERT INTO events VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)").run(
    row.id,
    row.incident,
    row.trace,
    row.service,
    row.route,
    row.kind,
    row.release,
    row.method,
    row.status,
    row.duration,
    row.spans,
    row.occurred,
    now,
    digest,
  );
  db.prepare("INSERT INTO intake_budget VALUES (?,1)").run(
    Math.floor(now / day),
  );
  db.close();
  const migrated = new Store(path, { ...defaults, capacity: 1 });
  t.after(() => migrated.db.close());
  assert.equal(
    migrated.db.prepare("PRAGMA user_version").get().user_version,
    migrations.length,
  );
  assert.equal(migrated.detail(row.incident).events.length, 1);
  assert.equal(migrated.overview(undefined, { includeIntake: true }).telemetryReceipts.channels[0].receiptMinute,
    Math.floor(now / 60000) * 60000);
  assert.equal(
    migrated.db.prepare("SELECT used FROM storage_meter").get().used,
    1,
  );
  assert.equal(
    migrated.db.prepare("SELECT used FROM intake_budget").get().used,
    1,
  );
  assert.throws(() => migrated.ingest(sample()), { status: 429 });
});
test("SDK capture drops unstructured request and span attributes", () => {
  const event = sample({
    body: "private-field",
    spans: [
      {
        stage: "handler",
        durationMs: 1,
        outcome: "ok",
        headers: "private-field",
      },
    ],
  });
  assert(!JSON.stringify(event).includes("private-field"));
});
