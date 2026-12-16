import { releaseTrafficStatement, describeReleaseTraffic } from "./release-traffic.js";
import { day, hash } from "./model.js";
import { describeLifecycle, lifecycleRead } from "./lifecycle.js";

export const alertPolicy = Object.freeze({
  cooldownMs: 30 * 60_000, minimumRequests: 100, minimumServerErrors: 5,
  minimumIncreasePoints: 5, minimumFactor: 2, scanBatch: 6, feedLimit: 25,
});
const rowsPlan = (statements) => ({ statements, result: (rows) => rows });
const groupId = (...parts) => hash(JSON.stringify(parts));

// Only complete producer-reported counters qualify. Never substitute the
// retained incident sample count, sampled 2xx cohorts, or latency evidence.
export function spikeQualified(traffic, now) {
  if (traffic?.state !== "compared" || !Number.isSafeInteger(traffic.deployment)
      || traffic.previousRelease === traffic.release) return false;
  const { before: b, after: a, deployment } = traffic;
  if (![a, b].every(s => s?.coverage === "complete" && Number.isSafeInteger(s.requests)
    && s.requests >= alertPolicy.minimumRequests && Number.isSafeInteger(s.serverErrors)
    && s.serverErrors >= 0 && s.serverErrors <= s.requests
    && Number.isSafeInteger(s.from) && Number.isSafeInteger(s.to) && s.from < s.to)
    || b.to > deployment || a.from < deployment || a.to > now
    || a.to-a.from !== b.to-b.from || a.serverErrors < alertPolicy.minimumServerErrors) return false;
  const an = BigInt(a.requests), bn = BigInt(b.requests),
    ae = BigInt(a.serverErrors), be = BigInt(b.serverErrors);
  return (ae*bn - be*an)*100n >= BigInt(alertPolicy.minimumIncreasePoints)*an*bn
    && ae*bn >= BigInt(alertPolicy.minimumFactor)*be*an;
}

function candidate(kind, group, anchor, supportFrom, payload, row, qualifier = "") {
  return { kind, group, id: groupId(kind, group, anchor, qualifier), incident: row.id,
    anchor, supportFrom, payload: { ...payload, service: row.service, route: row.route, method: row.method } };
}
export function candidates(row, latest, history, markers, traffic, now) {
  if (!latest || latest.occurred > now) return [];
  const recurrence = describeLifecycle(history, markers, { ...latest, ref:"E1" }, "").recurrence;
  const found = [];
  if (recurrence) {
    found.push(candidate("recurrence", groupId("recurrence", row.id), recurrence.deployedAt,
      history[0].changed, { previousRelease: recurrence.previousRelease, release: recurrence.release,
        failedAt: recurrence.failedAt, resolvedAt: history[0].changed }, row, history[0].revision));
  }
  if (spikeQualified(traffic, now)) {
    const { scope, before, after, previousRelease, release, deployment } = traffic;
    // Different incident kinds on the same endpoint can point to the same
    // measured spike. Anchor to the endpoint and deployment, not the incident.
    if (scope.service !== row.service || scope.method !== row.method || scope.route !== row.route
        || release !== latest.release) return found;
    const onlyTotals = ({ from,to,requests,serverErrors }) => ({ from,to,requests,serverErrors });
    found.push(candidate("rate_spike", groupId("rate_spike", scope.service, scope.method, scope.route),
      deployment, before.from, { previousRelease, release, before: onlyTotals(before),
        after: onlyTotals(after) }, row));
  }
  return found;
}
function admit(a, now) {
  const cool = alertPolicy.cooldownMs;
  // D1 batch/SQLite transaction serializes admission. The cap also rejects old
  // episodes behind a full inbox instead of endlessly ejecting/reinserting them.
  return [`INSERT OR IGNORE INTO regression_alerts(id,incident,kind,group_id,anchor,observed,support_from,payload)
    SELECT ?,?,?,?,?,?,?,? WHERE EXISTS(SELECT 1 FROM incident_catalog WHERE id=?)
      AND NOT EXISTS(SELECT 1 FROM regression_alerts WHERE group_id=? AND anchor>? AND anchor<?)
      AND NOT EXISTS(SELECT 1 FROM regression_alerts WHERE (anchor,id)>(?,?) LIMIT 1 OFFSET 255)`,
    [a.id,a.incident,a.kind,a.group,a.anchor,now,a.supportFrom,JSON.stringify(a.payload),
      a.incident,a.group,a.anchor-cool,a.anchor+cool,a.anchor,a.id]];
}

