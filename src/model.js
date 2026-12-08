import { createHash } from "node:crypto";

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
  capacity: "Connection pool exhausted",
  invalid_response: "Invalid dependency response",
  missing_resource: "Resource unavailable",
});
export const stages = ["handler", "database", "upstream", "queue", "serialize"];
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
  ]);
  requireInput(
    typeof value.eventId === "string" &&
      uuid.test(value.eventId) &&
      typeof value.traceId === "string" &&
      /^[0-9a-f]{32}$/i.test(value.traceId) &&
      !/^0+$/.test(value.traceId),
    "Invalid event or trace ID.",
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
      catalog.routes.includes(value.route) &&
      catalog.releases.includes(value.release),
    "Use registered service, route template and release labels.",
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
    id: hash(value.eventId.toLowerCase()),
    incident,
    trace: hash(value.traceId.toLowerCase()),
    service,
    route,
    method,
    kind,
    release,
    status,
    duration,
    spans: JSON.stringify(spans),
    occurred,
  };
}

export function investigate(events) {
  if (!events.length) return { observations: [], hypotheses: [] };
  const first = events[0];
  const refs = ["E1"];
  const observations = [
    {
      text: `The latest sampled request returned HTTP ${first.status} after ${first.duration} ms on ${first.release}.`,
      refs,
    },
  ];
  const failed = first.spans
    .filter((s) => s.outcome === "error")
    .sort((a, b) => b.durationMs - a.durationMs)[0];
  if (failed)
    observations.push({
      text: `The ${failed.stage} span recorded an error and lasted ${failed.durationMs} ms.`,
      refs,
    });
  const previous = events.findIndex((e) => e.release !== first.release);
  if (previous > 0) {
    observations.push({
      text: `The same failure group appears in ${first.release} and ${events[previous].release}.`,
      refs: ["E1", "E" + (previous + 1)],
    });
  }
  const hypotheses = [
    {
      text: failed
        ? `The ${failed.stage} stage may help explain this failure. Compare it with a successful request from the same release.`
        : "The request record does not isolate the failing stage. Compare a successful trace on this route.",
      refs,
    },
  ];
  return { observations, hypotheses };
}
export function makeBundle(events) {
  // Replace operator-defined strings, identifiers and absolute times before crossing the export boundary.
  const newest = events[0].occurred;
  return {
    schema: "vibe.fixture.v1",
    events: events.map((e) => ({
      ageSeconds: Math.floor((newest - e.occurred) / 60000) * 60,
      kind: e.kind,
      method: e.method,
      status: e.status,
      durationMs: Math.floor(e.duration / 50) * 50,
      spans: e.spans.map((s) => ({
        ...s,
        durationMs: Math.floor(s.durationMs / 50) * 50,
      })),
    })),
  };
}
export function replay(bundle) {
  shape(bundle, ["schema", "events"]);
  requireInput(
    bundle.schema === "vibe.fixture.v1" &&
      Array.isArray(bundle.events) &&
      bundle.events.length > 0 &&
      bundle.events.length <= 12,
    "Expected a v1 fixture containing 1–12 events.",
  );
  let previous = 0;
  const events = bundle.events.map((e, i) => {
    shape(e, ["ageSeconds", "kind", "method", "status", "durationMs", "spans"]);
    requireInput(
      integer(e.ageSeconds, previous, 91 * 86400) &&
        (i !== 0 || e.ageSeconds === 0),
      "Invalid evidence order.",
    );
    previous = e.ageSeconds;
    // Reuse the intake validator with entirely synthetic identifiers and local labels.
    const fake = {
      eventId: "00000000-0000-4000-8000-000000000001",
      traceId: "1".repeat(32),
      occurredAt: new Date(0).toISOString(),
      service: "fixture",
      route: "/fixture",
      release: "fixture-release",
      method: e.method,
      kind: e.kind,
      status: e.status,
      durationMs: e.durationMs,
      spans: e.spans,
    };
    const row = normalize(
      fake,
      {
        services: ["fixture"],
        routes: ["/fixture"],
        releases: ["fixture-release"],
      },
      0,
      1,
    );
    return {
      ref: `E${i + 1}`,
      offsetSeconds: -e.ageSeconds,
      kind: row.kind,
      method: row.method,
      status: row.status,
      release: row.release,
      duration: row.duration,
      spans: JSON.parse(row.spans),
    };
  });
  return { mode: "offline fixture", events, ...investigate(events) };
}
