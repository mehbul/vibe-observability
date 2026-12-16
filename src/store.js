import { DatabaseSync } from "node:sqlite";
import { readFileSync } from "node:fs";
import {
  ingestPlan,
  overviewPlan,
  detailPlan,
  pruneStatements,
} from "./queries.js";
import { signalPlan } from "./signals.js";
export const migrations = [
  "001-events.sql",
  "002-meter.sql",
  "003-catalog.sql",
  "004-signals.sql",
  "005-cohort.sql",
  "006-lifecycle.sql",
  "007-environment.sql",
  "008-waterfall.sql",
  "009-release-traffic.sql",
  "010-ownership.sql",
  "011-regression-alerts.sql",
  "012-ci-provenance.sql",
  "013-sample-dimensions.sql",
  "014-ci-registry-capacity.sql",
  "015-event-trace-index.sql",
  "016-telemetry-receipts.sql",
  "017-log-recency.sql",
];

export class Store {
  constructor(
    path,
    {
      catalog,
      deploy,
      environment,
      days = 7,
      daily = 10000,
      capacity = 30000,
      clock = Date.now,
    } = {},
  ) {
    Object.assign(this, { catalog, deploy:deploy ? {service:deploy.service,repository:deploy.repository} : null, days, daily, capacity, clock });
    this.db = new DatabaseSync(path);
    try {
      this.db.exec(
        "PRAGMA busy_timeout=3000; PRAGMA journal_mode=WAL; PRAGMA secure_delete=ON;",
      );
      this.transaction(() => {
        let version = this.db.prepare("PRAGMA user_version").get().user_version;
        if (version > migrations.length)
          throw new Error("Database was created by a newer version.");
        for (const migration of migrations.slice(version)) {
          this.db.exec(
            readFileSync(
              new URL("../migrations/" + migration, import.meta.url),
              "utf8",
            ),
          );
          this.db.exec("PRAGMA user_version=" + ++version);
        }
        if (environment) {
          const scope = this.db.prepare("SELECT name FROM workspace_scope WHERE singleton=1").get();
          if (scope && scope.name !== environment)
            throw new Error("SQLite workspace scope does not match the configured environment.");
          if (!scope)
            this.db.prepare("INSERT INTO workspace_scope VALUES (1, ?)").run(environment);
        }
      }, true);
      this.prune();
    } catch (error) {
      this.db.close();
      throw error;
    }
  }
  transaction(fn, write = false) {
    this.db.exec(write ? "BEGIN IMMEDIATE" : "BEGIN");
    try {
      const result = fn();
      this.db.exec("COMMIT");
      return result;
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
  }
  execute(plan, write = false) {
    const rows = this.transaction(
      () =>
        plan.statements.map(([sql, params]) =>
          this.db.prepare(sql).all(...params),
        ),
      write,
    );
    return plan.result(rows);
  }
  ingest(value) {
    return this.execute(ingestPlan(value, this, this.clock()), true);
  }
  ingestSignal(value) {
    return this.execute(signalPlan(value, this, this.clock()), true);
  }
  overview(params, features) {
    return this.execute(overviewPlan(this, this.clock(), params, features));
  }
  detail(id) {
    return this.execute(detailPlan(id, this, this.clock()));
  }
  prune() {
    this.transaction(() => {
      for (const [sql, params] of pruneStatements(this, this.clock(), 100000))
        this.db.prepare(sql).run(...params);
    }, true);
  }
}
