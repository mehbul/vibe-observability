import { deliveryPath, deliveryToken, authorizeDelivery, deliveryPlan } from "./alert-delivery.js";
import { deployConfig, deployAccess, registrationPlan, deployRegistryPlan, incidentSources } from "./ci-provenance.js";
import { editIssue, githubTriage } from "./ownership.js";
import {
  evidenceVersion,
  localModelConfig,
  modelAssistant,
} from "./local-model.js";
import { validQuestion } from "../public/investigation.js";
import { isOtlp, otlpPlan, otlpError } from "./otel.js";
import http from "node:http";
import { randomBytes } from "node:crypto";
import { pinEvidence, validEvidenceVersion } from "./evidence-pin.js";
import { detailPlan } from "./queries.js";
import { approveTraceMatchRequest, matchApprovedTraceHint, traceMatchPath } from "./imported-trace-match.js";
import { trafficPlan } from "./release-traffic.js";
import { browseLogs } from "./log-explorer.js";
import { readRequestWindow, requestWindowCatalog, requestWindowPath } from "./request-window.js";
import { refreshRegressionAlerts, alertFeedPlan } from "./regression-alerts.js";
import { transitionPlan } from "./lifecycle.js";
import {
  challenge,
  credentials,
  reader,
  writer,
  operatorAccess,
  securityHeaders,
  mediaType,
} from "./access.js";
import { mkdirSync, readFileSync, realpathSync, statSync, lstatSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { resolve, dirname, basename } from "node:path";
import {
  assertScopeTokens, environmentChallenge, routeScope, scopedMetadata,
} from "./environments.js";
import { Store } from "./store.js";
import { seed } from "./demo.js";
import { loadSourceMap } from "./source-map.js";
import { InputError, makeBundle, requireInput } from "./model.js";

const assets = new Map([
  ["/", ["index.html", "text/html"]],
  ["/app.js", ["app.js", "text/javascript"]],
  ["/investigation.js", ["investigation.js", "text/javascript"]],
  ["/waterfall-view.js", ["waterfall-view.js", "text/javascript"]],
  ["/import-sentry", ["import-sentry.html", "text/html"]],
  ["/sentry-import.css", ["sentry-import.css", "text/css"]],
  ["/sentry-case.js", ["sentry-case.js", "text/javascript"]],
  ["/saved-sentry-case.js", ["saved-sentry-case.js", "text/javascript"]],
  ["/imported-fix-proof.js", ["imported-fix-proof.js", "text/javascript"]],
  ["/sentry-import-ui.js", ["sentry-import-ui.js", "text/javascript"]],
  ["/style.css", ["style.css", "text/css"]],
]);
const numeric = (v, fallback, min, max) => {
  const n = Number(v ?? fallback);
  if (!Number.isSafeInteger(n) || n < min || n > max)
    throw new Error("Invalid numeric configuration.");
  return n;
};
export function config(env, demo) {
  const port = numeric(env.PORT, 3000, 0, 65535);
  const catalog = JSON.parse(
    readFileSync(
      demo || !env.VIBE_CATALOG
        ? new URL("../fixtures/catalog.json", import.meta.url)
        : env.VIBE_CATALOG,
      "utf8",
    ),
  );
  for (const [key, pattern] of Object.entries({
    services: /^[a-z][a-z0-9-]{0,47}$/,
    routes: /^\/[a-zA-Z0-9:/_-]{0,95}$/,
    releases: /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,47}$/,
  })) {
    if (
      !Array.isArray(catalog[key]) ||
      !catalog[key].length ||
      catalog[key].length > 128 ||
      !catalog[key].every((s) => typeof s === "string" && pattern.test(s))
    )
      throw new Error("Invalid catalog: " + key);
  }
  const read = env.VIBE_READ_TOKEN,
    write = env.VIBE_INGEST_TOKEN;
  const operatorToken = demo ? undefined : env.VIBE_OPERATOR_TOKEN;
  if (!demo) credentials(read, write, operatorToken);
  const options = {
    demo,
    port,
    catalog,
    read,
    write,
    operatorToken,
    feedToken: demo ? undefined : env.VIBE_ALERT_FEED_TOKEN,
    deploy: demo ? null : deployConfig(env, catalog),
    path: demo ? ":memory:" : resolve(env.VIBE_DB ?? ".vibe/events.sqlite"),
    days: numeric(env.VIBE_RETENTION_DAYS, 7, 1, 90),
    daily: numeric(env.VIBE_DAILY_LIMIT, 10000, 1, 100000),
    capacity: numeric(env.VIBE_MAX_EVENTS, 30000, 1, 100000),
    localModel: demo ? null : localModelConfig(env),
    sourceMap: loadSourceMap(
      demo
        ? new URL("../fixtures/sources.json", import.meta.url)
        : env.VIBE_SOURCE_MAP,
      catalog,
      demo,
    ),
  };
  if (!demo && Object.keys(env).some((key) => key.startsWith("VIBE_STAGING_"))) {
    if (!env.VIBE_STAGING_DB || env.VIBE_STAGING_DB === ":memory:")
      throw new Error("Set VIBE_STAGING_DB to a separate SQLite file.");
    const stageEnv = Object.fromEntries(
      Object.entries(env)
        .filter(([key]) => key.startsWith("VIBE_STAGING_"))
        .map(([key, value]) => ["VIBE_" + key.slice("VIBE_STAGING_".length), value]),
    );
    // Catalog and data limits can share configuration; credentials, paths,
    // private source map and optional model configuration do not.
    for (const key of ["VIBE_CATALOG", "VIBE_RETENTION_DAYS", "VIBE_DAILY_LIMIT", "VIBE_MAX_EVENTS"])
      if (stageEnv[key] === undefined) stageEnv[key] = env[key];
    options.staging = config(stageEnv, false);
  }
  return options;
}
async function payload(req) {
  mediaType(req.headers["content-type"], req.headers["content-encoding"]);
  const chunks = [];
  let size = 0;
  for await (const chunk of req.iterator({ destroyOnReturn: false })) {
    size += chunk.length;
    requireInput(size <= 8192, "Event exceeds 8 KiB.", 413);
    chunks.push(chunk);
  }
  try {
    return JSON.parse(
      new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(chunks)),
    );
  } catch {
    throw new InputError("Invalid JSON.");
  }
}
function makeWorkspace(options) {
  const { demo, read, write, localModel, sourceMap, operatorToken } = options;
  const feedToken = demo ? undefined : deliveryToken(options.feedToken, read, write, operatorToken, options.deploy?.token);
  if (!demo && operatorToken !== undefined)
    credentials(read, write, operatorToken);
  const assist = modelAssistant(localModel);
  const pinKey = demo ? randomBytes(32) : read;
  if (!demo) mkdirSync(dirname(options.path), { recursive: true, mode: 0o700 });
  const store = new Store(options.path, options);
  if (demo) seed(store);
  let sweep;
  let closed = false;
  function scanAlerts() {
    if (sweep || demo || closed) return;
    sweep = refreshRegressionAlerts((plan, write) => store.execute(plan, write), store, store.clock())
      .catch(() => console.error("Regression alert sweep unavailable; the next sweep will retry."))
      .finally(() => { sweep = undefined; });
  }
  scanAlerts();
  const timer = setInterval(() => { store.prune(); scanAlerts(); }, 60000).unref();
  const files = new Map(
    [...assets].map(([path, [file, type]]) => [
      path,
      {
        type,
        data: readFileSync(new URL("../public/" + file, import.meta.url)),
      },
    ]),
  );
  const serve = async (req, res, route, environment) => {
    const json = (status, body) => {
      res.writeHead(status, { "Content-Type": "application/json" });
      res.end(JSON.stringify(body));
    };
    for (const [name, value] of Object.entries(securityHeaders))
      res.setHeader(name, value);
    res.setHeader("X-DNS-Prefetch-Control", "off");
    const otlp = isOtlp(route);
    try {
      const host = req.headers.host ?? "";
      if (demo)
        requireInput(
          /^(?:localhost|127\.0\.0\.1|\[::1\])(?::\d+)?$/i.test(host),
          "Local demo host required.",
          403,
        );
      if (
        req.method === "POST" &&
        (otlp || ["/api/v1/events", "/api/v1/signals", "/api/v1/release-traffic"].includes(route))
      ) {
        requireInput(!demo, "Demo intake is read-only.", 403);
        requireInput(!req.headers.origin, "Use the server-side SDK.", 403);
        writer(req.headers.authorization ?? "", write);
        const value = await payload(req);
        if (otlp)
          return json(
            200,
            store.execute(
              otlpPlan(route, value, options, store.clock()),
              true,
            ),
          );
        const result =
          route === "/api/v1/release-traffic"
            ? store.execute(trafficPlan(value, options, store.clock()), true)
            : route === "/api/v1/signals"
              ? store.ingestSignal(value)
              : store.ingest(value);
        return json(result.duplicate ? 200 : 201, result);
      }
      if (req.method === "POST" && route === "/api/v1/ci/deployments") {
        deployAccess(options.deploy, req.headers.authorization ?? "", Boolean(req.headers.origin || req.headers["sec-fetch-site"]));
        const registration = store.execute(registrationPlan(await payload(req), options.deploy, options.catalog), true);
        return json(registration.duplicate ? 200 : 201, registration);
      }
      const action =
        req.method === "POST" &&
        /^\/api\/v1\/incidents\/([a-f0-9]{24})\/(status|issue)$/.exec(route);
      if (action) {
        requireInput(!demo, "Demo is read-only.", 403);
        operatorAccess(
          req.headers.authorization ?? "",
          operatorToken,
          req.headers["x-vibe-operator"],
          req.headers.origin,
          host,
          req.headers["sec-fetch-site"],
        );
        const value = await payload(req);
        if (action[2] === "issue") return json(200, await editIssue(
          action[1], value, sourceMap, store, store.clock(), (plan, write) => store.execute(plan, write)
        ));
        return json(
          200,
          store.execute(
            transitionPlan(action[1], value, store, store.clock()),
            true,
          ),
        );
      }
      const modelRoute =
        req.method === "POST" &&
        /^\/api\/v1\/incidents\/([a-f0-9]{24})\/hypotheses$/.exec(route);
      const traceMatch = route === traceMatchPath && req.method === "POST";
      if (otlp || (req.method !== "GET" && !modelRoute && !traceMatch))
        throw new InputError("Method unavailable.", 405);
      if (route === deliveryPath && req.method === "GET") {
        authorizeDelivery(feedToken, req.headers.authorization ?? "", Boolean(req.headers.origin || req.headers["sec-fetch-site"]));
        return json(200, store.execute(deliveryPlan(store, store.clock(), environment)));
      }
      if (!demo) {
        const header = req.headers.authorization ?? "";
        if (!reader(header, read)) {
          res.setHeader("WWW-Authenticate", environmentChallenge(environment, challenge));
          throw new InputError("Reader credential required.", 401);
        }
      }
      if (traceMatch) {
        if (demo) throw new InputError("Resource unavailable.", 404);
        approveTraceMatchRequest(
          req.headers["x-vibe-trace-match"],
          req.headers.origin,
          req.headers["sec-fetch-site"],
          ["http://" + host, "https://" + host],
        );
        const run = plan => store.execute(plan);
        return json(200, await matchApprovedTraceHint(await payload(req), {
          options: store,
          now: store.clock(),
          run,
          detailPlan,
          decorateSnapshot: async detail => ({
            ...detail, ...await incidentSources(detail, sourceMap, options.deploy, run),
          }),
          pinKey,
        }));
      }
      if (modelRoute) {
        const origin = req.headers.origin;
        requireInput(
          req.headers["x-vibe-analysis"] === "1" &&
            (!origin ||
              origin === "http://" + host ||
              origin === "https://" + host) &&
            req.headers["sec-fetch-site"] !== "cross-site",
          "Same-origin analysis request required.",
          403,
        );
        if (!localModel || demo) return json(200, { state: "disabled" });
        const data = await payload(req);
        requireInput(
          data &&
            typeof data === "object" &&
            Object.keys(data).length === 2 &&
            validQuestion(data.question) &&
            typeof data.version === "string" &&
            /^[a-f0-9]{64}$/.test(data.version),
          "Invalid analysis request.",
        );
        return json(
          200,
          await assist(
            store.detail(modelRoute[1]),
            data.question,
            data.version,
          ),
        );
      }
      if (!demo && (route === requestWindowPath || route.startsWith(requestWindowPath + "?")))
        return json(200, await readRequestWindow(new URL(route, "http://localhost").searchParams, {
          options, now: store.clock(), run: plan => store.execute(plan),
        }));
      if (!demo && (route === "/api/v1/logs" || route.startsWith("/api/v1/logs?")))
        return json(200, await browseLogs(new URL(route, "http://localhost").searchParams, {
          options, now: store.clock(), secret: pinKey, scope: environment ?? "private",
          run: plan => store.execute(plan),
        }));
      if (route === "/api/v1/alerts" && !demo)
        return json(200, store.execute(alertFeedPlan(store, store.clock())));
      if (files.has(route)) {
        const { type, data } = files.get(route);
        res.writeHead(200, { "Content-Type": type + "; charset=utf-8" });
        return res.end(data);
      }
      if (
        route === "/api/v1/incidents" ||
        route.startsWith("/api/v1/incidents?")
      ) {
        const params = new URL(route, "http://localhost").searchParams;
        return json(200, { demo, ...(!demo ? { logExplorerAvailable: true, requestWindowCatalog: requestWindowCatalog(options), alertFeedAvailable: true, traceMatchAvailable: true } : {}), ...scopedMetadata(environment),
          ...(options.deploy ? {deploymentRegistry:store.execute(deployRegistryPlan(options.deploy, options.catalog))} : {}),
          ...store.overview(params, { includeIntake: !demo }) });
      }
      const match = /^\/api\/v1\/incidents\/([a-f0-9]{24})(\/bundle)?$/.exec(
        route,
      );
      if (match) {
        const detail = store.detail(match[1]);
        if (match[2]) {
          res.setHeader(
            "Content-Disposition",
            'attachment; filename="vibe-fixture.json"',
          );
          return json(200, makeBundle(detail.events, detail.context));
        }
        const snapshot = { ...detail, ...await incidentSources(detail, sourceMap, options.deploy, plan => store.execute(plan)) };
        const version = pinEvidence(snapshot, pinKey);
        const expected = req.headers["vibe-evidence-version"];
        if (expected !== undefined) {
          requireInput(
            validEvidenceVersion(expected),
            "Invalid evidence version.",
          );
          if (expected !== version)
            return json(409, { state: "evidence_changed" });
        }
        return json(200, {
          ...snapshot,
          ...await githubTriage(detail, sourceMap, snapshot.sources, plan => store.execute(plan)),
          ...(environment ? { environment } : {}),
          evidenceVersion: version,
          ...(operatorToken && !demo ? { operatorActions: true } : {}),
          ...(localModel && !demo
            ? { localModel: { version: evidenceVersion(detail) } }
            : {}),
          bundle: makeBundle(detail.events, detail.context),
        });
      }
      throw new InputError("Resource unavailable.", 404);
    } catch (error) {
      if (!res.headersSent && !res.destroyed) {
        if (req.method === "POST") res.setHeader("Connection", "close");
        const status = error.status ?? (otlp ? 503 : 500);
        const message = error.status
          ? error.message
          : "Internal workspace error.";
        if (otlp && status === 429) res.setHeader("Retry-After", "60");
        json(status, otlp ? otlpError(status, message) : { error: message });
      }
    }
  };
  return {
    serve,
    close() {
      closed = true;
      clearInterval(timer);
      if (sweep) void sweep.then(() => store.db.close());
      else store.db.close();
    },
  };
}

