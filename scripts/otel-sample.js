import { distributedTrace } from "../fixtures/distributed-trace.js";
import { randomBytes } from "node:crypto";
import { fileURLToPath } from "node:url";
import { resolve } from "node:path";

const attr = (key, stringValue) => ({ key, value: { stringValue } });
export function example(now = Date.now()) {
  const traceId = randomBytes(16).toString("hex");
  const spanId = randomBytes(8).toString("hex");
  const ns = (ms) => (BigInt(ms) * 1_000_000n).toString();
  const resource = {
    attributes: [
      attr("service.name", "checkout-api"),
      attr("service.version", "v2.9.0"),
    ],
  };
  const span = (status, end, duration, identifiers) => ({
    ...identifiers,
    kind: 2,
    name: "POST checkout",
    startTimeUnixNano: ns(end - duration),
    endTimeUnixNano: ns(end),
    attributes: [
      attr("http.route", "/checkout"),
      attr("http.request.method", "POST"),
      { key: "http.response.status_code", value: { intValue: String(status) } },
    ],
  });
  const spans = [
    span(200, now - 6000, 250, {
      traceId: randomBytes(16).toString("hex"),
      spanId: randomBytes(8).toString("hex"),
    }),
    span(504, now - 1000, 2400, { traceId, spanId }),
  ];
  const logRecords = [
    {
      traceId,
      spanId,
      timeUnixNano: ns(now - 1050),
      severityNumber: 13,
      attributes: [
        attr("vibe.stage", "upstream"),
        attr("vibe.log.code", "deadline_exceeded"),
      ],
    },
  ];
  return {
    traces: { resourceSpans: [{ resource, scopeSpans: [{ spans }] }] },
    logs: { resourceLogs: [{ resource, scopeLogs: [{ logRecords }] }] },
    traceId,
    spanId,
  };
}

if (
  process.argv[1] &&
  resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  try {
    const port = Number(process.env.PORT ?? 3000);
    const token = process.env.VIBE_INGEST_TOKEN;
    if (!Number.isInteger(port) || port < 1 || port > 65535 || !token)
      throw new Error("Set a local port and ingest credential.");
    const distributed = process.argv.includes("--distributed");
    const body = distributed ? distributedTrace() : example();
    for (const path of ["traces", "logs"]) {
      const response = await fetch("http://127.0.0.1:" + port + "/v1/" + path, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: "Bearer " + token,
        },
        body: JSON.stringify(body[path]),
        redirect: "error",
        signal: AbortSignal.timeout(5000),
      });
      if (!response.ok || (await response.json()).partialSuccess)
        throw new Error("OTLP sample rejected (HTTP " + response.status + ").");
    }
    console.log(
      distributed ? "Accepted a fictional checkout → order-service waterfall and span-linked log."
        : "Accepted a fictional failure, successful comparison and correlated log over OTLP/HTTP JSON.",
    );
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
