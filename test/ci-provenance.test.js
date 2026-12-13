import assert from "node:assert/strict";
import test from "node:test";
import { once } from "node:events";
import { randomBytes } from "node:crypto";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { config, makeServer } from "../src/server.js";
import { checkCi } from "./ci-provenance-scenario.mjs";
const token=()=>randomBytes(32).toString("hex");

test("loopback CI registration: real Git blob and Node stack line; immutable, private, scoped and fail closed",async t=>{
  const dir=mkdtempSync(join(tmpdir(),"vibe-ci-ws-"));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const env={VIBE_DB:join(dir,"prod.sqlite"),VIBE_READ_TOKEN:token(),VIBE_INGEST_TOKEN:token(),VIBE_DEPLOY_TOKEN:token(),VIBE_DEPLOY_REPOSITORY:"sample-vibe/checkout-fixture",VIBE_DEPLOY_SERVICE:"checkout-api",
    VIBE_STAGING_DB:join(dir,"stage.sqlite"),VIBE_STAGING_READ_TOKEN:token(),VIBE_STAGING_INGEST_TOKEN:token(),VIBE_STAGING_DEPLOY_TOKEN:token(),VIBE_STAGING_DEPLOY_SERVICE:"checkout-api",VIBE_STAGING_DEPLOY_REPOSITORY:"sample-vibe/checkout-fixture"};
  assert.throws(()=>config({...env,VIBE_DEPLOY_TOKEN:env.VIBE_INGEST_TOKEN},false),/distinct/);
  assert.throws(()=>makeServer(config({...env,VIBE_STAGING_DEPLOY_TOKEN:env.VIBE_DEPLOY_TOKEN},false)),/must not be shared/);
  async function start(){
    const app=makeServer(config(env,false)).listen(0,"127.0.0.1"); await once(app,"listening");
    return {url:"http://127.0.0.1:"+app.address().port,close:()=>new Promise(done=>app.close(done))};
  }
  const {url,close}=await start(); let result;
  try {
    result=await checkCi({url,read:env.VIBE_READ_TOKEN,write:env.VIBE_INGEST_TOKEN,deploy:env.VIBE_DEPLOY_TOKEN});
    const opts={method:"POST",headers:{authorization:"Bearer "+env.VIBE_DEPLOY_TOKEN,"content-type":"application/json"},body:"{}"};
    assert.equal((await fetch(url+"/env/staging/api/v1/ci/deployments",opts)).status,401);
    const stage=await fetch(url+"/env/staging/api/v1/incidents/"+result.incident,{headers:{authorization:"Bearer "+env.VIBE_STAGING_READ_TOKEN}});
    assert.equal(stage.status,404);
  } finally { await close(); }
  const get=(url)=>fetch(url+"/api/v1/incidents/"+result.incident,{headers:{authorization:"Bearer "+env.VIBE_READ_TOKEN}}).then(r=>r.json());
  let restarted=await start(), original;
  try {
    original=await get(restarted.url);
    assert.ok(original.sources.some(s=>s.status==="reported_ci_frame"));
  } finally {await restarted.close();}
  // Retire the reported release from intake config, not from immutable evidence.
  env.VIBE_CATALOG=join(dir,"catalog.json");
  const nextCatalog=JSON.parse(readFileSync(new URL("../fixtures/catalog.json",import.meta.url)));
  nextCatalog.releases=nextCatalog.releases.filter(r=>r!=="v2.9.0").concat("v3.0.0");
  writeFileSync(env.VIBE_CATALOG,JSON.stringify(nextCatalog));
  const rotated=await start();
  try {
    const snapshot=await get(rotated.url);
    assert.ok(snapshot.sources.some(s=>s.status==="reported_ci_frame" && s.commit===result.revision));
    assert.equal(snapshot.evidenceVersion,original.evidenceVersion);
    assert.deepEqual(snapshot.sources,original.sources);
    const headers={authorization:"Bearer "+env.VIBE_READ_TOKEN};
    const summary=async()=> (await (await fetch(rotated.url+"/api/v1/incidents",{headers})).json()).deploymentRegistry;
    assert.deepEqual(await summary(),{used:0,limit:128,remaining:128,archived:1,total:1,storageLimit:4096,storageRemaining:4095,state:"available"});
    assert.equal((await fetch(rotated.url+"/api/v1/incidents/"+result.incident,{headers:{...headers,"Vibe-Evidence-Version":snapshot.evidenceVersion}})).status,200);
    const register=(release,commit)=>fetch(rotated.url+"/api/v1/ci/deployments",{method:"POST",
      headers:{authorization:"Bearer "+env.VIBE_DEPLOY_TOKEN,"content-type":"application/json"},
      body:JSON.stringify({release,commit,service:"checkout-api",repository:env.VIBE_DEPLOY_REPOSITORY,files:[{path:result.path,lines:3}]})});
    assert.equal((await register("v2.9.0",result.revision)).status,200);
    assert.equal((await register("v2.9.0","a".repeat(40))).status,409);
    assert.equal((await register("not-active","a".repeat(40))).status,400);
    assert.equal((await register("v3.0.0","a".repeat(40))).status,201);
    assert.equal((await summary()).used,1);
    assert.equal((await get(rotated.url)).evidenceVersion,snapshot.evidenceVersion);
  } finally {await rotated.close();}
  delete env.VIBE_CATALOG;
  env.VIBE_SOURCE_MAP=join(dir,"map.json");
  writeFileSync(env.VIBE_SOURCE_MAP,JSON.stringify([{service:"checkout-api",release:"v2.9.0",repository:env.VIBE_DEPLOY_REPOSITORY,commit:"f".repeat(40)}]));
  restarted=await start();
  try { const snapshot=await get(restarted.url); assert.ok(snapshot.sources.some(s=>s.reason==="conflicting_provenance")); assert.ok(snapshot.sources.every(s=>!s.href)); } finally { await restarted.close(); }
});

