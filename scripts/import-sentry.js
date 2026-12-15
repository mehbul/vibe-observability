// Offline handoff only. Never send the source event to the workspace or a model.
import { constants } from "node:fs";
import { open } from "node:fs/promises";
import { parseArgs } from "node:util";

import { ImportError, MAX_BYTES, importSentryCase, readOptions } from "../public/sentry-case.js";

const USAGE = "Usage: npm run import:sentry -- EVENT.json [--source src/file.js ...] [--strip-prefix PREFIX/] [--revision FULL_SHA]";
function reject(code) {
  throw new ImportError(code);
}

function options() {
  let args;
  try {
    args = parseArgs({ allowPositionals: true, options: {
      help: { type: "boolean" },
      source: { type: "string", multiple: true },
      "strip-prefix": { type: "string" },
      revision: { type: "string" },
    } });
  } catch {
    reject("options");
  }
  if (args.values.help) return { help: true };
  const { source = [], "strip-prefix": prefix, revision } = args.values;
  if (args.positionals.length !== 1) reject("options");
  return { file: args.positionals[0], definition: readOptions({ sources: source, prefix, revision }) };
}

async function readEvent(file) {
  let bytes;
  try {
    // Nonblocking open lets us reject a FIFO without waiting for a writer on Unix.
    const handle = await open(file, constants.O_RDONLY | (constants.O_NONBLOCK ?? 0));
    try {
      const stat = await handle.stat();
      if (!stat.isFile()) reject("input");
      if (stat.size > MAX_BYTES) reject("size");
      const data = Buffer.alloc(MAX_BYTES + 1);
      let offset = 0;
      while (offset < data.length) {
        const { bytesRead } = await handle.read(data, offset, data.length - offset, null);
        if (!bytesRead) break;
        offset += bytesRead;
      }
      if (offset > MAX_BYTES) reject("size");
      bytes = data.subarray(0, offset);
    } finally {
      await handle.close();
    }
  } catch (error) {
    if (error instanceof ImportError) throw error;
    reject("input");
  }
  return bytes;
}

try {
  const opts = options();
  if (opts.help) console.log(USAGE);
  else console.log(JSON.stringify(importSentryCase(await readEvent(opts.file), opts.definition), null, 2));
} catch (error) {
  console.error(error instanceof ImportError && error.code === "options" ? USAGE :
    error instanceof ImportError ? error.message : "Select a readable, regular local JSON file.");
  process.exitCode = 1;
}
