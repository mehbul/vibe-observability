import test from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { readFileSync } from "node:fs";
import { pinEvidence } from "../src/evidence-pin.js";
import { day, traceKey } from "../src/model.js";
import {
  matchApprovedTraceHint, readTraceMatchHint, traceMatchCandidatePlan,
} from "../src/imported-trace-match.js";

const now = 2_000_000_000_000;
const options = {days: 7};
const pinKey = "fixture-key";
const incident = "a".repeat(24);
const other = "b".repeat(24);
const raw = "D".repeat(32);
const unrelated = "e".repeat(32);
const trace = traceKey(raw);
const fixture = path => readFileSync(new URL("../migrations/" + path, import.meta.url), "utf8");

function workspace(t) {
  const db = new DatabaseSync(":memory:");
  t.after(() => db.close());
  db.exec(fixture("001-events.sql"));
  db.exec(fixture("015-event-trace-index.sql"));
  let seq = 0;
  const insert = (id, trace, occurred = now - 1) => db.prepare(
    "INSERT INTO events VALUES (?,?,?,'checkout','/health','http_error','1','GET',503,1,'[]',?,?,'digest')"
  ).run(String(++seq), id, trace, occurred, now);
  const run = plan => plan.result(plan.statements.map(([sql, params]) => db.prepare(sql).all(...params)));
  return {db, insert, run};
}

const detailPlan = id => ({
  statements: [["SELECT incident AS id,trace FROM events WHERE incident=? AND occurred>? ORDER BY occurred DESC,id LIMIT 12",
    [id, now - options.days * day]]],
  result: ([events]) => ({id, title: "Failure", events: events.map(({trace}) => ({trace: trace.slice(0,16)}))}),
});
const decorateSnapshot = detail => ({...detail, sources: []});
const match = (workspace, body = {traceId: raw}, run = workspace.run) =>
  matchApprovedTraceHint(body, {options, now, run, detailPlan, decorateSnapshot, pinKey});

test("exact trace match from one scoped database returns only the ordinary evidence pin", async t => {
  const production = workspace(t);
  const staging = workspace(t);
  production.insert(incident, trace);
  production.insert(incident, trace, now - 2);
  production.insert(other, traceKey(unrelated)); // same service, route and release
  staging.insert(other, trace);
  const actual = await match(production);
  const snapshot = decorateSnapshot(production.run(detailPlan(incident)));
  assert.deepEqual(actual, {state: "matched", incidentId: incident, evidenceVersion: pinEvidence(snapshot, pinKey)});
  assert.equal((await match(staging)).incidentId, other);
  assert.deepEqual(await match(production, {traceId: "1".repeat(32)}), {state: "no_exact_match"});
  assert.ok(!JSON.stringify(actual).includes(trace.slice(0,16)) && !JSON.stringify(actual).includes(raw));
  for (const bad of [{}, {traceId: "0".repeat(32)}, {traceId: raw, environment: "staging"},
    {traceId: trace}, {traceId: raw, route: "/health"}]) {
    assert.throws(() => readTraceMatchHint(bad), /Invalid trace ID|Unexpected or missing fields/);
  }
  const [[query, params]] = traceMatchCandidatePlan(trace, options, now).statements;
  const explain = production.db.prepare("EXPLAIN QUERY PLAN " + query).all(...params);
  assert.match(JSON.stringify(explain), /USING COVERING INDEX event_trace_incident/);
  assert.doesNotMatch(JSON.stringify(explain), /TEMP B-TREE|SCAN events/);
});

test("expired, ambiguous, capped and not-in-pinned-snapshot traces all stop safely", async t => {
  const expired = workspace(t);
  expired.insert(incident, trace, now - options.days * day);
  assert.deepEqual(await match(expired), {state: "no_exact_match"});

  const ambiguous = workspace(t);
  ambiguous.insert(incident, trace);
  ambiguous.insert(other, trace);
  assert.deepEqual(await match(ambiguous), {state: "no_exact_match"});

  const capped = workspace(t);
  for (let i = 0; i < 17; i++) capped.insert(incident, trace);
  assert.deepEqual(await match(capped), {state: "no_exact_match"});

  const hidden = workspace(t);
  hidden.insert(incident, trace, now - 100);
  for (let i = 1; i <= 12; i++) hidden.insert(incident, traceKey(unrelated), now - i);
  assert.deepEqual(await match(hidden), {state: "no_exact_match"});
});

test("a conflicting failure between lookup and snapshot is rejected", async t => {
  const target = workspace(t);
  target.insert(incident, trace);
  let calls = 0;
  const race = async plan => {
    const result = target.run(plan);
    if (++calls === 1) target.insert(other, trace);
    return result;
  };
  assert.deepEqual(await match(target, {traceId: raw}, race), {state: "no_exact_match"});
  assert.equal(calls, 2);
});
