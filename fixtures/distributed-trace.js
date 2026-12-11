// Fictional telemetry for the local OTLP intake. No operation names or payloads are required.
import { randomBytes } from "node:crypto";
const attr = (key, stringValue) => ({ key, value: { stringValue } });
const ns = (ms) => (BigInt(ms) * 1000000n).toString();

export function distributedTrace(
  now = Date.now(),
  traceId = randomBytes(16).toString("hex"),
) {
  const [root, client, downstream] = ["1", "2", "3"].map((d) => d.repeat(16));
  const resource = (service) => ({
    attributes: [
      attr("service.name", service),
      attr("service.version", "v2.9.0"),
    ],
  });
  const http = (route, status) => [
    attr("http.route", route),
    attr("http.request.method", "POST"),
    { key: "http.response.status_code", value: { intValue: String(status) } },
  ];
  const span = (spanId, parentSpanId, kind, start, end, attributes) => ({
    traceId,
    spanId,
    parentSpanId,
    kind,
    startTimeUnixNano: ns(start),
    endTimeUnixNano: ns(end),
    attributes,
  });
  const entry = span(root, "", 2, now - 2400, now, http("/checkout", 504));
  const call = span(client, root, 3, now - 1800, now - 200, [
    attr("vibe.stage", "upstream"),
  ]);
  const remote = span(
    downstream,
    client,
    2,
    now - 1700,
    now - 300,
    http("/orders/:id", 200),
  );
  return {
    traces: {
      resourceSpans: [
        {
          resource: resource("checkout-api"),
          scopeSpans: [{ spans: [entry, call] }],
        },
        { resource: resource("order-sync"), scopeSpans: [{ spans: [remote] }] },
      ],
    },
    logs: {
      resourceLogs: [
        {
          resource: resource("order-sync"),
          scopeLogs: [
            {
              logRecords: [
                {
                  traceId,
                  spanId: downstream,
                  timeUnixNano: ns(now - 400),
                  severityNumber: 13,
                  attributes: [
                    attr("vibe.stage", "handler"),
                    attr("vibe.log.code", "retry_scheduled"),
                  ],
                },
              ],
            },
          ],
        },
      ],
    },
  };
}
