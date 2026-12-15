import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { once } from "node:events";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { config, makeServer } from "../src/server.js";
import { day, replay } from "../src/model.js";
import { capture, captureSuccess, send } from "../src/sdk.js";

export async function exerciseEvidencePin() {
  const dir = await mkdtemp(join(tmpdir(), "vibe-evidence-pin-"));
  const read = randomBytes(32).toString("hex");
  const write = randomBytes(32).toString("hex");
  const mapPath = join(dir, "source-map.json");
  const configMap = JSON.parse(
    await readFile(new URL("../fixtures/sources.json", import.meta.url), "utf8"),
  );
  const env = {
    VIBE_READ_TOKEN: read,
    VIBE_INGEST_TOKEN: write,
    VIBE_SOURCE_MAP: mapPath,
    VIBE_DB: join(dir, "test.sqlite"),
  };
  const start = 1_800_000_000_000;
  let now = start;
  let server, client, base, id;
  const scope = {
    service: "checkout-api",
    release: "v2.9.0",
    route: "/checkout",
    method: "POST",
  };
  const event = (offset, traceId) => ({
    ...capture({
      ...scope,
      traceId,
      kind: "timeout",
      status: 504,
      durationMs: 2340,
      spans: [{ stage: "upstream", outcome: "error", durationMs: 2100 }],
    }),
    occurredAt: new Date(start + offset).toISOString(),
  });
  const success = (offset) =>
    captureSuccess({
      ...scope,
      status: 200,
      durationMs: 240,
      occurredAt: new Date(start + offset).toISOString(),
    });
  const api = (suffix = "", token = read, expected) =>
    fetch(base + "/api/v1/incidents/" + id + suffix, {
      headers: {
        Authorization: "Bearer " + token,
        ...(expected === undefined ? {} : { "Vibe-Evidence-Version": expected }),
      },
    });
  async function open() {
    server = makeServer({ ...config(env, false), clock: () => now });
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    const port = String(server.address().port);
    base = "http://127.0.0.1:" + port;
    client = new Client({ name: "vibe-pin-check", version: "1.0.0" });
    await client.connect(
      new StdioClientTransport({
        command: process.execPath,
        args: [fileURLToPath(new URL("./server.mjs", import.meta.url))],
        env: { VIBE_PORT: port, VIBE_READ_TOKEN: read },
      }),
    );
  }
  async function close() {
    if (client) await client.close();
    client = undefined;
    if (server) await new Promise((resolve) => server.close(resolve));
    server = undefined;
  }
  const investigation = (expectedEvidenceVersion) =>
    client.callTool({
      name: "investigate_incident",
      arguments: {
        id,
        ...(expectedEvidenceVersion === undefined ? {} : { expectedEvidenceVersion }),
      },
    });
  const parse = (result) => JSON.parse(result.content[0].text);
  async function expectError(version, state) {
    const result = await investigation(version);
    assert.equal(result.isError, true);
    const error = parse(result);
    assert.equal(error.state, state);
    assert.equal(error.nextStep, "refresh_brief");
    assert.deepEqual(result.structuredContent, error);
    assert.deepEqual(Object.keys(error).sort(), ["message", "nextStep", "state"]);
  }

  try {
    await writeFile(mapPath, JSON.stringify(configMap));
    await open();
    const old = event(-60_000, "a".repeat(32));
    ({ incident: id } = await send(base, write, old));
    await send(base, write, success(-120_000));
    const initial = await (await api()).json();
    const pin = initial.evidenceVersion;
    assert.match(pin, /^[a-f0-9]{64}$/);
    assert.equal((await api("", write, pin)).status, 401);
    assert.equal((await api("", read, "invalid")).status, 400);
    assert.equal((await api("", read, pin)).status, 200);
    await assert.rejects(investigation("invalid"));
    const same = parse(await investigation(pin));
    assert.equal(same.evidenceSelection, "matched_brief");
    assert.equal(same.fixVerification, "not_run");
    assert.deepEqual(same.events, initial.events);
    assert.deepEqual(same.sources, initial.sources);
    assert.equal(same.sources[0].location.line, 84);

    const bundle = await (await api("/bundle")).json();
    assert.deepEqual(bundle, initial.bundle);
    const portable = JSON.stringify(bundle);
    for (const value of [
      configMap[0].repository, configMap[0].commit, "gateway-client.ts",
      read, write, id, old.eventId, old.traceId, old.occurredAt, pin,
      "evidenceVersion",
    ]) assert(!portable.includes(value));
    assert(replay(bundle));

    const fresh = event(-30_000, "b".repeat(32));
    assert.equal((await send(base, write, fresh)).incident, id);
    const mismatch = await api("", read, pin);
    assert.equal(mismatch.status, 409);
    assert.deepEqual(await mismatch.json(), { state: "evidence_changed" });
    await expectError(pin, "evidence_changed");
    const current = parse(await investigation());
    assert.notEqual(current.events[0].trace, initial.events[0].trace);
    assert.equal(current.events[0].occurred, Date.parse(fresh.occurredAt));

    // This additional control changes the cohort but not the nearest success.
    await send(base, write, success(-180_000));
    await expectError(current.evidenceVersion, "evidence_changed");
    const before = parse(await investigation());
    assert.deepEqual(before.events, current.events);
    assert.deepEqual(before.context, current.context);
    assert.equal(before.comparison.healthy.samples.length, 2);

    await close();
    configMap[0].locations[0].line = 105;
    await writeFile(mapPath, JSON.stringify(configMap));
    await open();
    await expectError(before.evidenceVersion, "evidence_changed");
    const remapped = parse(await investigation());
    assert.deepEqual(remapped.events, before.events);
    assert.deepEqual(remapped.comparison, before.comparison);
    assert.equal(remapped.sources[0].location.line, 105);

    now += 7 * day - 181_000;
    assert.equal((await api("", read, remapped.evidenceVersion)).status, 200);
    now = start + 8 * day;
    await expectError(remapped.evidenceVersion, "evidence_unavailable");
    assert(replay(bundle));
  } finally {
    await close();
    await rm(dir, { recursive: true, force: true });
  }
  console.log(
    "MCP pin: reader scope, matching evidence, stale incidents/cohorts/source maps, expiration and redacted offline replay.",
  );
}
