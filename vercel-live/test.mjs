import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { createServer } from "node:http";
import { once } from "node:events";
import { mkdtempSync, rmSync, readFileSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync, backup } from "node:sqlite";
import { Worker } from "node:worker_threads";
import { execFileSync } from "node:child_process";
import { createClient } from "@libsql/client";
import { makeHandler } from "./handler.mjs";
import { limits, migrate, migrations, prune, executePlan } from "./store.mjs";
import { ingestPlan, detailPlan, overviewPlan } from "../src/queries.js";
import { signalPlan } from "../src/signals.js";
import { day } from "../src/model.js";

const catalog = JSON.parse(
  readFileSync(new URL("../fixtures/catalog.json", import.meta.url), "utf8"),
);
const env = {
  VERCEL_ENV: "preview",
  VIBE_HOST_MODE: "durable-private-preview",
  VIBE_TURSO_URL: "libsql://synthetic.turso.io",
  VIBE_READ_TOKEN: "r".repeat(48),
  VIBE_INGEST_TOKEN: "w".repeat(48),
  VIBE_TURSO_READ_TOKEN: "a".repeat(48),
  VIBE_TURSO_WRITE_TOKEN: "b".repeat(48),
};
const now = Date.now();
const options = { ...limits, catalog };
const sample = (extra = {}) => ({
  eventId: randomUUID(),
  traceId: "12".repeat(16),
  service: "checkout-api",
  route: "/checkout",
  kind: "timeout",
  method: "POST",
  release: "v2.9.0",
  status: 504,
  durationMs: 412,
  spans: [],
  occurredAt: new Date(now).toISOString(),
  ...extra,
});
const client = (file) => createClient({ url: "file:" + file, timeout: 3000 });
const dir = (t) => {
  const x = mkdtempSync(join(tmpdir(), "vibe-host-test-"));
  t.after(() => rmSync(x, { force: true, recursive: true }));
  return x;
};
async function server(t, options) {
  const s = createServer(
    makeHandler({
      env: { ...env },
      catalog,
      clock: () => now,
      assets: () => Buffer.from("private fixture"),
      ...options,
    }),
  );
  s.listen(0, "127.0.0.1");
  await once(s, "listening");
  t.after(() => new Promise((resolve) => s.close(resolve)));
  return (path, token, method = "GET", data, other = {}) =>
    fetch("http://127.0.0.1:" + s.address().port + path, {
      method,
      headers: {
        ...(token ? { authorization: "Bearer " + token } : {}),
        ...(data ? { "content-type": "application/json" } : {}),
        ...other,
      },
      body: data ? JSON.stringify(data) : undefined,
    });
}

test("packaged function exposes no static files or credentials and denies every request without valid Preview scope", async (t) => {
  const pkg = new URL("./.vercel/output/", import.meta.url);
  execFileSync(process.execPath, ["build.mjs"], {
    cwd: new URL(".", import.meta.url),
    env: { ...process.env, VIBE_READ_TOKEN: "sentinel-secret-never-bundle" },
  });
  assert.deepEqual(readdirSync(pkg).sort(), ["config.json", "functions"]);
  const source = readFileSync(
    new URL("functions/workstation.func/handler.mjs", pkg),
    "utf8",
  );
  assert.ok(!source.includes("sentinel-secret-never-bundle"));
  assert.deepEqual(
    readdirSync(new URL("functions/workstation.func/private/", pkg)).sort(),
    [
      "app.js",
      "catalog.json",
      "import-sentry.html",
      "index.html",
      "investigation.js",
      "sentry-case.js",
      "saved-sentry-case.js",
      "imported-fix-proof.js",
      "sentry-import-ui.js",
      "sentry-import.css",
      "sources.json",
      "style.css",
      "waterfall-view.js",
    ],
  );
  const { default: handler } = await import(
    new URL("functions/workstation.func/handler.mjs", pkg)
  );
  const s = createServer(handler);
  s.listen(0, "127.0.0.1");
  await once(s, "listening");
  t.after(() => new Promise((r) => s.close(r)));
  const origin = "http://127.0.0.1:" + s.address().port;
  const before = { ...process.env };
  t.after(() => {
    for (const key of Object.keys(env))
      if (before[key] === undefined) delete process.env[key];
      else process.env[key] = before[key];
  });
  Object.assign(process.env, env, { VERCEL_ENV: "production" });
  for (const path of [
    "/",
    "/app.js",
    "/waterfall-view.js",
    "/import-sentry",
    "/sentry-case.js",
    "/saved-sentry-case.js",
    "/imported-fix-proof.js",
    "/private/catalog.json",
    "/workstation?__vibe_path=api/v1/incidents",
  ])
    assert.equal(
      (
        await fetch(origin + path, {
          headers: { authorization: "Bearer " + env.VIBE_READ_TOKEN },
        })
      ).status,
      404,
    );
  process.env.VERCEL_ENV = "preview";
  for (const path of [
    "/",
    "/style.css",
    "/api/v1/incidents",
    "/workstation?__vibe_path=app.js",
  ]) {
    const res = await fetch(origin + path);
    assert.equal(res.status, 401);
    assert.equal(res.headers.get("vercel-cdn-cache-control"), "no-store");
  }
  assert.equal(
    (
      await fetch(origin + "/workstation?__vibe_path=app.js", {
        headers: { authorization: "Bearer " + env.VIBE_READ_TOKEN },
      })
    ).status,
    200,
  );
});