test("bounded immutable registry: retries work at capacity; new registrations do not grow storage", async t=>{
  const {Store}=await import("../src/store.js");
  const {registrationPlan}=await import("../src/ci-provenance.js");
  const scope={service:"checkout-api",repository:"fixture/checkout"};
  const catalog={services:[scope.service],routes:["/checkout"],releases:Array.from({length:129},(_,i)=>String(i))};
  const db=new Store(":memory:",{catalog}); t.after(()=>db.db.close());
  const plan=release=>registrationPlan({...scope,release,commit:"c".repeat(40),files:[{path:"src/main.mjs",lines:3}]},scope,catalog);
  for(let i=0;i<128;i++) assert.deepEqual(db.execute(plan(String(i)),true),{registered:true,duplicate:false});
  assert.deepEqual(db.execute(plan("0"),true),{registered:true,duplicate:true});
  assert.throws(()=>db.execute(plan("128"),true),e=>e.status===429);
  assert.equal(db.db.prepare("SELECT COUNT(*) AS n FROM ci_deployments").get().n,128);
});

test("usage migration preserves existing manifests and permits catalog rollover above 128 history rows", async t=>{
  const {Store,migrations}=await import("../src/store.js");
  const {deployRegistryPlan,registrationPlan}=await import("../src/ci-provenance.js");
  const {DatabaseSync}=await import("node:sqlite");
  const dir=mkdtempSync(join(tmpdir(),"vibe-ci-migration-"));
  const path=join(dir,"legacy.sqlite");
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const legacy=new DatabaseSync(path);
  for(const name of migrations.slice(0,13)) legacy.exec(readFileSync(new URL("../migrations/"+name,import.meta.url),"utf8"));
  legacy.exec(`PRAGMA user_version=13;
    WITH RECURSIVE serial(i) AS (VALUES(0) UNION ALL SELECT i+1 FROM serial WHERE i<127)
    INSERT INTO ci_deployments SELECT 'checkout-api','old-'||i,'fixture/checkout','${"c".repeat(40)}','[]' FROM serial;`);
  legacy.close();
  const scope={service:"checkout-api",repository:"fixture/checkout"};
  const catalog={services:[scope.service],routes:["/checkout"],releases:["new-0","new-1"]};
  const store=new Store(path,{catalog});t.after(()=>store.db.close());
  const overview=()=>store.execute(deployRegistryPlan(scope,catalog));
  const plan=release=>registrationPlan({...scope,release,commit:"c".repeat(40),files:[{path:"src/main.mjs",lines:3}]},scope,catalog);
  assert.equal(overview().archived,128);
  assert.deepEqual(store.execute(plan("new-0"),true),{registered:true,duplicate:false});
  assert.deepEqual(overview(),{used:1,limit:128,remaining:127,archived:128,total:129,storageLimit:4096,storageRemaining:3967,state:"available"});
  store.db.exec(`WITH RECURSIVE serial(i) AS (VALUES(0) UNION ALL SELECT i+1 FROM serial WHERE i<3966)
    INSERT INTO ci_deployments SELECT 'checkout-api','archived-'||i,'fixture/checkout','${"c".repeat(40)}','[]' FROM serial;`);
  assert.equal(overview().state,"storage_full");
  assert.equal(overview().total,4096);
  assert.throws(()=>store.execute(plan("new-1"),true),{status:429,message:/history is full/});
  assert.deepEqual(store.execute(plan("new-0"),true),{registered:true,duplicate:true});
  assert.equal(overview().total,4096);
});
