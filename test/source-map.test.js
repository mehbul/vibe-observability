import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { config, makeServer } from "../src/server.js";
import { parseSourceMap, sourceConnections } from "../src/source-map-core.js";
import { pinEvidence } from "../src/evidence-pin.js";

const [release] = JSON.parse(
  readFileSync(new URL("../fixtures/sources.json", import.meta.url), "utf8"),
);

function workspace(t) {
  const directory = mkdtempSync(join(tmpdir(), "vibe-sources-"));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  return {
    VIBE_READ_TOKEN: "a".repeat(64),
    VIBE_INGEST_TOKEN: "b".repeat(64),
    VIBE_SOURCE_MAP: join(directory, "sources.json"),
    VIBE_DB: join(directory, "events.sqlite"),
  };
}

test("private HTTP maps only known evidence to configured immutable source, with redacted replay", async (t) => {
  const env = workspace(t);
  const { commit } = release;
  const repository = "internal-workspace/private-checkout";
  const path = "lib/private/connector.ts";
  const prior = "2".repeat(40);
  writeFileSync(
    env.VIBE_SOURCE_MAP,
    JSON.stringify([
      {
        ...release,
        repository,
        locations: [
          { ...release.locations[0], path, line: 41 },
          {
            ...release.locations[0],
            stage: "database",
            path: "lib/private/store.ts",
            line: undefined,
          },
        ],
      },
      { service: release.service, release: "v2.8.0", repository, commit: prior },
    ]),
  );
  const server = makeServer(config(env, false));
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const origin = "http://127.0.0.1:" + server.address().port;
  const read = { Authorization: "Bearer " + env.VIBE_READ_TOKEN };
  const write = { Authorization: "Bearer " + env.VIBE_INGEST_TOKEN };
  const now = Date.now();
  const event = {
    eventId: "97b3d025-c235-4950-8ecd-fd36f4708f01",
    traceId: "a".repeat(32),
    occurredAt: new Date(now - 1000).toISOString(),
    service: "checkout-api",
    route: "/checkout",
    method: "POST",
    kind: "timeout",
    release: "v2.9.0",
    status: 504,
    durationMs: 240,
    spans: [{ stage: "upstream", durationMs: 200, outcome: "error" }],
  };
  function post(route, body) {
    return fetch(origin + route, {
      method: "POST",
      headers: { ...write, "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
  }
  assert.equal(
    (
      await post("/api/v1/events", {
        ...event,
        repository: "https://invalid.example",
      })
    ).status,
    400,
  );
  for (const [suffix, overrides] of [
    [1, {}],
    [2, { release: "v2.8.1" }],
    [3, { spans: [{ stage: "upstream", durationMs: 200, outcome: "ok" }] }],
    [4, { spans: [{ stage: "database", durationMs: 10, outcome: "error" }] }],
    [
      5,
      {
        spans: [
          ...event.spans,
          { stage: "database", durationMs: 10, outcome: "error" },
        ],
      },
    ],
  ]) {
    assert.equal(
      (
        await post("/api/v1/events", {
          ...event,
          occurredAt: new Date(now - suffix * 1000).toISOString(),
          eventId: event.eventId.slice(0, -1) + suffix,
          ...overrides,
        })
      ).status,
      201,
    );
  }
  assert.equal(
    (
      await post("/api/v1/signals", {
        type: "deployment",
        eventId: "97b3d025-c235-4950-8ecd-fd36f4708f06",
        service: event.service,
        occurredAt: new Date(now - 5000).toISOString(),
        release: event.release,
        previousRelease: "v2.8.0",
      })
    ).status,
    201,
  );
  const { incidents } = await (
    await fetch(origin + "/api/v1/incidents", { headers: read })
  ).json();
  const incident = origin + "/api/v1/incidents/" + incidents[0].id;
  for (const headers of [{}, write])
    assert.equal((await fetch(incident, { headers })).status, 401);
  const detail = await (await fetch(incident, { headers: read })).json();
  assert.deepEqual(
    detail.sources.map(({ ref, status }) => [ref, status]),
    [
      ["E1", "exact_mapping"],
      ["E2", "unknown"],
      ["E3", "configured_commit"],
      ["E4", "exact_mapping"],
      ["E5", "configured_commit"],
      ["D1", "configured_commit"],
    ],
  );
  const link = "https://github.com/" + repository;
  assert.equal(detail.sources[0].href, `${link}/blob/${commit}/${path}#L41`);
  assert.equal(
    detail.sources[3].href,
    `${link}/blob/${commit}/lib/private/store.ts`,
  );
  assert.equal(detail.sources.at(-1).href, `${link}/commit/${commit}`);
  assert.deepEqual(detail.sources.at(-1).releaseDiff, {
    previousRelease: "v2.8.0",
    release: "v2.9.0",
    previousCommit: prior,
    href: `${link}/compare/${prior}..${commit}`,
  });
  assert.deepEqual(detail.sources[1], { ref: "E2", status: "unknown" });
  const bundle = await (
    await fetch(incident + "/bundle", { headers: read })
  ).text();
  assert.deepEqual(JSON.parse(bundle), detail.bundle);
  for (const identifier of [repository, commit, prior, path, "store.ts", "sources", "releaseDiff"])
    assert(!bundle.includes(identifier));
});

test("source config rejects untrusted origins, traversal, aliases and ambiguous duplicate rules", (t) => {
  const env = workspace(t);
  const location = release.locations[0];
  for (const invalid of [
    [{ ...release, repository: "https://invalid.example/owner/repo" }],
    [{ ...release, repository: "cred@other/repo" }],
    [{ ...release, commit: "main" }],
    [{ ...release, release: "unregistered" }],
    [release, release],
    [{ ...release, locations: [location, location] }],
    ...[
      "../secret.js",
      "src/../secret",
      "src/%2e%2e/key",
      "src\\file",
      "src/file?url=x",
      "/file",
    ].map((path) => [{ ...release, locations: [{ ...location, path }] }]),
    [{ ...release, locations: [{ ...location, line: 0 }] }],
    [
      {
        ...release,
        locations: [{ ...location, url: "https://invalid.example" }],
      },
    ],
  ]) {
    writeFileSync(env.VIBE_SOURCE_MAP, JSON.stringify(invalid));
    assert.throws(() => config(env, false), /Invalid source map configuration/);
  }
  assert.equal(config({ ...env, VIBE_SOURCE_MAP: "" }, false).sourceMap, null);
  assert.equal(config(env, true).sourceMap.fictional, true);
});

test("Worker source settings enforce byte limits before projecting citations", async () => {
  const { parseSourceMap } = await import("../src/source-map-core.js");
  const empty = { services: [], routes: [], releases: [] };
  const exactly = "[]".padEnd(5000);
  assert.equal(parseSourceMap(exactly, empty, false, 5000).mapped.size, 0);
  assert.throws(() => parseSourceMap(exactly + " ", empty, false, 5000), /Invalid source map/);
  assert.throws(() => parseSourceMap('["' + "é".repeat(2499) + '"]', empty, false, 5000),
    /Invalid source map/);
});

test("deployment diff requires two distinct revisions of the same repository; remapping invalidates the pin", () => {
  const catalog = { services: ["checkout-api"], releases: ["v2.8.0", "v2.9.0"], routes: [] };
  const current = {service: "checkout-api", release: "v2.9.0", repository: "team/checkout", commit: "a".repeat(40)};
  const before = {...current, release: "v2.8.0", repository: "TEAM/Checkout", commit: "b".repeat(40)};
  const detail = {id: "demo", events: [{ref: "E1", ...current}], context: [
    {ref: "D1", type: "deployment", service: current.service, release: current.release, previousRelease: before.release},
  ]};
  const map = (entries, fictional = false) => parseSourceMap(JSON.stringify(entries), catalog, fictional);
  const snapshot = (entries, fictional) => ({...detail, ...sourceConnections(detail, map(entries, fictional))});
  for (const entries of [[current], [before], [current, {...before, repository: "team/elsewhere"}], [current, {...before, commit: current.commit}]])
    assert.equal(snapshot(entries).sources[1].releaseDiff, undefined);
  const matching = snapshot([current, before]);
  assert.equal(matching.sources[0].releaseDiff, undefined);
  assert.match(matching.sources[1].releaseDiff.href, /github.com\/team\/checkout\/compare\//);
  assert.equal(snapshot([current, before], true).sources[1].releaseDiff.href, undefined);
  assert.notEqual(pinEvidence(matching, "test"),
    pinEvidence(snapshot([current, {...before, commit: "c".repeat(40)}]), "test"));
});
