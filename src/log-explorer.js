import { day, InputError, severities } from "./model.js";

export const logReadBudget = 101;
const pageSize = 25;
const ttl = 10 * 60000;
const windows = new Map([["1h", 3600000], ["6h", 21600000], ["24h", day]]);
const enc = new TextEncoder();
const dec = new TextDecoder();
const pack = bytes => btoa(String.fromCharCode(...bytes)).replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/, "");
const unpack = value => Uint8Array.from(atob(value.replaceAll("-", "+").replaceAll("_", "/")), ch => ch.charCodeAt(0));
const cursorError = () => new InputError("Invalid or expired log page. Start a new search.");

export async function browseLogs(params, { now, options, run, secret, scope }) {
  for (const p of params.keys())
    if (!["window","service","severity","q","cursor"].includes(p) || params.getAll(p).length !== 1)
      throw new InputError("Unknown or repeated log filter.");
  const window = params.get("window") ?? "1h";
  const service = params.get("service") ?? "";
  const severity = params.get("severity") ?? "";
  const q = (params.get("q") ?? "").trim().toLowerCase();
  if (!windows.has(window) || (service && !options.catalog.services.includes(service)) ||
      (severity && !severities.includes(severity)) || q.length > 80)
    throw new InputError("Use a listed window, registered service, listed severity and up to 80 search characters.");
  const additionalData = enc.encode(JSON.stringify(["vibe.logs.v1",scope,window,service,severity,q]));
  let derived;
  const key = () => derived ??= crypto.subtle.digest("SHA-256", enc.encode("vibe.logs.v1\0" + secret))
    .then(raw => crypto.subtle.importKey("raw", raw, "AES-GCM", false, ["encrypt","decrypt"]));
  let until = now;
  let after;
  if (params.has("cursor")) {
    const cursor = params.get("cursor");
    try {
      if (!/^[A-Za-z0-9_-]{30,320}$/.test(cursor)) throw cursorError();
      const binary = unpack(cursor);
      if (pack(binary) !== cursor) throw cursorError();
      const clear = await crypto.subtle.decrypt({
        name: "AES-GCM", iv: binary.subarray(0,12), additionalData,
      }, await key(), binary.subarray(12));
      const [end, time, id] = JSON.parse(dec.decode(clear));
      if (!Number.isSafeInteger(end) || end > now || end <= now - ttl ||
          !Number.isSafeInteger(time) || time > end || typeof id !== "string" || !id || id.length > 128)
        throw cursorError();
      until = end;
      after = [time, id];
    } catch { throw cursorError(); }
  }
  const since = Math.max(until - windows.get(window), now - options.days * day);
  // A selective or empty search still reads at most 101 index candidates.
  const rows = await run({statements: [[
    `SELECT occurred,id,service,release,stage,severity,code
     FROM signals INDEXED BY log_recency WHERE type='log' AND occurred>? AND occurred<=?
     ${after ? "AND (occurred,id)<(?,?)" : ""}
     ORDER BY occurred DESC,id DESC LIMIT ?`, [since, until, ...(after ?? []), logReadBudget],
  ]], result: ([rows]) => rows});
  const results = [];
  let i = 0;
  for (; i < Math.min(rows.length, logReadBudget - 1) && results.length < pageSize; i++) {
    const {id: _, ...row} = rows[i];
    if (service && row.service !== service || severity && row.severity !== severity) continue;
    if (q && ![row.service,row.release,row.stage,row.code].some(v => v.toLowerCase().includes(q))) continue;
    results.push(row);
  }
  let nextCursor = null;
  if (i && i < rows.length) {
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const tail = rows[i - 1];
    const encrypted = new Uint8Array(await crypto.subtle.encrypt({
      name: "AES-GCM", iv, additionalData,
    }, await key(), enc.encode(JSON.stringify([until,tail.occurred,tail.id]))));
    nextCursor = pack([...iv,...encrypted]);
  }
  return { since, until, logs: results, nextCursor };
}
