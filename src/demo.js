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
      store.ingest({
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
      });
    }
  }
}
