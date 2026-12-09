// One-command first incident: fresh private workspace, real local HTTP traffic,
// real SQLite, real intake and reader APIs. Never consult ambient VIBE_* values.
import { execFileSync } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { parseEnv } from "node:util";
import { runCheckout, release } from "../examples/checkout/app.js";
import { registerRelease } from "./register-release.js";
import { config, makeServer } from "../src/server.js";
import { replay } from "../src/model.js";

const file = (path) => fileURLToPath(new URL(path, import.meta.url));
async function run() {
  const args = process.argv.slice(2);
  if (args.length && !(args.length === 1 && args[0] === "--check"))
    throw new Error("Usage: node scripts/first-incident.js [--check]");
  process.umask(0o077);
  const start = performance.now();
  const dir = mkdtempSync(join(tmpdir(), "vibe-tutorial-"));
  const workspace = join(dir, ".vibe");
  const readerFile = join(workspace, "reader.env");
  let server, finish;
  let stopping = false;
  const stop = () => { stopping = true; finish?.(); };
  process.once("SIGINT", stop);
  process.once("SIGTERM", stop);
  try {
    execFileSync(process.execPath, [file("./setup.js")], {cwd:dir, env:{}, stdio:"pipe", timeout:5000});
    const {VIBE_READ_TOKEN} = parseEnv(readFileSync(readerFile, "utf8"));
    const {VIBE_INGEST_TOKEN} = parseEnv(readFileSync(join(workspace, "ingest.env"), "utf8"));
    const {catalogPath, mapPath} = registerRelease({
      catalogFile:file("../fixtures/catalog.json"), service:"checkout-api", release,
      out:join(workspace, "release"), locationsFile:file("../examples/checkout/locations.json"),
      repository:"fictional-examples/checkout", commit:"1a".repeat(20),
    });
    const options = config({VIBE_READ_TOKEN, VIBE_INGEST_TOKEN, VIBE_CATALOG:catalogPath,
      VIBE_SOURCE_MAP:mapPath, VIBE_DB:join(workspace, "events.sqlite")}, false);
    // Enable the workstation's existing fictional-source presentation: never
    // link the tutorial's made-up repository or pretend its SHA is verified.
    options.sourceMap.fictional = true;
    server = makeServer(options);
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    const {port} = server.address();
    const base = "http://127.0.0.1:" + port;
    await runCheckout(port, VIBE_INGEST_TOKEN);
    const get = (path, token) => fetch(base + path, {headers:token ? {Authorization:"Bearer " + token} : {},
      redirect:"error", signal:AbortSignal.timeout(4000)});
    const read = async (path) => {
      const response = await get(path, VIBE_READ_TOKEN);
      if (!response.ok) throw new Error("Workspace reader check failed (HTTP " + response.status + ").");
      return response.json();
    };
    const groupsPath = "/api/v1/incidents";
    const denied = await get(groupsPath);
    if (denied.status !== 401) throw new Error("Anonymous workspace read was not denied.");
    await denied.arrayBuffer();
    const {incidents} = await read(groupsPath);
    if (incidents.length !== 1) throw new Error("Expected exactly one checkout incident.");
    const path = groupsPath + "/" + incidents[0].id;
    const {events, context, sources} = await read(path);
    if (!events.some((e) => e.ref === "E1" && e.status === 502 && e.spans.some((s) => s.stage === "upstream" && s.outcome === "error")) ||
        !context.some((c) => c.ref === "L1" && c.code === "invalid_payload") ||
        !context.some((c) => c.ref === "D1" && c.release === release) ||
        !context.some((c) => c.ref === "S1" && c.status === 200) ||
        !sources.some((s) => s.ref === "E1" && s.status === "exact_mapping" && s.fictional && !s.href))
      throw new Error("Checkout evidence or release registration did not match the actual request.");
    replay(await read(path + "/bundle"));
    console.log("First incident verified: POST /checkout returned 200, then 502.\n" +
      "E1: failed upstream span. L1: invalid_payload. D1: release marker. S1: successful comparison.\n" +
      "Fictional source mapping matched; redacted bundle replayed; anonymous reads denied.\n" +
      "Local automated check: " + ((performance.now() - start) / 1000).toFixed(2) + " s.");
    if (!args.length && !stopping) {
      console.log("Open " + base + ". Sign in as viewer using the value in " + readerFile + ".\n" +
        "Choose Invalid dependency response. Ctrl+C closes this temporary workspace and removes its credentials.");
      await new Promise((resolve) => { finish = resolve; });
    }
  } finally {
    if (server?.listening) await new Promise((done) => server.close(done));
    rmSync(dir, {recursive:true, force:true});
    process.off("SIGINT", stop);
    process.off("SIGTERM", stop);
  }
}
run().catch((error) => {
  console.error("First-incident check failed: " + error.message);
  process.exitCode = 1;
});
