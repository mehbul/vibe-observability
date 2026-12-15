import assert from "node:assert/strict";
import { once } from "node:events";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { fileURLToPath } from "node:url";
import { config, makeServer } from "../src/server.js";
import { exerciseEvidencePin } from "./evidence-pin.test.mjs";
import { exerciseSourceDiagnosis } from "./source-diagnosis.test.mjs";
import { exerciseIncidentPrompts } from "./incident-prompts.test.mjs";

const http = makeServer(config({}, true));
http.listen(0, "127.0.0.1");
await once(http, "listening");
const client = new Client({ name: "vibe-check", version: "1.0.0" });
try {
  await client.connect(
    new StdioClientTransport({
      command: process.execPath,
      args: [fileURLToPath(new URL("./server.mjs", import.meta.url))],
      env: { VIBE_PORT: String(http.address().port) },
    }),
  );
  const { tools } = await client.listTools();
  assert.deepEqual(
    tools.map((t) => t.name),
    ["list_incidents", "investigate_incident"],
  );
  assert(tools.every((tool) => tool.annotations.readOnlyHint &&
    tool.outputSchema.required.includes("nextStep")));
  const empty = await client.callTool({
    name: "list_incidents",
    arguments: { query: "does-not-match-vibe-demo" },
  });
  assert.deepEqual(empty.structuredContent.incidents, []);
  assert.equal(empty.structuredContent.nextStep, "refine_search");
  const seen = new Set();
  let cursor;
  do {
    const page = await client.callTool({
      name: "list_incidents",
      arguments: cursor ? { limit: 1, cursor } : { limit: 1 },
    });
    const { incidents, nextCursor } = JSON.parse(page.content[0].text);
    assert.equal(incidents.length, 1);
    assert(!seen.has(incidents[0].id));
    seen.add(incidents[0].id);
    cursor = nextCursor;
  } while (cursor);
  assert.equal(seen.size, 4);
  const list = await client.callTool({
    name: "list_incidents",
    arguments: { query: "checkout" },
  });
  const { incidents } = JSON.parse(list.content[0].text);
  assert.equal(incidents.length, 1);
  assert.deepEqual(list.structuredContent, JSON.parse(list.content[0].text));
  assert.equal(list.structuredContent.nextStep, "select_incident");
  const d = await client.callTool({
    name: "investigate_incident",
    arguments: { id: incidents[0].id },
  });
  const finding = JSON.parse(d.content[0].text);
  assert.deepEqual(d.structuredContent, finding);
  assert.equal(finding.nextStep, "review_evidence");
  assert.equal(finding.evidenceSelection, "latest");
  assert.equal(finding.fixVerification, "not_run");
  assert.equal(finding.events.length, 12);
  assert.equal(finding.comparison.state, "compared");
  assert.equal(finding.comparison.healthy.samples.length, 5);
  assert.equal(finding.comparison.failed.moreAvailable, true);
  assert.equal(finding.comparison.healthy.samples[0].ref, "S1");
  const source = finding.sources.find((item) => item.ref === "E1");
  assert.equal(source.status, "exact_mapping");
  assert.equal(source.location.line, 84);
  assert.equal(source.fictional, true);
  assert.equal(source.href, undefined);
  assert.equal(
    finding.sources.find((item) => item.ref === "D1").status,
    "configured_commit",
  );
  assert.deepEqual(finding.hypotheses[0].refs, ["E1"]);
  const compared = await client.callTool({
    name: "investigate_incident",
    arguments: {
      id: incidents[0].id,
      question: "How did a successful request compare?",
    },
  });
  const answer = JSON.parse(compared.content[0].text);
  assert(
    answer.observations.some(
      (item) => item.refs.includes("S1") && item.refs.includes("E1"),
    ),
  );
  assert.equal(answer.context.find((item) => item.ref === "S1").status, 200);
  await assert.rejects(
    client.callTool({
      name: "investigate_incident",
      arguments: { id: "invalid" },
    }),
  );
  console.log(
    "MCP stdio: initialize, discover two tools, filter, investigate, resolve evidence, reject invalid arguments.",
  );
} finally {
  await client.close();
  await new Promise((resolve) => http.close(resolve));
}
await exerciseEvidencePin();
await exerciseSourceDiagnosis();

await exerciseIncidentPrompts();

import { exerciseSavedSentryCase } from "./saved-sentry-case.test.mjs";
await exerciseSavedSentryCase();
