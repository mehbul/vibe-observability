import { openSync, readSync, closeSync, fstatSync, constants } from "node:fs";
import { request } from "node:http";
import { pathToFileURL } from "node:url";

import { localProofLimit as bodyLimit, validLocalFixCase } from "../public/investigation.js";

function portNumber(port) {
  if (!/^[1-9][0-9]{0,4}$/.test(String(port)) || Number(port) > 65535)
    throw new Error("Supply two distinct localhost ports.");
  return Number(port);
}
async function probe(spec, port, expected, revision) {
  try {
    const response = await new Promise((resolve, reject) => {
      const req = request({
        host: "127.0.0.1",
        port,
        path: spec.path,
        method: "GET",
        agent: false,
        headers: { Accept: "application/json" },
        signal: AbortSignal.timeout(3000),
      }, resolve);
      req.once("error", reject);
      req.end();
    });
    if ((revision && response.headers["x-vibe-local-revision"] !== revision) ||
        (response.statusCode >= 300 && response.statusCode < 400) ||
        !/^application\/json(?:\s*;|$)/i.test(response.headers["content-type"] ?? "")) {
      response.destroy();
      return "unverified";
    }
    const bytes = new Uint8Array(bodyLimit);
    let length = 0;
    for await (const value of response) {
      if (length + value.length > bodyLimit) {
        response.destroy();
        return "unverified";
      }
      bytes.set(value, length);
      length += value.length;
    }
    const json = JSON.parse(
      new TextDecoder("utf-8", { fatal: true }).decode(bytes.subarray(0, length)),
    );
    return json && typeof json === "object" && !Array.isArray(json) &&
      Object.hasOwn(json, spec.field) && response.statusCode === expected.status &&
      json[spec.field] === expected.value ? "matched" : "different";
  } catch {
    return "unverified";
  }
}
export async function verifyFix(spec, bad, candidate, revisions = {}) {
  if (!validLocalFixCase(spec)) throw new Error("Use a loopback-only JSON case with distinct bad and good expectations.");
  const base = portNumber(bad), changed = portNumber(candidate);
  if (base === changed) throw new Error("Supply two distinct localhost ports.");
  const before = await probe(spec, base, spec.reproduces, revisions.bad);
  if (before !== "matched")
    return { state: "unverified", baseline: before, candidate: "not_run" };
  const after = await probe(spec, changed, spec.fixed, revisions.candidate);
  return {
    state: after === "matched" ? "passed" : after === "different" ? "failed" : "unverified",
    baseline: before,
    candidate: after,
  };
}
export function readSpec(path) {
  const fd = openSync(path, constants.O_RDONLY | constants.O_NONBLOCK);
  try {
    if (!fstatSync(fd).isFile()) throw new Error("Use a regular case file.");
    const bytes = Buffer.alloc(bodyLimit + 1);
    let offset = 0, n;
    while (offset < bytes.length &&
      (n = readSync(fd, bytes, offset, bytes.length - offset, null))) offset += n;
    if (offset > bodyLimit) throw new Error("Case file must be at most 8 KiB.");
    return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes.subarray(0, offset)));
  } finally {
    closeSync(fd);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    if (process.argv.length !== 5)
      throw new Error("Usage: node scripts/verify-local-fix.js CASE.json BAD_PORT CANDIDATE_PORT");
    const [file, bad, candidate] = process.argv.slice(2);
    const result = await verifyFix(readSpec(file), bad, candidate);
    console.log(JSON.stringify(result));
    if (result.state !== "passed") process.exitCode = 1;
  } catch {
    console.error("Invalid verification input. Provide one reviewed JSON case and two different localhost ports.");
    process.exitCode = 2;
  }
}
