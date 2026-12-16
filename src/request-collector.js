import { DatabaseSync } from "node:sqlite";
import { openSync, closeSync } from "node:fs";
import { InputError, requireInput, shape } from "./model.js";
import { reconcileReleaseTraffic } from "./reconcile-release-traffic.js";
import { sendReleaseTraffic } from "./sdk.js";

const minute = 60_000;
const grace = 90_000;
const stamp = n => new Date(n).toISOString();
const reconcile = (config, ts, reports, now) => reconcileReleaseTraffic({
  version: 1, target: { ...config.scope, minuteStart: stamp(ts) }, replicas: config.replicas, reports,
}, now);

function validate(config) {
  shape(config, ["version", "scope", "replicas", "from", "minutes", "endpoint", "rowBudget"]);
  shape(config.scope, ["service", "route", "method", "release"]);
  const start = Date.parse(config.from);
  requireInput(config.version === 1 && typeof config.from === "string" && Number.isFinite(start) &&
    stamp(start) === config.from && start % minute === 0 &&
    Number.isInteger(config.minutes) && config.minutes >= 1 && config.minutes <= 1440 &&
    Number.isInteger(config.rowBudget) && config.rowBudget >= config.minutes &&
    config.rowBudget <= 1440, "Use a bounded UTC collection period within its allocated row budget.");
  requireInput(typeof config.endpoint === "string" &&
    /^http:\/\/(?:127\.0\.0\.1|\[::1\]):[1-9][0-9]{0,4}\/(?:env\/staging\/)?$/.test(config.endpoint),
  "Use an explicit loopback workspace origin and port.");
  const url = new URL(config.endpoint);
  requireInput(url.href === config.endpoint, "Use a canonical loopback workspace URL.");
  reconcile(config, start, [], start + minute);
}

// One fixed-roster collection period per private SQLite journal. Producers
// submit finalized minute deltas, not requests, traces, or heartbeats.
export function openRequestCollector(path, { init, clock = Date.now } = {}) {
  if (init !== undefined) {
    validate(init);
    requireInput(Date.parse(init.from) >= Math.ceil(clock() / minute) * minute,
      "Start at the next full UTC minute or later.");
  }
  // Never create an accidental empty journal on report, tick, or status.
  closeSync(openSync(path, init === undefined ? "r+" : "wx", 0o600));
  const db = new DatabaseSync(path);
  try {
    db.exec("PRAGMA busy_timeout=3000; PRAGMA synchronous=FULL;");
    if (init !== undefined) {
      db.exec(`BEGIN IMMEDIATE;
        CREATE TABLE collector (config TEXT NOT NULL);
        CREATE TABLE reports (ts INTEGER, replica TEXT, payload TEXT NOT NULL, PRIMARY KEY(ts,replica));
        CREATE TABLE closed (ts INTEGER PRIMARY KEY, state TEXT NOT NULL, bucket TEXT, sent INTEGER NOT NULL DEFAULT 0);`);
      db.prepare("INSERT INTO collector VALUES (?)").run(JSON.stringify(init));
      db.exec("COMMIT");
    }
    const config = JSON.parse(db.prepare("SELECT config FROM collector").get().config);
    validate(config);
    const start = Date.parse(config.from);
    const end = start + config.minutes * minute;
    const transaction = fn => {
      db.exec("BEGIN IMMEDIATE");
      try {
        const result = fn();
        db.exec("COMMIT");
        return result;
      } catch (error) {
        db.exec("ROLLBACK");
        throw error;
      }
    };
    const rows = db.prepare("SELECT payload FROM reports WHERE ts=? ORDER BY replica");
    const reports = ts => rows.all(ts).map(r => JSON.parse(r.payload));

    function record(input) {
      return transaction(() => {
        const now = clock();
        const ts = Date.parse(input?.minuteStart);
        requireInput(ts >= start && ts < end && ts % minute === 0, "Report outside configured collection period.");
        reconcile(config, ts, [input], now);
        const report = Object.fromEntries(["service", "route", "method", "release", "minuteStart",
          "replica", "coverage", "totalRequests", "serverErrors"].map(k => [k, input[k]]));
        const payload = JSON.stringify(report);
        const prior = db.prepare("SELECT payload FROM reports WHERE ts=? AND replica=?").get(ts, report.replica);
        if (prior) {
          requireInput(prior.payload === payload, "Conflicting finalized replica report.");
          return { duplicate: true };
        }
        requireInput(now < ts + minute + grace && !db.prepare("SELECT 1 FROM closed WHERE ts=?").get(ts),
          "Collection closed for this minute.");
        reconcile(config, ts, [...reports(ts), report], now);
        db.prepare("INSERT INTO reports VALUES (?,?,?)").run(ts, report.replica, payload);
        return { duplicate: false };
      });
    }

    function closeDue() {
      return transaction(() => {
        const now = clock();
        const latest = db.prepare("SELECT max(ts) AS ts FROM closed").get().ts;
        const insert = db.prepare("INSERT INTO closed (ts,state,bucket) VALUES (?,?,?)");
        for (let ts = latest === null ? start : latest + minute;
          ts < end && ts + minute + grace <= now; ts += minute) {
          const { state, bucket } = reconcile(config, ts, reports(ts), now);
          insert.run(ts, state, bucket ? JSON.stringify(bucket) : null);
        }
      });
    }

    function status() {
      const summary = { complete: 0, measured_zero: 0, partial: 0, missing: 0, pending: 0, published: 0 };
      for (const r of db.prepare(`SELECT state, count(*) AS count,
        sum(sent) AS published, sum(bucket IS NOT NULL AND sent=0) AS pending
        FROM closed GROUP BY state`).all()) {
        summary[r.state] = r.count;
        summary.published += r.published;
        summary.pending += r.pending;
      }
      summary.open = config.minutes - summary.complete - summary.measured_zero - summary.partial - summary.missing;
      return summary;
    }

    async function tick(token) {
      requireInput(typeof token === "string" && token.trim().length > 0, "Set VIBE_INGEST_TOKEN before publishing.");
      closeDue();
      for (const r of db.prepare("SELECT ts,bucket FROM closed WHERE bucket IS NOT NULL AND sent=0 ORDER BY ts LIMIT 20").all()) {
        // No credentials/endpoint overrides in reports; always retry the exact
        // same finalized counts after lost acknowledgement or process restart.
        let receipt;
        try {
          receipt = await sendReleaseTraffic(config.endpoint, token, JSON.parse(r.bucket));
        } catch (error) {
          const status = /^Vibe intake returned HTTP (\d{3})$/.exec(error?.message)?.[1];
          if (status && Number(status) >= 400 && Number(status) < 500 && !["408", "429"].includes(status))
            throw new InputError("Local intake returned HTTP " + status + "; the immutable bucket remains queued.", Number(status));
          throw new InputError("Publishing stopped; the finalized bucket is still queued. Check local intake and quota.", 503);
        }
        if (receipt?.type !== "release-traffic" || typeof receipt.duplicate !== "boolean")
          throw new InputError("Unexpected local intake acknowledgement; the bucket remains queued.", 502);
        db.prepare("UPDATE closed SET sent=1 WHERE ts=?").run(r.ts);
      }
      return status();
    }
    const meterConfig = () => ({ scope: { ...config.scope }, replicas: [...config.replicas], from: start, until: end });
    return { record, status, tick, meterConfig, close: () => db.close() };
  } catch (error) {
    db.close();
    throw error;
  }
}
