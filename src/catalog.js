import { cases, day, hash, InputError } from "./model.js";

const hourMs = 3600000;
const cursorPattern = /^([0-9]{1,16})\.([0-9a-f]{24})\.([0-9a-f]{12})$/;

export function catalogPage(params = new URLSearchParams()) {
  for (const key of params.keys()) {
    if (
      !["q", "limit", "cursor"].includes(key) ||
      params.getAll(key).length !== 1
    )
      throw new InputError("Unknown or repeated inbox parameter.");
  }
  const raw = params.get("q") ?? "";
  if (raw.length > 80)
    throw new InputError("Use a search term of at most 80 characters.");
  const q = raw.trim().toLowerCase();
  const limit = params.get("limit") ?? "25";
  if (!/^(?:[1-9][0-9]?|100)$/.test(limit))
    throw new InputError("Choose a page size between 1 and 100.");
  const qHash = hash(q).slice(0, 12);
  let after = null;
  if (params.has("cursor")) {
    const cursor = cursorPattern.exec(params.get("cursor"));
    if (
      !cursor ||
      cursor[3] !== qHash ||
      !Number.isSafeInteger(Number(cursor[1]))
    )
      throw new InputError("Invalid cursor for this search.");
    after = [Number(cursor[1]), cursor[2]];
  }
  return { q, qHash, limit: Number(limit), after };
}

// These are the same two counters checked by each intake transaction. Expired
// rows still occupy a slot until pruned. A lowered limit can be below current use.
function intakeSnapshot({ daily, capacity }, now, row) {
  if (![daily, capacity].every((n) => Number.isSafeInteger(n) && n > 0) ||
      ![row?.today, row?.stored].every((n) => Number.isSafeInteger(n) && n >= 0))
    return { state: "unknown", asOf: now };
  const remaining = Math.max(0, Math.min(daily - row.today, capacity - row.stored));
  const near = row.today >= 0.8 * daily || row.stored >= 0.8 * capacity;
  return {
    asOf: now,
    state: remaining === 0 ? "full" : near ? "near_limit" : "available",
    remaining,
    daily: { used: row.today, limit: daily, resetsAt: (Math.floor(now / day) + 1) * day },
    retained: { used: row.stored, limit: capacity },
  };
}

const receiptChannels = ["failures", "logs", "traces", "traffic"];
const minuteMs = 60000;
const recentMinutes = 15;

// Receipt freshness reports ingestion, not completeness, exporter health,
// traffic rate, service health, or whether a stream should exist.
function receiptSnapshot(now, rows) {
  const current = Math.floor(now / minuteMs);
  const byChannel = new Map(rows?.map(({channel, minute}) => [channel, minute]));
  return {
    asOf: now,
    recentMinutes,
    channels: receiptChannels.map((channel) => {
      const minute = byChannel.get(channel);
      if (minute === null) return { channel, state: "not_observed" };
      if (!Number.isSafeInteger(minute) || minute < 0 || minute > current)
        return { channel, state: "unavailable" };
      return {channel, state: current - minute < recentMinutes ? "recent" : "stale",
        receiptMinute: minute * minuteMs};
    }),
  };
}

export function overviewPlan(options, now, params, { includeIntake = false } = {}) {
  const { q, qHash, limit, after } = catalogPage(params);
  const cutoff = now - options.days * day;
  const predicates = ["lastSeen > ?"];
  const args = [cutoff];
  if (after) {
    predicates.push("(lastSeen,id) < (?,?)");
    args.push(...after);
  }
  if (q) {
    // Literal substring matching. Search only one summary per incident, even for
    // no-match queries; repeated samples contribute no extra search work.
    const searchable = ["id", "service", "route", "method", "kind"].map(
      (column) => `instr(lower(${column}),?) > 0`,
    );
    args.push(q, q, q, q, q);
    const kinds = Object.keys(cases).filter((kind) =>
      cases[kind].toLowerCase().includes(q),
    );
    if (kinds.length) {
      searchable.push(`kind IN (${kinds.map(() => "?").join(",")})`);
      args.push(...kinds);
    }
    predicates.push("(" + searchable.join(" OR ") + ")");
  }
  // Count expired events only if the visible summary actually straddles the
  // cutoff between sweeps. Keep those index probes outside the bounded page.
  const sql = `WITH page AS MATERIALIZED (
    SELECT * FROM incident_catalog WHERE ${predicates.join(" AND ")}
    ORDER BY lastSeen DESC,id DESC LIMIT ?
  )
  SELECT id,service,route,method,kind,lastSeen,
    COALESCE((SELECT status FROM incident_activity WHERE incident=page.id AND changed>? ORDER BY seq DESC LIMIT 1),'open') AS lifecycleStatus,
    CASE WHEN firstSeen > ? THEN count ELSE count - (
      SELECT count(*) FROM events WHERE incident=page.id AND occurred<=?
    ) END AS count,
    CASE WHEN firstSeen > ? THEN firstSeen ELSE (
      SELECT min(occurred) FROM events WHERE incident=page.id AND occurred>?
    ) END AS firstSeen
  FROM page ORDER BY lastSeen DESC,id DESC`;
  const startHour = Math.floor(now / hourMs) - 23;
  const statements = [
    [sql, [...args, limit + 1, cutoff, cutoff, cutoff, cutoff, cutoff]],
    [
      "SELECT hour,n FROM failure_hours WHERE hour BETWEEN ? AND ?",
      [startHour, startHour + 23],
    ],
  ];
  // Keep the counters in the page's read transaction, independent of search and
  // pagination. No telemetry scans, extra round trips, or writes on refresh.
  if (includeIntake) statements.push([
    `SELECT used AS stored,
      COALESCE((SELECT used FROM intake_budget WHERE bucket=?),0) AS today
      FROM storage_meter WHERE id=1`,
    [Math.floor(now / day)],
  ], ["SELECT channel, minute FROM telemetry_receipts", []]);
  function result([rows, bins, meters, receipts]) {
    const hourly = Array(24).fill(0);
    for (const { hour, n } of bins) hourly[hour - startHour] = n;
    const incidents = rows
      .slice(0, limit)
      .map((row) => ({ ...row, title: cases[row.kind] }));
    const last = incidents.at(-1);
    const hasMore = rows.length > limit;
    return {
      incidents,
      hasMore,
      nextCursor: hasMore ? `${last.lastSeen}.${last.id}.${qHash}` : null,
      hourly,
      hourlyStart: startHour * hourMs,
      retentionDays: options.days,
      ...(includeIntake ? {
        intake: intakeSnapshot(options, now, meters?.[0]),
        telemetryReceipts: receiptSnapshot(now, receipts),
      } : {}),
    };
  }
  return { statements, result };
}
