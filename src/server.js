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
import { mkdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { resolve, dirname } from "node:path";
import { Store } from "./store.js";
import { seed } from "./demo.js";
import { loadSourceMap, sourceConnections } from "./source-map.js";
import { InputError, makeBundle, requireInput } from "./model.js";

const assets = new Map([
  ["/", ["index.html", "text/html"]],
  ["/app.js", ["app.js", "text/javascript"]],
  ["/investigation.js", ["investigation.js", "text/javascript"]],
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
  return {
    demo,
    port,
    catalog,
    read,
    write,
    operatorToken,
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
export function makeServer(options) {
  const { demo, read, write, localModel, sourceMap, operatorToken } = options;
  if (!demo && operatorToken !== undefined)
    credentials(read, write, operatorToken);
  const assist = modelAssistant(localModel);
  const pinKey = demo ? randomBytes(32) : read;
  if (!demo) mkdirSync(dirname(options.path), { recursive: true, mode: 0o700 });
  const store = new Store(options.path, options);
  if (demo) seed(store);
  const timer = setInterval(() => store.prune(), 60000).unref();
  const files = new Map(
    [...assets].map(([path, [file, type]]) => [
      path,
      {
        type,
        data: readFileSync(new URL("../public/" + file, import.meta.url)),
      },
    ]),
  );
  const server = http.createServer(
    { headersTimeout: 10000, requestTimeout: 15000, maxHeaderSize: 8192 },
    async (req, res) => {
      const json = (status, body) => {
        res.writeHead(status, { "Content-Type": "application/json" });
        res.end(JSON.stringify(body));
      };
      for (const [name, value] of Object.entries(securityHeaders))
        res.setHeader(name, value);
      res.setHeader("X-DNS-Prefetch-Control", "off");
      const route = req.url;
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
          (otlp || ["/api/v1/events", "/api/v1/signals"].includes(route))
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
            route === "/api/v1/signals"
              ? store.ingestSignal(value)
              : store.ingest(value);
          return json(result.duplicate ? 200 : 201, result);
        }
        const action =
          req.method === "POST" &&
          /^\/api\/v1\/incidents\/([a-f0-9]{24})\/status$/.exec(route);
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
        if (otlp || (req.method !== "GET" && !modelRoute))
          throw new InputError("Method unavailable.", 405);
        if (!demo) {
          const header = req.headers.authorization ?? "";
          if (!reader(header, read)) {
            res.setHeader("WWW-Authenticate", challenge);
            throw new InputError("Reader credential required.", 401);
          }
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
          return json(200, { demo, ...store.overview(params) });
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
          const snapshot = { ...detail, ...sourceConnections(detail, sourceMap) };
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
    },
  );
  server.maxConnections = 64;
  server.on("close", () => {
    clearInterval(timer);
    store.db.close();
  });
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
