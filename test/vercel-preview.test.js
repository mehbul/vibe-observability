import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { once } from "node:events";
import { readdirSync } from "node:fs";
import test from "node:test";

test("packaged Vercel preview denies unauthenticated access and never ingests", async (t) => {
  execFileSync(process.execPath, ["scripts/build-vercel-preview.js"]);
  assert.deepEqual(readdirSync("vercel-stage/.vercel/output").sort(), [
    "config.json",
    "functions",
  ]);
  const { servePreview } = await import("./vercel-preview-host.mjs");
  const server = servePreview();
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const before = { ...process.env };
  t.after(async () => {
    for (const name of ["VERCEL_ENV", "VIBE_PREVIEW_TOKEN"]) {
      if (before[name] === undefined) delete process.env[name];
      else process.env[name] = before[name];
    }
    await new Promise((resolve) => server.close(resolve));
  });
  const origin = "http://127.0.0.1:" + server.address().port;
  const token = randomBytes(32).toString("hex");
  const auth = {
    Authorization: "Basic " + Buffer.from("viewer:" + token).toString("base64"),
  };
  const request = (path, headers = {}, method = "GET") =>
    fetch(origin + path, { method, headers, redirect: "manual" });
  process.env.VIBE_PREVIEW_TOKEN = token;
  for (const mode of ["production", "development", ""]) {
    process.env.VERCEL_ENV = mode;
    assert.equal((await request("/", auth)).status, 404);
    assert.equal((await request("/api/v1/incidents", auth)).status, 404);
  }
  process.env.VERCEL_ENV = "preview";
  delete process.env.VIBE_PREVIEW_TOKEN;
  assert.equal((await request("/app.js", auth)).status, 404);
  process.env.VIBE_PREVIEW_TOKEN = "invalid";
  assert.equal((await request("/", auth)).status, 404);
  process.env.VIBE_PREVIEW_TOKEN = token;
  for (const path of [
    "/",
    "/index.html",
    "/app.js",
    "/style.css",
    "/investigation.js",
    "/workstation",
    "/api/v1/incidents",
    "/api/v1/incidents/" + "0".repeat(24),
    "/api/v1/incidents/" + "0".repeat(24) + "/bundle",
  ]) {
    const res = await request(path, {
      "x-vercel-protection-bypass": "pretend",
      "x-vercel-proxied-for": "127.0.0.1",
    });
    assert.equal(res.status, 401, path);
    assert.equal(res.headers.get("cache-control"), "no-store");
    assert.equal(res.headers.get("vercel-cdn-cache-control"), "no-store");
  }
  for (const path of ["/", "/app.js", "/style.css", "/investigation.js"]) {
    assert.equal((await request(path, auth)).status, 200);
    assert.equal(await (await request(path, auth, "HEAD")).text(), "");
  }
  assert.equal((await request("/fixture.json", auth)).status, 404);
  assert.equal((await request("/.vc-config.json", auth)).status, 404);
  const index = await (await request("/api/v1/incidents", auth)).json();
  assert.equal(index.preview, true);
  assert.equal(
    index.hourly.reduce((a, b) => a + b, 0),
    80,
  );
  const page = await (await request("/api/v1/incidents?limit=1", auth)).json();
  const next = await (
    await request(
      "/api/v1/incidents?limit=1&cursor=" + encodeURIComponent(page.nextCursor),
      auth,
    )
  ).json();
  assert.notEqual(page.incidents[0].id, next.incidents[0].id);
  const filtered = await (
    await request("/api/v1/incidents?q=checkout-api", auth)
  ).json();
  assert.equal(filtered.incidents.length, 1);
  const path = "/api/v1/incidents/" + filtered.incidents[0].id;
  const detail = await (await request(path, auth)).json();
  assert.equal(detail.title, "Upstream timeout");
  assert(detail.context.some((item) => item.ref === "S1"));
  assert.equal(detail.localModel, undefined);
  const bundle = await request(path + "/bundle", auth);
  assert.equal(
    bundle.headers.get("content-disposition"),
    'attachment; filename="vibe-fixture.json"',
  );
  assert.deepEqual(await bundle.json(), detail.bundle);
  for (const path of [
    "/api/v1/events",
    "/api/v1/signals",
    "/v1/logs",
    "/v1/traces",
    "/api/v1/incidents/" + "0".repeat(24) + "/hypotheses",
  ]) {
    assert.equal((await request(path, {}, "POST")).status, 401);
    assert.equal((await request(path, auth, "POST")).status, 405);
  }
  assert.deepEqual(
    await (await request("/api/v1/incidents", auth)).json(),
    index,
  );
  assert(!JSON.stringify(index).includes(token));
});
