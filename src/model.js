import { pickDimensions, validDimensions } from "./dimensions.js";
import { createHash } from "node:crypto";
import { investigate } from "../public/investigation.js";
export { investigate };

export class InputError extends Error {
  constructor(message, status = 400) {
    super(message);
    this.status = status;
  }
}
export function requireInput(condition, message, status) {
  if (!condition) throw new InputError(message, status);
}
export const cases = Object.freeze({
  timeout: "Upstream timeout",
  http_error: "HTTP request failed",
  capacity: "Connection pool exhausted",
  invalid_response: "Invalid dependency response",
  missing_resource: "Resource unavailable",
});
export const stages = ["handler", "database", "upstream", "queue", "serialize"];
export const severities = ["info", "warn", "error"];
export const logCodes = [
  "retry_scheduled",
  "deadline_exceeded",
  "pool_wait",
  "dependency_unavailable",
  "invalid_payload",
  "resource_missing",
];
export const methods = ["GET", "POST", "PATCH", "PUT", "DELETE"];
export const hash = (value) => createHash("sha256").update(value).digest("hex");
export const day = 86_400_000;
const uuid = /^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i;
const integer = (v, min, max) =>
  Number.isSafeInteger(v) && v >= min && v <= max;

export function shape(value, keys) {
  requireInput(
    value &&
      typeof value === "object" &&
      !Array.isArray(value) &&
      Object.keys(value).length === keys.length &&
      keys.every((k) => Object.hasOwn(value, k)),
    "Unexpected or missing fields. Send only fields in the v1 schema.",
  );
}
export function traceKey(traceId) {
  requireInput(
    typeof traceId === "string" &&
      /^[a-f0-9]{32}$/i.test(traceId) &&
      !/^0+$/.test(traceId),
    "Invalid trace ID.",
  );
  return hash(traceId.toLowerCase());
}
export function identity(value, catalog, now, days) {
  requireInput(
    typeof value.eventId === "string" && uuid.test(value.eventId),
    "Invalid event ID.",
  );
  const occurred =
    typeof value.occurredAt === "string" ? Date.parse(value.occurredAt) : NaN;
  requireInput(
    typeof value.occurredAt === "string" &&
      /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{3})?Z$/.test(value.occurredAt) &&
      occurred > now - days * day &&
      occurred <= now + 60_000,
    "Timestamp outside the intake window.",
  );
  requireInput(
    catalog.services.includes(value.service) &&
      catalog.releases.includes(value.release),
    "Use registered service and release labels.",
  );
  return { id: hash(value.eventId.toLowerCase()), occurred };
}
export function readDimensions(value) {
  if (!Object.hasOwn(value, "dimensions")) return null;
  requireInput(validDimensions(value.dimensions), "Expected only recognized region or runtime buckets.");
  return pickDimensions(value.dimensions);
}
export function normalize(value, catalog, now, days) {
  shape(value, [
    "eventId",
    "traceId",
    "occurredAt",
    "service",
    "route",
    "kind",
    "release",
    "method",
    "status",
    "durationMs",
    "spans",
    ...(Object.hasOwn(value ?? {}, "dimensions") ? ["dimensions"] : []),
  ]);
  const dimensions = readDimensions(value);
  const { id, occurred } = identity(value, catalog, now, days);
  const trace = traceKey(value.traceId);
  requireInput(
    catalog.routes.includes(value.route),
    "Use a registered route template.",
  );
  requireInput(
    typeof value.kind === "string" &&
      Object.hasOwn(cases, value.kind) &&
      methods.includes(value.method) &&
      integer(value.status, 400, 599) &&
      integer(value.durationMs, 0, 600_000),
    "Invalid error class, method, status or duration.",
  );
  requireInput(
    Array.isArray(value.spans) && value.spans.length <= 8,
    "Submit at most eight child spans.",
  );
  const spans = value.spans.map((span) => {
    shape(span, ["stage", "durationMs", "outcome"]);
    requireInput(
      stages.includes(span.stage) &&
        integer(span.durationMs, 0, value.durationMs) &&
        ["ok", "error"].includes(span.outcome),
      "Invalid child span.",
    );
    return {
      stage: span.stage,
      durationMs: span.durationMs,
      outcome: span.outcome,
    };
  });
  const {
    service,
    route,
    method,
    kind,
    release,
    status,
    durationMs: duration,
  } = value;
  const incident = hash(JSON.stringify([service, route, method, kind])).slice(
    0,
    24,
  );
  return {
    id,
    incident,
    trace,
    service,
    route,
    method,
    kind,
    release,
    status,
    duration,
    spans: JSON.stringify(spans),
    occurred,
    ...(dimensions ? { dimensions } : {}),
  };
}

