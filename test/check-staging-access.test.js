import test from "node:test";
import assert from "node:assert/strict";
import {checkStagingAccess} from "../scripts/check-staging-access.js";

const origin = "https://vibe-obs-staging.example.workers.dev";
const env = {
  STAGING_ACCESS_ID: "a".repeat(24), STAGING_ACCESS_SECRET: "b".repeat(24),
  VIBE_READ_TOKEN: "c".repeat(32), VIBE_INGEST_TOKEN: "d".repeat(32),
};
const good = (url, options) => {
  const auth = options.headers.Authorization;
  const media = {"/":"text/html","/app.js":"application/javascript","/style.css":"text/css","/api/v1/incidents":"application/json"};
  return !options.headers["CF-Access-Client-Id"] ?
    new Response(null, {status: 302, headers: {location: "https://team.cloudflareaccess.com/cdn-cgi/access/login/abc"}}) :
    auth === "Bearer " + env.VIBE_READ_TOKEN ? new Response("{}", {headers: {"content-type":media[url.pathname]}}) :
    new Response(null, {status:401});
};
test("read-only staging matrix sends each credential only to the approved origin", async () => {
  const calls = [];
  const result = await checkStagingAccess(origin, env, (url, options) => {
    calls.push([url, options]);
    return good(url, options);
  });
  assert.equal(result.checks, 20);
  assert(calls.every(([url, options]) => url.origin === origin && !url.search &&
    options.method === "GET" && options.redirect === "manual" && options.body === undefined));
  assert(calls.slice(0,4).every(([, options]) => !Object.keys(options.headers).length));
  assert(!Object.values(env).some(secret => JSON.stringify(result).includes(secret)));
});
test("public assets and unexpected anonymous redirects stop before credentials", async () => {
  for (const response of [new Response("public", {status: 200}), Response.redirect("https://elsewhere.invalid/")]) {
    let calls = 0;
    await assert.rejects(checkStagingAccess(origin, env, async () => {
      calls++; return response;
    }), /anonymous/);
    assert.equal(calls, 1);
  }
});
test("a Vibe reader alone must not bypass the Access layer", async () => {
  await assert.rejects(checkStagingAccess(origin, env, (url, options) =>
    options.headers.Authorization && !options.headers["CF-Access-Client-Id"] ? new Response("public") : good(url, options)),
  /reader_only/);
});
test("invalid origins, credentials, read/ingest crossover and transport errors fail closed", async () => {
  for (const target of ["http://example.com","https://example.com/extra","https://user:pass@example.com","https://127.0.0.1"])
    await assert.rejects(checkStagingAccess(target, env, () => assert.fail("must not request")), /approved HTTPS/);
  await assert.rejects(checkStagingAccess(origin, {...env,VIBE_READ_TOKEN:env.VIBE_INGEST_TOKEN},
    () => assert.fail("must not request")), /distinct/);
  await assert.rejects(checkStagingAccess(origin, env, async (url, options) =>
    options.headers.Authorization === "Bearer " + env.VIBE_INGEST_TOKEN ? new Response("public") : good(url, options)),
  /access_and_ingest/);
  await assert.rejects(checkStagingAccess(origin, env, async () => {throw new Error(env.STAGING_ACCESS_SECRET);}),
    error => !error.message.includes(env.STAGING_ACCESS_SECRET));
});

test("authorized reads cannot pass through a generic login or fallback page", async () => {
  await assert.rejects(checkStagingAccess(origin, env, (url, options) =>
    url.pathname === "/api/v1/incidents" && options.headers["CF-Access-Client-Id"] && options.headers.Authorization === "Bearer " + env.VIBE_READ_TOKEN ?
      new Response("login", {headers: {"content-type":"text/html"}}) : good(url, options)),
  /access_and_reader/);
});
