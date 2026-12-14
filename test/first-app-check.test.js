import assert from "node:assert/strict";
import {execFileSync,spawn} from "node:child_process";
import {randomBytes} from "node:crypto";
import {once} from "node:events";
import {mkdtempSync,mkdirSync,rmSync,writeFileSync} from "node:fs";
import {createServer} from "node:http";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {pathToFileURL} from "node:url";
import {test} from "node:test";
import {checkFirstApp,discoverFirstApp} from "../scripts/check-first-app.js";
import {buildManifest} from "../scripts/ci-deployment.js";
import {startFixtureWorkspace} from "../scripts/fixture-workspace.js";
import {capture,captureSourceFrame,registerCiDeployment,send} from "../src/sdk.js";

const deploy=randomBytes(32).toString("hex");
const service="checkout-api", release="v2.9.0", repository="fixture/first-real-app", file="src/checkout.mjs";

async function start(handler) {
  const server=createServer(handler).listen(0,"127.0.0.1"); await once(server,"listening");
  return {url:"http://127.0.0.1:"+server.address().port,close:()=>new Promise(r=>server.close(r))};
}

test("real local app failure yields a verifiable source link without exposing private telemetry",async t=>{
  const root=mkdtempSync(join(tmpdir(),"vibe-first-real-app-"));
  t.after(()=>rmSync(root,{recursive:true,force:true}));
  const git=(...args)=>execFileSync("git",["-C",root,...args],{encoding:"utf8",stdio:["ignore","pipe","pipe"]}).trim();
  git("init","--quiet");
  mkdirSync(join(root,"src"));
  const sensitive="synthetic private checkout response";
  writeFileSync(join(root,file),'export function checkout() {\n  throw new Error('+JSON.stringify(sensitive)+');\n}\n');
  git("add",file);git("-c","user.name=Fixture","-c","user.email=fixture@example.invalid","-c","commit.gpgsign=false","commit","-qm","Known broken checkout");
  const commit=git("rev-parse","HEAD");
  const app=await import(pathToFileURL(join(root,file)).href);
  const workspace=await startFixtureWorkspace(join(root,"workspace.sqlite"),{modelEnv:{
    VIBE_DEPLOY_TOKEN:deploy,VIBE_DEPLOY_SERVICE:service,VIBE_DEPLOY_REPOSITORY:repository,
  }});
  t.after(workspace.close);
  const manifest=buildManifest({checkout:root,commit,service,release,repository,paths:[file]});
  const manifestPath=join(root,"build-manifest.json");
  writeFileSync(manifestPath,JSON.stringify(manifest));
  await registerCiDeployment(workspace.url,deploy,manifest);
  const route={service,release,method:"POST",route:"/checkout",status:502,kind:"http_error",durationMs:8};
  let incident, failure;
  const fixture=await start(async(req,res)=>{
    try { app.checkout(); res.writeHead(200).end(); }
    catch (error) {
      try {
        const sourceFrame=captureSourceFrame(error,{root,service,release,commit});
        assert.equal(sourceFrame.line,2);
        failure=capture({...route,sourceFrame});
        ({incident}=await send(workspace.url,workspace.write,failure));
        res.writeHead(502).end();
      } catch { res.writeHead(500).end(); }
    }
  });
  t.after(fixture.close);
  assert.equal((await fetch(fixture.url+"/checkout",{method:"POST"})).status,502);
  assert.match(incident,/^[a-f0-9]{24}$/);
  const env={VIBE_VERIFY_WORKSPACE:workspace.url,VIBE_READ_TOKEN:workspace.read,VIBE_EXPECTED_REPOSITORY:repository,
    VIBE_EXPECTED_COMMIT:commit,VIBE_EXPECTED_SERVICE:service,VIBE_EXPECTED_RELEASE:release,VIBE_EXPECTED_FILE:file,
    VIBE_EXPECTED_LINE:"2"};
  const run=(override={},id=incident)=>checkFirstApp({...env,...override},id);
  assert.equal((await run()).code,"verified");
  const discover=(files=manifest.files,extra={})=>discoverFirstApp({
    ...env,VIBE_EXPECTED_FILE:undefined,VIBE_EXPECTED_LINE:undefined,
    VIBE_EXPECTED_ROUTE:"/checkout",VIBE_EXPECTED_METHOD:"POST",...extra,
  },incident,files);
  const discovered=await discover([...manifest.files,{path:"src/router.js",lines:20}]);
  assert.equal(discovered.code,"discovered");
  assert.equal(discovered.received,true);
  assert.deepEqual(discovered.location,{path:file,line:2,commit});
  for(const files of [[{path:"src/router.js",lines:20}],[{path:file,lines:1}]]) {
    const out=await discover(files);
    assert.equal(out.code,"source_mismatch");
    assert.equal(out.received,true);
    assert.equal(out.location,undefined);
  }
  for(const files of [[...manifest.files,...manifest.files],Array.from({length:17},(_,i)=>({path:"x"+i+".js",lines:3}))])
    assert.equal((await discover(files)).code,"configuration");
  assert.equal((await discover(manifest.files,{VIBE_EXPECTED_ROUTE:"/wrong"})).code,"wrong_scope");
  assert.equal((await run({VIBE_READ_TOKEN:workspace.write})).code,"wrong_credential");
  assert.equal((await run({VIBE_EXPECTED_LINE:"3"})).code,"source_mismatch");
  assert.equal((await run({VIBE_EXPECTED_COMMIT:"a".repeat(40)})).code,"source_mismatch");
  assert.equal((await run({VIBE_EXPECTED_RELEASE:"v2.8.0"})).code,"wrong_scope");
  assert.equal((await run({},"0".repeat(24))).code,"incident_missing");
  for(const uri of ["http://localhost:3000","http://127.0.0.1.evil.invalid","http://127.0.0.1:3000/?token=x",
                    "http://127.0.0.1@outside.invalid","https://127.0.0.1:3000/"]) {
    assert.equal((await run({VIBE_VERIFY_WORKSPACE:uri})).code,"configuration");
  }
  const child=spawn(process.execPath,["scripts/check-first-app.js",incident,manifestPath,file,"2"],{env:{VIBE_VERIFY_WORKSPACE:workspace.url,VIBE_READ_TOKEN:workspace.read},stdio:["ignore","pipe","pipe"]});
  let output="";child.stdout.on("data",data=>output+=data);child.stderr.resume();
  assert.equal((await once(child,"close"))[0],0);
  assert.equal(JSON.parse(output).verified,true);
  for(const privateValue of [commit,incident,root,workspace.read,workspace.write,repository,file,sensitive])
    assert.ok(!output.includes(privateValue));
  const newer=capture(route);
  newer.occurredAt=new Date(Date.parse(failure.occurredAt)+25).toISOString();
  assert.equal((await send(workspace.url,workspace.write,newer)).incident,incident);
  assert.equal((await run()).code,"commit_only");
  const fallback=await discover();
  assert.equal(fallback.code,"commit_only");assert.equal(fallback.received,true);
  assert.equal(fallback.location,undefined);
});

