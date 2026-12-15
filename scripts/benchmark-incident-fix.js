// Automated synthetic smoke benchmark. Not a blinded developer or model trial.
import assert from "node:assert/strict";
import {execFileSync,spawn} from "node:child_process";
import {once} from "node:events";
import {existsSync,mkdtempSync,readFileSync,rmSync,symlinkSync,writeFileSync} from "node:fs";
import {createServer} from "node:net";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {fileURLToPath,pathToFileURL} from "node:url";
import {parseEnv} from "node:util";
import {setTimeout as delay} from "node:timers/promises";
import {fixBinding} from "../public/investigation.js";
import {discoverExpress,prepareExpress,registerExpress} from "./guide-express.js";
import {proveIncident} from "./prove-incident-fix.js";
import {scoreTrial} from "./score-incident-trial.js";

const fromHere=name=>fileURLToPath(new URL(name,import.meta.url));
const deps=fromHere("../test/express-deps/node_modules");
const git=(root,...args)=>execFileSync("git",["-c","core.fsmonitor=false","-C",root,...args],{
  encoding:"utf8",timeout:5000,maxBuffer:24_000,stdio:["ignore","pipe","ignore"],
}).trim();
const elapsed=from=>Math.round(performance.now()-from);
const environment=(kit,file)=>parseEnv(readFileSync(join(kit,file),"utf8"));
const scenarios=[
  {id:"direct-sync",order:"logs_first",leaf:"/availability",mount:"",kind:"direct"},
  {id:"helper-rejection",order:"vibe_first",leaf:"/orders",mount:"/shop",kind:"helper"},
  {id:"noisy-stack",order:"logs_first",leaf:"/summary",mount:"/api/v1",kind:"release"},
];

function makeCase(temp,scenario) {
  const bad=join(temp,"app"),candidate=join(temp,"candidate");
  git(temp,"init","-q",bad);
  const route=scenario.mount+scenario.leaf;
  const helper=scenario.kind!=="direct";
  const build=available=>`const express=require("express");
const app=express(), router=express.Router();
const helper=require("./helper.js");
router.get(${JSON.stringify(scenario.leaf)}, ${helper?"async ":""}(_req,res)=>{
  ${helper?"await helper();":available?"":"throw new Error('Synthetic availability fault');"}
  res.json({ready:true});
});
router.get("/status",(_req,res)=>res.status(503).json({ready:false}));
router.get("/noise",()=>{throw new Error("Unrelated synthetic failure");});
app.use(${JSON.stringify(scenario.mount||"/")},router);
app.use((err,req,res,_next)=>{
  process.stderr.write(JSON.stringify({route:req.path,revision:process.env.TRIAL_REVISION,stack:err.stack})+"\\n");
  res.status(503).json({ready:false});
});
app.use((_req,res)=>res.sendStatus(404));
const listener=require("node:http").createServer((req,res)=>{
  res.setHeader("x-vibe-local-revision",process.env.TRIAL_REVISION);
  app(req,res);
}).listen(0,"127.0.0.1",()=>console.log(listener.address().port));
`;
  const helperCode=available=>`module.exports=async()=>{
  ${helper&&!available?"throw new Error('Synthetic availability fault');":""}
};
`;
  const write=(dir,available)=>{
    writeFileSync(join(dir,"server.js"),build(available));
    writeFileSync(join(dir,"helper.js"),helperCode(available));
  };
  const commit=(dir,label)=>{
    git(dir,"add",".");
    git(dir,"-c","user.name=Benchmark","-c","user.email=benchmark@example.invalid",
      "-c","commit.gpgsign=false","commit","-qm",label);
    return git(dir,"rev-parse","HEAD");
  };
  writeFileSync(join(bad,"package.json"),'{"dependencies":{"express":"5.2.1"}}\n');
  writeFileSync(join(bad,".gitignore"),"/node_modules\n");
  write(bad,false);
  const badRev=commit(bad,"Initial regression fixture");
  git(temp,"clone","-q",bad,candidate);
  write(candidate,true);
  const goodRev=commit(candidate,"Candidate behavior");
  for (const dir of [bad,candidate]) symlinkSync(deps,join(dir,"node_modules"),"dir");
  const answerFile=helper?"helper.js":"server.js";
  const answerLine=readFileSync(join(bad,answerFile),"utf8").split("\n").findIndex(line=>line.includes("Synthetic availability fault"))+1;
  assert.ok(answerLine>0);
  const testCase={path:route,field:"ready",reproduces:{status:503,value:false},fixed:{status:200,value:true}};
  const verifyClean=()=>[bad,candidate].forEach((dir,i)=>{
    assert.equal(git(dir,"status","--porcelain","--untracked-files=all"),"");
    assert.equal(git(dir,"rev-parse","HEAD"),[badRev,goodRev][i]);
  });
  return {bad,candidate,badRev,goodRev,testCase,verifyClean,answer:{path:answerFile,line:answerLine,commit:badRev}};
}

