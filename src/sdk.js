import { pickDimensions } from "./dimensions.js";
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
    sourceFrame,
  } = fields;
  const dimensions = pickDimensions(fields.dimensions);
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
    ...(sourceFrame ? {sourceFrame: {key:sourceFrame.key,line:sourceFrame.line}} : {}),
    ...(dimensions ? { dimensions } : {}),
    spans: spans.map(({ stage, outcome, durationMs }) => ({
      stage,
      outcome,
      durationMs,
    })),
  };
}
export function captureLog({
  service,
  release,
  traceId,
  stage,
  severity,
  code,
  occurredAt,
}) {
  return {
    type: "log",
    eventId: randomUUID(),
    occurredAt: occurredAt ?? new Date().toISOString(),
    service,
    release,
    traceId,
    stage,
    severity,
    code,
  };
}
export function captureDeployment({
  service,
  release,
  previousRelease,
  occurredAt,
}) {
  return {
    type: "deployment",
    eventId: randomUUID(),
    occurredAt: occurredAt ?? new Date().toISOString(),
    service,
    release,
    previousRelease,
  };
}
export function captureSuccess({
  service,
  release,
  route,
  method,
  status,
  durationMs,
  occurredAt,
  dimensions: fields,
}) {
  const dimensions = pickDimensions(fields);
  return {
    type: "success",
    eventId: randomUUID(),
    occurredAt: occurredAt ?? new Date().toISOString(),
    service,
    release,
    route,
    method,
    status,
    durationMs,
    ...(dimensions ? { dimensions } : {}),
  };
}
// Send every final minute from one authoritative counter at the service boundary.
// Retries reuse the scope and minute; Vibe rejects contradictory snapshots.
export async function sendReleaseTraffic(endpoint, token, counts) {
  return post(endpoint, token, "/api/v1/release-traffic", counts);
}
export async function send(endpoint, token, event) {
  const path = ["log", "deployment", "success"].includes(event?.type)
    ? "/api/v1/signals"
    : "/api/v1/events";
  return post(endpoint, token, path, event);
}
async function post(endpoint, token, path, event) {
  const base = new URL(endpoint);
  if (base.username || base.password || base.search || base.hash ||
      !["/", "/env/staging/"].includes(base.pathname))
    throw new Error("Use the workspace origin or its /env/staging/ URL.");
  const url = new URL("." + path, base);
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

// This endpoint requires an environment-specific deploy credential, never an ingest token.
export const registerCiDeployment = (endpoint, deployToken, manifest) =>
  post(endpoint, deployToken, "/api/v1/ci/deployments", manifest);
export { captureSourceFrame } from "./source-frame.js";
