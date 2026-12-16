import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { writeFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { once } from "node:events";
import { pathToFileURL } from "node:url";
import {
  createImportedFixRequest, matchesImportedFixReport,
} from "../public/imported-fix-proof.js";
import { proveImportedFix } from "../scripts/prove-imported-fix.js";

test("imported proof pins the exact reviewed case and probes two intended local revisions", async t => {
  const dir = await mkdtemp(join(tmpdir(), "vibe-imported-proof-"));
  t.after(() => rm(dir, {recursive: true, force: true}));
  const badDir = join(dir, "bad"), candidateDir = join(dir, "candidate");
  const git = (cwd, ...args) => execFileSync("git", ["-C", cwd, ...args], {
    encoding: "utf8", stdio: ["ignore", "pipe", "pipe"],
  }).trim();
  await mkdir(badDir);
  git(badDir, "init");
  git(badDir, "config", "user.email", "fixture@example.invalid");
  git(badDir, "config", "user.name", "Fixture");
  const implementation = bad => `export const respond = () => [${bad ? 503 : 200}, {ready: ${!bad}}];`;
  async function commit(cwd, bad) {
    await writeFile(join(cwd, "app.mjs"), implementation(bad));
    git(cwd, "add", "app.mjs");
    git(cwd, "commit", "-m", bad ? "Known bad" : "Candidate");
    return git(cwd, "rev-parse", "HEAD");
  }
  const badRevision = await commit(badDir, true);
  git(badDir, "worktree", "add", "-b", "candidate", candidateDir);
  const candidateRevision = await commit(candidateDir, false);
  const requests = {bad: 0, good: 0, wrong: 0, broken: 0};
  const serve = async (dir, revision, counter, duringProbe) => {
    const { respond } = await import(pathToFileURL(join(dir, "app.mjs")));
    const server = createServer((_request, response) => {
      requests[counter]++;
      duringProbe?.();
      const [status, body] = respond();
      response.writeHead(status, {"Content-Type": "application/json", "X-Vibe-Local-Revision": revision});
      response.end(JSON.stringify(body));
    }).listen(0, "127.0.0.1");
    t.after(() => new Promise(resolve => server.close(resolve)));
    await once(server, "listening");
    return server.address().port;
  };
  const [badPort, goodPort, wrongPort, brokenPort] = await Promise.all([
    serve(badDir, badRevision, "bad"), serve(candidateDir, candidateRevision, "good"),
    serve(candidateDir, badRevision, "wrong"), serve(badDir, candidateRevision, "broken"),
  ]);
  const binding = {caseId: "a".repeat(64), evidenceSha256: "b".repeat(64), badRevision, candidateRevision};
  const reviewed = {path: "/checkout", field: "ready",
    reproduces: {status: 503, value: false}, fixed: {status: 200, value: true}};
  const request = createImportedFixRequest(binding, reviewed);
  const run = (port, override = request, working = candidateDir) =>
    proveImportedFix(override, badPort, port, badDir, working);

  const passed = await run(goodPort);
  assert.equal(passed.state, "passed");
  assert.equal(await matchesImportedFixReport(passed, request), true);
  assert.equal(Object.hasOwn(passed, "case"), false);
  assert.equal(await matchesImportedFixReport({...passed, raw: "private"}, request), false);
  assert.equal(await matchesImportedFixReport({...passed, state: "failed"}, request), false);
  for (const key of Object.keys(binding)) {
    const changed = {...binding, [key]: "e".repeat(binding[key].length)};
    assert.equal(await matchesImportedFixReport(passed, createImportedFixRequest(changed, reviewed)), false);
  }
  const differentCase = createImportedFixRequest(binding, {...reviewed, path: "/different"});
  assert.equal(await matchesImportedFixReport(passed, differentCase), false);

  assert.equal((await run(wrongPort)).state, "unverified");
  assert.equal(requests.wrong, 1);
  assert.equal((await run(brokenPort)).state, "failed");
  const notReproduced = createImportedFixRequest(binding, {...reviewed, reproduces: {status: 503, value: true}});
  const before = requests.good;
  assert.equal((await run(goodPort, notReproduced)).candidate, "not_run");
  assert.equal(requests.good, before);
  const wrongCheckout = await run(goodPort, request, badDir);
  assert.deepEqual([wrongCheckout.reason, wrongCheckout.state, wrongCheckout.candidate],
    ["checkout_not_verified", "unverified", "not_run"]);
  assert.equal(await matchesImportedFixReport(wrongCheckout, request), true);
  // The service still returns the expected headers and body. A successful
  // response must not override a changed checkout on either side.
  const driftingCandidate = await serve(candidateDir, candidateRevision, "good", () =>
    writeFileSync(join(candidateDir, "app.mjs"), implementation(true)));
  const changed = await run(driftingCandidate);
  assert.deepEqual([changed.reason, changed.state, changed.baseline, changed.candidate],
    ["checkout_changed", "unverified", "unverified", "unverified"]);
  assert.equal(await matchesImportedFixReport(changed, request), true);
  assert.equal(await matchesImportedFixReport({...changed, state: "passed"}, request), false);
  await writeFile(join(candidateDir, "app.mjs"), implementation(false));
  const driftingBaseline = await serve(candidateDir, candidateRevision, "good", () =>
    git(badDir, "commit", "--allow-empty", "-m", "Revision moved mid-probe"));
  const moved = await run(driftingBaseline);
  assert.equal(moved.reason, "checkout_changed");
  assert.equal(moved.state, "unverified");
  assert.equal(await matchesImportedFixReport(moved, request), true);
  assert.equal(git(badDir, "status", "--porcelain"), "");
  git(badDir, "switch", "--detach", badRevision);
  assert.equal((await run(goodPort)).state, "passed");

  await writeFile(join(candidateDir, "untracked.txt"), "private");
  const requestCount = {...requests};
  assert.equal((await run(goodPort)).reason, "checkout_not_verified");
  assert.deepEqual(requests, requestCount);
});
