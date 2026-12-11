import { day, InputError, methods, requireInput, shape } from "./model.js";

const minute = 60_000;
const minutes = 5;
const width = minute * minutes;
const number = (value, max) => Number.isSafeInteger(value) && value >= 0 && value <= max;

// One authoritative reporter must merge all replicas *before* publishing.
// The composite key is the idempotency key; bucket replacement is forbidden.
export function trafficPlan(value, options, now) {
  shape(value, ["service", "route", "method", "release", "minuteStart", "coverage", "totalRequests", "serverErrors"]);
  const { service, route, method, release, minuteStart, coverage, totalRequests, serverErrors } = value;
  requireInput(options.catalog.services.includes(service) && options.catalog.routes.includes(route) &&
    methods.includes(method) && options.catalog.releases.includes(release), "Use registered traffic dimensions.");
  const start = typeof minuteStart === "string" ? Date.parse(minuteStart) : NaN;
  requireInput(Number.isFinite(start) && new Date(start).toISOString() === minuteStart &&
    start % minute === 0 && start > now - options.days * day && start + minute <= now,
    "Use a closed UTC minute inside retention, in ISO format with milliseconds.");
  requireInput(["complete","partial"].includes(coverage) && number(totalRequests, 1_000_000_000) &&
    number(serverErrors, totalRequests), "Use final bounded request and HTTP 5xx counts.");
  const key = [service, route, method, release, start];
  return {
    statements: [
      [`INSERT INTO release_traffic(service,route,method,release,minute,coverage,requests,errors,received)
        SELECT ?,?,?,?,?,?,?,?,? WHERE (SELECT used FROM storage_meter WHERE id=1) < ?
          AND COALESCE((SELECT used FROM intake_budget WHERE bucket=?),0) < ?
        ON CONFLICT(service,route,method,release,minute) DO NOTHING RETURNING minute`,
        [...key,coverage,totalRequests,serverErrors,now,options.capacity,Math.floor(now/day),options.daily]],
      ["SELECT coverage,requests,errors FROM release_traffic WHERE (service,route,method,release,minute)=(?,?,?,?,?)",key],
    ],
    result([inserted, [row]]) {
      if (!row) throw new InputError("Workspace intake quota reached.", 429);
      if (row.coverage !== coverage || row.requests !== totalRequests || row.errors !== serverErrors)
        throw new InputError("Conflicting final counts for this release minute.", 409);
      return { type: "release-traffic", duplicate: !inserted.length };
    },
  };
}

// Half-open UTC windows. Drop the minute straddling the deploy. Read only
// the two matching PK ranges, never event/log cardinalities or sampled data.
export function releaseTrafficStatement(id, floor, now) {
  return [`WITH latest AS MATERIALIZED (
    SELECT service,route,method,release,occurred FROM events
    WHERE incident=? AND occurred>? ORDER BY occurred DESC,id LIMIT 1
  ), deploy AS MATERIALIZED (
    SELECT s.id,l.service,l.route,l.method,l.release AS observed,s.release,s.previous_release,s.occurred AS at,
      (s.occurred/60000)*60000 AS left_end,((s.occurred+59999)/60000)*60000 AS right_start
    FROM latest l CROSS JOIN signals s INDEXED BY deploy_context
    WHERE s.type='deployment' AND s.service=l.service AND s.occurred>?
      AND s.occurred BETWEEN l.occurred-86400000 AND l.occurred
    ORDER BY s.occurred DESC,s.id LIMIT 1
  ), marked AS MATERIALIZED (
    SELECT d.*, CASE WHEN d.left_end-? <= ? THEN 'retention'
      WHEN EXISTS (SELECT 1 FROM signals x INDEXED BY deploy_context
        WHERE x.type='deployment' AND x.service=d.service AND x.id<>d.id
          AND x.occurred >= d.left_end-? AND x.occurred < d.right_start+?) THEN 'overlap'
      ELSE 'eligible' END AS eligibility
    FROM deploy d WHERE d.release=d.observed
  ), wanted AS (
    SELECT 'before' AS side,previous_release AS label,left_end-? AS lo,left_end AS hi,service,route,method FROM marked WHERE eligibility='eligible'
    UNION ALL SELECT 'after',release,right_start,right_start+?,service,route,method FROM marked WHERE eligibility='eligible'
  )
  SELECT 'window' AS side,service,route,method,previous_release,release,at,left_end,right_start,eligibility,
    NULL AS minute,NULL AS coverage,NULL AS requests,NULL AS errors,? AS clock FROM marked
  UNION ALL
  SELECT w.side,NULL,NULL,NULL,NULL,NULL,NULL,NULL,NULL,NULL,t.minute,t.coverage,t.requests,t.errors,NULL
    FROM wanted w CROSS JOIN release_traffic t
    WHERE (t.service,t.route,t.method,t.release)=(w.service,w.route,w.method,w.label)
      AND t.minute>=w.lo AND t.minute<w.hi`,
    [id,floor,floor,width,floor,width,width,width,width,now]];
}

function side(rows, key, from, to, now) {
  const buckets = rows.filter((row) => row.side === key);
  const full = buckets.filter((row) => row.coverage === "complete");
  const ready = full.length === minutes && to <= now;
  const requests = ready ? full.reduce((n,row) => n + row.requests,0) : null;
  const serverErrors = ready ? full.reduce((n,row) => n + row.errors,0) : null;
  return {
    from, to, coverage: ready ? "complete" : buckets.length ? "partial" : "missing",
    completeMinutes: full.length, partialMinutes: buckets.length - full.length,
    missingMinutes: minutes - buckets.length, expectedMinutes: minutes,
    pending: to > now, requests, serverErrors,
    errorRate: requests > 0 ? serverErrors / requests : null,
  };
}
export function describeReleaseTraffic(rows) {
  const row = rows.find((r) => r.side === "window");
  if (!row) return undefined;
  const meta = { ref:"D1", scope:{ service:row.service, route:row.route, method:row.method },
    previousRelease:row.previous_release, release:row.release, deployment:row.at };
  if (row.eligibility !== "eligible")
    return { ...meta, state:"unavailable", reason:row.eligibility };
  const before = side(rows,"before",row.left_end-width,row.left_end,row.clock);
  const after = side(rows,"after",row.right_start,row.right_start+width,row.clock);
  return { ...meta, state:before.errorRate !== null && after.errorRate !== null ? "compared" : "insufficient", before, after };
}

export function trafficPruneStatement(options, now, limit) {
  return ["DELETE FROM release_traffic WHERE rowid IN (SELECT rowid FROM release_traffic WHERE minute<=? ORDER BY minute LIMIT ?)",
    [now - options.days * day, limit]];
}
