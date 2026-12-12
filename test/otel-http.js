import { distributedTrace } from "../fixtures/distributed-trace.js";
import assert from "node:assert/strict";
import { example } from "../scripts/otel-sample.js";

export async function verifyOtlp({ url, read, write, deployment }, quota = false) {
  const { traces, logs, traceId, spanId } = example();
  const spans = traces.resourceSpans[0].scopeSpans[0].spans;
  const logRecords = logs.resourceLogs[0].scopeLogs[0].logRecords;
  const discarded = "private-string-from-fixture";
  spans[1].attributes.push({
    key: "url.full",
    value: { stringValue: "https://example.invalid/" + discarded },
  });
  spans[1].name = discarded;
  logRecords[0].body = { stringValue: discarded };
  const request = (path, payload, token = write, extra = {}) =>
    fetch(url + "/v1/" + path, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: "Bearer " + token,
        ...extra,
      },
      body:
        typeof payload === "string" || ArrayBuffer.isView(payload)
          ? payload
          : JSON.stringify(payload),
      redirect: "error",
      signal: AbortSignal.timeout(5000),
    });
  assert.equal((await request("traces", traces, read)).status, 401);
  assert.equal(
    (await request("logs", logs, write, { Origin: "http://localhost" })).status,
    403,
  );
  assert.equal(
    (
      await request("traces", traces, write, {
        "Content-Type": "application/x-protobuf",
      })
    ).status,
    415,
  );
  assert.equal(
    (await request("traces", traces, write, { "Content-Encoding": "gzip" }))
      .status,
    415,
  );
  assert.equal((await request("traces", "{")).status, 400);
  assert.equal(
    (await request("traces", Uint8Array.of(123, 34, 255, 34, 58, 48, 125)))
      .status,
    400,
  );
  assert.equal((await request("traces", " ".repeat(8193))).status, 413);
  assert.equal((await request("traces", logs)).status, 400);
  assert.equal((await request("traces", { resourceSpans: {} })).status, 400);
  assert.deepEqual(await (await request("traces", {})).json(), {});

  const malformed = structuredClone(traces);
  malformed.resourceSpans[0].scopeSpans[0].spans = Array(17).fill({});
  assert.equal((await request("traces", malformed)).status, 413);
  const partial = structuredClone(traces);
  const broken = {
    ...spans[1],
    attributes: spans[1].attributes.map((a) =>
      a.key === "http.response.status_code"
        ? { ...a, value: { intValue: { toString: null, valueOf: null } } }
        : a,
    ),
  };
  partial.resourceSpans[0].scopeSpans[0].spans.push(broken);
  const accepted = await request("traces", partial);
  assert.equal(accepted.status, 200);
  assert.equal((await accepted.json()).partialSuccess.rejectedSpans, "1");
  assert.deepEqual(await (await request("traces", traces)).json(), {});
  assert.deepEqual(await (await request("logs", logs)).json(), {});
  const rejectedLog = structuredClone(logs);
  rejectedLog.resourceLogs[0].scopeLogs[0].logRecords[0].attributes[1].value.stringValue =
    discarded;
  assert.equal(
    (await (await request("logs", rejectedLog)).json()).partialSuccess
      .rejectedLogRecords,
    "1",
  );

  const get = async (path) => {
    const r = await fetch(url + "/api/v1/incidents" + path, {
      headers: { Authorization: "Bearer " + read },
      signal: AbortSignal.timeout(5000),
    });
    assert.equal(r.status, 200);
    return r.json();
  };
  const index = await get("?q=http_error");
  assert.equal(index.incidents.length, 1);
  assert.equal(index.incidents[0].count, 1);
  const detail = await get("/" + index.incidents[0].id);
  assert.deepEqual(
    detail.context.map((c) => c.ref),
    deployment ? ["L1", "D1", "S1"] : ["L1", "S1"],
  );
  assert.equal(detail.events[0].status, 504);
  assert.equal(detail.waterfall.spans.length, 1);
  assert.equal(detail.waterfall.spans[0].ref, "W1");
  assert.equal(detail.waterfall.spans[0].durationUs, 2400000);
  assert.equal(detail.waterfall.logs[0].span, "W1");
  assert.equal(detail.context[0].code, "deadline_exceeded");
  if (deployment) assert.equal(detail.context[1].previousRelease, deployment);
  assert.equal(detail.context.at(-1).duration, 250);
  assert(detail.observations.some((o) => o.refs.includes("L1")));
  assert(detail.observations.some((o) => o.refs.includes("S1")));
  for (const excluded of [discarded, traceId, spanId])
    assert(!JSON.stringify(detail).includes(excluded));
  if (quota) {
    const response = await request("traces", example().traces);
    assert.equal(response.status, 429);
    assert.equal(response.headers.get("Retry-After"), "60");
    assert.equal((await response.json()).code, 8);
    assert.deepEqual(await (await request("logs", logs)).json(), {});
  } else {
    const cross = distributedTrace();
    const root = cross.traces.resourceSpans[0].scopeSpans[0].spans[0];
    root.attributes.push({ key: "vibe.error.kind", value: { stringValue: "capacity" } });
    for (const endpoint of ["logs", "traces"])
      assert.deepEqual(await (await request(endpoint, cross[endpoint])).json(), {});
    const matched = (await get("?q=capacity")).incidents.find(row=>row.service === "checkout-api");
    assert(matched);
    const flow = (await get("/" + matched.id)).waterfall;
    assert.deepEqual(flow.spans.map(s=>[s.ref, s.parent, s.service]), [
      ["W1",null,"checkout-api"], ["W2","W1","checkout-api"], ["W3","W2","order-sync"],
    ]);
    assert.deepEqual(flow.logs.map(l=>l.span), ["W3"]);
  }
}
if (process.env.VIBE_OTLP_FIXTURE_ORIGIN) {
  const url = process.env.VIBE_OTLP_FIXTURE_ORIGIN;
  assert.match(url, /^http:\/\/127\.0\.0\.1:[1-9][0-9]{0,4}$/);
  await verifyOtlp({
    url,
    read: process.env.VIBE_READ_TOKEN,
    write: process.env.VIBE_INGEST_TOKEN,
    deployment: process.env.VIBE_OTLP_FIXTURE_PREVIOUS_RELEASE,
  });
  console.log(
    "Local Worker: OTLP JSON authorization, projection, retry, bounds and cited context passed.",
  );
}
