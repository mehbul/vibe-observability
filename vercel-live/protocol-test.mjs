import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, rmSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as pause } from "node:timers/promises";
import { createServer } from "node:net";
import { createClient } from "@libsql/client/http";
import { randomUUID } from "node:crypto";
import { executePlan, limits, migrate, migrations, prune } from "./store.mjs";
import { ingestPlan, overviewPlan } from "../src/queries.js";
const bin = process.env.VIBE_TEST_SQLD;
if (!bin)
  throw new Error("Provide a checksum-verified local sqld via VIBE_TEST_SQLD.");
const folder = mkdtempSync(join(tmpdir(), "vibe-local-sqld-")),
  dbPath = join(folder, "state");
const probe = createServer();
probe.listen(0, "127.0.0.1");
await once(probe, "listening");
const port = probe.address().port;
await new Promise((r) => probe.close(r));
const endpoint = "http://127.0.0.1:" + port;
let proc, closed;
const clients = [];
function connection() {
  const c = createClient({ url: endpoint });
  clients.push(c);
  return c;
}
async function start() {
  proc = spawn(
    bin,
    ["--db-path", dbPath, "--http-listen-addr", "127.0.0.1:" + port],
    { env: { PATH: process.env.PATH, HOME: folder }, stdio: "ignore" },
  );
  closed = once(proc, "exit");
  for (let i = 0; i < 80; i++) {
    if (proc.exitCode !== null) throw new Error("sqld startup failed");
    try {
      if ((await fetch(endpoint + "/health")).ok) return;
    } catch {}
    await pause(100);
  }
  throw new Error("Local sqld did not become ready");
}
async function stop() {
  while (clients.length) clients.pop().close();
  if (proc && proc.exitCode === null && !proc.signalCode) proc.kill("SIGTERM");
  if (closed) await closed;
}
try {
  await start();
  const first = connection(),
    second = connection(),
    opts = {
      ...limits,
      capacity: 3,
      daily: 3,
      catalog: JSON.parse(
        readFileSync(new URL("../fixtures/catalog.json", import.meta.url)),
      ),
    },
    now = Date.now();
  assert.equal(await migrate(first), migrations().length);
  assert.equal(await migrate(second), migrations().length);
  const record = {
    eventId: randomUUID(),
    traceId: "12".repeat(16),
    service: "checkout-api",
    route: "/checkout",
    kind: "timeout",
    method: "POST",
    release: "v2.9.0",
    status: 504,
    durationMs: 80,
    spans: [],
    occurredAt: new Date(now).toISOString(),
  };
  const put = (db, data) =>
    executePlan(db, ingestPlan(data, opts, now), "write");
  const id = (await put(first, record)).incident;
  assert.equal((await put(second, record)).duplicate, true);
  assert.equal(
    (
      await executePlan(
        second,
        overviewPlan(opts, now, new URLSearchParams()),
        "read",
      )
    ).incidents[0].id,
    id,
  );
  const results = await Promise.allSettled([
    put(first, { ...record, eventId: randomUUID() }),
    put(second, { ...record, eventId: randomUUID() }),
  ]);
  assert.ok(results.every((r) => r.status === "fulfilled"));
  await assert.rejects(
    put(second, { ...record, eventId: randomUUID() }),
    (e) => e.status === 429,
  );
  await stop();
  await start();
  const reopened = connection();
  assert.equal((await put(reopened, record)).duplicate, true);
  assert.deepEqual(await prune(reopened, now + 8 * 86400000), {
    events: 3,
    signals: 0,
  });
  assert.equal(
    (
      await executePlan(
        reopened,
        overviewPlan(opts, now, new URLSearchParams()),
        "read",
      )
    ).incidents.length,
    0,
  );
  console.log(
    "Real loopback sqld: migrations, two independent HTTP SDK clients, concurrent writes, quota/deduplication, daemon restart and retention passed.",
  );
} finally {
  await stop();
  rmSync(folder, { recursive: true, force: true });
}
