import test from "node:test";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { mkdtempSync, rmSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startFixtureWorkspace } from "../scripts/fixture-workspace.js";
import { capture, captureDeployment, send } from "../src/sdk.js";
import { Store } from "../src/store.js";
import { config } from "../src/server.js";
import { transitionPlan } from "../src/lifecycle.js";
import { day } from "../src/model.js";

const token = () => randomBytes(32).toString("hex");
const catalog = JSON.parse(
  readFileSync(new URL("../fixtures/catalog.json", import.meta.url)),
);
const iso = (t) => new Date(t).toISOString();
const failure = (at, release = "v2.9.0") => ({
  ...capture({
    service: "checkout-api",
    route: "/checkout",
    method: "POST",
    kind: "timeout",
    status: 504,
    durationMs: 1000,
    release,
  }),
  occurredAt: iso(at),
});
const activation = (at, release = "v2.8.1", previousRelease = "v2.9.0") =>
  captureDeployment({
    service: "checkout-api",
    release,
    previousRelease,
    occurredAt: iso(at),
  });
const change = (state, status) => ({
  status,
  revision: state.revision,
  anchor: state.anchor,
});
const opts = (token) => ({
  headers: { Authorization: "Bearer " + token },
  redirect: "error",
});
function post(url, token, data, extra = {}) {
  return fetch(url, {
    method: "POST",
    headers: {
      Authorization: "Bearer " + token,
      "Content-Type": "application/json",
      "X-Vibe-Operator": "1",
      ...extra,
    },
    body: JSON.stringify(data),
  });
}

test("real private entry: three disjoint roles, stale snapshots, one winner and durable status", async (t) => {
  const folder = mkdtempSync(join(tmpdir(), "vibe-lifecycle-"));
  t.after(() => rmSync(folder, { force: true, recursive: true }));
  const path = join(folder, "state.sqlite"),
    operator = token();
  let ws = await startFixtureWorkspace(path, {
    modelEnv: { VIBE_OPERATOR_TOKEN: operator },
  });
  t.after(async () => ws.close());
  const { incident: id } = await send(
    ws.url,
    ws.write,
    failure(Date.now() - 100),
  );
  const base = () => ws.url + "/api/v1/incidents/" + id;
  const read = async () => (await fetch(base(), opts(ws.read))).json();
  let d = await read();
  assert.equal(d.operatorActions, true);
  assert.equal(d.lifecycle.status, "open");
  const action = change(d.lifecycle, "resolved");
  for (const credential of ["", ws.read, ws.write])
    assert.equal(
      (await post(base() + "/status", credential, action)).status,
      401,
    );
  for (const headers of [
    { "X-Vibe-Operator": "" },
    { Origin: "https://elsewhere.invalid" },
    { "Sec-Fetch-Site": "same-site" },
  ])
    assert.equal(
      (await post(base() + "/status", operator, action, headers)).status,
      403,
    );
  assert.equal(
    (
      await post(base() + "/status", operator, {
        ...action,
        note: "not accepted",
      })
    ).status,
    400,
  );
  assert.equal((await fetch(base(), opts(operator))).status, 401);
  assert.equal(
    (await post(ws.url + "/api/v1/events", operator, failure(Date.now())))
      .status,
    401,
  );
  assert.equal(
    (
      await post(base() + "/status", operator, action, {
        "Content-Type": "text/plain",
      })
    ).status,
    415,
  );
  // A later event invalidates the action even when no operator changed status.
  await send(ws.url, ws.write, failure(Date.now()));
  assert.equal((await post(base() + "/status", operator, action)).status, 409);
  const current = change((await read()).lifecycle, "resolved");
  const race = await Promise.all([
    post(base() + "/status", operator, current),
    post(base() + "/status", operator, current),
  ]);
  assert.deepEqual(race.map((r) => r.status).sort(), [200, 409]);
  d = await read();
  assert.equal(d.lifecycle.status, "resolved");
  assert.equal(d.lifecycle.history.length, 1);
  const inbox = await (
    await fetch(ws.url + "/api/v1/incidents", opts(ws.read))
  ).json();
  assert.equal(inbox.incidents[0].lifecycleStatus, "resolved");
  const bundle = await (await fetch(base() + "/bundle", opts(ws.read))).text();
  assert(
    !bundle.includes(d.lifecycle.revision) &&
      !bundle.includes(d.lifecycle.anchor) &&
      !bundle.includes("lifecycle"),
  );
  await ws.close();
  ws = await startFixtureWorkspace(path); // no operator token: reads still work, all transitions denied.
  d = await read();
  assert.equal(d.lifecycle.status, "resolved");
  assert.equal(d.operatorActions, undefined);
  assert.equal(
    (await post(base() + "/status", operator, change(d.lifecycle, "open")))
      .status,
    403,
  );
});

