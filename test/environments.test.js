import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync, linkSync, symlinkSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { once } from "node:events";
import { randomBytes } from "node:crypto";
import { capture, captureDeployment, send, sendReleaseTraffic } from "../src/sdk.js";
import { config, makeServer } from "../src/server.js";

const token = () => randomBytes(32).toString("hex");
const failure = () => capture({
  service: "checkout-api", route: "/checkout", kind: "timeout", method: "POST",
  release: "v2.9.0", status: 504, durationMs: 200,
});
const get = (url, credential, extra = {}) =>
  fetch(url, {headers: {authorization: "Bearer " + credential, ...extra}});
const post = (url, credential, value, extra = {}) =>
  fetch(url, {
    method: "POST",
    headers: {authorization: "Bearer " + credential, "content-type": "application/json", ...extra},
    body: JSON.stringify(value),
  });
function environment(t) {
  const dir = mkdtempSync(join(tmpdir(), "vibe-scope-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const env = {
    VIBE_DB: join(dir, "production.sqlite"),
    VIBE_READ_TOKEN: token(), VIBE_INGEST_TOKEN: token(), VIBE_OPERATOR_TOKEN: token(),
    VIBE_STAGING_DB: join(dir, "staging.sqlite"),
    VIBE_STAGING_READ_TOKEN: token(), VIBE_STAGING_INGEST_TOKEN: token(),
    VIBE_STAGING_OPERATOR_TOKEN: token(),
  };
  return { dir, env, options: config(env, false) };
}

test("scoped startup fails closed on missing or shared credentials/files", (t) => {
  const { dir, env } = environment(t);
  assert.throws(() => config({ ...env, VIBE_STAGING_DB: undefined }, false), /separate SQLite/);
  assert.throws(() => config({ ...env, VIBE_STAGING_INGEST_TOKEN: undefined }, false), /distinct/);
  assert.throws(() => makeServer(config({
    ...env, VIBE_STAGING_READ_TOKEN: env.VIBE_INGEST_TOKEN,
  }, false)), /must not be shared/);
  assert.throws(() => makeServer(config({
    ...env, VIBE_STAGING_DB: env.VIBE_DB,
  }, false)), /different SQLite/);
  writeFileSync(env.VIBE_DB, "");
  linkSync(env.VIBE_DB, env.VIBE_STAGING_DB);
  assert.throws(() => makeServer(config(env, false)), /different SQLite/);
  assert.throws(() => makeServer(config({
    ...env, VIBE_STAGING_DB: env.VIBE_DB + "-wal",
  }, false)), /sidecars/);
  const link = join(dir, "dangling.sqlite");
  symlinkSync(join(dir, "missing.sqlite"), link);
  assert.throws(() => makeServer(config({
    ...env, VIBE_STAGING_DB: link,
  }, false)), /dangling/);
});

test("real loopback separates duplicate IDs, deploy evidence, credentials, and actions", async (t) => {
  const { options, env } = environment(t);
  const app = makeServer(options).listen(0, "127.0.0.1");
  await once(app, "listening");
  t.after(() => new Promise((done) => app.close(done)));
  const prod = "http://127.0.0.1:" + app.address().port + "/";
  const stage = prod + "env/staging/";
  const api = "api/v1/incidents";
  const r = env.VIBE_READ_TOKEN, sr = env.VIBE_STAGING_READ_TOKEN;
  const w = env.VIBE_INGEST_TOKEN, sw = env.VIBE_STAGING_INGEST_TOKEN;
  const event = failure();

  assert.equal((await get(stage, r)).status, 401);
  assert.equal((await get(prod, sr)).status, 401);
  const stageHtml = await get(stage, sr);
  assert.equal(stageHtml.status, 200);
  assert.match(await stageHtml.text(), /\.\/app\.js/);
  assert.equal((await get(stage + "app.js", sr)).status, 200);
  const unauthorized = await get(stage + api, r);
  assert.equal(unauthorized.status, 401);
  assert.match(unauthorized.headers.get("www-authenticate"), /Vibe staging/);
  assert.equal((await get(prod + "env/test/" + api, r)).status, 404);
  assert.equal((await post(stage + "api/v1/events", w, event)).status, 401);
  assert.equal((await post(prod + "v1/traces", sw, {})).status, 401);
  assert.deepEqual(await (await post(stage + "v1/traces", sw, {})).json(), {});

  const minuteStart = new Date(Math.floor(Date.now() / 60_000) * 60_000 - 120_000).toISOString();
  const counts = {
    service: "checkout-api", route: "/checkout", method: "POST", release: "v2.9.0",
    minuteStart, coverage: "complete", totalRequests: 100, serverErrors: 3,
  };
  await assert.rejects(sendReleaseTraffic(stage, w, counts), /HTTP 401/);
  assert.equal((await sendReleaseTraffic(stage, sw, counts)).duplicate, false);
  assert.equal((await sendReleaseTraffic(prod, w, counts)).duplicate, false);
  const staged = await send(stage, sw, event);
  assert.equal(staged.duplicate, false);
  const prodOverview = await (await get(prod + api, r)).json();
  assert.equal(prodOverview.environment, "production");
  assert.deepEqual(prodOverview.incidents, []);
  // Even a no-match search shows only this environment's intake, including traffic.
  const stageOverview = await (await get(stage + api + "?q=absent", sr)).json();
  assert.equal(prodOverview.intake.retained.used, 1);
  assert.equal(stageOverview.intake.retained.used, 2);
  assert.equal((await get(prod + api + "/" + staged.incident, r)).status, 404);
  await send(stage, sw, captureDeployment({
    service: "checkout-api", release: "v2.9.0", previousRelease: "v2.8.1",
    occurredAt: new Date(Date.parse(event.occurredAt) - 30000).toISOString(),
  }));
  const production = await send(prod, w, event);
  assert.equal(production.incident, staged.incident);
  assert.equal(production.duplicate, false);
  const stagedRoot = stage + api + "/" + staged.incident;
  const primaryRoot = prod + api + "/" + production.incident;
  const s = await (await get(stagedRoot, sr)).json();
  const p = await (await get(primaryRoot, r)).json();
  assert.equal(s.environment, "staging");
  assert.equal(s.context.some((row) => row.type === "deployment"), true);
  assert.equal(p.context.some((row) => row.type === "deployment"), false);
  assert.equal((await get(primaryRoot, r, {"vibe-evidence-version": s.evidenceVersion})).status, 409);

  const action = { status: "resolved", revision: s.lifecycle.revision, anchor: s.lifecycle.anchor };
  const intent = {"x-vibe-operator": "1"};
  assert.equal((await post(stagedRoot + "/status", env.VIBE_OPERATOR_TOKEN, action, intent)).status, 401);
  assert.equal((await post(stagedRoot + "/status", env.VIBE_STAGING_OPERATOR_TOKEN, action, intent)).status, 200);
  assert.equal((await (await get(primaryRoot, r)).json()).lifecycle.status, "open");
  assert.equal((await (await get(stagedRoot, sr)).json()).lifecycle.status, "resolved");
});

test("a previously used environment database cannot be swapped onto the other path", async (t) => {
  const { options, env } = environment(t);
  const app = makeServer(options).listen(0, "127.0.0.1");
  await once(app, "listening");
  await new Promise((done) => app.close(done));
  assert.throws(() => makeServer(config({
    ...env, VIBE_DB: env.VIBE_STAGING_DB, VIBE_STAGING_DB: env.VIBE_DB,
  }, false)), /scope does not match/);
});
