// Invoked by the disposable Worker release rehearsal, never a hosted endpoint.
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

const { RATE_ORIGIN, RATE_READ, RATE_INCIDENT, RATE_PIN, RATE_CHECK } = process.env;
assert.match(RATE_ORIGIN, /^http:\/\/127\.0\.0\.1:[1-9]\d{0,4}$/);
assert.match(RATE_INCIDENT, /^[a-f0-9]{24}$/);
assert.match(RATE_PIN, /^[a-f0-9]{64}$/);
assert.ok(["matched", "stale", "wrong-scope"].includes(RATE_CHECK));

const client = new Client({ name: "localhost-release-gate", version: "1" });
try {
  await client.connect(new StdioClientTransport({
    command: process.execPath,
    args: [fileURLToPath(new URL("./server.mjs", import.meta.url))],
    env: { VIBE_PORT: new URL(RATE_ORIGIN).port, VIBE_READ_TOKEN: RATE_READ,
      VIBE_ENVIRONMENT: RATE_CHECK === "wrong-scope" ? "staging" : "production" },
  }));
  const { tools } = await client.listTools();
  assert.deepEqual(tools.map(row => row.name), ["list_incidents", "investigate_incident"]);
  assert(tools.every(row => row.annotations.readOnlyHint));
  const { isError, structuredContent, content } = await client.callTool({
    name: "investigate_incident",
    arguments: { id: RATE_INCIDENT, expectedEvidenceVersion: RATE_PIN },
  });
  if (RATE_CHECK === "matched") {
    assert.equal(isError, undefined);
    assert.equal(structuredContent.evidenceSelection, "matched_brief");
    assert.equal(structuredContent.evidenceVersion, RATE_PIN);
    assert.equal(structuredContent.fixVerification, "not_run");
    const response = await fetch(RATE_ORIGIN + "/api/v1/incidents/" + RATE_INCIDENT, {
      headers: { Authorization: "Bearer " + RATE_READ, "Vibe-Evidence-Version": RATE_PIN },
      redirect: "error", signal: AbortSignal.timeout(5000),
    });
    assert.equal(response.status, 200);
    const detail = await response.json();
    for (const field of ["events", "context", "waterfall", "releaseTraffic"])
      assert.deepEqual(structuredContent[field], detail[field]);
  } else {
    assert.equal(isError, true);
    if (RATE_CHECK === "stale")
      assert.deepEqual(Object.keys(structuredContent).sort(), ["message", "nextStep", "state"]);
    else
      assert.equal(structuredContent, undefined);
    assert.equal(structuredContent?.state, RATE_CHECK === "stale" ? "evidence_changed" : undefined);
    assert(!JSON.stringify(content).includes(RATE_PIN));
  }
} finally {
  await client.close();
}
