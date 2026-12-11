import test from "node:test";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseOwners, findOwners } from "../src/ownership.js";
import { startFixtureWorkspace } from "../scripts/fixture-workspace.js";
import { capture, send } from "../src/sdk.js";
import { Store } from "../src/store.js";
import { day } from "../src/model.js";

test("commit-scoped CODEOWNERS precedence, glob boundaries, no broad fallback on unsupported rules", () => {
  const rules = parseOwners([
    "# accepted review snapshot", "* @fallback", "*.ts @js", "docs/* @docs",
    "/src/payments/ @shop/payments @maintainer # note", "/src/**/test?.ts @qa",
    "/src/payments/generated/", "apps/ @platform", "**/logs @log", "/README @lead",
  ].join("\n"));
  const owners = path => findOwners(rules,path)?.handles;
  assert.deepEqual(owners("src/payments/gateway.ts"),["@shop/payments","@maintainer"]);
  assert.deepEqual(findOwners(rules,"src/payments/generated/a.ts"),{line:7,handles:[]});
  for (const p of ["src/test1.ts","src/a/b/test3.ts"]) assert.deepEqual(owners(p),["@qa"]);
  assert.deepEqual(owners("docs/a.ts"),["@docs"]);
  assert.deepEqual(owners("docs/deep/a.md"),["@fallback"]);
  assert.deepEqual(owners("a/apps/runner/job"),["@platform"]);
  assert.deepEqual(owners("sub/logs/debug.txt"),["@log"]);
  assert.deepEqual(owners("a/README"),["@fallback"]);
  assert.deepEqual(owners("README"),["@lead"]);
  assert.deepEqual(owners("src/Payments/gateway.ts"),["@js"]);
  for (const line of ["!private @x", "[a].ts @x", "a @a/a/b", "a anonymous@example.test", "x//y @a", "a***b @a"])
    assert.throws(()=>parseOwners("* @fallback\n"+line),/Unsupported CODEOWNERS/);
  assert.equal(findOwners(parseOwners("/admin/ @ops"),"other/main.js"),null);
});

test("private localhost issue linking: repository and anchor pinned, role checks, CAS, restart, unlink and privacy", async t => {
  const folder = mkdtempSync(join(tmpdir(), "vibe-github-"));
  t.after(()=>rmSync(folder,{recursive:true,force:true}));
  const path = join(folder,"events.db"), file = join(folder,"sources.json");
  const [release] = JSON.parse(readFileSync(new URL("../fixtures/sources.json",import.meta.url),"utf8"));
  const repository = "Test-Org/Test-Repo";
  const writeMap = repo => writeFileSync(file,JSON.stringify([{...release,repository:repo,codeowners:"* @other\n/src/payments/ @example-org/payments"}]));
  writeMap(repository);
  const operator=randomBytes(32).toString("hex");
  const open = () => startFixtureWorkspace(path,{modelEnv:{VIBE_SOURCE_MAP:file,VIBE_OPERATOR_TOKEN:operator}});
  let ws=await open();
  t.after(()=>ws.close());
  const sample=()=>capture({service:release.service,route:"/checkout",method:"POST",kind:"timeout",release:release.release,status:504,
    durationMs:129,spans:[{stage:"upstream",durationMs:125,outcome:"error"}]});
  const {incident:id}=await send(ws.url,ws.write,sample());
  const url=()=>ws.url+"/api/v1/incidents/"+id;
  const get=async(suffix="")=> (await fetch(url()+suffix,{headers:{Authorization:"Bearer "+ws.read}})).json();
  const post=(body,key=operator,extra={})=>fetch(url()+"/issue",{method:"POST",headers:{"X-Vibe-Operator":"1","Content-Type":"application/json",Authorization:"Bearer "+key,...extra},body:JSON.stringify(body)});
  const v=async number=>{const d=await get();return {repository:d.github.repository,number,revision:d.github.revision,anchor:d.lifecycle.anchor};};
  assert.deepEqual((await get()).github.codeowners,{line:2,handles:["@example-org/payments"]});
  const first=await v(18);
  for (const key of [ws.read,ws.write,""]) assert.equal((await post(first,key)).status,401);
  assert.equal((await post(first,operator,{"X-Vibe-Operator":""})).status,403);
  assert.equal((await post(first,operator,{Origin:"https://elsewhere.invalid"})).status,403);
  assert.equal((await post({...first,number:"https://github.com/Test-Org/Test-Repo/issues/18"})).status,400);
  assert.equal((await post({...first,number:0})).status,400);
  assert.equal((await post({...first,repository:"unrelated/repo"})).status,409);
  await send(ws.url,ws.write,sample());
  assert.equal((await post(first)).status,409);
  const current=await v(18);
  const attempts=await Promise.all([post(current),post(current)]);
  assert.deepEqual(attempts.map(r=>r.status).sort(),[200,409]);
  const expected={number:18,href:"https://github.com/Test-Org/Test-Repo/issues/18"};
  assert.deepEqual((await get()).github.issue,expected);
  const bundle=JSON.stringify(await get("/bundle"));
  for (const forbidden of ["example-org","Test-Org","github.com","codeowners","revision"]) assert(!bundle.includes(forbidden));
  await ws.close(); ws=await open();
  assert.deepEqual((await get()).github.issue,expected);
  const old=await v(26);
  await ws.close(); writeMap("other/repo"); ws=await open();
  assert.equal((await get()).github.issue,null);
  assert.equal((await post(old)).status,409);
  assert.equal((await post(await v(26))).status,200);
  const unlink=await v(null);
  assert.equal((await post(unlink)).status,200);
  assert.equal((await get()).github.issue,null);
  assert.equal((await post(unlink)).status,409);
  const restore=await v(27);
  assert.equal((await post(restore)).status,200);
  await ws.close();
  const catalog=JSON.parse(readFileSync(new URL("../fixtures/catalog.json",import.meta.url)));
  const store=new Store(path,{catalog,days:7,clock:()=>Date.now()+8*day});
  try { assert.equal(store.db.prepare("SELECT count(*) AS n FROM incident_issue").get().n,0); }
  finally { store.db.close(); }
});