test("invalid or overlapping secrets, maintenance credential, local URLs and wrong platform scopes fail closed without opening a client", async (t) => {
  const live = { ...env };
  let connections = 0;
  const req = await server(t, {
    env: live,
    client: () => {
      connections++;
      throw Error();
    },
  });
  for (const change of [
    { VERCEL_ENV: "development" },
    { VIBE_HOST_MODE: "" },
    { VIBE_TURSO_URL: "file:/tmp/nope" },
    { VIBE_TURSO_URL: "https://example.com" },
    { VIBE_TURSO_URL: "https://test.turso.io/?token=oops" },
    { VIBE_TURSO_READ_TOKEN: env.VIBE_INGEST_TOKEN },
    { VIBE_TURSO_MAINT_TOKEN: "fixture" },
    { VIBE_READ_TOKEN: "short" },
  ]) {
    const previous = { ...live };
    Object.assign(live, change);
    assert.equal(
      (await req("/api/v1/incidents", env.VIBE_READ_TOKEN)).status,
      404,
    );
    for (const k of Object.keys(change))
      if (k in previous) live[k] = previous[k];
      else delete live[k];
  }
  assert.equal(connections, 0);
});

test("private HTTP route uses distinct read/write clients; one instance reads another's committed ingest and rejects unsafe input", async (t) => {
  const file = join(dir(t), "cross.db");
  const db = client(file);
  await migrate(db);
  db.close();
  const seen = [];
  const open = ({ authToken }) => {
    seen.push(authToken);
    return client(file);
  };
  const one = await server(t, { client: open }),
    two = await server(t, { client: open });
  const r = env.VIBE_READ_TOKEN,
    w = env.VIBE_INGEST_TOKEN,
    record = sample(),
    path = "/api/v1/events";
  assert.equal((await one(path, r, "POST", record)).status, 401);
  assert.equal((await one("/api/v1/incidents", w)).status, 401);
  assert.equal(
    (await one(path, w, "POST", record, { origin: "https://other.invalid" }))
      .status,
    403,
  );
  assert.equal(
    (await one(path, w, "POST", { bad: "x".repeat(8500) })).status,
    413,
  );
  assert.equal(seen.length, 0);
  const first = await one(path, w, "POST", record);
  assert.equal(first.status, 201);
  const id = (await first.json()).incident;
  assert.equal((await two(path, w, "POST", record)).status, 200);
  assert.equal(
    (await one(path, w, "POST", { ...record, durationMs: 415 })).status,
    409,
  );
  assert.equal(
    (await (await two("/api/v1/incidents", r)).json()).incidents.length,
    1,
  );
  assert.deepEqual(seen, [
    env.VIBE_TURSO_WRITE_TOKEN,
    env.VIBE_TURSO_WRITE_TOKEN,
    env.VIBE_TURSO_WRITE_TOKEN,
    env.VIBE_TURSO_READ_TOKEN,
  ]);
  assert.equal(
    (await two("/api/v1/incidents/" + id + "/bundle", r)).status,
    200,
  );
  const detail = await (await two("/api/v1/incidents/" + id, r)).json();
  assert.equal(detail.comparison.state, "insufficient");
  assert.equal(
    (await two("/v1/traces", w, "POST", { resourceSpans: [] })).status,
    200,
  );
  assert.equal(
    (await two("/v1/logs", w, "POST", { resourceLogs: [] })).status,
    200,
  );
  assert.equal((await two("/private/sources.json", r)).status, 404);
  const bad = await server(t, {
    client: () => {
      throw new Error("SECRET PROVIDER DETAIL");
    },
  });
  const fail = await bad("/api/v1/incidents", r);
  assert.equal(fail.status, 503);
  assert.ok(!(await fail.text()).includes("SECRET"));
});

