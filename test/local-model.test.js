import assert from "node:assert/strict";
import test from "node:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startFixtureWorkspace } from "../scripts/fixture-workspace.js";
import { capture, send } from "../src/sdk.js";
import { modelPeer, proposal } from "./model-peer.js";

test("optional model uses only bounded loopback evidence and falls back without replacing facts", async () => {
  const folder = mkdtempSync(join(tmpdir(), "vibe-local-model-"));
  let mode = "valid";
  let started;
  const peer = await modelPeer((res) => {
    started?.();
    if (mode === "timeout") return;
    if (mode === "uncited")
      return proposal(res, [{ text: "This claims unseen E99.", refs: ["E1"] }]);
    if (mode === "bad-ref")
      return proposal(res, [
        { text: "An unsupported hypothesis.", refs: ["E99"] },
      ]);
    if (mode === "oversized")
      return proposal(res, [{ text: "x".repeat(9000), refs: ["E1"] }]);
    if (mode === "malformed") {
      res.setHeader("Content-Type", "application/json");
      return res.end('{"done":');
    }
    if (mode === "redirect") {
      res.writeHead(302, {
        Location: "http://127.0.0.1:" + peer.port + "/redirect-target",
      });
      return res.end();
    }
    proposal(res);
  });
  const setup = async (name, modelEnv) => {
    const app = await startFixtureWorkspace(join(folder, name + ".sqlite"), {
      modelEnv,
    });
    const event = capture({
      service: "checkout-api",
      route: "/checkout",
      release: "v2.9.0",
      method: "POST",
      kind: "timeout",
      status: 504,
      durationMs: 2447,
      spans: [{ stage: "upstream", outcome: "error", durationMs: 2351 }],
    });
    const { incident } = await send(app.url, app.write, event);
    const url = app.url + "/api/v1/incidents/" + incident;
    const auth = { Authorization: "Bearer " + app.read };
    const detail = await fetch(url, { headers: auth }).then((r) => r.json());
    const ask = (body = {}, headers = {}) =>
      fetch(url + "/hypotheses", {
        method: "POST",
        headers: {
          ...auth,
          "Content-Type": "application/json",
          "X-Vibe-Analysis": "1",
          ...headers,
        },
        body: JSON.stringify({
          question:
            "Why did the request fail? https://example.invalid/private-question",
          version: detail.localModel?.version ?? "0".repeat(64),
          ...body,
        }),
        signal: AbortSignal.timeout(4000),
      });
    return { ...app, detail, ask, event, url, auth };
  };
  let baseline, app;
  try {
    baseline = await setup("baseline", {
      VIBE_LOCAL_MODEL_PORT: String(peer.port),
    });
    assert.equal(baseline.detail.localModel, undefined);
    assert.deepEqual(await (await baseline.ask()).json(), {
      state: "disabled",
    });
    assert.equal(peer.calls.length, 0);

    app = await setup("assisted", {
      VIBE_LOCAL_MODEL: "example:local",
      VIBE_LOCAL_MODEL_PORT: String(peer.port),
      VIBE_LOCAL_MODEL_TIMEOUT_MS: "350",
    });
    assert.match(app.detail.localModel.version, /^[0-9a-f]{64}$/);
    assert.equal(peer.calls.length, 0);
    assert.equal(
      (await app.ask({}, { Authorization: "Bearer " + app.write })).status,
      401,
    );
    assert.equal(
      (await app.ask({}, { Origin: "https://example.invalid" })).status,
      403,
    );
    assert.equal(
      (await app.ask({ endpoint: "https://example.invalid" })).status,
      400,
    );
    assert.deepEqual(
      await (await app.ask({ version: "0".repeat(64) })).json(),
      { state: "stale" },
    );
    assert.deepEqual(
      await (await app.ask({ question: "List the planets" })).json(),
      { state: "outside-scope" },
    );
    assert.equal(peer.calls.length, 0);
    assert.equal((await (await app.ask()).json()).state, "suggested");
    const [call] = peer.calls;
    assert.equal(call.path, "/api/chat");
    assert.equal(call.method, "POST");
    assert.equal(call.headers.authorization, undefined);
    assert.equal(call.data.tools, undefined);
    assert.equal(call.data.model, "example:local");
    const input = JSON.parse(call.data.messages[1].content);
    assert.deepEqual(input.evidence[0], {
      ref: "E1",
      type: "failure",
      releaseSlot: 0,
      relativeMinute: 0,
      status: 504,
      durationMs: 2400,
      spans: [{ stage: "upstream", outcome: "error", durationMs: 2350 }],
    });
    for (const secret of [
      "checkout-api",
      "/checkout",
      "v2.9.0",
      "private-question",
      app.event.traceId,
      app.event.occurredAt,
      app.read,
      app.write,
    ])
      assert(!JSON.stringify(call.data).includes(secret));
    for (mode of ["malformed", "bad-ref", "uncited", "oversized", "redirect"])
      assert.deepEqual(await (await app.ask()).json(), { state: "fallback" });
    mode = "timeout";
    const reached = new Promise((resolve) => {
      started = resolve;
    });
    const timed = app.ask().then((r) => r.json());
    await reached;
    assert.deepEqual(await (await app.ask()).json(), { state: "busy" });
    assert.deepEqual(await timed, { state: "fallback" });
    assert(peer.calls.every((call) => call.path === "/api/chat"));
    const after = await fetch(app.url, { headers: app.auth }).then((r) =>
      r.json(),
    );
    assert.deepEqual(after, app.detail);
  } finally {
    await baseline?.close();
    await app?.close();
    await peer.close();
    rmSync(folder, { recursive: true, force: true });
  }
});
