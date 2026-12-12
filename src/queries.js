import { releaseTrafficStatement, describeReleaseTraffic, trafficPruneStatement } from "./release-traffic.js";
import { buildWaterfall, waterfallStatements } from "./waterfall.js";
import { releaseBaseline, releaseBaselineStatement } from "./release-baseline.js";
import { contextStatements, correlate } from "./signals.js";
import { lifecycleRead, describeLifecycle } from "./lifecycle.js";
import { cohortStatements, compareCohorts } from "./cohort.js";
// Each plan is executed in a single SQLite transaction, including on D1.
import {
  cases,
  day,
  hash,
  InputError,
  investigate,
  normalize,
} from "./model.js";
export function ingestPlan(value, options, now, graph = null) {
  const r = normalize(value, options.catalog, now, options.days);
  const legacy = hash(JSON.stringify(r));
  const digest = graph ? hash(JSON.stringify([legacy, graph])) : legacy;
  const statements = [
    [
      `INSERT INTO events(id,incident,trace,service,route,method,kind,release,status,duration,spans,occurred,received,digest,span_key,parent_key,start_us,end_us)
      SELECT ?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?
      WHERE (SELECT used FROM storage_meter WHERE id=1) < ?
        AND COALESCE((SELECT used FROM intake_budget WHERE bucket=?),0) < ?
      ON CONFLICT(id) DO NOTHING RETURNING id`,
      [
        r.id,
        r.incident,
        r.trace,
        r.service,
        r.route,
        r.method,
        r.kind,
        r.release,
        r.status,
        r.duration,
        r.spans,
        r.occurred,
        now,
        digest, graph?.span ?? null, graph?.parent ?? null, graph?.start ?? null, graph?.end ?? null,
        options.capacity,
        Math.floor(now / day),
        options.daily,
      ],
    ],
    ["SELECT digest FROM events WHERE id=?", [r.id]],
  ];
  function result([inserted, existing]) {
    if (!existing.length)
      throw new InputError("Workspace intake quota reached.", 429);
    if (existing[0].digest !== digest && !(graph && existing[0].digest === legacy))
      throw new InputError(
        "Event ID already used with different content.",
        409,
      );
    return { incident: r.incident, duplicate: !inserted.length };
  }
  return { statements, result };
}
export { overviewPlan } from "./catalog.js";
export function detailPlan(id, options, now) {
  const after = now - options.days * day;
  const statements = [
    [
      `SELECT id AS anchor,trace,occurred,release,status,duration,spans,service,route,method,kind
    FROM events WHERE incident=? AND occurred>? ORDER BY occurred DESC,id LIMIT 12`,
      [id, after],
    ],
    ...contextStatements(id, after),
    ...cohortStatements(id, after),
    ...lifecycleRead(id, after, now),
    releaseBaselineStatement(id, after),
    releaseTrafficStatement(id, after, now),
    ...waterfallStatements(id, after),
  ];
  function result([
    rows,
    logs,
    deployments,
    failures,
    successes,
    history,
    markers,
    releaseRows,
    trafficRows,
    ...waterfallRows
  ]) {
    if (!rows.length)
      throw new InputError("Incident unavailable or expired.", 404);
    const events = rows.map(({ anchor, ...r }, i) => ({
      ...r,
      trace: r.trace.slice(0, 16),
      ref: "E" + (i + 1),
      spans: JSON.parse(r.spans),
    }));
    const context = correlate(logs, deployments, successes, events[0]);
    const baseline = releaseBaseline(releaseRows, context, events[0]);
    const traffic = describeReleaseTraffic(trafficRows);
    const waterfall = buildWaterfall(...waterfallRows);
    return {
      id,
      ...(traffic ? { releaseTraffic: traffic } : {}),
      ...(waterfall ? { waterfall } : {}),
      ...(baseline ? { releaseBaseline: baseline } : {}),
      title: cases[events[0].kind],
      events,
      context,
      lifecycle: describeLifecycle(history, markers, events[0], rows[0].anchor),
      comparison: compareCohorts(events[0], after, failures, successes),
      ...investigate(events, context),
    };
  }
  return { statements, result };
}
export function pruneStatements(options, now, limit) {
  return [
    [
      "DELETE FROM events WHERE id IN (SELECT id FROM events WHERE occurred<=? ORDER BY occurred LIMIT ?)",
      [now - options.days * day, limit],
    ],
    [
      "DELETE FROM signals WHERE id IN (SELECT id FROM signals WHERE occurred<=? ORDER BY occurred LIMIT ?)",
      [now - options.days * day, limit],
    ],
    [
      "DELETE FROM incident_activity WHERE seq IN (SELECT seq FROM incident_activity WHERE changed<=? ORDER BY changed LIMIT ?)",
      [now - options.days * day, limit],
    ],
    trafficPruneStatement(options, now, limit),
    ["DELETE FROM trace_segments WHERE id IN (SELECT id FROM trace_segments WHERE occurred<=? ORDER BY occurred LIMIT ?)", [now - options.days * day, limit]],
    ["DELETE FROM intake_budget WHERE bucket < ?", [Math.floor(now / day)]],
  ];
}