// Called only by the private workspace maintenance loop or an explicit local
// maintenance test. Reader GETs never trigger a write, network send or job.
export async function refreshRegressionAlerts(run, options, now, rates = { statement: releaseTrafficStatement, describe: describeReleaseTraffic }) {
  const after = now - options.days * day;
  const [[cursor]] = await run(rowsPlan([
    ["SELECT last_seen AS lastSeen,incident FROM alert_scan_cursor WHERE singleton=1", []],
  ]));
  const scanFloor = Math.max(after, now-day);
  const [page] = await run(rowsPlan([[
    `SELECT id,service,method,route,lastSeen FROM incident_catalog INDEXED BY catalog_recency
      WHERE lastSeen>? ${cursor ? "AND (lastSeen,id)<(?,?)" : ""}
      ORDER BY lastSeen DESC,id DESC LIMIT ?`,
    [scanFloor,...(cursor ? [cursor.lastSeen,cursor.incident] : []),alertPolicy.scanBatch+1],
  ]]));
  const batch = page.slice(0, alertPolicy.scanBatch);
  const writes = [];
  if (batch.length) {
    const width = rates ? 4 : 3;
    const all = await run(rowsPlan(batch.flatMap(row => [
      ["SELECT release,occurred FROM events WHERE incident=? AND occurred>? ORDER BY occurred DESC,id LIMIT 1", [row.id,after]],
      ...lifecycleRead(row.id, after, now),
      ...(rates ? [rates.statement(row.id, after, now)] : []),
    ])));
    for (const [i, row] of batch.entries()) {
      const [latest, history, markers, traffic] = all.slice(i*width, (i+1)*width);
      for (const a of candidates(row, latest[0], history, markers, rates?.describe(traffic), now))
        if (a.supportFrom > after) writes.push(admit(a, now));
    }
  }
  writes.unshift(["DELETE FROM regression_alerts WHERE support_from<=?",[after]]);
  if (page.length > batch.length) {
    const last = batch.at(-1);
    writes.push(["INSERT OR REPLACE INTO alert_scan_cursor VALUES(1,?,?)", [last.lastSeen,last.id]]);
  } else if (cursor) writes.push(["DELETE FROM alert_scan_cursor WHERE singleton=1", []]);
  await run(rowsPlan(writes), true);
  return { examined:batch.length, more:page.length > batch.length };
}

// Measure current pressure, not historical completeness. Reading a cursor
// cannot establish that a particular group was checked, or when cron ran.
const hourlyPasses = 24;
// Cap the pressure read at the first group beyond a nominal Worker sweep (577).
// Keep the old small sample for Node; it deliberately cannot prove overload.
const passesPerDay = { hourly: hourlyPasses, quarter_hour: hourlyPasses * 4, minute: hourlyPasses * 60 };
const coverageLimit = schedule => (schedule === "quarter_hour" ? passesPerDay.quarter_hour : hourlyPasses) * alertPolicy.scanBatch + 1;
function coverageStatement(after, now, limit) {
  const floor = Math.max(after, now - day);
  return [`SELECT
    (SELECT COUNT(*) FROM (
      SELECT 1 FROM incident_catalog INDEXED BY catalog_recency WHERE lastSeen>?
      ORDER BY lastSeen DESC,id DESC LIMIT ?
    )) AS active,
    EXISTS(SELECT 1 FROM alert_scan_cursor WHERE singleton=1 AND last_seen>?) AS continuation,
    EXISTS(SELECT 1 FROM incident_catalog INDEXED BY catalog_recency
      WHERE lastSeen>? AND lastSeen<=?) AS older`,
    [floor, limit, floor, after, floor]];
}

function scanCoverage({active, continuation, older}, nominalPassesPerDay, limit) {
  const minimumPasses = Math.ceil(active / alertPolicy.scanBatch);
  const state = minimumPasses > nominalPassesPerDay ? "over_nominal_capacity" :
    continuation ? "continuation_saved" :
    minimumPasses > 1 ? "multiple_scans_needed" :
    !active && older ? "outside_window" : "unverified";
  return {
    state, assurance: "best_effort", windowMs: day, nominalPassesPerDay,
    activeGroupLowerBound: active, countCapped: active === limit, minimumPasses,
    continuationSaved: Boolean(continuation), hasOlderRetainedGroups: Boolean(older),
  };
}

export function alertFeedPlan(options, now, schedule = "minute") {
  const after = now - options.days * day;
  const limit = coverageLimit(schedule);
  return { statements: [[`SELECT id,incident,kind,anchor AS deployedAt,observed AS detectedAt,payload
      FROM regression_alerts WHERE support_from>? ORDER BY anchor DESC,id DESC LIMIT ?`,
    [after,alertPolicy.feedLimit+1]], coverageStatement(after, now, limit)],
    result: ([rows, [pressure]]) => ({
      coverage: scanCoverage(pressure, passesPerDay[schedule] ?? passesPerDay.minute, limit),
      alerts:rows.slice(0,alertPolicy.feedLimit).map(({payload,...a}) => ({...a,...JSON.parse(payload)})),
      hasMore:rows.length> alertPolicy.feedLimit, policy:alertPolicy,
    }) };
}
