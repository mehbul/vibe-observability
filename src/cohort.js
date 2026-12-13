import { sampleBreakdowns } from "./dimensions.js";

const windowMs = 3_600_000;
const cap = 8;
const minimum = 3;

export function cohortStatements(id, after) {
  const anchor = `WITH latest AS MATERIALIZED (
    SELECT incident,service,release,route,method,occurred AS upper,max(?,occurred-?) AS lower FROM events
    WHERE incident=? AND occurred>? ORDER BY occurred DESC,id LIMIT 1
  )`;
  const args = [after + 1, windowMs, id, after, cap + 1];
  return [
    [
      `${anchor}
      SELECT f.status,f.duration,f.occurred,f.region,f.runtime
      FROM events AS f INDEXED BY incident_release_time
      WHERE (f.incident,f.release)=(SELECT incident,release FROM latest)
        AND f.occurred BETWEEN (SELECT lower FROM latest) AND (SELECT upper FROM latest)
      ORDER BY f.occurred DESC,f.id LIMIT ?`,
      args,
    ],
    [
      `${anchor}
      SELECT s.type,s.service,s.release,s.route,s.method,s.status,s.duration,s.occurred,s.region,s.runtime
      FROM signals AS s INDEXED BY success_context
      WHERE s.type='success'
        AND (s.service,s.release,s.route,s.method)=(SELECT service,release,route,method FROM latest)
        AND s.occurred BETWEEN (SELECT lower FROM latest) AND (SELECT upper FROM latest)
      ORDER BY s.occurred DESC,s.id LIMIT ?`,
      args,
    ],
  ];
}

function summarize(rows, prefix) {
  const samples = rows
    .slice(0, cap)
    .map(({ status, duration, occurred }, i) => ({
      ref: prefix + (i + 1),
      status,
      duration,
      occurred,
    }));
  return { samples, moreAvailable: rows.length > cap };
}

function median(samples) {
  const values = samples.map((sample) => sample.duration).sort((a, b) => a - b);
  const middle = Math.floor(values.length / 2);
  return values.length % 2
    ? values[middle]
    : (values[middle - 1] + values[middle]) / 2;
}

export function compareCohorts(latest, after, failures, successes) {
  const failed = summarize(failures, "F");
  const healthy = summarize(successes, "S");
  const comparable =
    failed.samples.length >= minimum && healthy.samples.length >= minimum;
  const { service, route, method, release, kind, occurred } = latest;
  return {
    scope: { service, route, method, release, failureKind: kind },
    window: { from: Math.max(after + 1, occurred - windowMs), to: occurred },
    cap,
    minimum,
    state: comparable ? "compared" : "insufficient",
    failed,
    healthy,
    breakdowns: sampleBreakdowns(failures, successes, cap, minimum),
    ...(comparable
      ? {
          medianMs: {
            failed: median(failed.samples),
            healthy: median(healthy.samples),
          },
        }
      : {}),
  };
}
