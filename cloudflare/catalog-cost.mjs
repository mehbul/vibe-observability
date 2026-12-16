import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { Miniflare, convertV4MiniflareOptions } from "miniflare";
import { catalogFixture } from "../test/catalog-fixture.js";
import { detailPlan, ingestPlan, overviewPlan } from "../src/queries.js";
import { traceMatchCandidatePlan, traceMatchDetailPlan } from "../src/imported-trace-match.js";
import { normalize } from "../src/model.js";
import { signalPlan } from "../src/signals.js";
import { capture, captureSuccess } from "../src/sdk.js";
import { cohortStatements } from "../src/cohort.js";
import { deployRegistryPlan } from "../src/ci-provenance.js";
import { migrations } from "../src/store.js";
import { alertFeedPlan } from "../src/regression-alerts.js";

const miniflare = new Miniflare(
  convertV4MiniflareOptions({
    modules: true,
    script: "export default { fetch() { return new Response('ok'); } }",
    d1Databases: ["DB"],
    cf: false,
  }),
);
try {
  const db = await miniflare.getD1Database("DB");
  for (const name of migrations) {
    const sql = readFileSync(
      new URL("../migrations/" + name, import.meta.url),
      "utf8",
    );
    // Strip migration line comments before splitting so their semicolons
    // are not executable delimiters and trigger declarations start at a token.
    const statements = sql.replace(/^\s*--[^\n]*$/gm,"").match(
      /\s*(?:CREATE TRIGGER[\s\S]*?\nEND;|[^;]+;)/gi,
    );
    await db.batch(statements.map((statement) => db.prepare(statement.trim())));
  }
  const now = Date.now();
  const { catalog, inputs } = catalogFixture(now, 5000);
  const options = { catalog, days: 7, capacity: 5000, daily: 5000 };
  for (let start = 0; start < inputs.length; start += 100) {
    const statements = inputs.slice(start, start + 100).map((input) => {
      const [[sql, args]] = ingestPlan(input, options, now).statements;
      return db.prepare(sql).bind(...args);
    });
    await db.batch(statements);
  }
  const prior = await db.batch([
    db
      .prepare(
        "SELECT incident,count(*) AS n,max(occurred) AS latest FROM events WHERE occurred>? GROUP BY incident ORDER BY latest DESC,incident LIMIT 201",
      )
      .bind(now - 7 * 86400000),
    db
      .prepare(
        "SELECT occurred/3600000 AS slot,count(*) AS n FROM events WHERE occurred>=? GROUP BY slot",
      )
      .bind(now - 23 * 3600000),
  ]);
  const rowsRead = (result) =>
    result.reduce((n, row) => n + row.meta.rows_read, 0);
  async function page(params) {
    const plan = overviewPlan(options, now, new URLSearchParams(params), { includeIntake: true });
    const rows = await db.batch(
      plan.statements.map(([sql, args]) => db.prepare(sql).bind(...args)),
    );
    return {
      rows: rowsRead(rows),
      receiptRows: rows.at(-1).meta.rows_read,
      receiptWrites: rows.at(-1).meta.rows_written,
      result: plan.result(rows.map((r) => r.results)),
    };
  }
  const first = await page({});
  const second = await page({ cursor: first.result.nextCursor });
  const search = await page({ q: "legacy-checkout" });
  const miss = await page({ q: "absent-for-catalog-probe" });
  assert.equal(
    first.result.hourly.reduce((a, b) => a + b),
    5000,
  );
  assert.equal(first.result.intake.state, "full");
  assert.equal(first.result.intake.daily.used, 5000);
  assert.equal(first.result.intake.retained.used, 5000);
  assert.deepEqual(miss.result.intake, first.result.intake);
  assert.deepEqual(miss.result.telemetryReceipts, first.result.telemetryReceipts);
  assert.equal(first.result.telemetryReceipts.channels[0].state, "recent");
  assert.equal(first.receiptRows, 4);
  assert.equal(first.receiptWrites, 0);
  assert.equal(search.result.incidents.length, 16);
  assert.equal(miss.result.incidents.length, 0);
  assert(rowsRead(prior) >= 5000);
  assert(
    first.rows <= 100 &&
      second.rows <= 100 &&
      search.rows <= 300 &&
      miss.rows <= 300,
  );
  console.log(
    JSON.stringify({
      events: 5000,
      groups: 256,
      previous: rowsRead(prior),
      first: first.rows,
      next: second.rows,
      search: search.rows,
      miss: miss.rows,
    }),
  );
  const feed = alertFeedPlan(options, now, "quarter_hour");
  const feedRows = await db.batch(feed.statements.map(([sql, args]) => db.prepare(sql).bind(...args)));
  const { coverage } = feed.result(feedRows.map(row => row.results));
  assert.equal(coverage.state, "multiple_scans_needed");
  assert.equal(coverage.activeGroupLowerBound, 256);
  assert.equal(coverage.countCapped, false);
  assert(rowsRead(feedRows.slice(1)) <= 260);
  assert(feedRows.every(row => row.meta.rows_written === 0));
  console.log(JSON.stringify({ alertCoverageRows: rowsRead(feedRows.slice(1)) }));
  const trace = await db.prepare("SELECT trace,incident FROM events ORDER BY occurred DESC,id LIMIT 1").first();
  const lookup = traceMatchCandidatePlan(trace.trace, options, now);
  const lookupRows = await db.batch(lookup.statements.map(([sql, args]) => db.prepare(sql).bind(...args)));
  assert.equal(lookup.result(lookupRows.map(row => row.results)), trace.incident);
  assert(rowsRead(lookupRows) <= 32);
  const tracePlan = traceMatchDetailPlan(trace.trace, trace.incident, options, now, detailPlan);
  const traceRows = await db.batch(tracePlan.statements.map(([sql, args]) => db.prepare(sql).bind(...args)));
  assert.equal(tracePlan.result(traceRows.map(row => row.results))?.id, trace.incident);
  assert(rowsRead(traceRows.slice(0, 2)) <= 64); // additional lookup/witness, not the reused detail query
  console.log(JSON.stringify({exactTraceLookup: rowsRead(lookupRows), traceMatchOverhead: rowsRead(traceRows.slice(0,2))}));
  const target = inputs[0];
  const cohortOptions = {
    ...options,
    catalog: { ...catalog, releases: ["v1", "v2"] },
    daily: 20000,
    capacity: 20000,
  };
  const targetId = normalize(
    target,
    cohortOptions.catalog,
    now,
    options.days,
  ).incident;
  async function cohortReads() {
    const rows = await db.batch(
      cohortStatements(targetId, now - 7 * 86400000).map(([sql, args]) =>
        db.prepare(sql).bind(...args),
      ),
    );
    return {
      reads: rows.map((row) => row.meta.rows_read),
      lengths: rows.map((row) => row.results.length),
    };
  }
  const sparse = await cohortReads();
  const count = 4000;
  for (let offset = 0; offset < count; offset += 100) {
    const statements = [];
    for (let i = offset; i < offset + 100; i++) {
      const occurredAt = new Date(now - (i + 1) * 500).toISOString();
      const request = { ...target, occurredAt, release: i % 2 ? "v1" : "v2" };
      const failing = { ...capture(request), occurredAt };
      const healthy = captureSuccess({
        ...request,
        status: 200,
        durationMs: 70 + (i % 30),
      });
      for (const plan of [
        ingestPlan(failing, cohortOptions, now),
        signalPlan(healthy, cohortOptions, now),
      ]) {
        const [[sql, args]] = plan.statements;
        statements.push(db.prepare(sql).bind(...args));
      }
    }
    await db.batch(statements);
  }
  const dense = await cohortReads();
  assert.deepEqual(dense.lengths, [9, 9]);
  assert(dense.reads.every((reads) => reads <= 16));
  console.log(
    JSON.stringify({
      cohort: {
        addedFailures: count,
        addedSuccesses: count,
        sameReleasePerSide: count / 2,
        sparse,
        dense,
      },
    }),
  );

  const scope={service:"checkout-api",repository:"fixture/checkout"};
  const releases=Array.from({length:128},(_,i)=>"active-"+i);
  const registry=deployRegistryPlan(scope,{releases});
  const [[query,bind]]=registry.statements;
  await db.prepare(`INSERT INTO ci_deployments VALUES(?,'active-0',?,?,'[]')`)
    .bind(scope.service,scope.repository,"a".repeat(40)).run();
  const [small]=await db.batch([db.prepare(query).bind(...bind)]);
  await db.prepare(`WITH RECURSIVE generated(i) AS (VALUES(1) UNION ALL SELECT i+1 FROM generated WHERE i<4000)
    INSERT INTO ci_deployments SELECT ?,'archive-'||i,?,?,'[]' FROM generated`)
    .bind(scope.service,scope.repository,"b".repeat(40)).run();
  const [large]=await db.batch([db.prepare(query).bind(...bind)]);
  assert.equal(registry.result([large.results]).archived,4000);
  assert.equal(registry.result([large.results]).state,"storage_near_capacity");
  assert.equal(large.meta.rows_read,small.meta.rows_read);
  assert.ok(large.meta.rows_read<=260);
  console.log(JSON.stringify({registry:{archived:4000,rowsRead:large.meta.rows_read}}));
} finally {
  await miniflare.dispose();
}
