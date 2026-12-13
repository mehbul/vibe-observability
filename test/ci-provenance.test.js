import assert from "node:assert/strict";
import test from "node:test";
import { once } from "node:events";
import { randomBytes } from "node:crypto";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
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
  let restarted=await start();
  try { assert.ok((await get(restarted.url)).sources.some(s=>s.status==="reported_ci_frame")); } finally {await restarted.close();}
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
