import test from "node:test";
import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { once } from "node:events";
import { config, makeServer } from "../src/server.js";

const traceMatch = "/api/v1/imported-cases/trace-match";
const readToken = "reader-fixture".padEnd(40, "-");
const writeToken = "writer-fixture".padEnd(40, "-");
const read = {Authorization: "Bearer " + readToken};
const basicRead = {Authorization: "Basic " + btoa("viewer:" + readToken)};
const write = {Authorization: "Bearer " + writeToken};
const intent = {"X-Vibe-Trace-Match": "1"};

async function start(t, demo = false) {
  const options = config({VIBE_READ_TOKEN: readToken, VIBE_INGEST_TOKEN: writeToken}, demo);
  const server = makeServer({...options, path: ":memory:"});
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => new Promise(resolve => server.close(resolve)));
  return "http://127.0.0.1:" + server.address().port;
}
const post = (url, path, value, headers = {}) => fetch(url + path, {
  method: "POST", headers: {"Content-Type": "application/json", ...headers}, body: JSON.stringify(value),
});
const freshEvent = (traceId, extra = {}) => ({
  eventId: randomUUID(), traceId, occurredAt: new Date().toISOString(), kind: "timeout",
  service: "checkout-api", route: "/checkout", method: "GET", release: "v2.9.0",
  status: 504, durationMs: 50, spans: [{stage: "upstream", durationMs: 40, outcome: "error"}],
  ...extra,
});

test("Node trace correlation is explicit, reader-only, bounded to evidence and never emits a trace hint", async t => {
  const url = await start(t);
  const traceId = randomBytes(16).toString("hex");
  const hint = {traceId};
  const resolve = headers => post(url, traceMatch, hint, headers);
  assert.equal((await resolve(intent)).status, 401);
  assert.equal((await resolve({...write, ...intent})).status, 401);
  assert.equal((await resolve(read)).status, 403);
  for (const headers of [
    {Origin: "https://other.example"}, {Origin: "null"}, {"Sec-Fetch-Site": "same-site"},
    {"Sec-Fetch-Site": "cross-site", Origin: url},
  ]) {
    const denied = await resolve({...basicRead, ...intent, ...headers});
    assert.equal(denied.status, 403);
    assert.equal(denied.headers.has("Access-Control-Allow-Origin"), false);
  }
  const preflight = await fetch(url + traceMatch, {method: "OPTIONS", headers: {
    Origin: "https://other.example", "Access-Control-Request-Method": "POST",
    "Access-Control-Request-Headers": "x-vibe-trace-match",
  }});
  assert.equal(preflight.status, 405);
  assert.equal(preflight.headers.has("Access-Control-Allow-Origin"), false);
  assert.deepEqual(await (await resolve({...read, ...intent})).json(), {state: "no_exact_match"});
  const inval = await post(url, traceMatch, {traceId, release: "v2.9.0"}, {...read, ...intent});
  assert.equal(inval.status, 400);
  assert.ok(!(await inval.text()).includes(traceId));
  const saved = await post(url, "/api/v1/events", freshEvent(traceId), write);
  assert.equal(saved.status, 201);
  const {incident} = await saved.json();
  const detailPath = url + "/api/v1/incidents/" + incident;
  const detail = await (await fetch(detailPath, {headers: read})).json();
  const resolved = await resolve({...basicRead, ...intent, Origin: url, "Sec-Fetch-Site": "same-origin"});
  assert.equal(resolved.status, 200);
  assert.equal(resolved.headers.get("Cache-Control"), "no-store");
  assert.deepEqual(await resolved.json(), {state: "matched", incidentId: incident, evidenceVersion: detail.evidenceVersion});
  const pinned = {...read, "Vibe-Evidence-Version": detail.evidenceVersion};
  assert.equal((await fetch(detailPath, {headers: pinned})).status, 200);
  const duplicate = await post(url, "/api/v1/events", freshEvent(traceId, {route: "/search"}), write);
  assert.equal(duplicate.status, 201);
  assert.notEqual((await duplicate.json()).incident, incident);
  assert.deepEqual(await (await resolve({...read, ...intent})).json(), {state: "no_exact_match"});
});

test("fictional demo has no trace correlation endpoint", async t => {
  const url = await start(t, true);
  const unavailable = await post(url, traceMatch, {traceId: "1".repeat(32)}, {...read, ...intent});
  assert.equal(unavailable.status, 404);
});
