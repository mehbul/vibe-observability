import { deliveryPath, deliveryToken, authorizeDelivery, deliveryPlan } from "../src/alert-delivery.js";
import { deployConfig, deployAccess, registrationPlan, deployRegistryPlan, incidentSources } from "../src/ci-provenance.js";
import { editIssue, githubTriage } from "../src/ownership.js";
import { isOtlp, otlpPlan, otlpError } from "../src/otel.js";
import { parseSourceMap } from "../src/source-map-core.js";
import { pinEvidence, validEvidenceVersion } from "../src/evidence-pin.js";
import { approveTraceMatchRequest, matchApprovedTraceHint, traceMatchPath } from "../src/imported-trace-match.js";
import { trafficPlan } from "../src/release-traffic.js";
import { signalPlan } from "../src/signals.js";
import { browseLogs } from "../src/log-explorer.js";
import { readRequestWindow, requestWindowCatalog, requestWindowPath } from "../src/request-window.js";
import { refreshRegressionAlerts, alertFeedPlan } from "../src/regression-alerts.js";
import { transitionPlan } from "../src/lifecycle.js";
import {
  assertScopeTokens, environmentChallenge, routeScope, scopedMetadata,
} from "../src/environments.js";
import catalog from "../fixtures/catalog.json";
import { InputError, makeBundle, requireInput } from "../src/model.js";
import {
  challenge,
  credentials,
  reader,
  writer,
  operatorAccess,
  securityHeaders,
  mediaType,
} from "../src/access.js";
import {
  ingestPlan,
  overviewPlan,
  detailPlan,
  pruneStatements,
} from "../src/queries.js";

// Conservative hard bounds for a single Free-plan workspace.
const bounds = { catalog, days: 7, daily: 1000, capacity: 5000 };
function workspaceOptions(env) {
  const value = env.VIBE_DAILY_LIMIT;
  if (value === undefined) return bounds;
  if (typeof value !== "string" || !/^[1-9][0-9]{0,3}$/.test(value) ||
      Number(value) > bounds.daily) throw new Error("Invalid Worker quota.");
  return { ...bounds, daily: Number(value) };
}

function workerScopes(env) {
  const stage = {
    DB: env.STAGING_DB,
    ASSETS: env.ASSETS,
    VIBE_READ_TOKEN: env.VIBE_STAGING_READ_TOKEN,
    VIBE_ALERT_FEED_TOKEN: env.VIBE_STAGING_ALERT_FEED_TOKEN,
    VIBE_INGEST_TOKEN: env.VIBE_STAGING_INGEST_TOKEN,
    VIBE_OPERATOR_TOKEN: env.VIBE_STAGING_OPERATOR_TOKEN,
    VIBE_DEPLOY_TOKEN: env.VIBE_STAGING_DEPLOY_TOKEN,
    VIBE_DEPLOY_SERVICE: env.VIBE_STAGING_DEPLOY_SERVICE,
    VIBE_DEPLOY_REPOSITORY: env.VIBE_STAGING_DEPLOY_REPOSITORY,
    VIBE_DAILY_LIMIT: env.VIBE_STAGING_DAILY_LIMIT,
    VIBE_SOURCE_MAP_JSON: env.VIBE_STAGING_SOURCE_MAP_JSON,
  };
  const enabled = Object.entries(stage).some(([key, value]) =>
    key !== "ASSETS" && value !== undefined);
  credentials(env.VIBE_READ_TOKEN, env.VIBE_INGEST_TOKEN, env.VIBE_OPERATOR_TOKEN);
  deployConfig(env, catalog);
  workerFeedToken(env);
  if (!enabled) return null;
  deployConfig(stage, catalog);
  workerFeedToken(stage);
  if (!stage.DB || !env.DB || stage.DB === env.DB)
    throw new Error("Scoped environments require separate D1 bindings.");
  credentials(stage.VIBE_READ_TOKEN, stage.VIBE_INGEST_TOKEN, stage.VIBE_OPERATOR_TOKEN);
  assertScopeTokens(env.VIBE_READ_TOKEN, env.VIBE_INGEST_TOKEN, env.VIBE_OPERATOR_TOKEN, env.VIBE_DEPLOY_TOKEN, env.VIBE_ALERT_FEED_TOKEN,
    stage.VIBE_READ_TOKEN, stage.VIBE_INGEST_TOKEN, stage.VIBE_OPERATOR_TOKEN, stage.VIBE_DEPLOY_TOKEN, stage.VIBE_ALERT_FEED_TOKEN);
  return stage;
}

function workerFeedToken(env) {
  return deliveryToken(env.VIBE_ALERT_FEED_TOKEN, env.VIBE_READ_TOKEN, env.VIBE_INGEST_TOKEN,
    env.VIBE_OPERATOR_TOKEN, env.VIBE_DEPLOY_TOKEN);
}

async function verifyDbScope(db, environment) {
  if (!environment) return;
  const row = await db.prepare("SELECT name FROM workspace_scope WHERE singleton=1").first();
  if (row?.name !== environment)
    throw new Error("D1 workspace scope is missing or does not match its binding.");
}

