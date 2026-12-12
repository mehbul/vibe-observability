import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { once } from "node:events";
import test from "node:test";
import { config, makeServer } from "../src/server.js";
import { Store } from "../src/store.js";
import {
  capture,
  captureDeployment,
  captureLog,
  captureSuccess,
  send,
} from "../src/sdk.js";
import { day, replay } from "../src/model.js";
import { investigate } from "../public/investigation.js";

const defaults = config({}, true);
const common = {
  service: "checkout-api",
  release: "v2.9.0",
  route: "/checkout",
  method: "POST",
};
const failure = () =>
  capture({ ...common, kind: "timeout", status: 504, durationMs: 2410 });
const at = (ms) => new Date(ms).toISOString();

test("private SDK and API return the closest bounded comparators with valid citations", async (t) => {
  const read = randomBytes(32).toString("hex");
  const write = randomBytes(32).toString("hex");
  const server = makeServer({ ...defaults, demo: false, read, write });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const base = "http://127.0.0.1:" + server.address().port;
  const req = failure();
  const time = Date.parse(req.occurredAt);
  const log = captureLog({
    ...common,
    traceId: req.traceId,
    stage: "upstream",
    severity: "warn",
    code: "deadline_exceeded",
  });
  const success = captureSuccess({
    ...common,
    status: 200,
    durationMs: 250,
    occurredAt: at(time - 120000),
  });
  const deployment = captureDeployment({
    ...common,
    previousRelease: "v2.8.1",
    occurredAt: at(time - 600000),
  });
  const { incident } = await send(base, write, req);
  for (const signal of [
    log,
    success,
    deployment,
    captureLog({ ...log, traceId: "a".repeat(32) }),
    captureLog({ ...log, occurredAt: at(time - 360000) }),
    captureSuccess({ ...success, method: "GET", occurredAt: at(time - 1000) }),
    captureSuccess({
      ...success,
      release: "v2.8.1",
      occurredAt: at(time - 1000),
    }),
    captureSuccess({ ...success, occurredAt: at(time + 1000) }),
    captureSuccess({ ...success, occurredAt: at(time - 3601000) }),
  ])
    assert.equal((await send(base, write, signal)).duplicate, false);
  assert.equal((await send(base, write, success)).duplicate, true);
  for (const [value, status] of [
    [{ ...success, durationMs: 999 }, 409],
    [{ ...log, message: "private" }, 400],
    [{ ...success, status: 500 }, 400],
  ]) {
    await assert.rejects(
      send(base, write, value),
      new RegExp("HTTP " + status),
    );
  }
  await assert.rejects(send(base, read, success), /HTTP 401/);
  const auth = { headers: { Authorization: "Bearer " + read } };
  const d = await fetch(base + "/api/v1/incidents/" + incident, auth).then(
    (r) => r.json(),
  );
  assert.deepEqual(
    d.context.map((c) => c.ref),
    ["L1", "D1", "S1"],
  );
  assert.equal(d.context[2].duration, 250);
  assert(
    d.observations.some((x) => x.refs.includes("S1") && x.refs.includes("E1")),
  );
  assert(
    d.observations.some((x) => x.refs.includes("D1") && x.refs.includes("E1")),
  );
  assert(
    d.observations.some((x) => x.refs.includes("L1") && x.refs.includes("E1")),
  );
  const sources = new Set([...d.events, ...d.context].map((e) => e.ref));
  assert(
    [...d.observations, ...d.hypotheses].every(
      (x) => x.refs.length && x.refs.every((r) => sources.has(r)),
    ),
  );
  const answer = investigate(
    d.events,
    d.context,
    "How did a successful request compare?",
  );
  assert(answer.observations.some((x) => x.refs.includes("S1")));
  assert.match(
    investigate(d.events, d.context, "Show E99").focus,
    /unavailable/,
  );
  assert.equal(
    investigate(d.events, [...d.context, d.context[0]]).observations.length,
    0,
  );
  assert.equal(
    investigate(d.events, d.context, "x".repeat(241)).observations.length,
    0,
  );
  assert(
    !["checkout-api", "v2.9.0", "/checkout", req.traceId, req.occurredAt].some(
      (v) => JSON.stringify(d.bundle).includes(v),
    ),
  );
  const restored = replay(d.bundle);
  assert.equal(restored.context.find((c) => c.ref === "S1").duration, 250);
  const index = await fetch(base + "/api/v1/incidents", auth).then((r) =>
    r.json(),
  );
  assert.equal(index.incidents[0].count, 1);
});

