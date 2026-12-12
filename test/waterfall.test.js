import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { startFixtureWorkspace } from "../scripts/fixture-workspace.js";
import { distributedTrace } from "../fixtures/distributed-trace.js";
import { buildWaterfall } from "../src/waterfall.js";
import { Store } from "../src/store.js";
import { otlpPlan } from "../src/otel.js";

test("localhost: real parent IDs across services, logs, retries and no raw identifiers", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "vibe-waterfall-"));
  const app = await startFixtureWorkspace(join(dir, "db.sqlite"));
  t.after(async () => {
    await app.close();
    rmSync(dir, { recursive: true, force: true });
  });
  const post = async (name, x) =>
    (
      await fetch(app.url + "/v1/" + name, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: "Bearer " + app.write,
        },
        body: JSON.stringify(x),
      })
    ).json();
  const read = async (path) =>
    (
      await fetch(app.url + "/api/v1/incidents" + path, {
        headers: { Authorization: "Bearer " + app.read },
      })
    ).json();
  const data = distributedTrace(Date.now() - 2000);
  const [front, remote] = data.traces.resourceSpans;
  const [root, call] = front.scopeSpans[0].spans;
  call.name = "do-not-collect-this-name";
  const logs = data.logs.resourceLogs[0].scopeLogs[0].logRecords;
  logs[0].body = { stringValue: "do-not-collect-this-body" };
  // Same trace but no span and an incorrect service: never guess a match.
  const unlinked = structuredClone(logs[0]);
  delete unlinked.spanId;
  logs.push(unlinked);
  const impostor = structuredClone(data.logs.resourceLogs[0]);
  impostor.resource = front.resource;
  impostor.scopeLogs[0].logRecords = [structuredClone(logs[0])];
  data.logs.resourceLogs.push(impostor);
  assert.deepEqual(await post("logs", data.logs), {});
  // The remote child and logs arrive before the parent.
  for (const group of [remote, front, front])
    assert.deepEqual(await post("traces", { resourceSpans: [group] }), {});
  const changed = structuredClone(front);
  changed.scopeSpans[0].spans = [{ ...call, parentSpanId: "e".repeat(16) }];
  assert.equal(
    (await post("traces", { resourceSpans: [changed] })).partialSuccess
      .rejectedSpans,
    "1",
  );
  const { incidents } = await read("");
  assert.equal(incidents.length, 1);
  const detail = await read("/" + incidents[0].id);
  const w = detail.waterfall;
  assert.deepEqual(
    w.spans.map((s) => [
      s.ref,
      s.parent,
      s.role,
      s.service,
      s.offsetUs,
      s.durationUs,
    ]),
    [
      ["W1", null, "server", "checkout-api", 0, 2400000],
      ["W2", "W1", "client", "checkout-api", 600000, 1600000],
      ["W3", "W2", "server", "order-sync", 700000, 1400000],
    ],
  );
  assert.equal(w.totalUs, 2400000);
  assert.equal(w.logs.length, 3);
  assert.deepEqual(w.logs.map((l) => l.span).filter(Boolean), ["W3"]);
  assert(!JSON.stringify(w).includes(root.traceId));
  for (const secret of [root.spanId, call.spanId, "do-not-collect"])
    assert(!JSON.stringify(w).includes(secret));
  const extra = structuredClone(logs[0]);
  extra.timeUnixNano = String(BigInt(extra.timeUnixNano) + 1000000n);
  assert.deepEqual(
    await post("logs", {
      resourceLogs: [
        { ...data.logs.resourceLogs[0], scopeLogs: [{ logRecords: [extra] }] },
      ],
    }),
    {},
  );
  const stale = await fetch(app.url + "/api/v1/incidents/" + incidents[0].id, {
    headers: {
      Authorization: "Bearer " + app.read,
      "Vibe-Evidence-Version": detail.evidenceVersion,
    },
  });
  assert.equal(stale.status, 409);
  const bundle = await read("/" + incidents[0].id + "/bundle");
  assert(!JSON.stringify(bundle).includes("waterfall"));
  assert(!JSON.stringify(bundle).includes("order-sync"));
});

test("partial traces: missing, duplicate, cyclic and clipped parents are not inferred", () => {
  const span = (id, key, parent, start = 0) => ({
    id,
    span: key,
    parent,
    start,
    end: start + 1,
    service: "a",
    release: "v",
    role: "client",
  });
  const rows = [
    span("a", "a", "b"),
    span("b", "b", "a"),
    span("c", "c", "absent"),
    span("d", "d", null),
    span("e", "d", null),
    span("f", "f", "d"),
    span("g", "g", "a"),
  ];
  const w = buildWaterfall([], [], rows, []);
  const relations = w.spans.map((s) => s.relation).sort();
  assert.deepEqual(relations, [
    "ambiguous",
    "cycle",
    "cycle",
    "not_received",
    "observed",
    "root",
    "root",
  ]);
  const many = Array.from({ length: 50 }, (_, i) =>
    span(String(i), String(i), i ? String(i - 1) : null, i),
  );
  const clipped = buildWaterfall(
    [],
    [],
    many,
    Array.from({ length: 25 }, () => ({
      span: "0",
      service: "a",
      release: "v",
    })),
  );
  assert.equal(clipped.spans.length, 48);
  assert(clipped.spansCapped);
  assert(clipped.logsCapped);
  assert.equal(clipped.logs.length, 24);
  assert(clipped.spans.every((s) => !s.parent));
  assert(clipped.logs.every((l) => !l.span));
});

test("timing-only spans share quota, deduplicate, validate parent and expire", () => {
  let now = Date.now();
  const catalog = JSON.parse(
    readFileSync(new URL("../fixtures/catalog.json", import.meta.url)),
  );
  const db = new Store(":memory:", {
    catalog,
    days: 1,
    daily: 1,
    capacity: 1,
    clock: () => now,
  });
  try {
    const group = distributedTrace(now).traces.resourceSpans[0];
    const c = group.scopeSpans[0].spans[1];
    group.scopeSpans[0].spans = [c];
    const post = () =>
      db.execute(
        otlpPlan("/v1/traces", { resourceSpans: [group] }, db, now),
        true,
      );
    assert.deepEqual(post(), {});
    assert.deepEqual(post(), {});
    c.parentSpanId = "invalid";
    assert.equal(post().partialSuccess.rejectedSpans, "1");
    c.parentSpanId = "";
    c.spanId = "f".repeat(16);
    assert.throws(post, { status: 429 });
    assert.equal(db.db.prepare("SELECT used FROM storage_meter").get().used, 1);
    now += 86400001;
    db.prune();
    assert.equal(db.db.prepare("SELECT used FROM storage_meter").get().used, 0);
    assert.equal(
      db.db.prepare("SELECT count(*) AS n FROM trace_segments").get().n,
      0,
    );
  } finally {
    db.db.close();
  }
});
