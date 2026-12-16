import assert from "node:assert/strict";
import { createServer } from "node:http";
import { once } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { startFixtureWorkspace } from "../scripts/fixture-workspace.js";
import { openRequestCollector } from "../src/request-collector.js";
import { startNodeRequestMeter } from "../src/node-request-meter.js";

const minute = 60_000;
const scope = { service: "checkout-api", route: "/checkout", method: "POST", release: "v2.9.0" };

test("real replica responses feed the local workspace; restart and clock jumps withhold coverage", async () => {
  const dir = await mkdtemp(join(tmpdir(), "vibe-request-meter-"));
  let a, b, journal, ws;
  const servers = [];
  try {
    ws = await startFixtureWorkspace(join(dir, "workspace.sqlite"));
    const from = Math.floor(Date.now() / minute) * minute - 9 * minute;
    let wall = from - 1000, elapsed = 0;
    const advance = ts => { elapsed += ts - wall; wall = ts; };
    const opts = { clock: () => wall, monotonic: () => elapsed, auto: false };
    journal = openRequestCollector(join(dir, "meter.sqlite"), { clock: opts.clock, init: {
      version: 1, scope, from: new Date(from).toISOString(), endpoint: ws.url + "/",
      minutes: 5, rowBudget: 5, replicas: ["one", "two"],
    } });
    async function replica(meter, status) {
      const server = createServer((req, res) => {
        if (req.method !== "POST" || req.url !== "/checkout") return res.writeHead(404).end();
        meter().observe(res);
        meter().observe(res); // duplicate hook still counts once
        res.writeHead(status()).end();
      }).listen(0, "127.0.0.1");
      servers.push(server);
      await once(server, "listening");
      return `http://127.0.0.1:${server.address().port}`;
    }
    let status = 503;
    const [one, two] = await Promise.all([replica(() => a, () => status), replica(() => b, () => 404)]);
    a = startNodeRequestMeter(journal, "one", opts);
    b = startNodeRequestMeter(journal, "two", opts);
    const request = async (url, expected, path = "/checkout") => {
      const res = await fetch(url + path, { method: "POST" });
      assert.equal(res.status, expected);
      await res.text();
    };
    await request(one, 503); // warm-up is never complete
    advance(from);
    await request(one, 503);
    status = 200;
    await request(one, 200);
    await request(two, 404);
    await request(two, 404, "/outside");
    advance(from + minute);
    assert.equal(a.flush().recorded, 1);
    assert.equal(b.flush().recorded, 1);
    advance(from + 2 * minute);
    a.flush(); b.flush(); // explicitly idle on both replicas
    advance(from + 2 * minute + 1000);
    await request(one, 200);
    a.stop(); // count from partial minute is never reported complete
    a = startNodeRequestMeter(journal, "one", opts);
    await request(one, 200); // after restart: still a partial minute
    advance(from + 3 * minute);
    a.flush(); b.flush();
    await request(one, 200);
    await request(two, 404);
    advance(from + 4 * minute);
    a.flush(); b.flush();
    wall += 4000; // wall-clock step; monotonic clock did not move
    assert.equal(a.flush().fault, "clock_discontinuity");
    assert.equal(b.flush().fault, "clock_discontinuity");
    advance(from + 7 * minute);
    assert.deepEqual(await journal.tick(ws.write), {
      complete: 2, measured_zero: 1, partial: 1, missing: 1, pending: 0, published: 4, open: 0,
    });
    const db = new DatabaseSync(join(dir, "workspace.sqlite"), { readOnly: true });
    try {
      const rows = db.prepare("SELECT coverage,requests,errors FROM release_traffic ORDER BY minute").all();
      assert.deepEqual(rows.map(x => [x.coverage, x.requests, x.errors]), [
        ["complete", 3, 1], ["complete", 0, 0], ["partial", 0, 0], ["complete", 2, 0],
      ]);
    } finally { db.close(); }
  } finally {
    a?.stop(); b?.stop();
    journal?.close();
    await Promise.all(servers.map(s => new Promise(done => s.close(done))));
    await ws?.close();
    await rm(dir, { recursive: true, force: true });
  }
});
