import {
  day,
  hash,
  identity,
  InputError,
  logCodes,
  methods,
  requireInput,
  readDimensions,
  severities,
  shape,
  stages,
  traceKey,
} from "./model.js";

const baseFields = ["type", "eventId", "service", "release", "occurredAt"];

// Context signals share the request intake budget and storage ceiling.
export function signalPlan(value, options, now, graph = null) {
  const type = value?.type;
  requireInput(
    ["log", "deployment", "success"].includes(type),
    "Expected a log, deployment or successful request.",
  );
  shape(value, [
    ...baseFields,
    ...{
      log: ["traceId", "stage", "severity", "code"],
      deployment: ["previousRelease"],
      success: ["route", "method", "status", "durationMs", ...(Object.hasOwn(value,"dimensions") ? ["dimensions"] : [])],
    }[type],
  ]);
  const { id, occurred } = identity(value, options.catalog, now, options.days);
  const { service, release } = value;
  let trace = null,
    stage = null,
    severity = null,
    code = null,
    previousRelease = null;
  let route = null,
    method = null,
    status = null,
    duration = null;
  if (type === "log") {
    trace = traceKey(value.traceId);
    requireInput(
      stages.includes(value.stage) &&
        severities.includes(value.severity) &&
        logCodes.includes(value.code),
      "Use a registered stage, severity and log code.",
    );
    ({ stage, severity, code } = value);
  } else if (type === "deployment") {
    requireInput(
      options.catalog.releases.includes(value.previousRelease) &&
        value.previousRelease !== release,
      "Register distinct previous and active releases.",
    );
    previousRelease = value.previousRelease;
  } else {
    ({ route, method, status, durationMs: duration } = value);
    requireInput(
      options.catalog.routes.includes(route) &&
        methods.includes(method) &&
        Number.isInteger(status) &&
        status >= 200 &&
        status <= 299 &&
        Number.isInteger(duration) &&
        duration >= 0 &&
        duration <= 600000,
      "Expected a registered route, HTTP 2xx and a bounded duration.",
    );
  }
  const fields = [
    id,
    type,
    service,
    release,
    trace,
    stage,
    severity,
    code,
    previousRelease,
    route,
    method,
    status,
    duration,
    occurred,
  ];
  const dimensions = readDimensions(value);
  const legacy = hash(JSON.stringify(dimensions ? [...fields, dimensions] : fields));
  const digest = graph ? hash(JSON.stringify([legacy, graph])) : legacy;
  if (graph) fields[4] = graph.trace;
  return {
    statements: [
      [
        `INSERT INTO signals(id,type,service,release,trace,stage,severity,code,previous_release,route,method,status,duration,occurred,received,digest,span_key,parent_key,start_us,end_us,region,runtime)
        SELECT ?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?
        WHERE (SELECT used FROM storage_meter WHERE id=1) < ?
          AND COALESCE((SELECT used FROM intake_budget WHERE bucket=?),0) < ?
        ON CONFLICT(id) DO NOTHING RETURNING id`,
        [
          ...fields,
          now,
          digest, graph?.span ?? null, graph?.parent ?? null, graph?.start ?? null, graph?.end ?? null,
          dimensions?.region ?? null, dimensions?.runtime ?? null,
          options.capacity,
          Math.floor(now / day),
          options.daily,
        ],
      ],
      ["SELECT digest FROM signals WHERE id=?", [id]],
    ],
    result([inserted, existing]) {
      if (!existing.length)
        throw new InputError("Workspace intake quota reached.", 429);
      if (existing[0].digest !== digest && !(graph && existing[0].digest === legacy))
        throw new InputError(
          "Signal ID already used with different content.",
          409,
        );
      return { type, duplicate: !inserted.length };
    },
  };
}

// Anchor the comparison to the same E1 row selected by detailPlan in this
// transaction. A service may roll back or activate another release after an
// older matching deployment, so only the latest preceding activation is eligible.
export function contextStatements(id, after) {
  const anchor = `WITH latest AS MATERIALIZED (
    SELECT service,release,trace,route,method,occurred FROM events WHERE incident=? AND occurred>?
    ORDER BY occurred DESC,id LIMIT 1
  )`;
  return [
    [
      `${anchor}
      SELECT s.type,s.service,s.release,substr(s.trace,1,16) AS trace,s.stage,s.severity,s.code,s.occurred
      FROM latest AS e CROSS JOIN signals AS s
      WHERE s.type='log' AND s.trace=e.trace AND s.service=e.service AND s.release=e.release
        AND s.occurred>? AND s.occurred BETWEEN e.occurred-300000 AND e.occurred+300000
      ORDER BY s.occurred DESC,s.id LIMIT 4`,
      [id, after, after],
    ],
    [
      `${anchor}
      SELECT s.type,s.service,s.release,s.previous_release AS previousRelease,s.occurred
      FROM latest AS e CROSS JOIN signals AS s
      WHERE s.type='deployment' AND s.service=e.service AND s.occurred>?
        AND s.occurred BETWEEN e.occurred-86400000 AND e.occurred
      ORDER BY s.occurred DESC,s.id LIMIT 1`,
      [id, after, after],
    ],
  ];
}
export function correlate(logs, deployments, successes, latest) {
  const context = logs.map((s, i) => ({ ...s, ref: "L" + (i + 1) }));
  if (deployments[0]?.release === latest.release)
    context.push({ ...deployments[0], ref: "D1" });
  if (successes.length) {
    // Dimension buckets belong only in the bounded comparison, never in the
    // nearest-success timeline, offline fixture or local-model prompt.
    const { region, runtime, ...success } = successes[0];
    context.push({ ...success, ref: "S1" });
  }
  return context;
}
