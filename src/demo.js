import { trafficPlan } from "./release-traffic.js";
import { distributedTrace } from "../fixtures/distributed-trace.js";
import { otlpPlan } from "./otel.js";
import { createHash } from "node:crypto";

// A fictional 24-hour workload. Fixed offsets keep the same story at every launch.
const scenarios = [
  [
    "checkout-api",
    "/checkout",
    "POST",
    "timeout",
    504,
    2410,
    "upstream",
    41,
    2,
  ],
  ["search-api", "/search", "GET", "capacity", 503, 880, "database", 19, 18],
  [
    "order-sync",
    "/orders/:id",
    "PATCH",
    "invalid_response",
    502,
    462,
    "queue",
    12,
    49,
  ],
  [
    "media-worker",
    "/thumbnail",
    "POST",
    "missing_resource",
    404,
    135,
    "handler",
    8,
    112,
  ],
];
export function seed(store) {
  const now = store.clock();
  for (const [
    service,
    route,
    method,
    kind,
    status,
    base,
    stage,
    count,
    delay,
  ] of scenarios) {
    for (let i = 0; i < count; i++) {
      const hex = createHash("sha256")
        .update(service + "-" + i)
        .digest("hex");
      const durationMs = base + ((i * 37) % 171);
      const record = {
        eventId: `${hex.slice(0, 8)}-${hex.slice(8, 12)}-4000-8000-${hex.slice(12, 24)}`,
        traceId: hex.slice(0, 32),
        occurredAt: new Date(
          now - (delay + Math.floor((i / count) ** 2 * 1350)) * 60000,
        ).toISOString(),
        service,
        route,
        method,
        kind,
        ...(service === "checkout-api" ? { dimensions: {
          region: i % 4 === 3 ? "eu-west-1" : "us-east-1",
          runtime: i % 3 === 0 ? "node-22" : "node-24",
        } } : {}),
        status,
        durationMs,
        release: i < count * 0.75 ? "v2.9.0" : "v2.8.1",
        spans: [
          { stage: "handler", durationMs: 18, outcome: "ok" },
          { stage, durationMs: durationMs - 21, outcome: "error" },
        ],
      };
      store.ingest(record);
      if (service === "checkout-api" && i <= 1) {
        // Keep the historical SDK failure and its stage summaries. Its trace
        // also contains actual fictional OTLP timing records, linked by IDs.
        const sample = distributedTrace(Date.parse(record.occurredAt),record.traceId);
        const root = sample.traces.resourceSpans[0].scopeSpans[0].spans[0];
        root.kind = 1;
        root.attributes = [{key:"vibe.stage",value:{stringValue:"handler"}}];
        for (const path of ["traces","logs"]) {
          store.execute(otlpPlan("/v1/"+path, sample[path], store, now),true);
        }
      }
      // The first two checkout records can share a timestamp. Attach a log
      // to each trace so either deterministic E1 tie-break has context.
      if (i <= 1)
        store.ingestSignal({
          type: "log",
          eventId: record.eventId.replace("-4000-", "-4001-"),
          service,
          release: record.release,
          traceId: record.traceId,
          occurredAt: record.occurredAt,
          stage,
          severity: "warn",
          code: {
            timeout: "deadline_exceeded",
            capacity: "pool_wait",
            invalid_response: "invalid_payload",
            missing_resource: "resource_missing",
          }[kind],
        });
      if (
        i === 0 ||
        (i < 5 && ["checkout-api", "search-api"].includes(service))
      )
        store.ingestSignal({
          type: "success",
          eventId: record.eventId.replace("-4000-", "-4003-"),
          service,
          release: record.release,
          route,
          method,
          status: 200,
          ...(service === "checkout-api" ? { dimensions: {
            region: i % 4 === 3 ? "us-east-1" : "eu-west-1",
            runtime: i % 3 === 0 ? "node-22" : "node-24",
          } } : {}),
          durationMs: Math.floor(base / 10) + i * 53,
          occurredAt: new Date(now - (delay + 2 + i * 3) * 60000).toISOString(),
        });
      if (i === 0)
        store.ingestSignal({
          type: "deployment",
          eventId: record.eventId.replace("-4000-", "-4002-"),
          service,
          release: record.release,
          previousRelease: "v2.8.1",
          occurredAt: new Date(
            Date.parse(record.occurredAt) - 1800000,
          ).toISOString(),
        });
      if (i === 0 && service === "checkout-api") {
        const deployed = Date.parse(record.occurredAt) - 1_800_000;
        const left = Math.floor(deployed / 60000) * 60000;
        const right = Math.ceil(deployed / 60000) * 60000;
        for (let n = 0; n < 5; n++) {
          for (const [release, time, errors] of [["v2.8.1", left - (5-n)*60000, 1], [record.release, right + n*60000, 9]]) {
            store.execute(trafficPlan({ service, route, method, release, minuteStart:new Date(time).toISOString(),
              coverage:"complete", totalRequests:100, serverErrors:errors }, store, now), true);
          }
        }
      }
    }
  }
}
