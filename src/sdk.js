import { randomUUID } from "node:crypto";

// Pass a trusted endpoint and ingest credential from service configuration.
// Capture the event once so transport retries reuse its id and timestamp.
export function capture(fields) {
  const {
    service,
    route,
    method,
    kind,
    status,
    release,
    durationMs,
    spans = [],
    traceId,
  } = fields;
  if (!Array.isArray(spans) || spans.length > 8)
    throw new Error("Capture at most eight child spans.");
  return {
    eventId: randomUUID(),
    traceId: traceId ?? randomUUID().replaceAll("-", ""),
    occurredAt: new Date().toISOString(),
    service,
    route,
    method,
    kind,
    status,
    release,
    durationMs,
    spans: spans.map(({ stage, outcome, durationMs }) => ({
      stage,
      outcome,
      durationMs,
    })),
  };
}
export async function send(endpoint, token, event) {
  const url = new URL("/api/v1/events", endpoint);
  if (
    !(
      url.protocol === "https:" ||
      (url.protocol === "http:" &&
        ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname))
    )
  )
    throw new Error("Use HTTPS or local loopback.");
  const response = await fetch(url, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: "Bearer " + token,
    },
    body: JSON.stringify(event),
    redirect: "error",
    signal: AbortSignal.timeout(4000),
  });
  if (!response.ok)
    throw new Error("Vibe intake returned HTTP " + response.status);
  return response.json();
}
