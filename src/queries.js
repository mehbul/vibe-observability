// Each plan is executed in a single SQLite transaction, including on D1.
import {
  cases,
  day,
  hash,
  InputError,
  investigate,
  normalize,
} from "./model.js";
export function ingestPlan(value, options, now) {
  const r = normalize(value, options.catalog, now, options.days);
  const digest = hash(JSON.stringify(r));
  const statements = [
    [
      `INSERT INTO events(id,incident,trace,service,route,method,kind,release,status,duration,spans,occurred,received,digest)
      SELECT ?,?,?,?,?,?,?,?,?,?,?,?,?,?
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
        digest,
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
    if (existing[0].digest !== digest)
      throw new InputError(
        "Event ID already used with different content.",
        409,
      );
    return { incident: r.incident, duplicate: !inserted.length };
  }
  return { statements, result };
}
export function overviewPlan(options, now) {
  const start = (Math.floor(now / 3600000) - 23) * 3600000;
  const statements = [
    [
      `SELECT incident AS id,service,route,method,kind,count(*) AS count,min(occurred) AS firstSeen,max(occurred) AS lastSeen
      FROM events WHERE occurred>? GROUP BY incident ORDER BY lastSeen DESC,id LIMIT 201`,
      [now - options.days * day],
    ],
    [
      `SELECT CAST((occurred-?)/3600000 AS INTEGER) AS slot,count(*) AS n FROM events
      WHERE occurred>=? AND occurred<? GROUP BY slot`,
      [start, start, start + day],
    ],
  ];
  function result([rows, bins]) {
    const hourly = Array(24).fill(0);
    for (const { slot, n } of bins) hourly[slot] = n;
    return {
      incidents: rows
        .slice(0, 200)
        .map((r) => ({ ...r, title: cases[r.kind] })),
      hasMore: rows.length > 200,
      hourly,
      hourlyStart: start,
      retentionDays: options.days,
    };
  }
  return { statements, result };
}
export function detailPlan(id, options, now) {
  const statements = [
    [
      `SELECT trace,occurred,release,status,duration,spans,service,route,method,kind
    FROM events WHERE incident=? AND occurred>? ORDER BY occurred DESC,id LIMIT 12`,
      [id, now - options.days * day],
    ],
  ];
  function result([rows]) {
    if (!rows.length)
      throw new InputError("Incident unavailable or expired.", 404);
    const events = rows.map((r, i) => ({
      ...r,
      trace: r.trace.slice(0, 16),
      ref: "E" + (i + 1),
      spans: JSON.parse(r.spans),
    }));
    return { id, title: cases[events[0].kind], events, ...investigate(events) };
  }
  return { statements, result };
}
export function pruneStatements(options, now, limit) {
  return [
    [
      "DELETE FROM events WHERE id IN (SELECT id FROM events WHERE occurred<=? ORDER BY occurred LIMIT ?)",
      [now - options.days * day, limit],
    ],
    ["DELETE FROM intake_budget WHERE bucket < ?", [Math.floor(now / day)]],
  ];
}