test("post-resolution evidence: never infer deployment order from names or late, future, ambiguous or superseded signals", (t) => {
  let now = Date.now();
  const store = new Store(":memory:", { catalog, clock: () => now });
  t.after(() => store.db.close());
  const { incident: id } = store.ingest(failure(now - 5000));
  const status = () => store.detail(id).lifecycle;
  const apply = (s) =>
    store.execute(transitionPlan(id, change(status(), s), store, now), true);
  // A future timestamp already received before resolution is not a post-resolution observation.
  store.ingestSignal(activation(now + 2));
  apply("resolved");
  const resolved = now;
  now += 10;
  store.ingest(failure(now, "v2.8.1"));
  assert.equal(status().recurrence, null);
  // A deployment reported before resolution or not directly from the anchored release proves nothing.
  store.ingestSignal(activation(resolved - 100));
  assert.equal(status().recurrence, null);
  store.ingestSignal(activation(resolved + 3, "v2.8.1", "v2.8.0"));
  assert.equal(status().recurrence, null);
  now += 10;
  const deployed = now;
  store.ingestSignal(activation(now));
  const later = failure(now + 1, "v2.8.1");
  store.ingest(later);
  assert.equal(status().recurrence, null); // accepted clock skew is not evidence yet
  now += 2;
  const confirmed = status();
  assert.equal(confirmed.status, "resolved");
  assert.deepEqual(confirmed.recurrence, {
    ref: "E1",
    release: "v2.8.1",
    previousRelease: "v2.9.0",
    deployedAt: deployed,
    failedAt: deployed + 1,
  });
  assert.equal(store.ingest(later).duplicate, true);
  assert.deepEqual(status(), confirmed);
  // Same timestamp is ambiguous, and a later activation of something else supersedes the match.
  store.ingestSignal(activation(deployed, "v2.8.0"));
  assert.equal(status().recurrence, null);
  now += 10;
  store.ingestSignal(activation(now, "v2.8.0"));
  now += 10;
  store.ingest(failure(now, "v2.8.1"));
  assert.equal(status().recurrence, null);
  apply("open");
  assert.equal(status().status, "open");
  assert.equal(status().recurrence, null);
  assert.deepEqual(
    status().history.map((x) => x.status),
    ["open", "resolved"],
  );
});

test("history bounded to 12, logical and physical retention, resets after last evidence expires", (t) => {
  let now = Date.now();
  const s = new Store(":memory:", { catalog, days: 1, clock: () => now });
  t.after(() => s.db.close());
  const { incident: id } = s.ingest(failure(now));
  const detail = () => s.detail(id).lifecycle;
  for (let i = 0; i < 17; i++) {
    s.execute(
      transitionPlan(id, change(detail(), i % 2 ? "open" : "resolved"), s, now),
      true,
    );
  }
  assert.equal(detail().history.length, 12);
  assert.equal(
    s.db.prepare("SELECT count(*) n FROM incident_activity").get().n,
    12,
  );
  now += day - 10;
  s.ingest(failure(now));
  now += 11;
  assert.equal(detail().status, "open");
  assert.equal(detail().history.length, 0);
  s.prune();
  assert.equal(
    s.db.prepare("SELECT count(*) n FROM incident_activity").get().n,
    0,
  );
  s.execute(transitionPlan(id, change(detail(), "resolved"), s, now), true);
  now += day + 1;
  s.prune();
  assert.equal(
    s.db.prepare("SELECT count(*) n FROM incident_activity").get().n,
    0,
  );
  s.ingest(failure(now));
  assert.equal(detail().status, "open");
});

test("operator configuration is optional, independent and unavailable in demo", () => {
  const read = token(),
    write = token();
  for (const value of [read, write, "", "short"])
    assert.throws(
      () =>
        config(
          {
            VIBE_READ_TOKEN: read,
            VIBE_INGEST_TOKEN: write,
            VIBE_OPERATOR_TOKEN: value,
          },
          false,
        ),
      /distinct VIBE_OPERATOR_TOKEN/,
    );
  assert.equal(
    config({ VIBE_OPERATOR_TOKEN: read }, true).operatorToken,
    undefined,
  );
});