async function start(args,cwd,cleanup,extra={}) {
  const child=spawn(process.execPath,args,{cwd,
    env:{PATH:process.env.PATH,NODE_USE_ENV_PROXY:"0",...extra},stdio:["ignore","pipe","pipe"]});
  const exit=once(child,"exit");
  cleanup.push(async()=>{if(child.exitCode===null&&child.signalCode===null){child.kill();await exit;}});
  let stderr="";
  child.stderr.setEncoding("utf8");
  child.stderr.on("data",chunk=>{if(stderr.length<24_000)stderr+=chunk.slice(0,24_000-stderr.length);});
  const [chunk]=await Promise.race([
    once(child.stdout,"data",{signal:AbortSignal.timeout(5000)}),
    exit.then(()=>{throw new Error("Synthetic fixture process exited during startup.");}),
  ]);
  child.stdout.resume();
  return {line:String(chunk).trim(),logs:()=>stderr.split("\n").flatMap(line=>{
    try {return [JSON.parse(line)];} catch {return [];}
  })};
}
const loopback=port=>"http://127.0.0.1:"+port+"/";
async function app(dir,revision,cleanup,kit) {
  const args=kit?["--env-file="+join(kit,"app.env"),"--import",fromHere("../src/express-preload.js")]:[];
  const proc=await start([...args,join(dir,"server.js")],dir,cleanup,{TRIAL_REVISION:revision});
  const port=Number(proc.line);
  assert.ok(Number.isInteger(port) && port>0 && port<=65535);
  return {port,origin:loopback(port),logs:proc.logs};
}
async function freePort() {
  const socket=createServer().listen(0,"127.0.0.1");
  await once(socket,"listening");const port=socket.address().port;
  await new Promise(r=>socket.close(r));return port;
}
async function workspace(temp,fixture,cleanup) {
  const kit=join(temp,"private-vibe"),port=await freePort(),release="trial-1";
  prepareExpress({checkout:fixture.bad,out:kit,repository:"fixture/benchmark",service:"express-benchmark",release,
    route:fixture.testCase.path,file:["server.js","helper.js"],port:String(port),instrumentation:"preload"});
  await start(["--env-file="+join(kit,"workspace.env"),fromHere("../src/server.js")],temp,cleanup);
  await registerExpress(kit);
  const read=environment(kit,"reader.env").VIBE_READ_TOKEN;
  const get=(path,headers={})=>fetch(loopback(port)+path,{headers:{authorization:"Bearer "+read,...headers},signal:AbortSignal.timeout(3000)});
  const request=async path=>{
    const response=await get(path);
    assert.equal(response.status,200);
    return response.json();
  };
  return {kit,request,get};
}
async function fetchApp(app,path,status) {
  const response=await fetch(app.origin+path.slice(1),{signal:AbortSignal.timeout(3000)});
  assert.equal(response.status,status);
  await response.arrayBuffer();
}
async function until(fn) {
  for(let i=0;i<55;i++) {
    const value=await fn();if(value)return value;
    await delay(25);
  }
  throw new Error("No matching evidence before timeout.");
}
function readOrdinarySource(log,dir) {
  const top=log.stack?.split("\n")[1];
  const frame=/^\s+at (?:.* \()?(.+):(\d+):\d+\)?$/.exec(top??"");
  if(!frame||!frame[1].startsWith(dir+"/")) return null;
  const path=frame[1].slice(dir.length+1);
  const lines=git(dir,"show",log.revision+":"+path).split("\n");
  if(!Number.isSafeInteger(Number(frame[2])) || Number(frame[2])>lines.length) return null;
  return {path,line:Number(frame[2]),commit:log.revision};
}
async function arm(temp,scenario,fixture,kind) {
  const cleanup=[], t0=performance.now();
  try {
    const vibe=kind==="vibe"?await workspace(temp,fixture,cleanup):null;
    const running=await app(fixture.bad,fixture.badRev,cleanup,vibe?.kit);
    const setupMs=elapsed(t0);
    // Apply identical controls to both paths before the first target exception.
    await fetchApp(running,scenario.mount+"/status",503);
    if (vibe) assert.equal((await vibe.request("api/v1/incidents")).incidents.length,0);
    assert.equal(running.logs().length,0);
    // Alternate arm order by case; the noisy case has a prior failure with a
    // different route, then a server at a different revision that looks fixed.
    if (scenario.kind==="release") await fetchApp(running,scenario.mount+"/noise",503);
    const t1=performance.now();
    await fetchApp(running,fixture.testCase.path,503);
    const receipt=vibe ? await until(async()=>(await vibe.request("api/v1/incidents")).incidents[0]) :
      await until(()=>running.logs().find(log=>log.route===fixture.testCase.path&&log.revision===fixture.badRev));
    const receiptMs=elapsed(t1);
    const source=vibe ? (await discoverExpress(vibe.kit)).location : readOrdinarySource(receipt,fixture.bad);
    const sourceMs=elapsed(t1);
    assert.deepEqual(source,fixture.answer);
    const t2=performance.now();
    const candidate=await app(fixture.candidate,fixture.goodRev,cleanup);
    fixture.verifyClean();
    const path=vibe?"api/v1/incidents/"+receipt.id:null;
    const detail=vibe?await vibe.request(path):null;
    const binding=vibe?fixBinding(detail):null;
    const verify=(a,b)=>vibe?proveIncident({type:"vibe-local-fix-request/v1",binding,case:fixture.testCase},
      a.port,b.port,fixture.bad,fixture.candidate):scoreTrial(
        {badRevision:fixture.badRev,source:fixture.answer,case:fixture.testCase},
        {capMs:60_000,setupMs,timedOut:false,claims:[{atMs:setupMs+sourceMs,source,verified:true}],reportedFix:"not_run"},
        [a.port,b.port],[fixture.bad,fixture.candidate],
      ).then(result=>({state:result.independentProof}));
    assert.equal((await verify(running,candidate)).state,"passed");
    const proofMs=elapsed(t2), totalMs=elapsed(t0);
    const wrong=await app(fixture.candidate,fixture.badRev,cleanup);
    assert.equal((await verify(running,wrong)).state,"unverified");
    if (vibe) {
      await fetchApp(running,fixture.testCase.path,503);
      await until(async()=>(await vibe.request(path)).evidenceVersion!==detail.evidenceVersion);
      const stale=await vibe.get(path,{"Vibe-Evidence-Version":detail.evidenceVersion});
      assert.equal(stale.status,409);
      const response=await stale.json();
      assert.equal(response.events,undefined);
    }
    return {arm:kind,setupMs,receiptMs,sourceMs,proofMs,totalMs,sourceCorrect:true,fix:"passed",
      controls:{statusOnlySource:"unverified",wrongServedRevision:"unverified",
        ...(vibe?{stalePin:"refresh_required"}:{})}};
  } finally {
    for(const close of cleanup.reverse()) await close();
  }
}
export async function benchmark() {
  if (!existsSync(join(deps,"express/package.json"))) throw new Error("Install the locked test/express-deps first.");
  const result=[];
  for (const scenario of scenarios) {
    const temp=mkdtempSync(join(tmpdir(),"vibe-incident-benchmark-"));
    try {
      const setup=performance.now(),fixture=makeCase(temp,scenario),fixtureMs=elapsed(setup);
      const order=scenario.order==="vibe_first"?["vibe","logs_git"]:["logs_git","vibe"],arms=[];
      for (const kind of order) arms.push(await arm(temp,scenario,fixture,kind));
      result.push({scenario:scenario.id,fixtureMs,revisions:{bad:fixture.badRev,candidate:fixture.goodRev},arms});
    } finally {rmSync(temp,{recursive:true,force:true});}
  }
  const version=name=>JSON.parse(readFileSync(join(deps,name,"package.json"),"utf8")).version;
  return {version:1,kind:"scripted_local_integration",independentTrial:false,environment:{
    node:process.version,express:version("express"),router:version("router"),dependencies:"preinstalled",
  },results:result};
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href===import.meta.url) {
  if(process.argv.length!==2) {
    console.error("Usage: node scripts/benchmark-incident-fix.js");
    process.exitCode=2;
  } else {
    try {console.log(JSON.stringify(await benchmark(),null,2));}
    catch (err) {console.error(err.message);process.exitCode=1;}
  }
}
