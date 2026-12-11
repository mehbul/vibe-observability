import assert from "node:assert/strict";
import { once } from "node:events";
import { execFile } from "node:child_process";
import { createServer } from "node:http";
import { promisify } from "node:util";
import test from "node:test";
import { verifyFix } from "../scripts/verify-local-fix.js";
import spec from "../examples/release-proof/inventory.json" with { type: "json" };

async function fixture(t, respond) {
  const server = createServer((req, res) => {
    assert.equal(req.url, "/inventory");
    assert.equal(req.method, "GET");
    respond(res);
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => new Promise((done) => server.close(done)));
  return server.address().port;
}
const stock = (remaining) => (res) =>
  res.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify({ remaining }));

test("same localhost case reproduces the known defect and proves the candidate; reports no response data", async (t) => {
  const bad = await fixture(t, stock(Number("2" + 1)));
  const good = await fixture(t, stock(Number("2") + 1));
  const { stdout } = await promisify(execFile)(process.execPath,
    ["scripts/verify-local-fix.js", "examples/release-proof/inventory.json", bad, good]);
  assert.deepEqual(JSON.parse(stdout), { state: "passed", baseline: "matched", candidate: "matched" });
  assert.deepEqual(await verifyFix(spec, good, bad),
    { state: "unverified", baseline: "different", candidate: "not_run" });
  const stillBroken = await fixture(t, stock(21));
  assert.deepEqual(await verifyFix(spec, bad, stillBroken),
    { state: "failed", baseline: "matched", candidate: "different" });
  const redirect = await fixture(t, (res) => res.writeHead(302, { Location: "https://example.invalid/" }).end());
  const tooBig = await fixture(t, (res) => res.writeHead(200, { "Content-Type": "application/json" }).end(" ".repeat(8193)));
  for (const target of [redirect, tooBig])
    assert.deepEqual(await verifyFix(spec, bad, target),
      { state: "unverified", baseline: "matched", candidate: "unverified" });
  for (const path of ["//elsewhere", "/a/../b", "/%2f", "/foo?x=1", "/foo\n"])
    await assert.rejects(verifyFix({ ...spec, path }, bad, good));
  await assert.rejects(verifyFix(spec, bad, bad));
});
