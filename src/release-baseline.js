const limit = 8;
const minimum = 3;
const maxWindow = 900_000;

// All evidence is selected in the incident's existing D1/SQLite read batch.
// Match the last recorded deployment to E1; reject ties and nearby activations
// rather than silently mixing releases. Neither telemetry counts nor this
// sample are a denominator for production failure rates.
export function releaseBaselineStatement(id, after) {
  return [`
    WITH latest AS MATERIALIZED (
      SELECT service,release,route,method,occurred FROM events
      WHERE incident=? AND occurred>? ORDER BY occurred DESC,id LIMIT 1
    ), activation AS MATERIALIZED (
      SELECT s.id,s.service,s.release,s.previous_release,s.occurred AS at,
             l.release AS observed,l.route,l.method,min(?,l.occurred-s.occurred) AS width
      FROM latest l CROSS JOIN signals s INDEXED BY deploy_context
      WHERE s.type='deployment' AND s.service=l.service AND s.occurred>?
        AND s.occurred BETWEEN l.occurred-86400000 AND l.occurred
      ORDER BY s.occurred DESC,s.id LIMIT 1
    ), eligible AS MATERIALIZED (
      SELECT a.* FROM activation a
      WHERE a.release=a.observed AND a.width>0 AND a.at-a.width>?
        AND NOT EXISTS (
          SELECT 1 FROM signals x INDEXED BY deploy_context
          WHERE x.type='deployment' AND x.service=a.service
            AND x.occurred BETWEEN a.at-a.width AND a.at+a.width
            AND x.id<>a.id
        )
    ), earlier AS (
      SELECT s.id,s.status,s.duration,s.occurred
      FROM signals s INDEXED BY success_context
      WHERE s.type='success'
        AND (s.service,s.release,s.route,s.method)=(SELECT service,previous_release,route,method FROM eligible)
        AND s.occurred >= (SELECT at-width FROM eligible)
        AND s.occurred < (SELECT at FROM eligible)
      ORDER BY s.occurred DESC,s.id LIMIT ?
    ), later AS (
      SELECT s.id,s.status,s.duration,s.occurred
      FROM signals s INDEXED BY success_context
      WHERE s.type='success'
        AND (s.service,s.release,s.route,s.method)=(SELECT service,release,route,method FROM eligible)
        AND s.occurred > (SELECT at FROM eligible)
        AND s.occurred <= (SELECT at+width FROM eligible)
      ORDER BY s.occurred DESC,s.id LIMIT ?
    )
    SELECT 'window' AS side, at AS occurred, width AS duration, NULL AS status, NULL AS sampleId FROM eligible
    UNION ALL SELECT 'before',occurred,duration,status,id FROM earlier
    UNION ALL SELECT 'after',occurred,duration,status,id FROM later
  `, [id, after, maxWindow, after, after, limit + 1, limit + 1]];
}

function group(rows, side, prefix) {
  const matched = rows.filter((row) => row.side === side).sort(
    (a, b) => b.occurred - a.occurred || (a.sampleId < b.sampleId ? -1 : a.sampleId > b.sampleId ? 1 : 0),
  );
  return {
    samples: matched.slice(0, limit).map(({ occurred, duration, status }, i) => ({
      ref: prefix + (i + 1), occurred, duration, status,
    })),
    capped: matched.length > limit,
  };
}
function median(group) {
  const d = group.samples.map((row) => row.duration).sort((a, b) => a - b);
  return (d[Math.floor((d.length - 1) / 2)] + d[Math.floor(d.length / 2)]) / 2;
}
export function releaseBaseline(rows, context, evidence) {
  const marker = context.find((item) => item.type === "deployment");
  if (!marker) return undefined;
  const window = rows.find((row) => row.side === "window");
  if (!window) return { state: "unavailable", ref: marker.ref };
  const before = group(rows, "before", "B");
  const after = group(rows, "after", "A");
  const compared = before.samples.length >= minimum && after.samples.length >= minimum;
  return {
    state: compared ? "compared" : "insufficient",
    ref: marker.ref,
    scope: { service: evidence.service, route: evidence.route, method: evidence.method },
    previousRelease: marker.previousRelease,
    release: marker.release,
    window: { from: window.occurred - window.duration, deployment: window.occurred, to: window.occurred + window.duration },
    minimum,
    cap: limit,
    before,
    after,
    ...(compared ? { medianMs: { before: median(before), after: median(after) } } : {}),
  };
}