test("checker stops on anonymous access, redirects, and changed evidence",async t=>{
  const incident="e".repeat(24), commit="a".repeat(40), pin="c".repeat(64);
  let mode="public", trapHits=0;
  const trap=await start((req,res)=>{trapHits++;res.end();});t.after(trap.close);
  const source={ref:"E1",repository,commit,status:"reported_ci_frame",location:{path:file,line:2},
    href:"https://github.com/"+repository+"/blob/"+commit+"/"+file+"#L2"};
  const response={id:incident,events:[{ref:"E1",service,release,status:502,method:"POST"}],sources:[source],evidenceVersion:pin};
  const ws=await start((req,res)=>{
    assert.equal(req.method,"GET");
    if(mode==="redirect") return res.writeHead(307,{location:trap.url}).end();
    if(mode!=="public" && !req.headers.authorization) return res.writeHead(401).end();
    if(mode==="race" && req.headers["vibe-evidence-version"]===pin) return res.writeHead(409).end();
    res.writeHead(200,{"content-type":"application/json"}).end(JSON.stringify(response));
  });t.after(ws.close);
  const env={VIBE_VERIFY_WORKSPACE:ws.url,VIBE_READ_TOKEN:"s".repeat(64),VIBE_EXPECTED_REPOSITORY:repository,
    VIBE_EXPECTED_COMMIT:commit,VIBE_EXPECTED_SERVICE:service,VIBE_EXPECTED_RELEASE:release,VIBE_EXPECTED_FILE:file,
    VIBE_EXPECTED_LINE:"2"};
  const check=()=>checkFirstApp(env,incident);
  assert.equal((await check()).code,"not_private");
  mode="redirect";assert.equal((await check()).code,"connection");assert.equal(trapHits,0);
  mode="race";assert.equal((await check()).code,"evidence_changed");
  mode="invalid-fixture";assert.equal((await check()).code,"fixture_invalid");
});
