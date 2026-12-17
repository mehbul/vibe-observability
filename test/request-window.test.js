import assert from "node:assert/strict";
import test from "node:test";
import catalog from "../fixtures/catalog.json" with { type: "json" };
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Store } from "../src/store.js";
import { startFixtureWorkspace } from "../scripts/fixture-workspace.js";
import { requestWindowPath, requestWindowPlan } from "../src/request-window.js";
import { sendReleaseTraffic } from "../src/sdk.js";
import { trafficPlan } from "../src/release-traffic.js";

const minute = 60_000;
const clock = Date.parse("2026-12-16T17:24:28.000Z");
const end = Math.floor(clock / minute) * minute;
const iso = value => new Date(value).toISOString();
const scope = { service: "checkout-api", route: "/checkout", method: "POST", release: "v2.9.0" };
const params = (overrides = {}) => new URLSearchParams({ ...scope, minutes: "5", ...overrides });
const bucket = (i, r = 0, e = 0, coverage = "complete", override = {}) => ({
  ...scope, minuteStart: iso(end + i * minute), coverage, totalRequests: r, serverErrors: e, ...override,
});

test("request window uses one bounded indexed read and never substitutes zero for missing or partial data", () => {
  const store = new Store(":memory:", { catalog, clock: () => clock });
  const add = (...args) => store.execute(trafficPlan(bucket(...args), store, clock), true);
  const plan = p => requestWindowPlan(p ?? params(), store, clock);
  const read = p => store.execute(plan(p));
  try {
    assert.equal(read().state, "missing");
    for (let i = -5; i < 0; i++) add(i, 20, 10, "complete", { release: "v2.8.1" });
    add(-6, 90, 80);
    assert.deepEqual(read().coverage, { complete: 0, partial: 0, missing: 5 });
    add(-5, 0, 0, "partial");
    add(-4);
    assert.deepEqual(read().coverage, { complete: 1, partial: 1, missing: 3 });
    assert.equal(read().availability, null);
    assert.equal(read().totals, null);
    for (let i = -5; i < 0; i++) {
      add(i, 0, 0, "complete", { method: "GET" });
      add(i, 20, i === -2 ? 5 : 0, "complete", { method: "PUT" });
    }
    const idle = read(params({ method: "GET" }));
    assert.equal(idle.state, "measured_zero");
    assert.equal(idle.availability, null);
    assert.deepEqual(idle.totals, { requests: 0, serverErrors: 0, non5xx: 0 });
    const changes = () => store.db.prepare("SELECT total_changes() AS n").get().n;
    const before = changes();
    const measured = read(params({ method: "PUT" }));
    assert.equal(changes(), before);
    assert.equal(measured.state, "measured");
    assert.equal(measured.availability, 0.95);
    assert.equal(measured.window.to, iso(end));

    const [sql, args] = plan(params({ minutes: 60 })).statements[0];
    const explanation = store.db.prepare("EXPLAIN QUERY PLAN " + sql).all(...args).map(row => row.detail).join(" ");
    assert.match(explanation, /SEARCH release_traffic USING INDEX .*service=.*route=.*method=.*release=/);
    assert.doesNotMatch(explanation, /TEMP B-TREE/);
    assert.equal(args.at(-1), 60);
    for (const invalid of [params({ minutes: "61" }), params({ service: "unregistered" }),
      params({ end: iso(end + minute) }), params({ end: iso(end - 1) }),
      new URLSearchParams(params().toString() + "&release=v2.8.1"), params({ other: "1" })])
      assert.throws(() => plan(invalid), { status: 400 });
    const expired = requestWindowPlan(params({ end: iso(end - 8 * 86400000) }), store, clock);
    assert.deepEqual(expired.statements, []);
    assert.equal(expired.result().reason, "retention");
  } finally { store.db.close(); }
});

