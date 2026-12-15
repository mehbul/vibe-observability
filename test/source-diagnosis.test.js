import assert from "node:assert/strict";
import {test} from "node:test";
import {once} from "node:events";
import {mkdtempSync,rmSync,writeFileSync} from "node:fs";
import {join} from "node:path";
import {tmpdir} from "node:os";
import {randomBytes} from "node:crypto";
import {config,makeServer} from "../src/server.js";
import {frameKey,incidentSources} from "../src/ci-provenance.js";
import {capture,registerCiDeployment,send} from "../src/sdk.js";
import {pinEvidence} from "../src/evidence-pin.js";

const token=()=>randomBytes(32).toString("hex");
const repository="fixture/shop";
const service="checkout-api",release="r2",route="/checkout",commit="c".repeat(40),path="src/checkout.js";
const pairs={
  mapping_not_configured:"check_source_configuration",build_not_registered:"register_observed_release",
  frame_unavailable:"check_frame_capture",source_linked:"review_reported_line",source_unavailable:"review_source_setup",
};

test("private HTTP explains missing source from current scope; a later registration does not invent an earlier frame",async t=>{
  const dir=mkdtempSync(join(tmpdir(),"vibe-source-diagnosis-"));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const env={VIBE_DB:join(dir,"private.sqlite"),VIBE_CATALOG:join(dir,"catalog.json"),VIBE_READ_TOKEN:token(),VIBE_INGEST_TOKEN:token()};
  writeFileSync(env.VIBE_CATALOG,JSON.stringify({services:[service],releases:[release],routes:[route]}));
  const deploy=token();
  const open=async scoped=>{
    const cfg=scoped?{...env,VIBE_DEPLOY_SERVICE:service,VIBE_DEPLOY_REPOSITORY:repository,VIBE_DEPLOY_TOKEN:deploy}:env;
    const app=makeServer(config(cfg,false)).listen(0,"127.0.0.1");await once(app,"listening");
    return {origin:"http://127.0.0.1:"+app.address().port,close:()=>new Promise(r=>app.close(r))};
  };
  let live=await open(false);
  t.after(()=>live.close());
  const reader={authorization:"Bearer "+env.VIBE_READ_TOKEN};
  const fixture={service,release,route,method:"GET",kind:"http_error",status:503,durationMs:30,
    sourceFrame:{key:frameKey(service,release,commit,path),line:3}};
  const first=capture(fixture);
  const {incident}=await send(live.origin,env.VIBE_INGEST_TOKEN,first);
  const endpoint=()=>live.origin+"/api/v1/incidents/"+incident;
  const read=async(code)=>{
    const r=await fetch(endpoint(),{headers:reader});assert.equal(r.status,200);
    const body=await r.json();
    assert.deepEqual(body.sourceDiagnosis,{code,nextStep:pairs[code]});
    const serialized=JSON.stringify(body.sourceDiagnosis);
    for(const value of [repository,path,commit,deploy,env.VIBE_READ_TOKEN,env.VIBE_INGEST_TOKEN]) assert.ok(!serialized.includes(value));
    return body;
  };
  assert.equal((await fetch(endpoint())).status,401);
  const absent=await read("mapping_not_configured");
  assert.ok(!absent.sources);
  await live.close();live=await open(true);
  const unregistered=await read("build_not_registered");
  assert.equal(unregistered.sources[0].status,"unknown");
  const pin=p=>fetch(endpoint(),{headers:{...reader,"Vibe-Evidence-Version":p}});
  assert.equal((await pin(absent.evidenceVersion)).status,409);
  await registerCiDeployment(live.origin,deploy,{repository,commit,service,release,files:[{path,lines:8}]});
  const old=await read("frame_unavailable");
  assert.equal(old.sources[0].status,"registered_commit");
  assert.equal(old.sources[0].location,undefined);
  assert.equal((await pin(unregistered.evidenceVersion)).status,409);
  const fresh=capture(fixture);
  fresh.occurredAt=new Date(Date.parse(first.occurredAt)+200).toISOString();
  await send(live.origin,env.VIBE_INGEST_TOKEN,fresh);
  const linked=await read("source_linked");
  assert.deepEqual(linked.sources[0].location,{path,line:3});
  assert.equal((await pin(old.evidenceVersion)).status,409);
  assert.equal((await pin(linked.evidenceVersion)).status,200);
  const bundle=await (await fetch(endpoint()+"/bundle",{headers:reader})).text();
  assert.doesNotMatch(bundle,/sourceDiagnosis|frame_unavailable|source_linked|src\/checkout/);
});

test("the newest request alone determines diagnosis, and conflicts stay generic",async()=>{
  const detail={id:"b".repeat(24),title:"Test",events:[{ref:"E1",service,release,route},{ref:"E2",service:"other",release:"older"}],context:[]};
  const scope={service,repository};
  const execute=async()=>[{release,repository,commit_sha:commit,files:"[]"}];
  const manual={mapped:new Map([[JSON.stringify([service,release]),{repository,commit:"a".repeat(40),spans:new Map()}]])};
  const mismatch=await incidentSources(detail,manual,scope,execute);
  assert.equal(mismatch.sources[0].reason,"conflicting_provenance");
  assert.deepEqual(mismatch.sourceDiagnosis,{code:"source_unavailable",nextStep:pairs.source_unavailable});
  const shifted={...detail,events:[{...detail.events[0],service:"other"}, {...detail.events[1],service}]};
  assert.equal((await incidentSources(shifted,null,scope,execute)).sourceDiagnosis.code,"mapping_not_configured");
  const fictional={...manual,fictional:true};
  assert.equal((await incidentSources(detail,fictional,null,execute)).sourceDiagnosis,undefined);
  assert.notEqual(pinEvidence({...detail,...mismatch},"key"),pinEvidence({...detail,...mismatch,
    sourceDiagnosis:{code:"frame_unavailable",nextStep:pairs.frame_unavailable}},"key"));
});
