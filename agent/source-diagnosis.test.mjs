import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer } from "node:http";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

export async function exerciseSourceDiagnosis() {
  const id = "a".repeat(24);
  const pin = "b".repeat(64);
  const target = "/api/v1/incidents/" + id;
  const note = "untrusted runtime diagnostic";
  let diagnosis;
  let status = 200;
  const requests = [];
  const workspace = createServer((req, res) => {
    requests.push({ method: req.method, path: req.url });
    res.writeHead(status, { "Content-Type": "application/json" });
    res.end(JSON.stringify({
      id,
      title: "Timeout",
      events: [{ ref: "E1", status: 504, duration: 120, release: "test", spans: [] }],
      evidenceVersion: pin,
      ...(diagnosis === undefined ? {} : { sourceDiagnosis: diagnosis }),
    }));
  });
  workspace.listen(0, "127.0.0.1");
  await once(workspace, "listening");
  const client = new Client({ name: "vibe-diagnosis-check", version: "1.0.0" });
  try {
    await client.connect(new StdioClientTransport({
      command: process.execPath,
      args: [fileURLToPath(new URL("./server.mjs", import.meta.url))],
      env: { VIBE_PORT: String(workspace.address().port) },
    }));
    const { tools } = await client.listTools();
    const investigate = tools.find(({ name }) => name === "investigate_incident");
    assert.equal(investigate.annotations.readOnlyHint, true);
    assert.deepEqual(investigate.outputSchema.properties.sourceDiagnosis.required, ["code", "nextStep"]);
    assert.equal(tools.find(({ name }) => name === "list_incidents").outputSchema.properties.sourceDiagnosis, undefined);
    const call = () => client.callTool({
      name: "investigate_incident",
      arguments: { id, expectedEvidenceVersion: pin },
    });
    for (const [code, nextStep] of [
      ["source_linked", "review_reported_line"],
      ["mapping_not_configured", "check_source_configuration"],
      ["build_not_registered", "register_observed_release"],
      ["frame_unavailable", "check_frame_capture"],
      ["source_unavailable", "review_source_setup"],
    ]) {
      diagnosis = { code, nextStep, runtimeNote: note };
      const result = await call();
      assert.equal(result.isError, undefined);
      assert.deepEqual(result.structuredContent, JSON.parse(result.content[0].text));
      assert.deepEqual(result.structuredContent.sourceDiagnosis, { code, nextStep });
      assert.equal(result.structuredContent.nextStep, "review_evidence");
      assert.equal(result.structuredContent.evidenceSelection, "matched_brief");
      assert.equal(result.structuredContent.fixVerification, "not_run");
      assert(!result.content[0].text.includes(note));
    }
    for (const value of [
      undefined, null, [note], { code: note, nextStep: "review_source_setup" },
      { code: "source_linked", nextStep: "check_source_configuration" },
      { code: "constructor" },
    ]) {
      diagnosis = value;
      const result = await call();
      assert.equal(result.isError, undefined);
      assert.deepEqual(result.structuredContent, JSON.parse(result.content[0].text));
      assert(!Object.hasOwn(result.structuredContent, "sourceDiagnosis"));
      assert(!result.content[0].text.includes(note));
    }
    diagnosis = { code: "source_linked", nextStep: "review_reported_line" };
    status = 409;
    const stale = await call();
    assert.equal(stale.isError, true);
    assert.equal(stale.structuredContent.nextStep, "refresh_brief");
    assert(!Object.hasOwn(stale.structuredContent, "sourceDiagnosis"));
    assert(requests.length > 0 && requests.every(({ method, path }) =>
      method === "GET" && path === target));
  } finally {
    await client.close();
    await new Promise((resolve) => workspace.close(resolve));
  }
  console.log("MCP source diagnosis: all known pairs, legacy/structured match, malformed data omitted, stale pin and GET-only scope.");
}
