import { readSync } from "node:fs";
import { setTimeout } from "node:timers/promises";
import { openRequestCollector } from "../src/request-collector.js";
import { InputError } from "../src/model.js";

function input() {
  const bytes = Buffer.alloc(8193);
  let size = 0;
  while (size < bytes.length) {
    const read = readSync(0, bytes, size, bytes.length - size);
    if (!read) break;
    size += read;
  }
  if (size >= bytes.length) throw new InputError("Input must be at most 8 KiB.");
  return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes.subarray(0, size)));
}

let collector;
try {
  const [command, journal, ...extra] = process.argv.slice(2);
  if (!["init", "report", "status", "tick", "watch"].includes(command) || !journal || extra.length)
    throw new InputError("Usage: node scripts/collect-request-traffic.js init|report|status|tick|watch JOURNAL");
  const data = ["init", "report"].includes(command) ? input() : undefined;
  collector = openRequestCollector(journal, command === "init" ? { init: data } : {});
  if (command === "watch") {
    if (!process.env.VIBE_INGEST_TOKEN?.trim()) throw new InputError("Set VIBE_INGEST_TOKEN before publishing.");
    for (;;) {
      try {
        const status = await collector.tick(process.env.VIBE_INGEST_TOKEN);
        console.log(JSON.stringify(status));
        if (status.open === 0 && status.pending === 0) break;
      } catch (error) {
        if (!(error instanceof InputError) || error.status !== 503) throw error;
        console.error(error.message);
      }
      await setTimeout(30_000);
    }
  } else {
    const output = command === "report" ? collector.record(data) :
      command === "tick" ? await collector.tick(process.env.VIBE_INGEST_TOKEN) : collector.status();
    console.log(JSON.stringify(output));
  }
} catch (error) {
  console.error(error instanceof InputError ? error.message : "Could not process the request-collection journal or JSON input.");
  process.exitCode = 1;
} finally {
  collector?.close();
}
