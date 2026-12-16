import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { importSentryCase, readOptions } from "../public/sentry-case.js";
import { createSavedCase } from "../public/saved-sentry-case.js";

export async function exerciseSavedSentryCase() {
  const dir = await mkdtemp(join(tmpdir(), "vibe-saved-case-"));
  const client = new Client({ name: "vibe-saved-case-check", version: "1.0.0" });
  try {
    const raw = await readFile(new URL("../fixtures/sentry-event.example.json", import.meta.url));
    const evidence = importSentryCase(raw, readOptions());
    const saved = await createSavedCase(evidence);
    const args = { id: saved.id, expectedEvidenceSha256: saved.evidenceSha256 };
    const path = join(dir, saved.id + ".json");
    await writeFile(path, JSON.stringify(saved), { mode: 0o600 });
    await client.connect(new StdioClientTransport({
      command: process.execPath,
      args: [fileURLToPath(new URL("./server.mjs", import.meta.url))],
      env: { VIBE_SAVED_CASE_DIR: dir },
    }));
    const tool = (await client.listTools()).tools.find(t => t.name === "read_saved_sentry_case");
    assert(tool?.annotations.readOnlyHint);
    const read = (arguments_) => client.callTool({ name: tool.name, arguments: arguments_ });
    const answer = await read(args);
    assert.deepEqual(answer.structuredContent.evidence, evidence);
    assert.deepEqual(answer.structuredContent, JSON.parse(answer.content[0].text));
    assert.equal(answer.structuredContent.fixVerification, "not_run");
    assert((await read({ ...args, expectedEvidenceSha256: "0".repeat(64) })).isError);
    await assert.rejects(() => read({ ...args, id: "../sentry-event" }));
    await writeFile(path, JSON.stringify({ ...saved, evidence: { ...evidence, request: "PRIVATE_NEVER_RETURN" } }));
    const unsafe = await read(args);
    assert(unsafe.isError && !JSON.stringify(unsafe).includes("PRIVATE_NEVER_RETURN"));
    await writeFile(path, " ".repeat(8193));
    assert((await read(args)).isError);
    if (process.platform !== "win32") {
      await rm(path);
      const other = join(dir, "other.json");
      await writeFile(other, JSON.stringify(saved));
      await symlink(other, path);
      assert((await read(args)).isError);
    }
  } finally {
    await client.close();
    await rm(dir, { recursive: true, force: true });
  }
}
