import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { Store } from "../src/store.js";
import { pinEvidence } from "../src/evidence-pin.js";
import catalog from "../fixtures/catalog.json" with { type: "json" };

const at = Date.now() - 90_000;
const base = { service: "checkout-api", route: "/checkout", method: "POST" };
const previous = "v2.8.1", current = "v2.9.0";
const iso = (offset) => new Date(at + offset).toISOString();

test("release baseline is matched, bounded, deploy-anchored and pinned", (t) => {
  const store = new Store(":memory:", { catalog, clock: () => at + 90000, days: 7, daily: 1000, capacity: 5000 });
  t.after(() => store.db.close());
  const sign = (row) => store.ingestSignal({ eventId: randomUUID(), ...row });
  const mark = (offset, release = current, previousRelease = previous, extra = {}) =>
    sign({ type: "deployment", service: base.service, release, previousRelease, occurredAt: iso(offset), ...extra });
  const success = (offset, release, durationMs, extra = {}) =>
    sign({ ...base, type: "success", release, durationMs, status: 200, occurredAt: iso(offset), ...extra });
  mark(0);
  const { incident } = store.ingest({
    ...base, eventId: randomUUID(), traceId: "a".repeat(32), occurredAt: iso(30_000),
    release: current, kind: "timeout", status: 504, durationMs: 510, spans: [],
  });
  const detail = () => store.detail(incident);
  assert.equal(detail().releaseBaseline.state, "insufficient");
  for (const [i, ms] of [100, 120, 140].entries()) success(-1000 * (i + 1), previous, ms);
  for (const [i, ms] of [200, 250, 300].entries()) success(1000 * (i + 1), current, ms);
  for (const [offset, release, extra] of [
    [0, current, {}],
    [-2000, current, {}],
    [2000, previous, {}],
    [31_000, current, {}],
    [-31_000, previous, {}],
    [2000, current, { method: "GET" }],
    [2000, current, { route: "/search" }],
    [2000, current, { service: "search-api" }],
  ]) success(offset, release, 9, extra);
  const first = detail();
  assert.equal(first.releaseBaseline.state, "compared");
  assert.deepEqual(first.releaseBaseline.medianMs, { before: 120, after: 250 });
  assert.deepEqual(first.releaseBaseline.window, { from: at - 30_000, deployment: at, to: at + 30_000 });
  assert.equal(first.releaseBaseline.before.samples.length, 3);
  assert.equal(first.releaseBaseline.after.samples.length, 3);
  assert.equal(first.releaseBaseline.ref, "D1");
  for (let i = 0; i < 9; i++) success(-200 - i, previous, 110);
  const next = detail();
  assert.equal(next.releaseBaseline.before.samples.length, 8);
  assert.equal(next.releaseBaseline.before.capped, true);
  assert.equal(next.releaseBaseline.before.samples[0].ref, "B1");
  assert(!JSON.stringify(next.releaseBaseline).includes("sampleId"));
  assert.notEqual(pinEvidence(next, "reader"), pinEvidence(first, "reader"));
  mark(0, "v2.8.0", previous, { service: "search-api" });
  assert.equal(detail().releaseBaseline.state, "compared");
  mark(-20_000, previous, "v2.8.0");
  assert.deepEqual(detail().releaseBaseline, { state: "unavailable", ref: "D1" });
  mark(20_000, "v2.8.0", current);
  assert.equal(detail().releaseBaseline, undefined);
});

test("equally timed activations or a comparison that crosses retention are not interpreted", (t) => {
  let clock = at + 90_000;
  const store = new Store(":memory:", { catalog, clock: () => clock, days: 1 });
  t.after(() => store.db.close());
  const marker = (last, next) => store.ingestSignal({
    eventId: randomUUID(), type: "deployment", service: base.service,
    release: next, previousRelease: last, occurredAt: iso(0),
  });
  marker(previous, current);
  const { incident } = store.ingest({
    ...base, eventId: randomUUID(), traceId: "b".repeat(32), occurredAt: iso(30_000),
    release: current, kind: "timeout", status: 504, durationMs: 510, spans: [],
  });
  assert.equal(store.detail(incident).releaseBaseline.state, "insufficient");
  clock = at + 86_400_000 - 20_000;
  assert.deepEqual(store.detail(incident).releaseBaseline, { state: "unavailable", ref: "D1" });
  clock = at + 90_000;
  marker("v2.8.0", current);
  assert.deepEqual(store.detail(incident).releaseBaseline, { state: "unavailable", ref: "D1" });
});