test("rollback and version gates work on real libSQL through the official SDK", async (t) => {
  const db = client(join(dir(t), "migrate.db"));
  t.after(() => db.close());
  const list = migrations();
  let v = await migrate(db, list.slice(0, 2));
  assert.equal(v, 2);
  await assert.rejects(
    migrate(db, [
      ...list.slice(0, 2),
      "CREATE TABLE marker(n); SELECT * FROM missing;",
    ]),
  );
  assert.equal(
    (await db.execute("PRAGMA user_version")).rows[0].user_version,
    2,
  );
  assert.equal(
    (await db.execute("SELECT name FROM sqlite_schema WHERE name='marker'"))
      .rows.length,
    0,
  );
  assert.equal(await migrate(db), list.length);
  assert.equal(await migrate(db), list.length);
  await assert.rejects(migrate(db, list.slice(0, 1)));
  const fresh = client(join(dir(t), "other.db"));
  t.after(() => fresh.close());
  await fresh.execute("CREATE TABLE unrelated(n)");
  await assert.rejects(migrate(fresh), /unmanaged/);
});

test("simultaneous independent libSQL workers cannot overshoot caps or duplicate a retried ID", async (t) => {
  const file = join(dir(t), "race.db"),
    db = client(file);
  await migrate(db);
  t.after(() => db.close());
  const shared = sample(),
    bounds = { ...options, capacity: 4, daily: 4 };
  const increment = async () => {
    const worker = new Worker(new URL("./race-worker.mjs", import.meta.url), {
      workerData: {
        file,
        records: [shared, sample(), sample(), sample()],
        opts: bounds,
        now,
      },
    });
    return (await once(worker, "message"))[0];
  };
  const rows = (
    await Promise.all([increment(), increment(), increment(), increment()])
  ).flat();
  assert.equal(rows.filter((x) => x === "insert").length, 4);
  assert.ok(rows.includes("duplicate"));
  assert.ok(rows.includes(429));
  assert.ok(rows.every((x) => [429, "insert", "duplicate"].includes(x)));
  assert.deepEqual(
    (await db.execute("SELECT used FROM storage_meter")).rows.map(
      (r) => r.used,
    ),
    [4],
  );
  assert.deepEqual(
    (await db.execute("SELECT used FROM intake_budget")).rows.map(
      (r) => r.used,
    ),
    [4],
  );
});

