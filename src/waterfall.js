import { day, hash, identity, InputError } from "./model.js";

const spanLimit = 48,
  logLimit = 24,
  radius = 600000;
export function segmentPlan(item, options, now, g) {
  const { id, occurred } = identity(item, options.catalog, now, options.days);
  const data = [
    id,
    g.trace,
    g.span,
    g.parent,
    g.start,
    g.end,
    occurred,
    item.service,
    item.release,
    item.role,
    item.stage,
  ];
  const digest = hash(JSON.stringify(data));
  return {
    statements: [
      [
        `INSERT INTO trace_segments(id,trace,span_key,parent_key,start_us,end_us,occurred,service,release,role,stage,received,digest)
        SELECT ?,?,?,?,?,?,?,?,?,?,?,?,?
        WHERE (SELECT used FROM storage_meter WHERE id=1) < ?
          AND COALESCE((SELECT used FROM intake_budget WHERE bucket=?),0) < ?
        ON CONFLICT(id) DO NOTHING RETURNING id`,
        [
          ...data,
          now,
          digest,
          options.capacity,
          Math.floor(now / day),
          options.daily,
        ],
      ],
      ["SELECT digest FROM trace_segments WHERE id=?", [id]],
    ],
    result([inserted, existing]) {
      if (!existing.length)
        throw new InputError("Workspace intake quota reached.", 429);
      if (existing[0].digest !== digest)
        throw new InputError("Conflicting timing span.", 409);
      return { duplicate: !inserted.length };
    },
  };
}

const anchorSQL = `WITH e AS MATERIALIZED (SELECT trace,occurred FROM events
  WHERE incident=? AND occurred>? ORDER BY occurred DESC,id LIMIT 1)`;
const within = `x.trace=e.trace AND x.occurred>? AND x.occurred BETWEEN e.occurred-${radius} AND e.occurred+${radius}`;

// Each source gets its own indexed, bounded range seek. Fetch one extra to
// disclose clipping. No unbounded fan-out joins, recursion or raw attributes.
export function waterfallStatements(id, after) {
  const from = (table, where, projection, limit) => [
    `${anchorSQL} SELECT ${projection} FROM e CROSS JOIN ${table} AS x
      WHERE ${within} AND ${where} ORDER BY x.occurred,x.id LIMIT ${limit + 1}`,
    [id, after, after],
  ];
  const fields =
    "x.id, x.span_key AS span, x.parent_key AS parent, x.start_us AS start, x.end_us AS end, x.service,x.release";
  const http =
    fields + ", 'server' AS role,x.route,x.method,x.status,NULL AS stage";
  return [
    from("events", "x.span_key IS NOT NULL", http, spanLimit),
    from(
      "signals",
      "x.type='success' AND x.span_key IS NOT NULL",
      http,
      spanLimit,
    ),
    from(
      "trace_segments",
      "1",
      fields + ",x.role,NULL AS route,NULL AS method,NULL AS status,x.stage",
      spanLimit,
    ),
    from(
      "signals",
      "x.type='log'",
      "x.span_key AS span,x.service,x.release,x.stage,x.severity,x.code,x.occurred",
      logLimit,
    ),
  ];
}

export function buildWaterfall(failures, successes, segments, logRows) {
  // Sort ends first to match the per-source cap, then label by start time.
  const order = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
  const all = [...failures, ...successes, ...segments].sort(
    (a, b) => a.end - b.end || order(a.id, b.id),
  );
  if (!all.length) return null;
  const spans = all
    .slice(0, spanLimit)
    .sort((a, b) => a.start - b.start || b.end - a.end || order(a.id, b.id));
  const byKey = new Map(),
    parent = new Map(),
    warning = new Map();
  for (const s of spans) {
    if (!byKey.has(s.span)) byKey.set(s.span, []);
    byKey.get(s.span).push(s);
  }
  for (const s of spans) {
    if (!s.parent) continue;
    const targets = byKey.get(s.parent) ?? [];
    if (targets.length !== 1 || all.length > spanLimit) {
      // With a clipped list a hidden duplicate cannot be ruled out.
      warning.set(
        s,
        all.length > spanLimit
          ? "clipped"
          : targets.length
            ? "ambiguous"
            : "not_received",
      );
    } else parent.set(s, targets[0]);
  }
  // Remove all links involved in cycles, not legitimate descendants.
  for (const start of spans) {
    const seen = new Set();
    for (let node = start; node; node = parent.get(node)) {
      if (seen.has(node)) {
        let cursor = node;
        do {
          const next = parent.get(cursor);
          warning.set(cursor, "cycle");
          parent.delete(cursor);
          cursor = next;
        } while (cursor !== node);
        break;
      }
      seen.add(node);
    }
  }
  const first = Math.min(...spans.map((s) => s.start));
  const totalUs = Math.max(...spans.map((s) => s.end)) - first;
  const refs = new Map(spans.map((s, i) => [s, "W" + (i + 1)]));
  const logs = logRows.slice(0, logLimit).map((l) => {
    const matches = (byKey.get(l.span) ?? []).filter(
      (s) => s.service === l.service && s.release === l.release,
    );
    return {
      span:
        all.length <= spanLimit && matches.length === 1
          ? refs.get(matches[0])
          : null,
      service: l.service,
      release: l.release,
      occurred: l.occurred,
      stage: l.stage,
      severity: l.severity,
      code: l.code,
    };
  });
  const rows = [];
  const visit = (s, depth) => {
    const p = parent.get(s);
    rows.push({
      ref: refs.get(s),
      parent: p ? refs.get(p) : null,
      relation: p ? "observed" : (warning.get(s) ?? "root"),
      depth,
      offsetUs: s.start - first,
      durationUs: s.end - s.start,
      service: s.service,
      release: s.release,
      role: s.role,
      ...(s.route
        ? { route: s.route, method: s.method, status: s.status }
        : {}),
      ...(s.stage ? { stage: s.stage } : {}),
    });
    for (const child of spans)
      if (parent.get(child) === s) visit(child, depth + 1);
  };
  for (const s of spans) if (!parent.has(s)) visit(s, 0);
  return {
    spans: rows,
    logs,
    totalUs,
    radiusMs: radius,
    spansCapped: all.length > spanLimit,
    logsCapped: logRows.length > logLimit,
  };
}
