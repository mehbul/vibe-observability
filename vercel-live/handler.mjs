import { createClient } from "@libsql/client/http";
import { readFileSync } from "node:fs";
import {
  credentials,
  writer,
  reader,
  challenge,
  securityHeaders,
  mediaType,
  operatorAccess,
} from "../src/access.js";
import { InputError, makeBundle, requireInput } from "../src/model.js";
import { ingestPlan, overviewPlan, detailPlan } from "../src/queries.js";
import { signalPlan } from "../src/signals.js";
import { isOtlp, otlpPlan, otlpError } from "../src/otel.js";
import { loadSourceMap, sourceConnections } from "../src/source-map.js";
import { limits, databaseUrl, executePlan } from "./store.mjs";
import { pinEvidence, validEvidenceVersion } from "../src/evidence-pin.js";
import { transitionPlan } from "../src/lifecycle.js";

const routes = new Map([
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
function settings(env) {
  if (
    env.VERCEL_ENV !== "preview" ||
    env.VIBE_HOST_MODE !== "durable-private-preview"
  )
    throw new Error();
  const {
    VIBE_READ_TOKEN: read,
    VIBE_INGEST_TOKEN: write,
    VIBE_OPERATOR_TOKEN: operator,
    VIBE_TURSO_READ_TOKEN: dbRead,
    VIBE_TURSO_WRITE_TOKEN: dbWrite,
  } = env;
  credentials(read, write, operator);
  const scoped = [read, write, dbRead, dbWrite, ...(operator === undefined ? [] : [operator])];
  if (
    ![dbRead, dbWrite].every(
      (v) => typeof v === "string" && /^[!-~]{32,4096}$/.test(v),
    ) ||
    new Set(scoped).size !== scoped.length ||
    env.VIBE_TURSO_MAINT_TOKEN
  )
    throw new Error();
  return { url: databaseUrl(env.VIBE_TURSO_URL), read, write, operator, dbRead, dbWrite };
}
async function body(req) {
  mediaType(req.headers["content-type"], req.headers["content-encoding"]);
  const chunks = [];
  let len = 0;
  for await (const part of req.iterator({ destroyOnReturn: false })) {
    len += part.length;
    requireInput(len <= 8192, "Event exceeds 8 KiB.", 413);
    chunks.push(part);
  }
  try {
    return JSON.parse(
      new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(chunks)),
    );
  } catch {
    throw new InputError("Invalid JSON.");
  }
}
const remoteClient = (config) =>
  createClient({
    ...config,
    fetch: (input, init) =>
      fetch(input, {
        ...init,
        redirect: "error",
        signal: AbortSignal.timeout(8000),
      }),
  });
export function makeHandler({
  env = process.env,
  client = remoteClient,
  assets,
  catalog,
  sourceMap = null,
  clock = Date.now,
  bounds = limits,
}) {
  const opts = { ...bounds, catalog };
  return async (req, res) => {
    for (const [k, v] of Object.entries({
      ...securityHeaders,
      "Vercel-CDN-Cache-Control": "no-store",
      "X-Robots-Tag": "noindex, nofollow, noarchive",
    }))
      res.setHeader(k, v);
    const json = (status, data) => {
      res.writeHead(status, {
        "Content-Type": "application/json; charset=utf-8",
      });
      res.end(req.method === "HEAD" ? undefined : JSON.stringify(data));
    };
    let cfg,
      db,
      otlp = false;
    try {
      cfg = settings(env);
    } catch {
      return json(404, { error: "Workspace unavailable." });
    }
    try {
      const u = new URL(req.url, "http://invalid.local");
      const paths = u.searchParams.getAll("__vibe_path");
      requireInput(paths.length <= 1, "Resource unavailable.", 404);
      const path =
        u.pathname === "/workstation" && paths.length === 1
          ? "/" + paths[0]
          : u.pathname;
      u.searchParams.delete("__vibe_path");
      const header = req.headers.authorization ?? "";
      otlp = isOtlp(path);
      const ingest =
        req.method === "POST" &&
        (otlp || path === "/api/v1/events" || path === "/api/v1/signals");
      if (ingest) {
        writer(header, cfg.write);
        requireInput(
          !Object.hasOwn(req.headers, "origin"),
          "Server-side intake required.",
          403,
        );
        requireInput(!u.search, "Resource unavailable.", 404);
        const value = await body(req);
        const plan = otlp
          ? otlpPlan(path, value, opts, clock())
          : (path === "/api/v1/events" ? ingestPlan : signalPlan)(
              value,
              opts,
              clock(),
            );
        db = client({ url: cfg.url, authToken: cfg.dbWrite });
        const result = await executePlan(db, plan, "write");
        return json(otlp || result.duplicate ? 200 : 201, result);
      }
      const statusRoute =
        req.method === "POST" &&
        /^\/api\/v1\/incidents\/([0-9a-f]{24})\/status$/.exec(path);
      if (statusRoute) {
        requireInput(!u.search, "Resource unavailable.", 404);
        operatorAccess(
          header,
          cfg.operator,
          req.headers["x-vibe-operator"],
          req.headers.origin,
          req.headers.host,
          req.headers["sec-fetch-site"],
        );
        const value = await body(req);
        const plan = transitionPlan(statusRoute[1], value, opts, clock());
        db = client({ url: cfg.url, authToken: cfg.dbWrite });
        return json(200, await executePlan(db, plan, "write"));
      }
      if (!reader(header, cfg.read)) {
        res.setHeader("WWW-Authenticate", challenge);
        return json(401, { error: "Reader credential required." });
      }
      requireInput(
        ["GET", "HEAD"].includes(req.method) && !otlp,
        "Method unavailable.",
        405,
      );
      if (routes.has(path) && !u.search) {
        const [name, type] = routes.get(path),
          data = assets(name);
        res.writeHead(200, {
          "Content-Type": type + "; charset=utf-8",
          "Content-Length": data.length,
        });
        return res.end(req.method === "HEAD" ? undefined : data);
      }
      const list = path === "/api/v1/incidents",
        detail = /^\/api\/v1\/incidents\/([0-9a-f]{24})(\/bundle)?$/.exec(path);
      requireInput(list || (detail && !u.search), "Resource unavailable.", 404);
      const plan = list
        ? overviewPlan(opts, clock(), u.searchParams)
        : detailPlan(detail[1], opts, clock());
      db = client({ url: cfg.url, authToken: cfg.dbRead });
      const result = await executePlan(db, plan, "read");
      if (list) return json(200, { demo: false, ...result });
      const bundle = makeBundle(result.events, result.context);
      if (detail[2]) {
        res.setHeader(
          "Content-Disposition",
          'attachment; filename="vibe-fixture.json"',
        );
        return json(200, bundle);
      }
      const snapshot = { ...result, ...sourceConnections(result, sourceMap) };
      const version = pinEvidence(snapshot, cfg.read);
      const expected = req.headers["vibe-evidence-version"];
      if (expected !== undefined) {
        requireInput(validEvidenceVersion(expected), "Invalid evidence version.");
        if (expected !== version) return json(409, { state: "evidence_changed" });
      }
      return json(200, {
        ...snapshot,
        evidenceVersion: version,
        ...(cfg.operator ? { operatorActions: true } : {}),
        bundle,
      });
    } catch (e) {
      const status = e instanceof InputError ? e.status : 503,
        message =
          e instanceof InputError ? e.message : "Workspace unavailable.";
      if (status === 429 || status === 503) res.setHeader("Retry-After", "60");
      return json(
        status,
        otlp ? otlpError(status, message) : { error: message },
      );
    } finally {
      db?.close();
    }
  };
}

let installed;
export default function handler(req, res) {
  if (!installed) {
    const at = (name) => new URL("./private/" + name, import.meta.url);
    const catalog = JSON.parse(readFileSync(at("catalog.json"), "utf8"));
    const sourceMap = loadSourceMap(at("sources.json"), catalog, false);
    installed = makeHandler({
      catalog,
      sourceMap,
      assets: (file) => readFileSync(at(file)),
    });
  }
  return installed(req, res);
}