test("independent empty-destination online backup restore preserves quota/dedupe and permits pruning and new writes", async (t) => {
  const folder = dir(t),
    file = join(folder, "from.db"),
    target = join(folder, "recovered.db"),
    db = client(file);
  await migrate(db);
  const current = sample(),
    old = sample({ occurredAt: new Date(now - 6 * day).toISOString() });
  await executePlan(db, ingestPlan(current, options, now), "write");
  await executePlan(db, ingestPlan(old, options, now), "write");
  const success = {
    eventId: randomUUID(),
    type: "success",
    service: "checkout-api",
    release: "v2.9.0",
    occurredAt: old.occurredAt,
    route: "/checkout",
    method: "POST",
    status: 200,
    durationMs: 40,
  };
  await executePlan(db, signalPlan(success, options, now), "write");
  const raw = new DatabaseSync(file, { readOnly: true });
  try {
    await backup(raw, target);
  } finally {
    raw.close();
    db.close();
  }
  const recovered = client(target);
  t.after(() => recovered.close());
  assert.equal(
    (await recovered.execute("PRAGMA integrity_check")).rows[0].integrity_check,
    "ok",
  );
  assert.equal(
    (await recovered.execute("PRAGMA user_version")).rows[0].user_version,
    migrations().length,
  );
  assert.equal(
    (await executePlan(recovered, ingestPlan(current, options, now), "write"))
      .duplicate,
    true,
  );
  const future = now + 2 * day;
  assert.equal(
    (
      await executePlan(
        recovered,
        overviewPlan(options, future, new URLSearchParams()),
        "read",
      )
    ).incidents[0].count,
    1,
  );
  assert.deepEqual(await prune(recovered, future), { events: 1, signals: 1 });
  assert.equal(
    (await recovered.execute("SELECT used FROM storage_meter")).rows[0].used,
    1,
  );
  assert.equal(
    (await recovered.execute("SELECT count(*) AS n FROM intake_budget")).rows[0]
      .n,
    0,
  );
  assert.equal(
    (
      await executePlan(
        recovered,
        ingestPlan(
          sample({ occurredAt: new Date(future).toISOString() }),
          options,
          future,
        ),
        "write",
      )
    ).duplicate,
    false,
  );
});

test("writable preview pins reader evidence across instances and gates operator status changes separately", async (t) => {
  const dbPath = join(dir(t), "ops.db");
  const setup = client(dbPath);
  await migrate(setup);
  setup.close();
  const operator = "o".repeat(48);
  const shared = { client: () => client(dbPath) };
  const readonly = await server(t, shared);
  const one = await server(t, { ...shared, env: { ...env, VIBE_OPERATOR_TOKEN: operator } });
  const two = await server(t, { ...shared, env: { ...env, VIBE_OPERATOR_TOKEN: operator } });
  const read = env.VIBE_READ_TOKEN;
  const write = env.VIBE_INGEST_TOKEN;
  const ingest = "/api/v1/events";
  const event = sample({ occurredAt: new Date(now - 1000).toISOString() });
  const ingestResponse = await one(ingest, write, "POST", event);
  assert.equal(ingestResponse.status, 201);
  const path = "/api/v1/incidents/" + (await ingestResponse.json()).incident;
  const before = await two(path, read).then((r) => r.json());
  assert.match(before.evidenceVersion, /^[a-f0-9]{64}$/);
  assert.equal(before.operatorActions, true);
  const expected = { "vibe-evidence-version": before.evidenceVersion };
  assert.equal((await one(path, read, "GET", undefined, expected)).status, 200);
  assert.equal((await readonly(path, read).then((r) => r.json())).operatorActions, undefined);
  const status = path + "/status";
  const action = {
    status: "resolved", revision: before.lifecycle.revision,
    anchor: before.lifecycle.anchor,
  };
  const intent = { "x-vibe-operator": "1" };
  assert.equal((await readonly(status, operator, "POST", action, intent)).status, 403);
  assert.equal((await two(status, read, "POST", action, intent)).status, 401);
  assert.equal((await two(status, write, "POST", action, intent)).status, 401);
  assert.equal((await one(status, operator, "POST", action)).status, 403);
  assert.equal((await two(status, operator, "POST", action, { ...intent, origin: "https://other.invalid" })).status, 403);
  assert.equal((await two(status + "?unused=1", operator, "POST", action, intent)).status, 404);
  assert.equal((await one(status, operator, "POST", action, intent)).status, 200);
  assert.equal((await two(status, operator, "POST", action, intent)).status, 409);
  assert.equal((await two(path, read).then((r) => r.json())).lifecycle.status, "resolved");
  assert.equal((await one(ingest, write, "POST", sample())).status, 201);
  const checked = await two(path, read, "GET", undefined, expected);
  assert.equal(checked.status, 409);
  assert.deepEqual(await checked.json(), { state: "evidence_changed" });
  const bundle = await two(path + "/bundle", read).then((r) => r.json());
  assert.equal(bundle.evidenceVersion, undefined);
  assert.equal(bundle.lifecycle, undefined);
});
