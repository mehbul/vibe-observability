import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startFixtureWorkspace } from "./fixture-workspace.js";
import { capture, captureSuccess, send } from "../src/sdk.js";

const cases = [
  ["checkout-api", "/checkout", "POST", "timeout", "upstream", 504],
  ["search-api", "/search", "GET", "capacity", "database", 503],
  ["media-worker", "/thumbnail", "POST", "missing_resource", "handler", 404],
  ["order-sync", "/orders/:id", "PATCH", "invalid_response", "queue", 502],
];
function sample(n) {
  const [service, route, method, kind, stage, status] = cases[n % cases.length];
  const durationMs = 150 + ((n * 37) % 3000);
  return capture({
    service,
    route,
    method,
    kind,
    status,
    durationMs,
    release: n % 3 === 0 ? "v2.8.1" : "v2.9.0",
    spans: [
      { stage: "handler", durationMs: 10, outcome: "ok" },
      { stage, durationMs: durationMs - 10, outcome: "error" },
    ],
  });
}
function summary(values) {
  if (!values.length) return { requests: 0 };
  const sorted = values.sort((a, b) => a - b);
  const percentile = (p) =>
    +sorted[Math.ceil(p * sorted.length) - 1].toFixed(2);
  return {
    requests: sorted.length,
    p50Ms: percentile(0.5),
    p95Ms: percentile(0.95),
    p99Ms: percentile(0.99),
  };
}
async function timed(metrics, call) {
  const start = performance.now();
  const value = await call();
  metrics.push(performance.now() - start);
  return value;
}
function integer(raw, fallback, max) {
  const n = raw === undefined ? fallback : Number(raw);
  if (!Number.isInteger(n) || n < 1 || n > max)
    throw new Error("Invalid workload size or concurrency.");
  return n;
}
async function main() {
  const external = process.env.VIBE_FIXTURE_ORIGIN;
  if (external && !/^http:\/\/127\.0\.0\.1:[1-9][0-9]{0,4}$/.test(external))
    throw new Error("Fixture origin must be a local test instance.");

  if (process.argv.length > 4)
    throw new Error(
      "Usage: node scripts/load-workspace.js [events=1000] [concurrency=8]",
    );
  const events = integer(process.argv[2], 1000, 5000);
  const concurrency = integer(process.argv[3], 8, 16);
  const folder = mkdtempSync(join(tmpdir(), "vibe-load-"));
  let app;
  try {
    app = external
      ? {
          url: external,
          read: process.env.VIBE_READ_TOKEN,
          write: process.env.VIBE_INGEST_TOKEN,
          close: async () => {},
        }
      : await startFixtureWorkspace(join(folder, "load.sqlite"), {
          daily: events,
          capacity: events,
        });
    const posts = [],
      reads = [];
    const headers = { Authorization: "Bearer " + app.read };
    async function read(path) {
      const res = await fetch(app.url + path, {
        headers,
        redirect: "error",
        signal: AbortSignal.timeout(5000),
      });
      assert.equal(res.status, 200);
      return res.json();
    }
    const before = await read("/api/v1/incidents");
    assert.equal(before.incidents.length, 0, "Use an empty fixture workspace.");
    let next = 0,
      duplicates = 0,
      contexts = 0;
    async function lane() {
      while (next < events) {
        const i = next++;
        const failure = sample(i);
        const event =
          i % 5 === 4
            ? captureSuccess({ ...failure, status: 200, durationMs: 80 })
            : failure;
        if (event.type === "success") contexts++;
        const accepted = await timed(posts, () =>
          send(app.url, app.write, event),
        );
        assert.equal(accepted.duplicate, false);
        if (i % 10 === 0) {
          const retry = await timed(posts, () =>
            send(app.url, app.write, event),
          );
          assert.equal(retry.duplicate, true);
          duplicates++;
        }
        if (i % 10 === 0) {
          await timed(reads, () => read("/api/v1/incidents"));
          const detail = await timed(reads, () =>
            read("/api/v1/incidents/" + accepted.incident),
          );
          assert(detail.events.length > 0 && detail.events.length <= 12);
        }
      }
    }
    const start = performance.now();
    const lanes = await Promise.allSettled(
      Array.from({ length: concurrency }, lane),
    );
    const elapsed = performance.now() - start;
    for (const result of lanes)
      if (result.status === "rejected") throw result.reason;
    const index = await read("/api/v1/incidents");
    assert.equal(
      index.incidents.reduce((sum, r) => sum + r.count, 0),
      events - contexts,
    );
    assert.equal(duplicates, Math.ceil(events / 10));
    await assert.rejects(send(app.url, app.write, sample(events)), /HTTP 429/);
    assert(elapsed < 60000, "Synthetic workload exceeded one minute.");
    console.log(
      JSON.stringify(
        {
          target: external ? "local D1 emulator" : "local SQLite",
          events,
          failureEvents: events - contexts,
          successfulSamples: contexts,
          concurrency,
          unexpectedFailures: 0,
          duplicateRetries: duplicates,
          groups: index.incidents.length,
          elapsedMs: +elapsed.toFixed(1),
          httpRequestsPerSecond: +(
            ((posts.length + reads.length) * 1000) /
            elapsed
          ).toFixed(1),
          intake: summary(posts),
          queries: summary(reads),
          quotaStatus: 429,
        },
        null,
        2,
      ),
    );
  } finally {
    if (app) await app.close();
    rmSync(folder, { recursive: true, force: true });
  }
}
main().catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
});