let cachedSource;
function workerSourceMap(raw) {
  if (raw === undefined) return null;
  if (cachedSource?.raw === raw) return cachedSource.map;
  const map = parseSourceMap(raw, catalog, false, 5_000);
  cachedSource = { raw, map };
  return map;
}
const staticFiles = new Set([
  "/",
  "/style.css",
  "/app.js",
  "/investigation.js",
  "/waterfall-view.js",
  "/import-sentry",
  "/sentry-import.css",
  "/sentry-case.js",
  "/saved-sentry-case.js",
  "/imported-fix-proof.js",
  "/sentry-import-ui.js",
]);
const json = (data, status = 200, extra = {}) =>
  Response.json(data, { status, headers: { ...securityHeaders, ...extra } });
async function run(db, plan) {
  if (!plan.statements.length) return plan.result([]);
  const rows = await db.batch(
    plan.statements.map(([sql, params]) => db.prepare(sql).bind(...params)),
  );
  return plan.result(rows.map((r) => r.results));
}
async function parseEvent(req) {
  mediaType(
    req.headers.get("content-type"),
    req.headers.get("content-encoding"),
  );
  requireInput(req.body, "Missing event body.");
  const stream = req.body.getReader(),
    buffer = new Uint8Array(8192);
  let size = 0;
  try {
    for (;;) {
      const { done, value } = await stream.read();
      if (done) break;
      if (size + value.length > buffer.length) {
        await stream.cancel();
        throw new InputError("Event exceeds 8 KiB.", 413);
      }
      buffer.set(value, size);
      size += value.length;
    }
  } finally {
    stream.releaseLock();
  }
  try {
    return JSON.parse(
      new TextDecoder("utf-8", { fatal: true }).decode(
        buffer.subarray(0, size),
      ),
    );
  } catch {
    throw new InputError("Invalid JSON.");
  }
}
export default {
  async fetch(req, env) {
    const url = new URL(req.url);
    let otlp = false;
    try {
      const stage = workerScopes(env);
      const scope = routeScope(url.pathname, Boolean(stage));
      if (!scope) throw new InputError("Resource unavailable.", 404);
      const { path, environment } = scope;
      otlp = isOtlp(path);
      if (url.search && !["/api/v1/incidents", "/api/v1/logs", requestWindowPath].includes(path))
        throw new InputError("Resource unavailable.", 404);
      if (environment === "staging") env = stage;
      const deploy = deployConfig(env, catalog);
      const options = { ...workspaceOptions(env), deploy };
      const auth = req.headers.get("authorization") ?? "";
      if (
        req.method === "POST" &&
        (otlp || ["/api/v1/events", "/api/v1/signals", "/api/v1/release-traffic"].includes(path))
      ) {
        requireInput(
          !req.headers.has("origin"),
          "Use the server-side SDK.",
          403,
        );
        writer(auth, env.VIBE_INGEST_TOKEN);
        await verifyDbScope(env.DB, environment);
        const value = await parseEvent(req);
        if (otlp)
          return json(
            await run(env.DB, otlpPlan(path, value, options, Date.now())),
          );
        const result = await run(
          env.DB,
          (path === "/api/v1/release-traffic" ? trafficPlan : path === "/api/v1/signals" ? signalPlan : ingestPlan)(
            value,
            options,
            Date.now(),
          ),
        );
        return json(result, result.duplicate ? 200 : 201);
      }
      if (req.method === "POST" && path === "/api/v1/ci/deployments") {
        deployAccess(deploy, auth, req.headers.has("origin") || req.headers.has("sec-fetch-site"));
        await verifyDbScope(env.DB, environment);
        const registration = await run(env.DB, registrationPlan(await parseEvent(req), deploy, catalog));
        return json(registration, registration.duplicate ? 200 : 201);
      }
      const action =
        req.method === "POST" &&
        /^\/api\/v1\/incidents\/([a-f0-9]{24})\/(status|issue)$/.exec(path);
      if (action) {
        operatorAccess(
          auth,
          env.VIBE_OPERATOR_TOKEN,
          req.headers.get("x-vibe-operator"),
          req.headers.get("origin"),
          url.host,
          req.headers.get("sec-fetch-site"),
        );
        await verifyDbScope(env.DB, environment);
        if (action[2] === "issue") return json(await editIssue(
          action[1], await parseEvent(req), workerSourceMap(env.VIBE_SOURCE_MAP_JSON),
          options, Date.now(), plan => run(env.DB, plan)
        ));
        return json(
          await run(
            env.DB,
            transitionPlan(
              action[1],
              await parseEvent(req),
              options,
              Date.now(),
            ),
          ),
        );
      }
      const traceMatch = path === traceMatchPath && req.method === "POST";
      if (otlp || (req.method !== "GET" && !traceMatch))
        throw new InputError("Method unavailable.", 405);
      if (path === deliveryPath) {
        authorizeDelivery(workerFeedToken(env), auth, req.headers.has("origin") || req.headers.has("sec-fetch-site"));
        await verifyDbScope(env.DB, environment);
        return json(await run(env.DB, deliveryPlan(options, Date.now(), environment)));
      }
      if (!reader(auth, env.VIBE_READ_TOKEN))
        return json({ error: "Reader credential required." }, 401, {
          "WWW-Authenticate": environmentChallenge(environment, challenge),
        });
      if (traceMatch) {
        approveTraceMatchRequest(
          req.headers.get("x-vibe-trace-match"),
          req.headers.get("origin"),
          req.headers.get("sec-fetch-site"),
          [url.origin],
        );
      }
      await verifyDbScope(env.DB, environment);
      if (traceMatch) {
        const scopedRun = plan => run(env.DB, plan);
        const sourceMap = workerSourceMap(env.VIBE_SOURCE_MAP_JSON);
        return json(await matchApprovedTraceHint(await parseEvent(req), {
          options,
          now: Date.now(),
          run: scopedRun,
          detailPlan,
          decorateSnapshot: async detail => ({
            ...detail, ...await incidentSources(detail, sourceMap, deploy, scopedRun),
          }),
          pinKey: env.VIBE_READ_TOKEN,
        }));
      }
      if (path === requestWindowPath) return json(await readRequestWindow(url.searchParams, {
        options, now: Date.now(), run: plan => run(env.DB, plan),
      }));
      if (path === "/api/v1/logs") return json(await browseLogs(url.searchParams, {
        options, now: Date.now(), secret: env.VIBE_READ_TOKEN, scope: environment,
        run: plan => run(env.DB, plan),
      }));
      if (path === "/api/v1/alerts") return json(await run(env.DB, alertFeedPlan(options, Date.now(), "quarter_hour")));
      if (staticFiles.has(path)) {
        // Static assets never need the authorization header.
        const asset = await env.ASSETS.fetch(new Request(url.origin + path));
        const response = new Response(asset.body, asset);
        for (const [key, value] of Object.entries(securityHeaders))
          response.headers.set(key, value);
        return response;
      }
      if (path === "/api/v1/incidents")
        return json({
          demo: false,
          ...scopedMetadata(environment),
          logExplorerAvailable: true,
          requestWindowCatalog: requestWindowCatalog(options),
          alertFeedAvailable: true,
          traceMatchAvailable: true,
          ...(options.deploy ? {deploymentRegistry:await run(env.DB,deployRegistryPlan(options.deploy, options.catalog))} : {}),
          ...(await run(
            env.DB,
            overviewPlan(options, Date.now(), url.searchParams, { includeIntake: true }),
          )),
        });
      const match = /^\/api\/v1\/incidents\/([0-9a-f]{24})(\/bundle)?$/.exec(
        path,
      );
      if (!match) throw new InputError("Resource unavailable.", 404);
      const detail = await run(
        env.DB,
        detailPlan(match[1], options, Date.now()),
      );
      const bundle = makeBundle(detail.events, detail.context);
      if (match[2])
        return json(bundle, 200, {
          "Content-Disposition": 'attachment; filename="vibe-fixture.json"',
        });
      const sourceMap = workerSourceMap(env.VIBE_SOURCE_MAP_JSON);
      const snapshot = { ...detail, ...await incidentSources(detail, sourceMap, deploy, plan => run(env.DB, plan)) };
      const version = pinEvidence(snapshot, env.VIBE_READ_TOKEN);
      const expected = req.headers.get("vibe-evidence-version");
      if (expected !== null) {
        requireInput(validEvidenceVersion(expected), "Invalid evidence version.");
        if (expected !== version) return json({ state: "evidence_changed" }, 409);
      }
      return json({
        ...snapshot,
        ...(environment ? { environment } : {}),
        ...await githubTriage(detail, sourceMap, snapshot.sources, plan => run(env.DB, plan)),
        evidenceVersion: version,
        ...(env.VIBE_OPERATOR_TOKEN ? { operatorActions: true } : {}),
        bundle,
      });
    } catch (error) {
      if (otlp) {
        const status = error instanceof InputError ? error.status : 503;
        return json(
          otlpError(
            status,
            status === 503 ? "Workspace unavailable." : error.message,
          ),
          status,
          status === 429 ? { "Retry-After": "60" } : {},
        );
      }
      if (error instanceof InputError)
        return json({ error: error.message }, error.status);
      return json(
        {
          error:
            "Workspace unavailable. Check credentials, D1 migrations and provider limits.",
        },
        503,
      );
    }
  },
  async scheduled(controller, env) {
    // Keep full retention maintenance hourly; the three extra invocations
    // only continue alert scanning. Match the checked-in Wrangler expressions.
    const prune = controller.cron === "17 * * * *";
    if (!prune && controller.cron !== "2,32,47 * * * *") return;
    const stage = workerScopes(env);
    const scopes = stage ? [[env.DB, "production"], [stage.DB, "staging"]] : [[env.DB, null]];
    await Promise.all(scopes.map(async ([db, environment]) => {
      await verifyDbScope(db, environment);
      const now = Date.now();
      if (prune) {
        const statements = pruneStatements(bounds, now, 500);
        await db.batch(statements.map(([sql, args]) => db.prepare(sql).bind(...args)));
      }
      await refreshRegressionAlerts((plan) => run(db, plan), bounds, now);
    }));
  },
};
