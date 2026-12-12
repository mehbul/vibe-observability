// Local harness applies the packaged Build Output API rewrite and calls its handler.
import { createServer } from "node:http";
import { readFileSync } from "node:fs";
import handler from "../vercel-stage/.vercel/output/functions/workstation.func/handler.mjs";

const {
  routes: [route],
} = JSON.parse(
  readFileSync(
    new URL("../vercel-stage/.vercel/output/config.json", import.meta.url),
    "utf8",
  ),
);
const pattern = new RegExp(route.src);
export function servePreview() {
  return createServer((req, res) => {
    const source = new URL(req.url, "http://localhost");
    const match = pattern.exec(source.pathname);
    const rewrite = new URL(
      route.dest.replace("$1", encodeURIComponent(match[1])),
      "http://localhost",
    );
    for (const [name, value] of source.searchParams)
      rewrite.searchParams.append(name, value);
    req.url = rewrite.pathname + rewrite.search;
    handler(req, res);
  });
}
if (process.argv[1]?.endsWith("/vercel-preview-host.mjs")) {
  const server = servePreview();
  server.listen(Number(process.env.PORT ?? 0), "127.0.0.1", () => {
    console.log(
      "Vercel preview emulator: http://127.0.0.1:" + server.address().port,
    );
  });
  for (const signal of ["SIGINT", "SIGTERM"])
    process.once(signal, () => server.close());
}
