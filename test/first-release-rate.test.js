import test from "node:test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { promisify } from "node:util";

const exec = promisify(execFile);
for (const gap of [false, true])
  test(gap ? "first release-rate exercise withholds a rate when replica coverage is incomplete"
    : "first release-rate exercise counts both replicas and leaves shared quota headroom", async () => {
    const { stdout } = await exec(process.execPath,
      ["scripts/first-release-rate.js", ...(gap ? ["--gap"] : [])], { timeout: 30_000 });
    const observed = JSON.parse(stdout);
    assert.equal(observed.state, gap ? "insufficient" : "compared");
    assert.equal(observed.trafficRows, 10);
    assert.equal(observed.retryRows, 0);
  });
