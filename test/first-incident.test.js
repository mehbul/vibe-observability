import assert from "node:assert/strict";
import { execFileSync, spawnSync, spawn } from "node:child_process";
import { once } from "node:events";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync,
  statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { createInterface } from "node:readline";
import { parseEnv } from "node:util";
import { config } from "../src/server.js";
import { sourceConnections } from "../src/source-map.js";

const repo = fileURLToPath(new URL("../", import.meta.url));
function fresh(t) {
  const dir = mkdtempSync(join(tmpdir(), "vibe-onboard-test-"));
  t.after(() => rmSync(dir, {recursive:true, force:true}));
  return dir;
}

test("clean distribution without git, dependencies or credentials records and replays its first incident", (t) => {
  const dir = fresh(t), checkout = join(dir, "checkout"), scratch = join(dir, "scratch");
  mkdirSync(checkout); mkdirSync(scratch);
  for (const name of ["src", "public", "scripts", "examples", "fixtures", "migrations", "package.json"])
    cpSync(join(repo, name), join(checkout, name), {recursive:true});
  const canary = "never-use-inherited-workspace";
  const stdout = execFileSync(process.execPath, ["scripts/first-incident.js", "--check"], {
    cwd:checkout, encoding:"utf8", timeout:15000,
    env:{TMPDIR:scratch,TEMP:scratch,TMP:scratch,VIBE_INGEST_TOKEN:canary,VIBE_READ_TOKEN:canary,
      VIBE_DB:join(checkout, "ambient.sqlite"), VIBE_SOURCE_MAP:"missing", PORT:"not-a-port"},
  });
  assert.match(stdout, /POST \/checkout returned 200, then 502/);
  assert.match(stdout, /E1: failed upstream span.*L1: invalid_payload.*D1: release marker.*S1: successful comparison/);
  assert.match(stdout, /redacted bundle replayed; anonymous reads denied/);
  assert.doesNotMatch(stdout, /[a-f0-9]{64}|never-use-inherited-workspace/);
  assert.deepEqual(readdirSync(scratch), []);
  assert.equal(existsSync(join(checkout, ".vibe")), false);
  assert.equal(existsSync(join(checkout, "ambient.sqlite")), false);
});

test("interactive tutorial uses a private reader credential, protects the dashboard and cleans up on shutdown",
  {timeout:15000}, async (t) => {
    const scratch = fresh(t);
    const child = spawn(process.execPath, ["scripts/first-incident.js"], {
      cwd:repo, env:{TMPDIR:scratch, TEMP:scratch, TMP:scratch}, stdio:["ignore", "pipe", "pipe"],
    });
    const stopped = once(child, "exit");
    t.after(async () => { if (child.exitCode === null && child.signalCode === null) child.kill(); await stopped; });
    const lines = createInterface({input:child.stdout});
    let base, reader;
    for await (const line of lines) {
      const match = /^Open (http:\/\/127\.0\.0\.1:\d+)\. Sign in as viewer using the value in (.+)\.$/.exec(line);
      if (match) { [,base,reader] = match; break; }
    }
    assert(base, "tutorial should provide the local dashboard, not a password");
    assert.equal((await fetch(base)).status, 401);
    const {VIBE_READ_TOKEN} = parseEnv(readFileSync(reader, "utf8"));
    const dashboard = await fetch(base, {headers:{Authorization:"Basic " + btoa("viewer:" + VIBE_READ_TOKEN)}});
    assert.equal(dashboard.status, 200);
    assert.match(dashboard.headers.get("content-type"), /text\/html/);
    await dashboard.text();
    child.kill("SIGTERM");
    const [code] = await stopped;
    assert.equal(code, 0);
    assert.deepEqual(readdirSync(scratch), []);
  });

const registered = ["fixtures/catalog.json", "checkout-api", "tutorial-2"];
function invoke(args, env) {
  return spawnSync(process.execPath, ["scripts/register-release.js", ...args], {cwd:repo, env, encoding:"utf8", timeout:10000});
}
test("release artifact registers a new SHA and preserves previous mappings without overwriting or activating", (t) => {
  const dir = fresh(t), out = join(dir, "r2");
  const env = {GITHUB_REPOSITORY:"example/checkout", GITHUB_SHA:"ab".repeat(20)};
  const args = [...registered, out, "--previous-map", "fixtures/sources.json", "--locations", "examples/checkout/locations.json"];
  let result = invoke(args, env);
  assert.equal(result.status, 0, result.stderr);
  const sourceFile = join(out, "sources.json"), catalogFile = join(out, "catalog.json");
  const sources = JSON.parse(readFileSync(sourceFile));
  assert.deepEqual(sources.slice(0,-1), JSON.parse(readFileSync(join(repo, "fixtures/sources.json"))));
  assert.equal(sources.at(-1).commit, env.GITHUB_SHA);
  assert.equal(sources.at(-1).locations[0].path, "examples/checkout/app.js");
  assert.equal(JSON.parse(readFileSync(catalogFile)).releases.at(-1), "tutorial-2");
  const options = config({VIBE_CATALOG:catalogFile, VIBE_SOURCE_MAP:sourceFile,
    VIBE_READ_TOKEN:"r".repeat(40), VIBE_INGEST_TOKEN:"w".repeat(40)}, false);
  const detail = {events:[{ref:"E1",service:"checkout-api",release:"tutorial-2",route:"/checkout",
    method:"POST",kind:"invalid_response",spans:[{stage:"upstream",outcome:"error"}]}],context:[]};
  const [source] = sourceConnections(detail, options.sourceMap).sources;
  assert.equal(source.href, "https://github.com/example/checkout/blob/" + env.GITHUB_SHA + "/examples/checkout/app.js");
  if (process.platform !== "win32") {
    assert.equal(statSync(out).mode & 0o077, 0);
    assert.equal(statSync(sourceFile).mode & 0o077, 0);
  }
  result = invoke(args, env);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /Output already exists/);
  const next = join(dir, "r3");
  result = invoke([catalogFile, "checkout-api", "tutorial-2", next, "--previous-map", sourceFile],
    {...env, GITHUB_SHA:"ba".repeat(20)});
  assert.equal(result.status, 1);
  assert.match(result.stderr, /already have a mapping/);
  assert.equal(existsSync(next), false);
});
test("registration refuses malformed metadata, wrong service, oversized files and non-catalog routes without retaining output", (t) => {
  const dir = fresh(t), out = join(dir, "result"), rules = join(dir, "rules.json");
  const env = {GITHUB_REPOSITORY:"example/checkout", GITHUB_SHA:"cd".repeat(20)};
  const args = [...registered, out, "--initial"];
  const bad = (result, reason) => {
    assert.equal(result.status, 1);
    assert.match(result.stderr, reason);
    assert.doesNotMatch(result.stderr, /private-canary/);
    assert.equal(existsSync(out), false);
  };
  bad(invoke(args.slice(0, -1), env), /Specify --initial/);
  bad(invoke(args, {...env, GITHUB_SHA:"private-canary"}), /full lowercase/);
  bad(invoke([args[0], "not-registered", args[2], out, "--initial"], env), /Register the service/);
  writeFileSync(rules, "private-canary" + " ".repeat(65536));
  bad(invoke([...args, "--locations", rules], env), /at most 64 KiB/);
  writeFileSync(rules, JSON.stringify([{route:"/unregistered", method:"POST", kind:"invalid_response", stage:"upstream", path:"app.js"}]));
  bad(invoke([...args, "--locations", rules], env), /Invalid source map/);
});