function diskIdentity(path) {
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  const directory = realpathSync(dirname(path));
  try {
    const stats = statSync(path, { bigint: true });
    return { file: realpathSync(path), inode: stats.dev + ":" + stats.ino };
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
    if (lstatSync(path, { throwIfNoEntry: false })?.isSymbolicLink())
      throw new Error("SQLite path must not be a dangling link.");
    return { file: resolve(directory, basename(path)), inode: null };
  }
}

export function makeServer(options) {
  const staging = options.staging;
  if (staging) {
    if (options.demo || staging.demo || options.path === ":memory:" ||
        staging.path === ":memory:")
      throw new Error("Scoped environments require separate private SQLite files.");
    credentials(options.read, options.write, options.operatorToken);
    credentials(staging.read, staging.write, staging.operatorToken);
    assertScopeTokens(options.read, options.write, options.operatorToken, options.deploy?.token, options.feedToken,
      staging.read, staging.write, staging.operatorToken, staging.deploy?.token, staging.feedToken);
    const primary = diskIdentity(options.path), stage = diskIdentity(staging.path);
    if ([primary.file, stage.file].some((file) => /-(wal|shm|journal)$/.test(file)))
      throw new Error("Use SQLite filenames distinct from journal sidecars.");
    if (primary.file === stage.file || (primary.inode && primary.inode === stage.inode))
      throw new Error("Scoped environments must use different SQLite files.");
    // Pin each canonical path so later opening cannot switch symlink targets.
    options = {
      ...options, path: primary.file, environment: "production",
      staging: { ...staging, path: stage.file, environment: "staging" },
    };
  }
  const primary = makeWorkspace(options);
  let stage;
  try {
    if (staging) stage = makeWorkspace(options.staging);
  } catch (error) {
    primary.close();
    throw error;
  }
  const server = http.createServer(
    { headersTimeout: 10000, requestTimeout: 15000, maxHeaderSize: 8192 },
    (req, res) => {
      const scope = routeScope(req.url, Boolean(stage));
      if (!scope) {
        res.writeHead(404, { ...securityHeaders, "Content-Type": "application/json" });
        return res.end('{"error":"Resource unavailable."}');
      }
      return (scope.environment === "staging" ? stage : primary)
        .serve(req, res, scope.path, scope.environment);
    },
  );
  server.maxConnections = 64;
  server.on("close", () => { primary.close(); stage?.close(); });
  return server;
}
if (
  process.argv[1] &&
  resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  process.umask(0o077);
  try {
    const options = config(process.env, process.argv.includes("--demo"));
    const server = makeServer(options);
    server.listen(options.port, "127.0.0.1", () => {
      console.log(
        `Vibe ${options.demo ? "fictional demo" : "workspace"}: http://127.0.0.1:${server.address().port}`,
      );
    });
    for (const signal of ["SIGTERM", "SIGINT"])
      process.once(signal, () => server.close());
  } catch (error) {
    console.error(
      error instanceof SyntaxError
        ? "Invalid configuration JSON."
        : error.message,
    );
    process.exitCode = 1;
  }
}
