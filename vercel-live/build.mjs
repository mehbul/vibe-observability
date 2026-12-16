import { build } from "esbuild";
import {
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { loadSourceMap } from "../src/source-map.js";
const here = fileURLToPath(new URL(".", import.meta.url)),
  out = join(here, ".vercel", "output");
const read = (path) => {
  const bytes = readFileSync(path);
  if (bytes.length > 65536) throw new Error("Configuration exceeds 64 KiB.");
  return JSON.parse(bytes.toString("utf8"));
};
const catalog = read(
  process.env.VIBE_CATALOG ||
    new URL("../fixtures/catalog.json", import.meta.url),
);
const rules = {
  services: /^[a-z][a-z0-9-]{0,47}$/,
  routes: /^\/[a-zA-Z0-9:/_-]{0,95}$/,
  releases: /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,47}$/,
};
if (
  !catalog ||
  Object.keys(catalog).length !== 3 ||
  !Object.entries(rules).every(
    ([k, re]) =>
      Array.isArray(catalog[k]) &&
      catalog[k].length >= 1 &&
      catalog[k].length <= 128 &&
      catalog[k].every((s) => typeof s === "string" && re.test(s)),
  )
)
  throw new Error("Invalid catalog.");
if (process.env.VIBE_SOURCE_MAP)
  loadSourceMap(process.env.VIBE_SOURCE_MAP, catalog, false);
const sources = process.env.VIBE_SOURCE_MAP
  ? read(process.env.VIBE_SOURCE_MAP)
  : [];
mkdirSync(join(here, ".vercel"), { recursive: true, mode: 0o700 });
const temp = mkdtempSync(join(here, ".vercel", ".stage-"));
const fn = join(temp, "functions", "workstation.func"),
  data = join(fn, "private");
const json = (file, x) => writeFileSync(file, JSON.stringify(x) + "\n");
try {
  mkdirSync(data, { recursive: true });
  await build({
    entryPoints: [join(here, "handler.mjs")],
    outfile: join(fn, "handler.mjs"),
    platform: "neutral",
    external: ["node:*"],
    mainFields: ["module", "main"],
    target: "node24",
    format: "esm",
    bundle: true,
    legalComments: "eof",
  });
  for (const asset of ["index.html", "app.js", "investigation.js", "waterfall-view.js", "style.css", "import-sentry.html", "sentry-import.css", "sentry-case.js", "saved-sentry-case.js", "imported-fix-proof.js", "sentry-import-ui.js"])
    copyFileSync(join(here, "..", "public", asset), join(data, asset));
  json(join(data, "catalog.json"), catalog);
  json(join(data, "sources.json"), sources);
  json(join(fn, ".vc-config.json"), {
    runtime: "nodejs24.x",
    handler: "handler.mjs",
    launcherType: "Nodejs",
    maxDuration: 15,
  });
  json(join(temp, "config.json"), {
    version: 3,
    routes: [{ src: "^/(.*)$", dest: "/workstation?__vibe_path=$1" }],
  });
  rmSync(out, { recursive: true, force: true });
  renameSync(temp, out);
  console.log(
    "Built private writable staging function; no credentials, static directory, or deployment.",
  );
} finally {
  rmSync(temp, { recursive: true, force: true });
}
