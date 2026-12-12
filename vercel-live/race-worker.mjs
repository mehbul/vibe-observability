// Local verification only. Not bundled or accessible from any hosted route.
import { parentPort, workerData } from "node:worker_threads";
import { createClient } from "@libsql/client";
import { executePlan } from "./store.mjs";
import { ingestPlan } from "../src/queries.js";
const { file, records, opts, now } = workerData,
  db = createClient({ url: "file:" + file, timeout: 5000 }),
  out = [];
try {
  for (const record of records)
    try {
      const r = await executePlan(db, ingestPlan(record, opts, now), "write");
      out.push(r.duplicate ? "duplicate" : "insert");
    } catch (e) {
      out.push(e.status || "unexpected");
    }
} finally {
  db.close();
}
parentPort.postMessage(out);
