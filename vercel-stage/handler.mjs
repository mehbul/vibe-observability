// The build packages only synthetic data and the workstation assets beside this file.
import { readFileSync } from "node:fs";
import { catalogPage } from "./src/catalog.js";
import { challenge, reader, securityHeaders } from "./src/access.js";
import { InputError } from "./src/model.js";

const snapshot = JSON.parse(
  readFileSync(new URL("./fixture.json", import.meta.url), "utf8"),
);
const assets = new Map(
  [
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
  ].map(([route, [file, type]]) => [
    route,
    { type, body: readFileSync(new URL("./assets/" + file, import.meta.url)) },
  ]),
);

function inbox(params) {
  const { q, qHash, limit, after } = catalogPage(params);
  const {
    incidents: catalog,
    hourly,
    hourlyStart,
    retentionDays,
  } = snapshot.overview;
  const matching = catalog.filter(
    (row) =>
      (!after ||
        row.lastSeen < after[0] ||
        (row.lastSeen === after[0] && row.id < after[1])) &&
      (!q ||
        [row.service, row.route, row.method, row.kind, row.id, row.title].some(
          (value) => value.toLowerCase().includes(q),
        )),
  );
  const incidents = matching.slice(0, limit);
  const last = incidents.at(-1);
  const hasMore = matching.length > limit;
  return {
    demo: true,
    preview: true,
    incidents,
    hourly,
    hourlyStart,
    retentionDays,
    hasMore,
    nextCursor: hasMore ? `${last.lastSeen}.${last.id}.${qHash}` : null,
  };
}
export default function handler(req, res) {
  for (const [name, value] of Object.entries(securityHeaders))
    res.setHeader(name, value);
  res.setHeader("Vercel-CDN-Cache-Control", "no-store");
  res.setHeader("X-Robots-Tag", "noindex, nofollow, noarchive");
  const json = (status, body) => {
    res.writeHead(status, {
      "Content-Type": "application/json; charset=utf-8",
    });
    res.end(req.method === "HEAD" ? undefined : JSON.stringify(body));
  };
  const token = process.env.VIBE_PREVIEW_TOKEN;
  // Missing platform environment or missing/invalid credential closes every route.
  if (
    process.env.VERCEL_ENV !== "preview" ||
    !/^[a-f0-9]{64}$/.test(token ?? "")
  )
    return json(404, { error: "Preview unavailable." });
  if (!reader(req.headers.authorization ?? "", token)) {
    res.setHeader("WWW-Authenticate", challenge);
    return json(401, { error: "Preview reader credential required." });
  }
  if (!["GET", "HEAD"].includes(req.method)) {
    res.setHeader("Allow", "GET, HEAD");
    return json(405, { error: "Fictional preview is read-only." });
  }
  try {
    const url = new URL(req.url, "http://preview.invalid");
    const captured = url.searchParams.getAll("__vibe_path");
    if (captured.length > 1) throw new InputError("Invalid preview route.");
    url.searchParams.delete("__vibe_path");
    const path =
      url.pathname === "/workstation" && captured.length
        ? "/" + captured[0]
        : url.pathname;
    if (assets.has(path) && !url.search) {
      const { type, body } = assets.get(path);
      res.writeHead(200, {
        "Content-Type": type + "; charset=utf-8",
        "Content-Length": body.length,
      });
      return res.end(req.method === "HEAD" ? undefined : body);
    }
    if (path === "/api/v1/incidents") return json(200, inbox(url.searchParams));
    const match = /^\/api\/v1\/incidents\/([a-f0-9]{24})(\/bundle)?$/.exec(
      path,
    );
    if (match && !url.search && Object.hasOwn(snapshot.details, match[1])) {
      const detail = snapshot.details[match[1]];
      if (match[2]) {
        res.setHeader(
          "Content-Disposition",
          'attachment; filename="vibe-fixture.json"',
        );
        return json(200, detail.bundle);
      }
      return json(200, detail);
    }
    return json(404, { error: "Resource unavailable." });
  } catch (error) {
    return json(error instanceof InputError ? error.status : 500, {
      error:
        error instanceof InputError ? error.message : "Preview unavailable.",
    });
  }
}
