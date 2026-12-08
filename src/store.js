import { DatabaseSync } from "node:sqlite";
import { readFileSync } from "node:fs";
import {
  cases,
  day,
  hash,
  InputError,
  investigate,
  normalize,
} from "./model.js";

export class Store {
  constructor(
    path,
    {
      catalog,
      days = 7,
      daily = 10000,
      capacity = 30000,
      clock = Date.now,
    } = {},
  ) {
    Object.assign(this, { catalog, days, daily, capacity, clock });
    this.db = new DatabaseSync(path);
    this.db.exec(
      "PRAGMA busy_timeout=3000; PRAGMA journal_mode=WAL; PRAGMA secure_delete=ON; BEGIN IMMEDIATE",
    );
    try {
      const version = this.db.prepare("PRAGMA user_version").get().user_version;
      if (version > 1)
        throw new Error("Database was created by a newer version.");
      if (version === 0) {
        this.db.exec(
          readFileSync(
            new URL("../migrations/001-events.sql", import.meta.url),
            "utf8",
          ),
        );
        this.db.exec("PRAGMA user_version=1");
      }
      this.db.exec("COMMIT");
    } catch (error) {
      this.db.exec("ROLLBACK");
      this.db.close();
      throw error;
    }
    this.prune();
  }
  prune() {
    const now = this.clock();
    this.db
      .prepare("DELETE FROM events WHERE occurred <= ?")
      .run(now - this.days * day);
    this.db
      .prepare("DELETE FROM intake_budget WHERE bucket < ?")
      .run(Math.floor(now / day));
  }
  ingest(value) {
    const now = this.clock();
    const row = normalize(value, this.catalog, now, this.days);
    const digest = hash(JSON.stringify(row));
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const existing = this.db
        .prepare("SELECT digest FROM events WHERE id=?")
        .get(row.id);
      if (existing && existing.digest !== digest)
        throw new InputError(
          "Event ID already used with different content.",
          409,
        );
      if (!existing) {
        const bucket = Math.floor(now / day);
        const used =
          this.db
            .prepare("SELECT used FROM intake_budget WHERE bucket=?")
            .get(bucket)?.used ?? 0;
        if (
          used >= this.daily ||
          this.db.prepare("SELECT count(*) AS n FROM events").get().n >=
            this.capacity
        )
          throw new InputError("Workspace intake quota reached.", 429);
        this.db
          .prepare(
            `INSERT INTO events(id,incident,trace,service,route,method,kind,release,status,duration,spans,occurred,received,digest)
          VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
          )
          .run(
            row.id,
            row.incident,
            row.trace,
            row.service,
            row.route,
            row.method,
            row.kind,
            row.release,
            row.status,
            row.duration,
            row.spans,
            row.occurred,
            now,
            digest,
          );
        this.db
          .prepare(
            "INSERT INTO intake_budget VALUES (?,1) ON CONFLICT(bucket) DO UPDATE SET used=used+1",
          )
          .run(bucket);
      }
      this.db.exec("COMMIT");
      return { incident: row.incident, duplicate: Boolean(existing) };
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
  }
  overview() {
    const since = this.clock() - this.days * day;
    const rows = this.db
      .prepare(
        `SELECT incident AS id,service,route,method,kind,count(*) AS count,
      min(occurred) AS firstSeen,max(occurred) AS lastSeen FROM events WHERE occurred>?
      GROUP BY incident ORDER BY lastSeen DESC, id LIMIT 201`,
      )
      .all(since);
    const now = this.clock();
    const start = (Math.floor(now / 3600000) - 23) * 3600000;
    const hourly = Array(24).fill(0);
    for (const row of this.db
      .prepare(
        `SELECT CAST((occurred-?)/3600000 AS INTEGER) AS slot,count(*) AS n FROM events
      WHERE occurred>=? AND occurred<? GROUP BY slot`,
      )
      .all(start, start, start + day))
      hourly[row.slot] = row.n;
    return {
      incidents: rows
        .slice(0, 200)
        .map((r) => ({ ...r, title: cases[r.kind] })),
      hasMore: rows.length > 200,
      hourly,
      hourlyStart: start,
      retentionDays: this.days,
    };
  }
  detail(id) {
    const events = this.db
      .prepare(
        `SELECT trace,occurred,release,status,duration,spans,service,route,method,kind
      FROM events WHERE incident=? AND occurred>? ORDER BY occurred DESC,id LIMIT 12`,
      )
      .all(id, this.clock() - this.days * day)
      .map((r, i) => ({
        ...r,
        trace: r.trace.slice(0, 16),
        ref: "E" + (i + 1),
        spans: JSON.parse(r.spans),
      }));
    if (!events.length)
      throw new InputError("Incident unavailable or expired.", 404);
    return { id, title: cases[events[0].kind], events, ...investigate(events) };
  }
}
