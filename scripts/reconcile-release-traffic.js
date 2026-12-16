import { readSync } from "node:fs";
import { reconcileReleaseTraffic } from "../src/reconcile-release-traffic.js";
import { InputError } from "../src/model.js";

try {
  if (process.argv.length !== 2) throw new InputError("Supply one v1 JSON document on stdin.");
  const input = Buffer.alloc(32 * 1024 + 1);
  let size = 0;
  while (size < input.length) {
    const bytes = readSync(0, input, size, input.length - size);
    if (bytes === 0) break;
    size += bytes;
  }
  if (size === input.length) throw new InputError("Input must be at most 32 KiB.");
  const data = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(input.subarray(0, size)));
  console.log(JSON.stringify(reconcileReleaseTraffic(data), null, 2));
} catch (error) {
  console.error(error instanceof InputError ? error.message : "Could not read one valid UTF-8 JSON document.");
  process.exitCode = 1;
}
