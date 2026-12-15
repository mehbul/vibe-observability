import {
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { Store } from "../src/store.js";
import { seed } from "../src/demo.js";
import { makeBundle } from "../src/model.js";

const root = fileURLToPath(new URL("../", import.meta.url));
const stage = join(root, "vercel-stage", ".vercel");
const output = join(stage, "output");
mkdirSync(stage, { recursive: true, mode: 0o700 });
const temporary = mkdtempSync(join(stage, ".vibe-build-"));
const fn = join(temporary, "functions", "workstation.func");
function copy(from, to) {
  mkdirSync(dirname(join(fn, to)), { recursive: true });
  copyFileSync(join(root, from), join(fn, to));
}
function json(path, value) {
  writeFileSync(path, JSON.stringify(value) + "\n");
}
try {
  copy("vercel-stage/handler.mjs", "handler.mjs");
  for (const name of [
    "app.js",
    "index.html",
    "style.css",
    "investigation.js",
    "waterfall-view.js",
    "import-sentry.html",
    "sentry-import.css",
    "sentry-case.js",
    "saved-sentry-case.js",
    "imported-fix-proof.js",
    "sentry-import-ui.js",
  ]) {
    copy("public/" + name, "assets/" + name);
  }
  // Relative imports of the shared validation helpers are resolved inside the function.
  for (const name of ["access.js", "catalog.js", "model.js", "dimensions.js"])
    copy("src/" + name, "src/" + name);
  copy("public/investigation.js", "public/investigation.js");
  json(join(fn, "package.json"), { type: "module" });
  const catalog = JSON.parse(
    readFileSync(join(root, "fixtures/catalog.json"), "utf8"),
  );
  const now = Date.now();
  const store = new Store(":memory:", { catalog, clock: () => now });
  try {
    seed(store);
    const overview = store.overview();
    const details = Object.fromEntries(
      overview.incidents.map(({ id }) => {
        const detail = store.detail(id);
        return [
          id,
          { ...detail, bundle: makeBundle(detail.events, detail.context) },
        ];
      }),
    );
    json(join(fn, "fixture.json"), { overview, details });
  } finally {
    store.db.close();
  }
  json(join(fn, ".vc-config.json"), {
    runtime: "nodejs24.x",
    handler: "handler.mjs",
    launcherType: "Nodejs",
    maxDuration: 5,
  });
  json(join(temporary, "config.json"), {
    version: 3,
    routes: [{ src: "^/(.*)$", dest: "/workstation?__vibe_path=$1" }],
  });
  rmSync(output, { recursive: true, force: true });
  renameSync(temporary, output);
  console.log("Built read-only Vercel preview at vercel-stage/.vercel/output");
} finally {
  rmSync(temporary, { recursive: true, force: true });
}