export function makeBundle(events, context = []) {
  const newest = events[0].occurred;
  const releases = [...new Set(events.map((e) => e.release))];
  const extended = context.length > 0 || releases.length > 1;
  const bundle = {
    schema: extended ? "vibe.fixture.v2" : "vibe.fixture.v1",
    events: events.map((e) => ({
      ageSeconds: Math.floor((newest - e.occurred) / 60000) * 60,
      ...(extended ? { releaseSlot: releases.indexOf(e.release) } : {}),
      kind: e.kind,
      method: e.method,
      status: e.status,
      durationMs: Math.floor(e.duration / 50) * 50,
      spans: e.spans.map(({ stage, outcome, durationMs }) => ({
        stage,
        outcome,
        durationMs: Math.floor(durationMs / 50) * 50,
      })),
    })),
  };
  if (extended)
    bundle.context = context.map((signal) => ({
      type: signal.type,
      offsetSeconds: Math.trunc((signal.occurred - newest) / 60000) * 60,
      ...(signal.type === "log"
        ? { severity: signal.severity, stage: signal.stage, code: signal.code }
        : {}),
      ...(signal.type === "success"
        ? {
            status: signal.status,
            durationMs: Math.floor(signal.duration / 50) * 50,
          }
        : {}),
      ...(signal.type === "deployment" &&
      releases.includes(signal.previousRelease)
        ? { previousSlot: releases.indexOf(signal.previousRelease) }
        : {}),
    }));
  return bundle;
}

function replayContext(signals) {
  requireInput(
    Array.isArray(signals) && signals.length <= 6,
    "Expected at most six contextual records.",
  );
  let logs = 0,
    deployments = 0,
    successes = 0;
  return signals.map((s) => {
    requireInput(
      ["deployment", "log", "success"].includes(s?.type),
      "Invalid fixture signal type.",
    );
    const common = {
      type: s.type,
      service: "fixture",
      release: "fixture-release-0",
    };
    if (s.type === "log") {
      shape(s, ["type", "offsetSeconds", "severity", "stage", "code"]);
      requireInput(
        ++logs <= 4 &&
          integer(s.offsetSeconds, -300, 300) &&
          severities.includes(s.severity) &&
          stages.includes(s.stage) &&
          logCodes.includes(s.code),
        "Invalid log projection.",
      );
      return {
        ...common,
        occurred: s.offsetSeconds * 1000,
        ref: "L" + logs,
        stage: s.stage,
        severity: s.severity,
        code: s.code,
      };
    }
    if (s.type === "success") {
      shape(s, ["type", "offsetSeconds", "status", "durationMs"]);
      requireInput(
        ++successes === 1 &&
          integer(s.offsetSeconds, -3600, 0) &&
          integer(s.status, 200, 299) &&
          integer(s.durationMs, 0, 600000),
        "Invalid successful-request projection.",
      );
      return {
        ...common,
        occurred: s.offsetSeconds * 1000,
        ref: "S1",
        status: s.status,
        duration: s.durationMs,
      };
    }
    const hasSlot = Object.hasOwn(s, "previousSlot");
    shape(s, ["type", "offsetSeconds", ...(hasSlot ? ["previousSlot"] : [])]);
    requireInput(
      !hasSlot || integer(s.previousSlot, 1, 11),
      "Invalid previous release slot.",
    );
    requireInput(
      ++deployments === 1 && integer(s.offsetSeconds, -86400, 0),
      "Invalid deployment projection.",
    );
    return {
      ...common,
      occurred: s.offsetSeconds * 1000,
      ref: "D1",
      previousRelease: hasSlot
        ? "fixture-release-" + s.previousSlot
        : "fixture-previous-release",
    };
  });
}
export function replay(bundle) {
  const extended = bundle?.schema === "vibe.fixture.v2";
  shape(
    bundle,
    extended ? ["schema", "events", "context"] : ["schema", "events"],
  );
  requireInput(
    (extended || bundle.schema === "vibe.fixture.v1") &&
      Array.isArray(bundle.events) &&
      bundle.events.length > 0 &&
      bundle.events.length <= 12,
    "Expected a supported fixture containing 1–12 events.",
  );
  let previous = 0;
  const events = bundle.events.map((e, i) => {
    shape(e, [
      "ageSeconds",
      "kind",
      "method",
      "status",
      "durationMs",
      "spans",
      ...(extended ? ["releaseSlot"] : []),
    ]);
    requireInput(
      integer(e.ageSeconds, previous, 91 * 86400) &&
        (i !== 0 || e.ageSeconds === 0) &&
        (!extended ||
          (integer(e.releaseSlot, 0, 11) && (i !== 0 || e.releaseSlot === 0))),
      "Invalid evidence order or release slot.",
    );
    previous = e.ageSeconds;
    const release = extended
      ? "fixture-release-" + e.releaseSlot
      : "fixture-release";
    // Validate synthetic records identically to intake. Relative times remain relative to E1.
    const fake = {
      eventId: "00000000-0000-4000-8000-000000000001",
      traceId: "1".repeat(32),
      occurredAt: new Date(0).toISOString(),
      service: "fixture",
      route: "/fixture",
      release,
      method: e.method,
      kind: e.kind,
      status: e.status,
      durationMs: e.durationMs,
      spans: e.spans,
    };
    const row = normalize(
      fake,
      { services: ["fixture"], routes: ["/fixture"], releases: [release] },
      0,
      1,
    );
    return {
      ref: `E${i + 1}`,
      offsetSeconds: -e.ageSeconds,
      occurred: -e.ageSeconds * 1000,
      service: row.service,
      route: row.route,
      kind: row.kind,
      method: row.method,
      status: row.status,
      release: row.release,
      duration: row.duration,
      spans: JSON.parse(row.spans),
    };
  });
  const context = extended ? replayContext(bundle.context) : [];
  return {
    mode: "offline fixture",
    events,
    context,
    ...investigate(events, context),
  };
}
