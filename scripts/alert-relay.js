import { createHmac, createHash } from "node:crypto";
import { closeSync, lstatSync, mkdirSync, openSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { pathToFileURL } from "node:url";
import { deliveryPath, deliveryLimit, deliveryWindowMs, deliveryToken } from "../src/alert-delivery.js";

const timeoutMs = 5_000;
const maxAttempts = 5;
const maxPerRun = 8;
const feedLimitBytes = 65_536;
const prefix = "/env/staging";
const isToken = s => typeof s === "string" && /^[!-~]{32,256}$/.test(s);
const names = new Set(["workspace", "production", "staging"]);

function endpoint(value, local) {
  let url;
  try { url = new URL(value); } catch { throw new Error("Invalid alert relay URL."); }
  if (url.username || url.password || url.search || url.hash || url.href.length > 1024 ||
      (url.protocol !== "https:" && !(local && url.protocol === "http:" && url.hostname === "127.0.0.1")))
    throw new Error("Alert relay URLs need HTTPS and no URL credentials, query, or fragment.");
  return url;
}

export function relayConfig(env) {
  const local = env.VIBE_ALERT_LOCAL_TEST === "1";
  const source = endpoint(env.VIBE_ALERT_WORKSPACE, local);
  if (!["/", prefix, prefix+"/"].includes(source.pathname))
    throw new Error("Use the workspace origin or its /env/staging/ path.");
  const staged = source.pathname !== "/";
  source.pathname = (staged ? prefix : "") + deliveryPath;
  const destination = endpoint(env.VIBE_ALERT_WEBHOOK, local);
  // Local-test mode guarantees both sides of the test stay on loopback.
  if (local && [source,destination].some(url => url.hostname !== "127.0.0.1"))
    throw new Error("Local alert testing only supports 127.0.0.1.");
  if (source.href === destination.href) throw new Error("Feed and webhook must differ.");
  const token = deliveryToken(env.VIBE_ALERT_FEED_TOKEN);
  const secret = env.VIBE_ALERT_SIGNING_SECRET;
  if (!token || !isToken(secret) || token === secret)
    throw new Error("Set distinct alert feed and HMAC credentials.");
  const accessId = env.VIBE_ALERT_ACCESS_CLIENT_ID;
  const accessSecret = env.VIBE_ALERT_ACCESS_CLIENT_SECRET;
  if ((accessId !== undefined || accessSecret !== undefined) &&
      (source.protocol !== "https:" || !isToken(accessId) || !isToken(accessSecret)))
    throw new Error("Set both Cloudflare Access credentials for an HTTPS feed.");
  if (!env.VIBE_ALERT_RELAY_STATE?.endsWith(".sqlite"))
    throw new Error("Set VIBE_ALERT_RELAY_STATE to a dedicated private .sqlite path.");
  return { source, destination, token, secret, accessId, accessSecret, staged,
    state: resolve(env.VIBE_ALERT_RELAY_STATE) };
}

async function bodyJSON(response) {
  if (!response.body || !/^application\/json\b/i.test(response.headers.get("content-type") ?? ""))
    throw new Error("Invalid alert feed response.");
  const reader = response.body.getReader();
  const chunks = [];
  let bytes = 0;
  try {
    for (;;) {
      const {done, value} = await reader.read();
      if (done) return JSON.parse(Buffer.concat(chunks, bytes).toString("utf8"));
      bytes += value.byteLength;
      if (bytes > feedLimitBytes) throw new Error("Alert feed exceeded its size limit.");
      chunks.push(value);
    }
  } finally {
    await reader.cancel().catch(() => {});
  }
}

function checkedFeed(feed, staged) {
  if (feed?.version !== 1 || !names.has(feed.environment) ||
      staged !== (feed.environment === "staging") ||
      !Array.isArray(feed.alerts) || feed.alerts.length > deliveryLimit)
    throw new Error("Invalid alert feed.");
  const unique = new Set();
  return feed.alerts.map(row => {
    const {id, incident, kind, detectedAt} = row ?? {};
    if (typeof id !== "string" || !/^[a-f0-9]{64}$/.test(id) || unique.has(id) ||
        typeof incident !== "string" || !/^[a-f0-9]{24}$/.test(incident) ||
        !["recurrence","rate_spike"].includes(kind) || !Number.isSafeInteger(detectedAt) || detectedAt <= 0)
      throw new Error("Invalid alert in feed.");
    unique.add(id);
    return {id, incident, kind, detectedAt};
  });
}

function stateDB(config, now) {
  mkdirSync(dirname(config.state), {recursive:true, mode:0o700});
  try { closeSync(openSync(config.state, "ax", 0o600)); }
  catch (err) { if (err.code !== "EEXIST") throw err; }
  const file = lstatSync(config.state);
  if (!file.isFile() || file.nlink !== 1 || (file.mode & 0o077))
    throw new Error("Alert relay state must be a private, regular file.");
  const db = new DatabaseSync(config.state);
  try {
    db.exec("PRAGMA busy_timeout=5000; PRAGMA secure_delete=ON; BEGIN IMMEDIATE;");
    const appId = db.prepare("PRAGMA application_id").get().application_id;
    if (appId === 0 && !db.prepare("SELECT 1 FROM sqlite_schema LIMIT 1").get()) {
      db.exec(`
        PRAGMA application_id=1447641665;
        CREATE TABLE relay (singleton INTEGER PRIMARY KEY CHECK(singleton=1), fingerprint TEXT NOT NULL, enabled_at INTEGER NOT NULL);
        CREATE TABLE delivery (id TEXT PRIMARY KEY, detected_at INTEGER NOT NULL, attempts INTEGER NOT NULL,
          due INTEGER NOT NULL, outcome TEXT NOT NULL CHECK(outcome IN ('pending','sent','failed')));
      `);
    } else if (appId !== 1447641665) {
      throw new Error("Use a dedicated alert relay state database.");
    }
    const key = createHash("sha256").update(JSON.stringify([config.source.href, config.destination.href])).digest("hex");
    db.prepare("INSERT OR IGNORE INTO relay VALUES(1,?,?)").run(key, now);
    const row = db.prepare("SELECT fingerprint,enabled_at FROM relay WHERE singleton=1").get();
    if (row.fingerprint !== key) throw new Error("Use separate state when changing feed or destination.");
    // Existing v1 rows have no payload. Only hydrate them from an authenticated
    // feed entry with the exact same ID and detection time.
    const columns = new Set(db.prepare("PRAGMA table_info(delivery)").all().map(row => row.name));
    for (const column of ["environment", "incident", "kind"]) {
      if (!columns.has(column)) db.exec("ALTER TABLE delivery ADD COLUMN " + column + " TEXT");
    }
    db.exec("CREATE INDEX IF NOT EXISTS delivery_pending ON delivery(outcome,due,detected_at,id)");
    const floor = now-deliveryWindowMs;
    const expired = db.prepare("SELECT count(*) AS count FROM delivery WHERE detected_at<=? AND outcome='pending'").get(floor).count;
    db.prepare("DELETE FROM delivery WHERE detected_at<=?").run(floor);
    db.exec("COMMIT");
    return {db, enabledAt:row.enabled_at, expired};
  } catch (error) {
    db.close();
    throw error;
  }
}

async function send(config, environment, alert, now) {
  const timestamp = String(Math.floor(now/1000));
  const body = JSON.stringify({version:1, environment, ...alert});
  const signature = createHmac("sha256",config.secret).update(timestamp + ":" + body).digest("hex");
  let res;
  try {
    res = await fetch(config.destination, {
      method:"POST", redirect:"manual", signal:AbortSignal.timeout(timeoutMs),
      headers: {"content-type":"application/json", "idempotency-key":alert.id,
        "x-vibe-timestamp":timestamp, "x-vibe-signature":"sha256="+signature}, body,
    });
  } catch {
    return {outcome:"pending"};
  }
  // Ignore and cancel the response body; it is neither logged nor followed.
  void res.body?.cancel().catch(() => {});
  if (res.ok) return {outcome:"sent"};
  const backoff = res.headers.get("retry-after");
  const retryMs = /^\d{1,8}$/.test(backoff ?? "") ? Math.min(900_000, Number(backoff)*1000) : 0;
  if ([408,425,429].includes(res.status) || res.status >= 500) return {outcome:"pending",retryMs};
  return {outcome:"failed"};
}

export async function runRelay(config, clock = Date.now) {
  const {db, enabledAt, expired} = stateDB(config, clock());
  try {
    const headers = {authorization:"Bearer "+config.token, accept:"application/json"};
    if (config.accessId) Object.assign(headers, {
      "cf-access-client-id":config.accessId, "cf-access-client-secret":config.accessSecret,
    });
    let res;
    try {
      res = await fetch(config.source, {headers,redirect:"manual",signal:AbortSignal.timeout(timeoutMs)});
    } catch { throw new Error("Alert feed network request failed."); }
    if (!res.ok) {
      void res.body?.cancel().catch(() => {});
      throw new Error("Alert feed returned HTTP "+res.status+".");
    }
    let feed;
    try { feed = await bodyJSON(res); } catch { throw new Error("Invalid or unreadable alert feed response."); }
    const alerts = checkedFeed(feed,config.staged);
    const now = clock();
    const floor = now-deliveryWindowMs;
    const environment = feed.environment;
    const eligible = alerts.filter(a => a.detectedAt > Math.max(enabledAt,floor) && a.detectedAt <= now);
    const summary = {attempted:0,sent:0,pending:0,failed:expired};
    // An authenticated feed is required every time, so revocation still
    // pauses delivery. A valid empty feed is not a revocation or a recovery.
    db.exec("BEGIN IMMEDIATE");
    try {
      const expire = db.prepare(`UPDATE delivery SET outcome='failed',due=0,environment=NULL,incident=NULL,kind=NULL
        WHERE outcome='pending' AND ((attempts>=? AND due<=?) OR (environment IS NOT NULL AND environment!=?))`);
      summary.failed += Number(expire.run(maxAttempts,now,environment).changes);
      const hydrate = db.prepare(`UPDATE delivery SET environment=?,incident=?,kind=?
        WHERE id=? AND detected_at=? AND outcome='pending' AND environment IS NULL`);
      for (const a of eligible) hydrate.run(environment,a.incident,a.kind,a.id,a.detectedAt);
      db.exec("COMMIT");
    } catch (error) {
      db.exec("ROLLBACK");
      throw error;
    }
    const ready = db.prepare(`SELECT id,incident,kind,detected_at AS detectedAt FROM delivery
      WHERE outcome='pending' AND due<=? AND attempts<? AND detected_at>? AND detected_at<=? AND environment=?
      ORDER BY due,detected_at,id LIMIT ?`).all(now,maxAttempts,floor,now,environment,maxPerRun);
    const claimRetry = db.prepare(`UPDATE delivery SET attempts=attempts+1,due=?
      WHERE id=? AND outcome='pending' AND due<=? AND attempts<? AND detected_at>? AND detected_at<=? AND environment=?
      RETURNING attempts,incident,kind,detected_at AS detectedAt`);
    const insert = db.prepare(`INSERT INTO delivery (id,detected_at,attempts,due,outcome,environment,incident,kind)
      SELECT ?,?,1,?,'pending',?,?,?
      WHERE (SELECT count(*) FROM delivery WHERE outcome='pending') < ?
      ON CONFLICT(id) DO NOTHING RETURNING attempts,incident,kind,detected_at AS detectedAt`);
    const finish = db.prepare(`UPDATE delivery SET outcome=?,due=?,
      environment=CASE WHEN ?='pending' THEN environment END,
      incident=CASE WHEN ?='pending' THEN incident END,kind=CASE WHEN ?='pending' THEN kind END
      WHERE id=? AND attempts=? AND outcome='pending'`);
    for (const [candidates,retry] of [[ready,true],[eligible,false]]) {
      for (const a of candidates) {
        if (summary.attempted >= maxPerRun) break;
        const at = clock();
        if (a.detectedAt <= at-deliveryWindowMs || a.detectedAt > at) continue;
        // Persist the exact minimal envelope and a lease before I/O. The
        // receiver's idempotency key is unchanged after ambiguous delivery.
        const row = retry ? claimRetry.get(at+30_000,a.id,at,maxAttempts,at-deliveryWindowMs,at,environment) :
          insert.get(a.id,a.detectedAt,at+30_000,environment,a.incident,a.kind,deliveryLimit);
        if (!row) continue;
        summary.attempted++;
        const {attempts,incident,kind,detectedAt} = row;
        const result = await send(config,environment,{id:a.id,incident,kind,detectedAt},at);
        const outcome = result.outcome === "pending" && attempts >= maxAttempts ? "failed" : result.outcome;
        const due = outcome === "pending" ? clock()+Math.max(60_000 * 2**(attempts-1),result.retryMs ?? 0) : 0;
        finish.run(outcome,due,outcome,outcome,outcome,a.id,attempts);
        if (outcome !== "pending") summary[outcome]++;
      }
    }
    summary.pending = db.prepare("SELECT count(*) AS count FROM delivery WHERE outcome='pending'").get().count;
    return summary;
  } catch (error) {
    if (expired) throw new Error("Alert relay stopped; " + expired + " pending deliveries expired without acknowledgement.",
      {cause:error});
    throw error;
  } finally { db.close(); }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    if (process.argv.length !== 2) throw new Error("Usage: node --env-file=private.env scripts/alert-relay.js");
    const result = await runRelay(relayConfig(process.env));
    console.log(JSON.stringify(result));
    if (result.failed || result.pending) process.exitCode = 2;
  } catch (error) {
    // Do not include response contents, request headers, URLs, or exceptions from I/O.
    const message = /^(Use |Set |Invalid |Local |Feed |Alert |Usage:)/.test(error.message)
      ? error.message : "Alert relay failed; check private state and configuration.";
    console.error(message);
    process.exitCode = 1;
  }
}
