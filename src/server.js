import http from "node:http";
import { timingSafeEqual, createHash } from "node:crypto";
import { mkdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { resolve, dirname } from "node:path";
import { Store } from "./store.js";
import { seed } from "./demo.js";
import { InputError, makeBundle, requireInput } from "./model.js";

const assets = new Map([
  ["/", ["index.html", "text/html"]],
  ["/app.js", ["app.js", "text/javascript"]],
  ["/style.css", ["style.css", "text/css"]],
]);
const equal = (a, b) =>
  timingSafeEqual(
    ...[a, b].map((s) => createHash("sha256").update(s).digest()),
  );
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
  if (
    !demo &&
    (![read, write].every(
      (s) => typeof s === "string" && /^[!-~]{32,256}$/.test(s),
    ) ||
      equal(read, write))
  )
    throw new Error(
      "Set distinct VIBE_READ_TOKEN and VIBE_INGEST_TOKEN values of 32–256 printable characters.",
    );
  return {
    demo,
    port,
    catalog,
    read,
    write,
    path: demo ? ":memory:" : resolve(env.VIBE_DB ?? ".vibe/events.sqlite"),
    days: numeric(env.VIBE_RETENTION_DAYS, 7, 1, 90),
    daily: numeric(env.VIBE_DAILY_LIMIT, 10000, 1, 100000),
    capacity: numeric(env.VIBE_MAX_EVENTS, 30000, 1, 100000),
  };
}
async function payload(req) {
  requireInput(
    req.headers["content-type"]?.split(";")[0].trim() === "application/json",
    "Send application/json.",
    415,
  );
  requireInput(
    !req.headers["content-encoding"],
    "Compressed intake is unsupported.",
    415,
  );
  const chunks = [];
  let size = 0;
  for await (const chunk of req.iterator({ destroyOnReturn: false })) {
    size += chunk.length;
    requireInput(size <= 8192, "Event exceeds 8 KiB.", 413);
    chunks.push(chunk);
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString());
  } catch {
    throw new InputError("Invalid JSON.");
  }
}
export function makeServer(options) {
  const { demo, read, write } = options;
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
      res.setHeader("Cache-Control", "no-store");
      res.setHeader("X-Content-Type-Options", "nosniff");
      res.setHeader("Referrer-Policy", "no-referrer");
      res.setHeader(
        "Content-Security-Policy",
        "default-src 'self'; style-src 'self'; img-src 'self' data:; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'",
      );
      try {
        const host = req.headers.host ?? "";
        if (demo)
          requireInput(
            /^(?:localhost|127\.0\.0\.1|\[::1\])(?::\d+)?$/i.test(host),
            "Local demo host required.",
            403,
          );
        const route = req.url;
        if (req.method === "POST" && route === "/api/v1/events") {
          requireInput(!demo, "Demo intake is read-only.", 403);
          requireInput(!req.headers.origin, "Use the server-side SDK.", 403);
          requireInput(
            equal(req.headers.authorization ?? "", "Bearer " + write),
            "Ingest credential required.",
            401,
          );
          const result = store.ingest(await payload(req));
          return json(result.duplicate ? 200 : 201, result);
        }
        if (req.method !== "GET")
          throw new InputError("Method unavailable.", 405);
        if (!demo) {
          const header = req.headers.authorization ?? "";
          const basic =
            "Basic " + Buffer.from("viewer:" + read).toString("base64");
          if (!(equal(header, "Bearer " + read) || equal(header, basic))) {
            res.setHeader(
              "WWW-Authenticate",
              'Basic realm="Vibe workspace", charset="UTF-8"',
            );
            throw new InputError("Reader credential required.", 401);
          }
        }
        if (files.has(route)) {
          const { type, data } = files.get(route);
          res.writeHead(200, { "Content-Type": type + "; charset=utf-8" });
          return res.end(data);
        }
        if (route === "/api/v1/incidents")
          return json(200, { demo, ...store.overview() });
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
            return json(200, makeBundle(detail.events));
          }
          return json(200, { ...detail, bundle: makeBundle(detail.events) });
        }
        throw new InputError("Resource unavailable.", 404);
      } catch (error) {
        if (!res.headersSent && !res.destroyed) {
          if (req.method === "POST") res.setHeader("Connection", "close");
          json(error.status ?? 500, {
            error: error.status ? error.message : "Internal workspace error.",
          });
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
