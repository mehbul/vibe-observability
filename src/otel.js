// Local projectors for individual OTLP/HTTP JSON resource and signal objects.
import { createHash } from "node:crypto";
import {
  cases,
  InputError,
  logCodes,
  methods,
  requireInput,
  stages,
  hash,
  traceKey,
} from "./model.js";
import { ingestPlan } from "./queries.js";
import { pickDimensions, otlpRuntime } from "./dimensions.js";
import { segmentPlan } from "./waterfall.js";
import { signalPlan } from "./signals.js";

const schema = {
  "/v1/traces": ["resourceSpans", "scopeSpans", "spans", "rejectedSpans"],
  "/v1/logs": ["resourceLogs", "scopeLogs", "logRecords", "rejectedLogRecords"],
};
export const isOtlp = (path) => Object.hasOwn(schema, path);
const recordLimit = 16;
const isObject = (value) =>
  value && typeof value === "object" && !Array.isArray(value);
function items(value) {
  requireInput(
    Array.isArray(value) && value.length <= recordLimit,
    "Invalid or oversized OTLP envelope.",
    Array.isArray(value) ? 413 : 400,
  );
  return value;
}

function attribute(attributes, key) {
  requireInput(
    Array.isArray(attributes) && attributes.length <= 128,
    "Expected up to 128 OTLP attributes.",
  );
  const matches = attributes.filter((a) => a?.key === key);
  requireInput(matches.length <= 1, "Repeated OTLP attribute.");
  const value = matches[0]?.value;
  return key === "http.response.status_code"
    ? value?.intValue
    : value?.stringValue;
}
function resourceFields(resource, catalog) {
  const service = attribute(resource?.attributes, "service.name");
  const release = attribute(resource?.attributes, "service.version");
  requireInput(
    catalog?.services?.includes(service) &&
      catalog?.releases?.includes(release),
    "Unknown OTLP service or version.",
  );
  return { service, release };
}
function timestamp(ns) {
  requireInput(
    typeof ns === "string" && /^\d{1,20}$/.test(ns),
    "Invalid OTLP nanosecond timestamp.",
  );
  const value = BigInt(ns);
  requireInput(
    value <= 18446744073709551615n,
    "OTLP timestamp outside uint64 range.",
  );
  return value;
}
function key(parts) {
  const bytes = createHash("sha256")
    .update(JSON.stringify(parts))
    .digest()
    .subarray(0, 16);
  bytes[6] = (bytes[6] & 15) | 128;
  bytes[8] = (bytes[8] & 63) | 128;
  const s = bytes.toString("hex");
  return [
    s.slice(0, 8),
    s.slice(8, 12),
    s.slice(12, 16),
    s.slice(16, 20),
    s.slice(20),
  ].join("-");
}
function ids(record, spanRequired) {
  requireInput(
    typeof record?.traceId === "string" &&
      /^[a-f0-9]{32}$/i.test(record.traceId) &&
      !/^0+$/.test(record.traceId),
    "Expected a nonzero hex traceId.",
  );
  if (spanRequired || record.spanId !== undefined)
    requireInput(
      typeof record.spanId === "string" &&
        /^[a-f0-9]{16}$/i.test(record.spanId) &&
        !/^0+$/.test(record.spanId),
      "Expected a nonzero hex spanId.",
    );
  return {
    traceId: record.traceId.toLowerCase(),
    spanId: record.spanId?.toLowerCase(),
  };
}
// Real IDs never leave the projection. Parent and log joins use a
// domain-separated, trace-scoped digest; presentation refs are ephemeral.
function traceGraph(record, traceId, spanId, start, end) {
  const keyOf = (id) =>
    hash("vibe-span-v1:" + traceId + ":" + id.toLowerCase());
  const parent = record.parentSpanId;
  requireInput(
    parent === undefined ||
      parent === "" ||
      (typeof parent === "string" && /^[a-f0-9]{16}$/i.test(parent)),
    "Invalid parent span ID.",
  );
  return {
    trace: traceKey(traceId),
    span: spanId ? keyOf(spanId) : null,
    parent: parent && !/^0+$/.test(parent) ? keyOf(parent) : null,
    start: start === undefined ? null : Number(start / 1000n),
    end: end === undefined ? null : Number(end / 1000n),
  };
}
function projectOtelLog(resource, record, catalog) {
  const { service, release } = resourceFields(resource, catalog);
  const { traceId, spanId } = ids(record, false);
  const ns = timestamp(record.timeUnixNano);
  const n = record.severityNumber;
  requireInput(
    Number.isInteger(n) && n >= 9 && n <= 24,
    "Only INFO through FATAL logs are projected.",
  );
  const stage = attribute(record.attributes, "vibe.stage");
  const code = attribute(record.attributes, "vibe.log.code");
  requireInput(
    stages.includes(stage) && logCodes.includes(code),
    "Expected registered diagnostic stage and code.",
  );
  const severity = n < 13 ? "info" : n < 17 ? "warn" : "error";
  return {
    graph: traceGraph({}, traceId, spanId),
    item: {
      type: "log",
      eventId: key([
        "log",
        service,
        release,
        traceId,
        spanId,
        ns.toString(),
        stage,
        severity,
        code,
      ]),
      occurredAt: new Date(Number(ns / 1000000n)).toISOString(),
      service,
      release,
      traceId,
      stage,
      severity,
      code,
    },
  };
}
function projectOtelSpan(resource, record, catalog) {
  const { service, release } = resourceFields(resource, catalog);
  const { traceId, spanId } = ids(record, true);

  const start = timestamp(record.startTimeUnixNano);
  const end = timestamp(record.endTimeUnixNano);
  requireInput(
    end >= start && end - start <= 600000000000n,
    "Invalid span duration.",
  );
  const graph = traceGraph(record, traceId, spanId, start, end);
  const occurredAt = new Date(Number(end / 1000000n)).toISOString();
  if (record.kind !== 2) {
    requireInput(Number.isInteger(record.kind), "Unsupported span kind.");
    const role = { 1: "internal", 3: "client", 4: "producer", 5: "consumer" }[
      record.kind
    ];
    requireInput(
      Number.isInteger(record.kind) && role,
      "Unsupported span kind.",
    );
    const stage = attribute(record.attributes ?? [], "vibe.stage");
    return {
      graph,
      item: {
        type: "timing",
        eventId: key(["timing", service, traceId, spanId]),
        service,
        release,
        occurredAt,
        role,
        stage: stages.includes(stage) ? stage : null,
      },
    };
  }
  const route = attribute(record.attributes, "http.route");
  const method = attribute(record.attributes, "http.request.method");
  const rawStatus = attribute(record.attributes, "http.response.status_code");
  const kind = attribute(record.attributes, "vibe.error.kind") ?? "http_error";
  requireInput(
    catalog.routes.includes(route) &&
      methods.includes(method) &&
      (typeof rawStatus === "number" || typeof rawStatus === "string") &&
      /^\d{3}$/.test(String(rawStatus)),
    "Expected a registered HTTP route, method and status.",
  );
  const status = Number(rawStatus);
  // Optional resource context cannot invalidate otherwise usable telemetry.
  // Ignore ambiguous duplicates or types, and never retain arbitrary values.
  const optional = name => {
    const matches = resource.attributes.filter(a => a?.key === name);
    return matches.length === 1 ? matches[0]?.value?.stringValue : undefined;
  };
  const dimensions = pickDimensions({
    region: optional("cloud.region"),
    runtime: otlpRuntime(optional("process.runtime.name"), optional("process.runtime.version")),
  });
  const common = {
    ...(dimensions ? { dimensions } : {}),
    service,
    release,
    route,
    method,
    status,
    occurredAt,
    durationMs: Number((end - start) / 1000000n),
  };
  if (status >= 200 && status <= 299)
    return {
      graph,
      item: {
        ...common,
        type: "success",
        eventId: key(["success", service, traceId, spanId]),
      },
    };
  requireInput(
    status >= 400 &&
      status <= 599 &&
      typeof kind === "string" &&
      Object.hasOwn(cases, kind),
    "Expected an HTTP 2xx or classified 4xx/5xx.",
  );
  return {
    graph,
    item: {
      ...common,
      eventId: key(["failure", service, traceId, spanId]),
      traceId,
      kind,
      spans: [],
    },
  };
}

