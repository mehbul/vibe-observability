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
        status,
        durationMs,
        release: i < count * 0.75 ? "v2.9.0" : "v2.8.1",
        spans: [
          { stage: "handler", durationMs: 18, outcome: "ok" },
          { stage, durationMs: durationMs - 21, outcome: "error" },
        ],
      };
      store.ingest(record);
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
    }
  }
}
