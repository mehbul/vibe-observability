import assert from "node:assert/strict";
import { createServer } from "node:http";
import { once } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { capture, captureDeployment, captureLog, send, sendReleaseTraffic } from "../src/sdk.js";
import { reconcileReleaseTraffic } from "../src/reconcile-release-traffic.js";
import { startFixtureWorkspace } from "./fixture-workspace.js";

const minute = 60_000;
const iso = (t) => new Date(t).toISOString();
const scope = { service: "checkout-api", route: "/checkout", method: "POST" };
const older = "v2.8.1";
const newer = "v2.9.0";

async function listen(handler, servers) {
  const server = createServer(handler).listen(0, "127.0.0.1");
  servers.push(server);
  await once(server, "listening");
  return "http://127.0.0.1:" + server.address().port;
}

// The gateway is the only counting boundary. The transport and responses are
// real; the short exercise explicitly maps each burst to a fictional minute.
async function measure(activation, mode) {
  const servers = [];
  try {
    let remaining, next, observations, onlyFirst;
    const roster = ["replica-a", "replica-b"];
    const replicas = await Promise.all([0, 1].map((i) => listen((_, res) => {
      res.writeHead(remaining[i]-- > 0 ? 503 : 200);
      res.end();
    }, servers)));
    const edge = await listen(async (req, res) => {
      if (req.method !== scope.method || req.url !== scope.route) {
        res.writeHead(404).end();
        return;
      }
      const index = onlyFirst ? 0 : next++ % replicas.length;
      const counted = observations[index];
      let status;
      try {
        const response = await fetch(replicas[index] + scope.route, {
          method: scope.method, signal: AbortSignal.timeout(2000), redirect: "error",
        });
        status = response.status;
        await response.text();
      } catch {
        status = 502;
      }
      res.on("finish", () => {
        counted.totalRequests++;
        if (status >= 500 && status < 600) counted.serverErrors++;
      });
      res.writeHead(status).end();
    }, servers);
    const retained = [];
    for (let i = -5; i < 5; ++i) {
      const control = i === 2 ? mode : "complete";
      onlyFirst = control === "gap";
      const count = onlyFirst ? 50 : ["missing", "zero"].includes(control) ? 0 : 100;
      next = 0;
      remaining = i < 0 ? [1, 2] : [10, 10];
      const target = { ...scope, release: i < 0 ? older : newer, minuteStart: iso(activation + i * minute) };
      observations = roster.map(replica => ({
        ...target, replica, coverage: "complete", totalRequests: 0, serverErrors: 0,
      }));
      for (let j = 0; j < count; j += 10)
        await Promise.all(Array.from({ length: 10 }, async () => {
          const res = await fetch(edge + scope.route, {
            method: scope.method, signal: AbortSignal.timeout(4000), redirect: "error",
          });
          assert.ok(res.status === 200 || res.status === 503);
          await res.text();
        }));
      const reports = control === "missing" ? [] : onlyFirst ? observations.slice(0, 1) : observations;
      const result = reconcileReleaseTraffic({ version: 1, target, replicas: roster, reports });
      assert.equal(result.state, { complete: "complete", gap: "partial", missing: "missing", zero: "measured_zero" }[control]);
      if (result.bucket) {
        assert.equal(result.bucket.totalRequests, count);
        retained.push(Object.freeze(result.bucket));
      }
    }
    return retained;
  } finally {
    await Promise.all(servers.map(server => new Promise(done => server.close(done))));
  }
}

export async function verifyReleaseRate({ url, read, write }, { mode = "complete" } = {}) {
  assert.ok(["complete", "gap", "missing", "zero"].includes(mode));
  const incomplete = mode === "gap" || mode === "missing";
  const endpoint = new URL(url);
  assert.equal(endpoint.protocol, "http:");
  assert.equal(endpoint.hostname, "127.0.0.1", "Use a disposable loopback workspace.");
  const activation = Math.floor(Date.now() / minute) * minute - 8 * minute;
  const buckets = await measure(activation, mode);
  await send(url, write, captureDeployment({
    service: scope.service, release: newer, previousRelease: older, occurredAt: iso(activation),
  }));
  const event = {
    ...capture({ ...scope, kind: "capacity", release: newer, status: 503, durationMs: 25 }),
    occurredAt: iso(activation + 4 * minute),
  };
  const { incident } = await send(url, write, event);
  for (const item of buckets)
    assert.equal((await sendReleaseTraffic(url, write, item)).duplicate, false);
  for (const item of buckets)
    assert.equal((await sendReleaseTraffic(url, write, item)).duplicate, true);
  // One deployment + one sampled failure + ten fresh minutes still leave
  // headroom for a real log with the test's 13-row daily budget.
  assert.equal((await send(url, write, captureLog({
    service: scope.service, release: newer, traceId: event.traceId, stage: "upstream",
    severity: "warn", code: "retry_scheduled", occurredAt: event.occurredAt,
  }))).duplicate, false);
  const response = await fetch(new URL("./api/v1/incidents/" + incident, endpoint), {
    headers: { authorization: "Bearer " + read }, redirect: "error",
    signal: AbortSignal.timeout(5000),
  });
  assert.equal(response.status, 200);
  const detail = await response.json();
  assert.ok(detail.context.some(row => row.type === "log"));
  const { before, after, state } = detail.releaseTraffic;
  assert.deepEqual([before.requests, before.serverErrors, before.errorRate], [500, 15, 0.03]);
  assert.deepEqual([after.requests, after.serverErrors, after.errorRate],
    incomplete ? [null, null, null] : mode === "zero" ? [400, 80, 0.20] : [500, 100, 0.20]);
  assert.equal(state, incomplete ? "insufficient" : "compared");
  assert.equal(after.partialMinutes, Number(mode === "gap"));
  assert.equal(after.missingMinutes, Number(mode === "missing"));
  return { state, before, after, trafficRows: buckets.length, retryRows: 0 };
}

async function main() {
  assert.ok(process.argv.length === 2 ||
    (process.argv.length === 3 && ["--gap", "--missing", "--zero"].includes(process.argv[2])),
  "Use --gap, --missing, --zero, or no arguments.");
  const dir = await mkdtemp(join(tmpdir(), "vibe-release-rate-"));
  try {
    const workspace = await startFixtureWorkspace(join(dir, "events.sqlite"), { daily: 13 });
    try {
      console.log(JSON.stringify(await verifyReleaseRate(workspace, {
        mode: process.argv[2]?.slice(2) ?? "complete",
      }), null, 2));
    } finally {
      await workspace.close();
    }
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url))
  await main();