test("successful requests and context share daily budget and storage expiry", () => {
  let now = Date.parse("2026-09-05T12:00:00Z");
  const s = new Store(":memory:", {
    ...defaults,
    clock: () => now,
    days: 1,
    capacity: 2,
    daily: 2,
  });
  try {
    const req = { ...failure(), occurredAt: at(now - 1000) };
    const success = captureSuccess({
      ...common,
      status: 204,
      durationMs: 60,
      occurredAt: at(now - 2000),
    });
    const { incident } = s.ingest(req);
    s.ingestSignal(success);
    assert.equal(s.detail(incident).context[0].ref, "S1");
    assert.throws(
      () =>
        s.ingestSignal(
          captureSuccess({
            ...common,
            status: 200,
            durationMs: 1,
            occurredAt: at(now),
          }),
        ),
      { status: 429 },
    );
    now += day - 1500;
    assert.equal(s.detail(incident).context.length, 0);
    s.prune();
    assert.equal(s.db.prepare("SELECT used FROM storage_meter").get().used, 1);
    assert.equal(s.db.prepare("SELECT count(*) AS n FROM signals").get().n, 0);
  } finally {
    s.db.close();
  }
});

test("private HTTP compares only bounded same-release samples and withholds insufficient medians", async (t) => {
  const read = randomBytes(32).toString("hex");
  const write = randomBytes(32).toString("hex");
  const now = Date.parse("2026-12-09T12:00:00Z");
  const server = makeServer({
    ...defaults,
    demo: false,
    read,
    write,
    clock: () => now,
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const base = "http://127.0.0.1:" + server.address().port;
  const post = (record) => send(base, write, record);
  const failureAt = (offset, durationMs, extra) => ({
    ...failure(),
    occurredAt: at(now + offset),
    durationMs,
    ...extra,
  });
  const successAt = (offset, durationMs, extra) =>
    captureSuccess({
      ...common,
      occurredAt: at(now + offset),
      durationMs,
      status: 200,
      ...extra,
    });
  const { incident } = await post(failureAt(0, 1000));
  const url = base + "/api/v1/incidents/" + incident;
  const auth = { headers: { Authorization: "Bearer " + read } };
  const detail = () => fetch(url, auth).then((r) => r.json());
  assert.equal((await fetch(url)).status, 401);
  assert.equal((await detail()).comparison.state, "insufficient");
  assert.equal((await detail()).comparison.medianMs, undefined);
  for (let i = 1; i <= 9; i++) {
    await post(failureAt(-i * 1000, 1000 + i * 100));
    await post(successAt(-i * 1000, i * 10));
  }
  for (const record of [
    failureAt(-1, 9999, { release: "v2.8.1" }),
    failureAt(-2, 9999, { kind: "http_error" }),
    failureAt(-3600001, 9999),
    successAt(1, 9999),
    successAt(-3600001, 9999),
    successAt(-1, 9999, { release: "v2.8.1" }),
    successAt(-1, 9999, { method: "GET" }),
    successAt(-1, 9999, { route: "/search" }),
    successAt(-1, 9999, { service: "search-api" }),
  ])
    await post(record);
  const current = await detail();
  const { comparison } = current;
  assert.equal(comparison.state, "compared");
  assert.deepEqual(comparison.scope, { ...common, failureKind: "timeout" });
  assert.deepEqual(comparison.window, { from: now - 3600000, to: now });
  assert.deepEqual(comparison.medianMs, { failed: 1350, healthy: 45 });
  assert.equal(comparison.failed.moreAvailable, true);
  assert.equal(comparison.healthy.moreAvailable, true);
  assert.deepEqual(
    comparison.failed.samples.map((s) => s.ref),
    Array.from({ length: 8 }, (_, i) => "F" + (i + 1)),
  );
  assert.deepEqual(
    comparison.healthy.samples.map((s) => s.ref),
    Array.from({ length: 8 }, (_, i) => "S" + (i + 1)),
  );
  assert.equal(
    current.context.find((s) => s.ref === "S1").duration,
    comparison.healthy.samples[0].duration,
  );
  assert.equal(
    comparison.failed.samples[0].duration,
    current.events[0].duration,
  );
  assert.deepEqual(Object.keys(comparison.healthy.samples[0]), [
    "ref",
    "status",
    "duration",
    "occurred",
  ]);
  assert.deepEqual(
    await fetch(url + "/bundle", auth).then((r) => r.json()),
    current.bundle,
  );
  assert(!JSON.stringify(current.bundle).includes("comparison"));
  assert(!JSON.stringify(current.bundle).includes(at(now - 8000)));
});
