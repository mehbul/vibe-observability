import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import {
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { startFixtureWorkspace } from "../scripts/fixture-workspace.js";
import { capture, send } from "../src/sdk.js";

const copy = fileURLToPath(
  new URL("../scripts/workspace-copy.js", import.meta.url),
);
const run = (mode, source, destination) =>
  promisify(execFile)(process.execPath, [copy, mode, source, destination]);
function folder(t) {
  const path = mkdtempSync(join(tmpdir(), "vibe-recovery-"));
  t.after(() => rmSync(path, { recursive: true, force: true }));
  return path;
}
function failure(release) {
  return capture({
    service: "checkout-api",
    route: "/checkout",
    method: "POST",
    kind: "timeout",
    release,
    status: 504,
    durationMs: 2410,
    spans: [{ stage: "upstream", durationMs: 2389, outcome: "error" }],
  });
}
async function get(workspace, path, token = workspace.read) {
  return fetch(workspace.url + path, {
    headers: { Authorization: "Bearer " + token },
    signal: AbortSignal.timeout(4000),
  });
}

test("live SQLite backup restores into fresh storage, preserves API evidence and survives restart", async (t) => {
  const path = folder(t);
  const original = join(path, "source.sqlite");
  const snapshot = join(path, "snapshot.sqlite");
  const target = join(path, "restored.sqlite");
  const source = await startFixtureWorkspace(original);
  let restored;
  try {
    const older = failure("v2.8.1");
    const newer = failure("v2.9.0");
    const { incident } = await send(source.url, source.write, older);
    assert.equal(
      (await send(source.url, source.write, newer)).incident,
      incident,
    );
    const detailPath = "/api/v1/incidents/" + incident;
    const expected = await (await get(source, detailPath)).json();
    const expectedBundle = await (
      await get(source, detailPath + "/bundle")
    ).json();
    assert.equal(expected.events.length, 2);
    assert.deepEqual(
      new Set(expected.events.map((event) => event.release)),
      new Set(["v2.8.1", "v2.9.0"]),
    );
    assert.equal(expected.events[0].spans[0].durationMs, 2389);
    for (const finding of expected.observations)
      assert(
        finding.refs.every((ref) =>
          expected.events.some((event) => event.ref === ref),
        ),
      );
    assert(statSync(original + "-wal").size > 0);

    assert.equal(
      JSON.parse((await run("backup", original, snapshot)).stdout).operation,
      "backup",
    );
    assert.equal(statSync(snapshot).mode & 0o777, 0o600);
    assert.equal(
      (await send(source.url, source.write, failure("v2.9.0"))).duplicate,
      false,
    );
    assert.equal(
      (await (await get(source, detailPath)).json()).events.length,
      3,
    );
    await source.close();

    assert.equal(
      JSON.parse((await run("restore", snapshot, target)).stdout).operation,
      "restore",
    );
    assert.equal(statSync(target).mode & 0o777, 0o600);
    restored = await startFixtureWorkspace(target);
    assert.equal((await get(restored, detailPath, source.read)).status, 401);
    const restoredDetail = await (await get(restored, detailPath)).json();
    const { evidenceVersion: restoredPin, ...restoredEvidence } = restoredDetail;
    const { evidenceVersion: sourcePin, ...sourceEvidence } = expected;
    assert.match(restoredPin, /^[a-f0-9]{64}$/);
    assert.notEqual(restoredPin, sourcePin);
    assert.deepEqual(restoredEvidence, sourceEvidence);
    assert.deepEqual(
      await (await get(restored, detailPath + "/bundle")).json(),
      expectedBundle,
    );
    assert.equal(
      (await send(restored.url, restored.write, older)).duplicate,
      true,
    );
    assert.equal(
      (await send(restored.url, restored.write, failure("v2.9.0"))).duplicate,
      false,
    );
    await restored.close();
    restored = await startFixtureWorkspace(target);
    const list = await (await get(restored, "/api/v1/incidents")).json();
    assert.equal(list.incidents.find((row) => row.id === incident).count, 3);
  } finally {
    await restored?.close();
    await source.close();
  }
});

test("restore rejects corrupt inputs and existing files or sidecars without changing them", async (t) => {
  const path = folder(t);
  const corrupt = join(path, "corrupt.sqlite");
  const target = join(path, "target.sqlite");
  writeFileSync(corrupt, "invalid fixture");
  await assert.rejects(run("restore", corrupt, target));
  assert.deepEqual(readdirSync(path), ["corrupt.sqlite"]);
  writeFileSync(target + "-wal", "existing sidecar");
  await assert.rejects(run("restore", corrupt, target), /fresh destination/);
  assert.equal(readFileSync(target + "-wal", "utf8"), "existing sidecar");
  writeFileSync(target, "existing database");
  await assert.rejects(run("restore", corrupt, target), /fresh destination/);
  assert.equal(readFileSync(target, "utf8"), "existing database");
});
