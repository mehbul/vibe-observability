import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createServer } from "node:http";
import { once } from "node:events";
import { mkdtemp, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { openRequestCollector } from "../src/request-collector.js";
import { startFixtureWorkspace } from "../scripts/fixture-workspace.js";
import { sendReleaseTraffic } from "../src/sdk.js";

const minute = 60_000;
const iso = t => new Date(t).toISOString();
const scope = { service: "checkout-api", route: "/checkout", method: "POST", release: "v2.9.0" };
const replicas = ["one", "two"];
const config = (from, endpoint) => ({ version: 1, scope, replicas, from: iso(from), minutes: 5, endpoint, rowBudget: 5 });
const report = (ts, replica, totalRequests = 0, serverErrors = 0) => ({
  ...scope, minuteStart: iso(ts), replica, totalRequests, serverErrors, coverage: "complete",
});

test("collector survives restart, lost acknowledgement and wrong credentials; silence isn't idle", async () => {
  const dir = await mkdtemp(join(tmpdir(), "vibe-collector-"));
  let ws, journal;
  try {
    ws = await startFixtureWorkspace(join(dir, "vibe.sqlite"), { daily: 4 });
    const from = Math.floor(Date.now() / minute) * minute - 8 * minute;
    const path = join(dir, "collector.sqlite");
    let now = from;
    const clock = () => now;
    const init = config(from, ws.url + "/");
    assert.throws(() => openRequestCollector(path, { init: { ...init, rowBudget: 4 }, clock }), /budget/);
    assert.throws(() => openRequestCollector(path, { init: { ...init, endpoint: "https://example.com/" }, clock }), /loopback/);
    assert.throws(() => openRequestCollector(path), /ENOENT/);
    journal = openRequestCollector(path, { init, clock });
    assert.equal((await stat(path)).mode & 0o777, 0o600);
    assert.throws(() => openRequestCollector(path, { init, clock }), /EEXIST/);
    assert.throws(() => journal.record(report(from, "one")), /closed UTC minute/);
    now += minute;
    assert.deepEqual(journal.record(report(from, "one", 15, 5)), { duplicate: false });
    journal.close();
    journal = openRequestCollector(path, { clock });
    assert.deepEqual(journal.record(report(from, "one", 15, 5)), { duplicate: true });
    assert.throws(() => journal.record(report(from, "one", 16, 5)), /Conflicting/);
    assert.throws(() => journal.record(report(from, "surprise")), /Unexpected/);
    journal.record(report(from, "two", 5, 0));
    now += minute;
    journal.record(report(from + minute, "one", 10, 4)); // missing second replica
    now += minute;
    journal.record(report(from + 2 * minute, "one"));
    journal.record(report(from + 2 * minute, "two")); // explicitly measured idle
    now += 2 * minute; // fourth minute is silent; fifth has an explicit partial
    journal.record({ ...report(from + 4 * minute, "one", 5, 1), coverage: "partial" });
    journal.record(report(from + 4 * minute, "two", 5, 1));
    now += 2 * minute;
    // Workspace received first bucket, but the collector did not record an ACK.
    const receipt = await sendReleaseTraffic(ws.url, ws.write, {
      ...scope, minuteStart: iso(from), totalRequests: 20, serverErrors: 5, coverage: "complete",
    });
    assert.equal(receipt.duplicate, false);
    await assert.rejects(journal.tick(ws.read), { status: 401 });
    assert.deepEqual(journal.status(), { complete: 1, measured_zero: 1, partial: 2, missing: 1, pending: 4, published: 0, open: 0 });
    assert.throws(() => journal.record(report(from + minute, "two")), /closed/);
    assert.throws(() => journal.record(report(from + 3 * minute, "one")), /closed/);
    journal.close();
    journal = openRequestCollector(path, { clock });
    const flushed = await journal.tick(ws.write);
    assert.deepEqual(flushed, { complete: 1, measured_zero: 1, partial: 2, missing: 1, pending: 0, published: 4, open: 0 });
    assert.deepEqual(await journal.tick(ws.write), flushed);
    const query = new URLSearchParams({ ...scope, minutes: "5", end: iso(from + 5 * minute) });
    const result = await fetch(ws.url + "/api/v1/request-window?" + query, { headers: { Authorization: "Bearer " + ws.read } });
    assert.equal(result.status, 200);
    const window = await result.json();
    assert.deepEqual(window.coverage, { complete: 2, partial: 2, missing: 1 });
    assert.equal(window.totals, null);
  } finally {
    journal?.close();
    await ws?.close();
    await rm(dir, { recursive: true, force: true });
  }
});

test("CLI opens a fresh private journal and leaves unattended collection off by default", async () => {
  const dir = await mkdtemp(join(tmpdir(), "vibe-collector-cli-"));
  try {
    const path = join(dir, "request.sqlite");
    const start = Math.ceil(Date.now() / minute) * minute + minute;
    const cli = (args, input) => spawnSync(process.execPath, ["scripts/collect-request-traffic.js", ...args, path],
      { input, encoding: "utf8", env: {} });
    assert.notEqual(cli(["status"]).status, 0);
    assert.equal(cli(["init"], JSON.stringify(config(start, "http://127.0.0.1:3000/"))).status, 0);
    assert.equal(JSON.parse(cli(["status"]).stdout).open, 5);
    assert.notEqual(cli(["watch"]).status, 0);
    assert.notEqual(cli(["report"], " ".repeat(8193)).status, 0);
    assert.notEqual(cli(["report"], JSON.stringify(report(start, "one"))).status, 0);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("sender refuses redirects and does not acknowledge an intake limit", async () => {
  const dir = await mkdtemp(join(tmpdir(), "vibe-collector-send-"));
  let statusCode = 307, redirected = false;
  const server = createServer((req, res) => {
    if (req.url === "/redirect") redirected = true;
    res.writeHead(statusCode, { location: "/redirect" }).end();
  }).listen(0, "127.0.0.1");
  let journal;
  try {
    await once(server, "listening");
    const start = Math.floor(Date.now() / minute) * minute;
    let now = start;
    journal = openRequestCollector(join(dir, "collector.sqlite"), {
      init: config(start, `http://127.0.0.1:${server.address().port}/`), clock: () => now,
    });
    now += minute;
    journal.record(report(start, "one", 2, 1));
    now += 2 * minute;
    await assert.rejects(journal.tick("synthetic"), /still queued/);
    assert.equal(redirected, false);
    statusCode = 429;
    await assert.rejects(journal.tick("synthetic"), /still queued/);
    assert.equal(journal.status().pending, 1);
  } finally {
    journal?.close();
    await new Promise(done => server.close(done));
    await rm(dir, { recursive: true, force: true });
  }
});
