import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import test from "node:test";
import { reconcileReleaseTraffic } from "../src/reconcile-release-traffic.js";

const target = { service: "checkout-api", route: "/checkout", method: "POST", release: "v2.9.0",
  minuteStart: "2026-01-01T00:00:00.000Z" };
const now = Date.parse(target.minuteStart) + 60_000;
const row = (replica, totalRequests, serverErrors, coverage = "complete") =>
  ({ ...target, replica, totalRequests, serverErrors, coverage });
const input = (...reports) => ({ version: 1, target, replicas: ["edge-a", "edge-b"], reports });

test("replica reconciliation distinguishes complete, measured zero, partial and missing", () => {
  const reconcile = (...reports) => reconcileReleaseTraffic(input(...reports), now);
  assert.deepEqual(reconcile(row("edge-b", 20, 1), row("edge-a", 40, 6)), {
    state: "complete", replicas: { expected: 2, reported: 2, missing: 0, partial: 0 },
    bucket: { ...target, coverage: "complete", totalRequests: 60, serverErrors: 7 },
  });
  const zero = reconcile(row("edge-a", 0, 0), row("edge-b", 0, 0));
  assert.equal(zero.state, "measured_zero");
  assert.equal(zero.bucket.coverage, "complete");
  const gap = reconcile(row("edge-a", 0, 0));
  assert.equal(gap.state, "partial");
  assert.equal(gap.replicas.missing, 1);
  const partial = reconcile(row("edge-a", 0, 0, "partial"), row("edge-b", 0, 0));
  assert.equal(partial.state, "partial");
  assert.equal(partial.replicas.partial, 1);
  assert.deepEqual(reconcile(), {
    state: "missing", replicas: { expected: 2, reported: 0, missing: 2, partial: 0 }, bucket: null,
  });
});

test("ambiguous, cross-scope, non-final and over-limit reports fail closed", () => {
  const a = row("edge-a", 10, 0), b = row("edge-b", 10, 2);
  for (const mismatch of [{ service: "other" }, { route: "/" }, { method: "GET" }, { release: "other" },
    { minuteStart: "2026-01-01T00:01:00.000Z" }, { replica: "unknown" }, { replica: "edge-a" },
    { coverage: "pending" }, { totalRequests: -1 }, { serverErrors: 11 }, { headers: {} }]) {
    assert.throws(() => reconcileReleaseTraffic(input(a, { ...b, ...mismatch }), now));
  }
  assert.throws(() => reconcileReleaseTraffic(input(a, a), now), /duplicate/);
  assert.throws(() => reconcileReleaseTraffic({ ...input(a), replicas: ["edge-a", "edge-a"] }, now));
  assert.throws(() => reconcileReleaseTraffic(input(a), now - 1), /closed UTC minute/);
  assert.throws(() => reconcileReleaseTraffic(input(a, row("edge-b", 1e9, 0)), now), /Combined count/);
});

test("offline CLI emits an admissible payload and rejects oversized or malformed input", () => {
  const run = input => spawnSync(process.execPath, ["scripts/reconcile-release-traffic.js"], { input, encoding: "utf8" });
  const result = run(JSON.stringify(input(row("edge-a", 0, 0), row("edge-b", 0, 0))));
  assert.equal(result.status, 0, result.stderr);
  assert.equal(JSON.parse(result.stdout).state, "measured_zero");
  for (const result of [run(" ".repeat(32769)), run(Buffer.from([255])), run("null")]) {
    assert.equal(result.status, 1);
    assert.equal(result.stdout, "");
  }
});
