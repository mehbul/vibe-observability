import test from "node:test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { promisify } from "node:util";

const exec = promisify(execFile);
for (const mode of ["complete", "gap", "missing", "zero"])
  test(`first release-rate exercise preserves ${mode} coverage from gateway to SQLite`, async () => {
    const { stdout } = await exec(process.execPath,
      ["scripts/first-release-rate.js", ...(mode === "complete" ? [] : ["--" + mode])], { timeout: 30_000 });
    const observed = JSON.parse(stdout);
    assert.equal(observed.state, ["gap", "missing"].includes(mode) ? "insufficient" : "compared");
    assert.equal(observed.trafficRows, mode === "missing" ? 9 : 10);
    assert.equal(observed.retryRows, 0);
  });
