// Two separately adapted examples from a pinned upstream Express 5 tag.
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import { createRequire } from "node:module";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseEnv } from "node:util";
import { discoverFirstApp } from "./check-first-app.js";
import { expressProbeFromEnv } from "../src/express-local.js";
import { fixBinding, matchesFixReport } from "../public/investigation.js";
import { proveIncident } from "./prove-incident-fix.js";

const upstreamCommit="dbac741a49a5a64336b70c06e85c2e2706e36336";
const cli=(file)=>fileURLToPath(new URL(file,import.meta.url));
const guide=(...args)=>execFileSync(process.execPath,[cli("./guide-express.js"),...args],
  {encoding:"utf8",timeout:10000,maxBuffer:8192,stdio:["ignore","pipe","ignore"]}).trim();
const git=(path,...args)=>execFileSync("git",["-c","core.fsmonitor=false","-C",path,...args],
  {encoding:"utf8",timeout:10000,maxBuffer:200000,stdio:["ignore","pipe","ignore"]}).trim();
const localEnv=(kit,name)=>parseEnv(readFileSync(join(kit,name),"utf8"));
function replaceOnce(source,before,after) {
  assert.equal(source.split(before).length,2);
  return source.replace(before,after);
}
const scenarios=[
  {name:"hello-world",files:["index.js"],source:"index.js",route:"/hello",pattern:"app.get('/', function(req, res){",
    wired:"app.get('/hello', probe.begin, function(req, res){",response:"res.send('Hello World');",bug:"sync"},
  {name:"multi-router",files:["index.js","controllers/api_v1.js","controllers/api_v2.js"],source:"controllers/api_v1.js",helper:"controllers/availability.js",
    route:"/api/v1/users",pattern:"apiv1.get('/users', function(req, res) {",
    wired:"apiv1.get('/users', probe.begin, async function(req, res) {",response:"res.send('List of APIv1 users.');",bug:"async"},
];
function adapt(upstream, dir, scenario, expressMain) {
  mkdirSync(dir,{recursive:true});git(dir,"init","-q");
  writeFileSync(join(dir,"package.json"),JSON.stringify({private:true,type:"commonjs",dependencies:{express:"5.2.1"}}));
  for(const file of scenario.files) {
    const from="examples/"+scenario.name+"/"+file;
    // Read a Git blob at the pinned upstream revision, not the mutable worktree.
    let src=git(upstream,"show",upstreamCommit+":"+from);
    const upstreamImport=["require('../../')","require('../..')","require('../../..')"].find(value=>src.includes(value));
    assert.ok(upstreamImport);
    src=replaceOnce(src,upstreamImport,"require("+JSON.stringify(expressMain)+")");
    if(file===scenario.source) {
      src=replaceOnce(src,"'use strict'\n","'use strict'\nconst probe=globalThis.__vibeExpressBenchmarkProbe;\n");
      src=replaceOnce(src,scenario.pattern,scenario.wired);
      const statement=(scenario.bug==="sync" ? 'throw new Error("fixture regression");' : 'await require("./availability.js")();')+(scenario.helper?"":" // VIBE_TEST_FAULT");
      src=replaceOnce(src,scenario.response,statement+"\n  res.json({ready:true});");
      src=replaceOnce(src,statement+"\n  res.json({ready:true});\n});",statement+"\n  res.json({ready:true});\n}, probe.onError);");
    }
    const path=join(dir,file);
    mkdirSync(resolve(path,".."),{recursive:true});
    writeFileSync(path,src+"\n");
  }
  if(scenario.helper) writeFileSync(join(dir,scenario.helper),
    '"use strict";\nmodule.exports = async () => {\n  throw new Error("fixture regression"); // VIBE_TEST_FAULT\n};\n');
  git(dir,"add",".");git(dir,"-c","user.name=Fixture","-c","user.email=fixture@example.invalid","-c","commit.gpgsign=false","commit","-qm","Synthetic regression with scoped local probe");
  const text=readFileSync(join(dir,scenario.helper??scenario.source),"utf8");
  return text.split("\n").findIndex(l=>l.includes('new Error("fixture regression")'))+1;
}
async function sparePort() {
  const socket=createServer().listen(0,"127.0.0.1");
  await once(socket,"listening");
  const {port}=socket.address();
  await new Promise(r=>socket.close(r));return port;
}
async function localWorkspace(kit,port,teardown) {
  const child=spawn(process.execPath,["--env-file="+join(kit,"workspace.env"),cli("../src/server.js")],
    {env:{NODE_USE_ENV_PROXY:"0"},stdio:["ignore","pipe","pipe"]});
  const closed=once(child,"exit");child.stderr.resume();
  teardown.push(async()=>{if(child.exitCode===null && child.signalCode===null){child.kill();await closed;}});
  const ready=Promise.race([once(child.stdout,"data",{signal:AbortSignal.timeout(6000)}),closed.then(()=>{throw new Error("Local workspace failed.");})]);
  await ready; child.stdout.resume();
  const origin="http://127.0.0.1:"+port;
  assert.equal((await fetch(origin+"/api/v1/incidents")).status,401);
  return origin;
}
const noProbe={begin(_req,_res,next){next();},onError(err,_req,_res,next){next(err);}};
async function serveApp(dir,probe,headerRevision,teardown) {
  const require=createRequire(join(dir,"entry.cjs"));
  const entry=require.resolve("./index.js");
  delete require.cache[entry];
  delete require.cache[join(dir,"controllers/api_v1.js")];
  delete require.cache[join(dir,"controllers/api_v2.js")];
  const prior=globalThis.__vibeExpressBenchmarkProbe;
  globalThis.__vibeExpressBenchmarkProbe=probe;
  let app;
  try {app=require(entry);} finally {globalThis.__vibeExpressBenchmarkProbe=prior;}
  app.use(function(err,req,res,next){
    if (res.headersSent) return next(err);
    res.status(503).json({ready:false});
  });
  // Attach the test revision header at the HTTP boundary, not in application source.
  const { createServer }=await import("node:http");
  const server=createServer((req,res)=>{res.setHeader("x-vibe-local-revision",headerRevision);app(req,res);}).listen(0,"127.0.0.1");
  teardown.push(()=>new Promise(r=>server.close(r)));
  await once(server,"listening");return server.address().port;
}
async function scenarioRun(upstream,expressMain,scenario) {
  const temp=mkdtempSync(join(tmpdir(),"vibe-express-trial-")),cleanup=[];
  try {
    const start=performance.now(), bad=join(temp,"bad"),good=join(temp,"good"),kit=join(temp,"kit");
    const line=adapt(upstream,bad,scenario,expressMain);
    assert.ok(line>0);
    git(temp,"clone","-q",bad,good);
    const source=scenario.helper??scenario.source;
    const f=join(good,source);
    const fix=readFileSync(f,"utf8").replace(/^.*\/\/ VIBE_TEST_FAULT\n/m,"");
    writeFileSync(f,fix);
    git(good,"add",".");git(good,"-c","user.name=Fixture","-c","user.email=fixture@example.invalid","-c","commit.gpgsign=false","commit","-qm","Fix synthetic route failure");
    const commit=git(bad,"rev-parse","HEAD"),candidate=git(good,"rev-parse","HEAD");
    const port=await sparePort();
    const release="rehearsal-1", service="express-fixture",repository="local-fixture/"+scenario.name;
    const args=(directory,port,files)=>["prepare","--checkout",bad,"--out",directory,"--repository",repository,
      "--service",service,"--release",release,"--route",scenario.route,...files.flatMap(f=>["--file",f]),"--port",String(port)];
    const approved=scenario.helper?[scenario.source,scenario.helper,"controllers/api_v2.js"]:[scenario.source];
    const preparation=args(kit,port,approved);
    assert.equal(JSON.parse(guide(...preparation)).directory,kit);
    assert.throws(()=>guide(...preparation));
    const origin=await localWorkspace(kit,port,cleanup);
    assert.equal(guide("register",kit),"Registered the local build.");
    const probe=expressProbeFromEnv(localEnv(kit,"app.env"));
    const badPort=await serveApp(bad,probe,commit,cleanup);
    const candidatePort=await serveApp(good,noProbe,candidate,cleanup);
    const mislabeledPort=await serveApp(good,noProbe,commit,cleanup);
    assert.equal((await fetch("http://127.0.0.1:"+badPort+scenario.route+"?private=never-capture")).status,503);
    const receipt=await probe.idle();assert.equal(receipt.accepted,1,JSON.stringify(receipt));
    const receiptMs=Math.round(performance.now()-start);
    const read=localEnv(kit,"reader.env");
    const env={...read,VIBE_VERIFY_WORKSPACE:origin,VIBE_EXPECTED_SERVICE:service,VIBE_EXPECTED_RELEASE:release,
      VIBE_EXPECTED_REPOSITORY:repository,VIBE_EXPECTED_COMMIT:commit};
    // The new operator path receives the approved files, not the held-back answer.
    const discovered=JSON.parse(guide("discover",kit));
    assert.equal(discovered.code,"discovered");
    assert.deepEqual(discovered.location,{path:source,line,commit});
    if(!scenario.helper) assert.equal(JSON.parse(guide("check",kit,String(line))).code,"verified");
    const discoveryMs=Math.round(performance.now()-start);
    const manifest=JSON.parse(readFileSync(join(kit,"manifest.json"),"utf8"));
    const wrong=await discoverFirstApp({...env,VIBE_EXPECTED_COMMIT:candidate},receipt.lastIncident,manifest.files);
    assert.equal(wrong.code,"source_mismatch");assert.equal(wrong.location,undefined);
    const detail=await (await fetch(origin+"/api/v1/incidents/"+receipt.lastIncident,{headers:{authorization:"Bearer "+read.VIBE_READ_TOKEN}})).json();
    assert.deepEqual(detail.sources[0].location,{path:source,line});
    assert.doesNotMatch(JSON.stringify(detail),/never-capture|fixture regression/);
    const request={type:"vibe-local-fix-request/v1",binding:fixBinding(detail),case:{path:scenario.route,field:"ready",
      reproduces:{status:503,value:false},fixed:{status:200,value:true}}};
    const result=await proveIncident(request,badPort,candidatePort,bad,good);
    assert.equal(result.state,"passed");assert.ok(matchesFixReport(result,request.binding));
    const proofMs=Math.round(performance.now()-start);
    const readiness=JSON.parse(guide("doctor",kit));
    assert.equal(readiness.code,"source_verified");
    assert.deepEqual(readiness.steps.map(x=>x.stage),["kit","workspace","registration","intake","source"]);
    const control=await proveIncident(request,badPort,mislabeledPort,bad,good);
    assert.equal(control.state,"unverified");
    let omittedHelper;
    if(scenario.helper) {
      const isolated=join(temp,"no-helper"),isolatedPort=await sparePort();
      guide(...args(isolated,isolatedPort,[scenario.source]));
      await localWorkspace(isolated,isolatedPort,cleanup);
      guide("register",isolated);
      assert.throws(()=>guide("doctor",isolated),err=>{
        return err.status===1 && JSON.parse(err.stdout).code==="no_matching_failure";
      });
      const probe=expressProbeFromEnv(localEnv(isolated,"app.env"));
      const appPort=await serveApp(bad,probe,commit,cleanup);
      assert.equal((await fetch("http://127.0.0.1:"+appPort+scenario.route)).status,503);
      assert.equal((await probe.idle()).accepted,1);
      assert.throws(()=>guide("doctor",isolated),err=>{
        const diagnosis=JSON.parse(err.stdout);
        return err.status===1 && diagnosis.code==="commit_only" &&
          diagnosis.steps.some(step=>step.code==="failure_received");
      });
      assert.throws(()=>guide("discover",isolated),err=>{
        omittedHelper=JSON.parse(err.stdout);
        return err.status===1 && omittedHelper.code==="commit_only" && omittedHelper.received===true &&
          !omittedHelper.verified && omittedHelper.location===undefined;
      });
    }
    return {example:scenario.name,path:source,sourceLine:line,sourceCheck:discovered.code,doctor:readiness.code,wrongBuild:wrong.code,
      baseline:result.baseline,candidate:result.candidate,proof:result.state,mislabeledProof:control.state,
      ...(omittedHelper?{omittedHelper:omittedHelper.code}:{}),receiptMs,discoveryMs,proofMs};
  } finally {
    for(const fn of cleanup.reverse()) await fn();
    rmSync(temp,{recursive:true,force:true});
  }
}
const [upstream,expressPackage]=process.argv.slice(2).map(p=>resolve(p));
if (!upstream || !expressPackage) throw new Error("Supply a pinned Express checkout and installed Express package directory.");
assert.equal(git(upstream,"rev-parse","HEAD"),upstreamCommit);
assert.equal(JSON.parse(readFileSync(join(expressPackage,"package.json"),"utf8")).version,"5.2.1");
const expressMain=createRequire(import.meta.url).resolve(expressPackage);
for(const scenario of scenarios) console.log(JSON.stringify(await scenarioRun(upstream,expressMain,scenario)));
