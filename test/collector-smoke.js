import assert from "node:assert/strict";
import { spawn, execFileSync } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { startFixtureWorkspace } from "../scripts/fixture-workspace.js";
import { example } from "../scripts/otel-sample.js";

const candidate = process.argv[2];
assert(candidate, "Pass the verified otelcol-otlp 0.166.0 executable.");
const executable = resolve(candidate);
assert.match(
  execFileSync(executable, ["--version"], { encoding: "utf8" }),
  /\bv?0\.166\.0\b/,
);
const folder = mkdtempSync(join(tmpdir(), "vibe-collector-"));
let app, collector;
try {
  app = await startFixtureWorkspace(join(folder, "events.sqlite"));
  const socket = createServer();
  socket.listen(0, "127.0.0.1");
  await once(socket, "listening");
  const port = socket.address().port;
  await new Promise((resolve) => socket.close(resolve));
  const path = join(folder, "collector.json");
  const config = {
    receivers: {
      otlp: { protocols: { http: { endpoint: "127.0.0.1:" + port } } },
    },
    exporters: {
      "otlp_http/vibe": {
        endpoint: app.url,
        encoding: "json",
        compression: "none",
        headers: { Authorization: "Bearer ${env:VIBE_INGEST_TOKEN}" },
      },
    },
    service: {
      telemetry: { metrics: { level: "none" } },
      pipelines: {
        traces: { receivers: ["otlp"], exporters: ["otlp_http/vibe"] },
        logs: { receivers: ["otlp"], exporters: ["otlp_http/vibe"] },
      },
    },
  };
  writeFileSync(path, JSON.stringify(config), { mode: 0o600 });
  collector = spawn(executable, ["--config", path], {
    stdio: ["ignore", "ignore", "pipe"],
    env: { VIBE_INGEST_TOKEN: app.write },
  });
  const exited = once(collector, "exit");
  let stderr = "";
  collector.stderr.on("data", (chunk) => {
    stderr = (stderr + chunk.toString()).slice(-4096);
  });
  const send = (signal, body) =>
    fetch("http://127.0.0.1:" + port + "/v1/" + signal, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
      redirect: "error",
      signal: AbortSignal.timeout(4000),
    });
  for (let attempt = 0; ; attempt++) {
    try {
      const r = await send("traces", {});
      assert.equal(r.status, 200);
      await r.text();
      break;
    } catch (error) {
      if (attempt === 39 || collector.exitCode !== null)
        throw new Error(
          "Collector failed to become ready: " +
            stderr.replaceAll(app.write, "[redacted]"),
        );
      await delay(100);
    }
  }
  const data = example();
  for (const signal of ["traces", "logs", "traces", "logs"]) {
    const response = await send(signal, data[signal]);
    assert.equal(response.status, 200);
    const { partialSuccess = {} } = await response.json();
    assert.equal(
      Number(
        partialSuccess.rejectedSpans ?? partialSuccess.rejectedLogRecords ?? 0,
      ),
      0,
    );
    assert(!partialSuccess.errorMessage);
  }
  async function get(path) {
    const r = await fetch(app.url + "/api/v1/incidents" + path, {
      headers: { Authorization: "Bearer " + app.read },
      signal: AbortSignal.timeout(4000),
    });
    assert.equal(r.status, 200);
    return r.json();
  }
  const index = await get("?q=http_error");
  assert.equal(index.incidents.length, 1);
  assert.equal(index.incidents[0].count, 1);
  const detail = await get("/" + index.incidents[0].id);
  assert.deepEqual(
    detail.context.map((c) => c.ref),
    ["L1", "S1"],
  );
  assert.equal(detail.context[1].status, 200);
  assert.equal(detail.context[0].code, "deadline_exceeded");
  assert(detail.observations.some((claim) => claim.refs.includes("L1")));
  assert(detail.observations.some((claim) => claim.refs.includes("S1")));
  assert(!JSON.stringify(detail).includes(data.traceId));
  assert(!JSON.stringify(detail).includes(data.spanId));
  console.log(
    "Official otelcol-otlp 0.166.0 forwarded traces and logs to SQLite over authenticated HTTP JSON. Retry, projection and citations verified.",
  );
  collector.kill("SIGTERM");
  await exited;
} finally {
  if (collector?.exitCode === null && collector.signalCode === null) {
    const exited = once(collector, "exit");
    collector.kill("SIGKILL");
    await exited;
  }
  await app?.close();
  rmSync(folder, { recursive: true, force: true });
}