export function otlpPlan(path, body, options, now) {
  const [resourceKey, scopeKey, recordKey, rejectedKey] = schema[path];
  requireInput(isObject(body), "Expected an OTLP JSON object.");
  requireInput(
    !Object.keys(schema).some(
      (other) => other !== path && Object.hasOwn(body, schema[other][0]),
    ),
    "OTLP envelope does not match this endpoint.",
  );
  const plans = [];
  let rejected = 0,
    total = 0;
  for (const resource of items(body[resourceKey] ?? [])) {
    requireInput(isObject(resource), "Invalid OTLP resource group.");
    for (const scope of items(resource[scopeKey] ?? [])) {
      requireInput(isObject(scope), "Invalid OTLP scope group.");
      for (const record of items(scope[recordKey] ?? [])) {
        requireInput(
          ++total <= recordLimit,
          "Send at most 16 records per export.",
          413,
        );
        try {
          const { item, graph } =
            path === "/v1/traces"
              ? projectOtelSpan(resource.resource, record, options.catalog)
              : projectOtelLog(resource.resource, record, options.catalog);
          const plan =
            item.type === "timing"
              ? segmentPlan
              : item.type
                ? signalPlan
                : ingestPlan;
          plans.push(plan(item, options, now, graph));
        } catch (error) {
          if (!(error instanceof InputError)) throw error;
          rejected++;
        }
      }
    }
  }
  return {
    statements: plans.flatMap((plan) => plan.statements),
    result(rows) {
      let offset = 0,
        blocked = 0,
        rejectedCount = rejected;
      for (const plan of plans) {
        const size = plan.statements.length;
        try {
          plan.result(rows.slice(offset, offset + size));
        } catch (error) {
          if (!(error instanceof InputError)) throw error;
          if (error.status === 429) blocked++;
          rejectedCount++;
        }
        offset += size;
      }
      if (total > 0 && blocked === total)
        throw new InputError("Workspace intake quota reached.", 429);
      return rejectedCount > 0
        ? {
            partialSuccess: {
              [rejectedKey]: String(rejectedCount),
              errorMessage:
                "Records rejected by telemetry validation, deduplication or workspace limits.",
            },
          }
        : {};
    },
  };
}

export function otlpError(status, message) {
  const codes = {
    400: 3,
    401: 16,
    403: 7,
    404: 5,
    405: 12,
    413: 8,
    415: 3,
    429: 8,
    503: 14,
  };
  return { code: codes[status] ?? 13, message };
}
