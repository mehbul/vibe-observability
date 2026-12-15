// The same real Git checkout, real thrown exception and HTTP contract run on Node and local D1.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { checkFirstApp } from "../scripts/check-first-app.js";
import { buildManifest } from "../scripts/ci-deployment.js";
import { capture, captureSourceFrame, send } from "../src/sdk.js";

export async function checkCi({url,read,write,deploy}) {
  const root = mkdtempSync(join(tmpdir(),"vibe-ci-app-"));
  try {
    const git = (...args) => execFileSync("git",["-C",root,...args],{encoding:"utf8",stdio:["ignore","pipe","pipe"]}).trim();
    git("init","--quiet");
    const path = "src/checkout.mjs";
    mkdirSync(join(root,"src"));
    writeFileSync(join(root,path),'export function checkout() {\n  throw new Error("synthetic-private-message");\n}\n');
    git("add","--",path); git("-c","user.name=Fixture","-c","user.email=fixture@example.invalid","-c","commit.gpgsign=false","commit","-qm","Synthetic checkout");
    const revision = git("rev-parse","HEAD");
    const repository = "sample-vibe/checkout-fixture", service="checkout-api", release="v2.9.0";
    const settings = {checkout:root, repository, commit:revision, service, release, paths:[path]};
    const manifest = buildManifest(settings);
    assert.deepEqual(manifest.files,[{path,lines:3}]);
    assert.throws(()=>buildManifest({...settings,commit:"a".repeat(40)}),/HEAD/);
    assert.throws(()=>buildManifest({...settings,paths:["src/not-tracked.js"]}),/tracked blob/);
    const headers=token=>({authorization:"Bearer "+token});
    const post=(path,token,body,extra={})=>fetch(url+path,{method:"POST",headers:{...headers(token),"content-type":"application/json",...extra},body:JSON.stringify(body)});
    const register=(token,body=manifest,extra)=>post("/api/v1/ci/deployments",token,body,extra);
    for (const wrong of [read,write,"not-authorized"]) assert.equal((await register(wrong)).status,401);
    assert.equal((await register(deploy,manifest,{origin:"http://localhost"})).status,403);
    assert.equal((await register(deploy,{...manifest,service:"search-api"})).status,403);
    assert.equal((await register(deploy,{...manifest,repository:"other/project"})).status,403);
    assert.equal((await register(deploy,{...manifest,files:[{path:"../private.js",lines:4}]})).status,400);
    assert.equal((await register(deploy,{...manifest,files:[{path:"node_modules/pkg/index.js",lines:4}]})).status,400);
    assert.equal((await register(deploy,{...manifest,release:"unregistered"})).status,400);
    const status = async (token) => fetch(url+"/api/v1/incidents",{headers:headers(token)});
    assert.equal((await status(deploy)).status,401);
    assert.deepEqual((await (await status(read)).json()).deploymentRegistry,
      {used:0,limit:128,remaining:128,archived:0,total:0,storageLimit:4096,storageRemaining:4096,state:"available"});
    assert.equal((await register(deploy)).status,201);
    assert.deepEqual((await (await status(read)).json()).deploymentRegistry,
      {used:1,limit:128,remaining:127,archived:0,total:1,storageLimit:4096,storageRemaining:4095,state:"available"});
    assert.equal((await register(deploy)).status,200);
    assert.equal((await register(deploy,{...manifest,commit:"b".repeat(40)})).status,409);
    assert.equal((await register(deploy,{...manifest,files:[{path,lines:40}]})).status,409);
    const app=await import(pathToFileURL(join(root,path)));
    let error; try { app.checkout(); } catch (err) { error=err; }
    const scope={root,service,release,commit:revision};
    const frame=captureSourceFrame(error,scope);
    assert.deepEqual(Object.keys(frame),["key","line"]);assert.equal(frame.line,2);
    assert.equal(captureSourceFrame(error,{...scope,root:join(root,"unrelated")}),null);
    assert.equal(captureSourceFrame({stack:error.stack},scope),null);
    const data={service,release,method:"POST",route:"/checkout",status:502,kind:"http_error",durationMs:4};
    const event=capture({...data,sourceFrame:frame});
    assert.equal((await post("/api/v1/events",deploy,event)).status,401);
    assert.equal((await post("/api/v1/events",write,{...event,sourceFrame:{path,line:2}})).status,400);
    const first=await send(url,write,event);
    assert.equal((await send(url,write,event)).duplicate,true);
    const route="/api/v1/incidents/"+first.incident;
    const get=async(path=route,extra={})=>fetch(url+path,{headers:{...headers(read),...extra}});
    const detail=await (await get()).json();
    assert.deepEqual(detail.sourceDiagnosis,{code:"source_linked",nextStep:"review_reported_line"});
    const [source]=detail.sources;
    assert.equal(source.status,"reported_ci_frame");
    assert.equal(source.href,`https://github.com/${repository}/blob/${revision}/${path}#L2`);
    assert.deepEqual(source.location,{path,line:2});
    const firstApp=await checkFirstApp({
      VIBE_VERIFY_WORKSPACE:url,VIBE_READ_TOKEN:read,VIBE_EXPECTED_REPOSITORY:repository,
      VIBE_EXPECTED_COMMIT:revision,VIBE_EXPECTED_SERVICE:service,VIBE_EXPECTED_RELEASE:release,
      VIBE_EXPECTED_FILE:path,VIBE_EXPECTED_LINE:"2",
    },first.incident);
    assert.equal(firstApp.code,"verified");
    const text=JSON.stringify(detail);
    for(const secret of [error.message,root,frame.key,'"ci_frame":','"sourceFrame":']) assert.ok(!text.includes(secret),secret);
    const exportText=await (await get(route+"/bundle")).text();
    for(const secret of [root,path,revision,repository,frame.key,error.message]) assert.ok(!exportText.includes(secret),secret);
    let offset=0;
    for (const candidate of [captureSourceFrame(error,{...scope,commit:"a".repeat(40)}),{...frame,line:500},null]) {
      const fresh=capture({...data,sourceFrame:candidate}); fresh.occurredAt=new Date(Date.parse(event.occurredAt)+100*(++offset)).toISOString();
      await send(url,write,fresh);
      const current=await (await get()).json();
      assert.deepEqual(current.sourceDiagnosis,{code:"frame_unavailable",nextStep:"check_frame_capture"});
      const [source]=current.sources;
      assert.equal(source.status,"registered_commit");
      assert.ok(!source.location);assert.equal(source.href,`https://github.com/${repository}/commit/${revision}`);
    }
    assert.equal((await get(route,{"Vibe-Evidence-Version":detail.evidenceVersion})).status,409);
    const unknown=capture({...data,release:"v2.8.0",sourceFrame:frame}); unknown.occurredAt=new Date(Date.parse(event.occurredAt)+1000).toISOString();
    await send(url,write,unknown);
    const unregistered=await (await get()).json();
    assert.deepEqual(unregistered.sources[0],{ref:"E1",status:"unknown"});
    assert.deepEqual(unregistered.sourceDiagnosis,{code:"build_not_registered",nextStep:"register_observed_release"});
    return {revision,path,incident:first.incident};
  } finally { rmSync(root,{recursive:true,force:true}); }
}