test("real localhost HTTP reads availability with a reader only and uses an explicit closed anchor", async () => {
  const dir = await mkdtemp(join(tmpdir(), "vibe-request-window-"));
  let ws;
  try {
    ws = await startFixtureWorkspace(join(dir, "window.sqlite"));
    const anchor = Math.floor(Date.now() / minute) * minute - minute;
    const path = ws.url + requestWindowPath + "?" + params({ end: iso(anchor) });
    const fetchAs = (token, method = "GET") => fetch(path, { method, headers: token ? { Authorization: "Bearer " + token } : {} });
    assert.equal((await fetchAs()).status, 401);
    assert.equal((await fetchAs(ws.write)).status, 401);
    assert.equal((await fetchAs(ws.read, "POST")).status, 405);
    for (let i = 1; i <= 5; i++)
      await sendReleaseTraffic(ws.url, ws.write, bucket(-i, 20, i, "complete", { minuteStart: iso(anchor - i * minute) }));
    const result = await fetchAs(ws.read);
    assert.equal(result.status, 200);
    const body = await result.json();
    assert.equal(body.availability, 0.85);
    assert.deepEqual(body.totals, { requests: 100, serverErrors: 15, non5xx: 85 });
    const evaluated = await fetch(path + "&targetBps=9990", { headers: { Authorization: "Bearer " + ws.read } });
    assert.equal(evaluated.status, 200);
    assert.deepEqual((await evaluated.json()).objective, {
      targetBps: 9990, status: "missed", budget: { allowed: 0, used: 15, remaining: 0, exceededBy: 15 },
    });
  } finally {
    await ws?.close();
    await rm(dir, { recursive: true, force: true });
  }
});

test("optional objective uses whole errors and never evaluates missing, idle or invalid data", () => {
  const store = new Store(":memory:", { catalog, clock: () => clock });
  const add = (...args) => store.execute(trafficPlan(bucket(...args), store, clock), true);
  const plan = options => requestWindowPlan(params(options), store, clock);
  const evaluate = options => store.execute(plan({ targetBps: "9990", ...options })).objective;
  const unknown = reason => ({ targetBps: 9990, status: "unknown", reason, budget: null });
  const objective = (status, allowed, used, remaining, exceededBy) =>
    ({ targetBps: 9990, status, budget: { allowed, used, remaining, exceededBy } });
  try {
    assert.equal("objective" in store.execute(plan()), false);
    assert.deepEqual(evaluate(), unknown("missing"));
    add(-5, 500, 100, "partial");
    assert.deepEqual(evaluate(), unknown("incomplete"));
    for (let i = -5; i < 0; i++) {
      add(i, 0, 0, "complete", { method: "GET" });
      add(i, 200, i === -1 ? 1 : 0, "complete", { method: "PUT" });
      add(i, i === -1 ? 199 : 200, i === -1 ? 1 : 0, "complete", { method: "DELETE" });
      add(i, 1_000_000_000, 0, "complete", { method: "PATCH" });
    }
    assert.deepEqual(evaluate({ method: "GET" }), unknown("measured_zero"));
    assert.deepEqual(evaluate({ method: "PUT" }), objective("met", 1, 1, 0, 0));
    assert.deepEqual(evaluate({ method: "DELETE" }), objective("missed", 0, 1, 0, 1));
    assert.deepEqual(evaluate({ method: "PATCH" }), objective("met", 5_000_000, 0, 5_000_000, 0));
    assert.deepEqual(evaluate({ method: "PATCH", targetBps: "10000" }).budget,
      { allowed: 0, used: 0, remaining: 0, exceededBy: 0 });
    assert.deepEqual(evaluate({ end: iso(end - 8 * 86400000) }), unknown("retention"));
    assert.deepEqual(plan({ targetBps: "9990" }).result([[{ minute: end - minute, coverage: "complete", requests: 1, errors: 2 }]]).objective,
      unknown("invalid_bucket"));
    for (const targetBps of ["", "8999", "10001", "09990", "99.9", "9e3", "9990\n", " 9990"])
      assert.throws(() => plan({ targetBps }), { status: 400 });
    const repeated = params({ targetBps: "9990" });
    repeated.append("targetBps", "9990");
    assert.throws(() => requestWindowPlan(repeated, store, clock), { status: 400 });
  } finally { store.db.close(); }
});
