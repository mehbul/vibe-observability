import assert from "node:assert/strict";
import {test} from "node:test";
import {once} from "node:events";
import {execFileSync,spawn,spawnSync} from "node:child_process";
import {createRequire} from "node:module";
import {existsSync,mkdirSync,mkdtempSync,readFileSync,rmSync,symlinkSync,writeFileSync} from "node:fs";
import {createServer} from "node:http";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {setTimeout as delay} from "node:timers/promises";
import {fileURLToPath} from "node:url";
import {parseEnv} from "node:util";
import {doctorExpress} from "../scripts/express-doctor.js";
import {discoverExpress,prepareExpress,registerExpress} from "../scripts/guide-express.js";
import {config,makeServer} from "../src/server.js";

const dependencies=fileURLToPath(new URL("./express-deps/node_modules",import.meta.url));
const preload=fileURLToPath(new URL("../src/express-preload.js",import.meta.url));
const env=(kit,file)=>parseEnv(readFileSync(join(kit,file),"utf8"));
const opts={repository:"example/app",service:"express-app",release:"test-1",route:"/shop/orders/:id",instrumentation:"preload"};

async function port() {
  const server=createServer().listen(0,"127.0.0.1");
  await once(server,"listening");const n=server.address().port;
  await new Promise(r=>server.close(r));return n;
}

function appFixture(t) {
  const dir=mkdtempSync(join(tmpdir(),"vibe-preload-")),root=join(dir,"app");
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  mkdirSync(root);
  writeFileSync(join(root,".gitignore"),"/node_modules\n");
  writeFileSync(join(root,"package.json"),'{"dependencies":{"express":"5.2.1"}}\n');
  writeFileSync(join(root,"helper.js"),`module.exports=async function lookup(){
  throw new Error("never-export-exception");
};
`);
  writeFileSync(join(root,"app.js"),`const express = require("express");
const http = require("node:http");
const lookup = require("./helper");
const app = express(), router = express.Router();
router.get("/orders/:id", async (req,res)=>{
  if(req.params.id==="status") return res.status(503).json({ready:false});
  if(req.params.id==="healthy") return res.json({ready:true});
  await lookup();
});
router.post("/orders/:id", async (req,res)=>{await lookup();});
router.get("/misc/:id", async (req,res)=>{await lookup();});
app.use("/shop",router);
app.use((err,req,res,next)=>{
  if(req.params.id==="unused") return next(err);
  if(req.path.endsWith("/replace")) return next(new Error("different error"));
  res.status(req.path.endsWith("/recover") ? 200 : 503).json({ready:false});
});
app.use((err,_req,res,_next)=>res.status(503).json({ready:false}));
http.createServer(app).listen(0,"127.0.0.1",function(){console.log(this.address().port);});
`);
  const git=(...args)=>execFileSync("git",["-C",root,...args],{encoding:"utf8",stdio:["ignore","pipe","ignore"]}).trim();
  git("init","-q");git("add",".");git("-c","user.name=Fixture","-c","user.email=fixture@example.invalid","-c","commit.gpgsign=false","commit","-qm","Existing Express app");
  return {dir,root,git};
}

test("an app without an installed supported router keeps the manual fallback",t=>{
  const {dir,root}=appFixture(t);
  const pkg=join(root,"node_modules");mkdirSync(pkg);mkdirSync(join(pkg,"express"));mkdirSync(join(pkg,"router"));
  writeFileSync(join(pkg,"express","package.json"),'{"version":"5.2.1"}');
  writeFileSync(join(pkg,"router","package.json"),'{"version":"2.2.0"}');
  const out=join(dir,"no-preload");
  assert.throws(()=>prepareExpress({...opts,checkout:root,out,file:"helper.js"}),/manual probe/);
  assert.equal(existsSync(out),false);
  assert.equal(prepareExpress({...opts,instrumentation:"manual",checkout:root,out,file:"helper.js"}).directory,out);
});

test("real Express preload reaches a pinned source without editing the app",{skip:!existsSync(join(dependencies,"express/package.json"))},async t=>{
  const {dir,root,git}=appFixture(t);
  const resolve=createRequire(join(dependencies,"test.cjs"));
  const express=createRequire(resolve.resolve("express/package.json"));
  assert.equal(express("router/package.json").version,"2.3.0");
  symlinkSync(dependencies,join(root,"node_modules"),"dir");
  const commit=git("rev-parse","HEAD");
  const clean=()=>{assert.equal(git("status","--porcelain"),"");assert.equal(git("rev-parse","HEAD"),commit);};
  const cleanup=[];
  t.after(async()=>{for(const close of cleanup.reverse())await close();});
  async function setup(name,file) {
    const kit=join(dir,name),p=await port();
    assert.equal(prepareExpress({...opts,checkout:root,out:kit,port:String(p),file}).instrumentation,"preload");
    const server=makeServer(config(env(kit,"workspace.env"),false)).listen(p,"127.0.0.1");
    cleanup.push(()=>new Promise(r=>server.close(r)));await once(server,"listening");
    await registerExpress(kit);
    assert.equal((await doctorExpress(kit)).code,"no_matching_failure");
    return kit;
  }
  const bootArgs=(kit,entry=join(root,"app.js"))=>["--env-file="+join(kit,"app.env"),"--import",preload,entry];
  const processEnv={PATH:process.env.PATH,NODE_USE_ENV_PROXY:"0"};
  async function boot(kit) {
    const child=spawn(process.execPath,bootArgs(kit),{env:processEnv,stdio:["ignore","pipe","pipe"]});
    const exit=once(child,"exit");
    cleanup.push(async()=>{if(child.exitCode===null && child.signalCode===null){child.kill();await exit;}});
    let errors="";child.stderr.on("data",b=>errors+=b);
    const chunk=await Promise.race([once(child.stdout,"data",{signal:AbortSignal.timeout(4000)}),exit.then(()=>{throw new Error(errors);})]);
    const n=Number(String(chunk[0]).trim());assert.ok(n>=1024 && n<=65535);
    child.stdout.resume();return "http://127.0.0.1:"+n;
  }
  async function waitFor(kit,code) {
    for(let i=0;i<40;i++) {
      const found=await discoverExpress(kit);
      if(found.code===code)return found;
      await delay(40);
    }
    assert.fail("No expected incident state: "+code);
  }
  const kit=await setup("kit",["app.js","helper.js"]),base=await boot(kit);
  const request=(path,method="GET",origin=base)=>fetch(origin+path,{method});
  assert.equal((await request("/shop/orders/healthy")).status,200);
  assert.equal((await request("/shop/orders/recover")).status,200);
  assert.equal((await request("/shop/orders/status")).status,503);
  assert.equal((await request("/shop/misc/other")).status,503);
  assert.equal((await request("/shop/orders/other","POST")).status,503);
  await delay(150);
  assert.equal((await discoverExpress(kit)).code,"single_incident_required");
  const first=await request("/shop/orders/customer-secret?token=never-export-query");
  assert.equal(first.status,503);assert.deepEqual(await first.json(),{ready:false});
  const found=await waitFor(kit,"discovered");
  assert.deepEqual(found.location,{path:"helper.js",line:2,commit});
  const diagnostics=await doctorExpress(kit);
  assert.equal(diagnostics.ready,true);
  assert.ok(diagnostics.steps.some(x=>x.code==="preload_supported"));
  const endpoint=env(kit,"deploy.env").VIBE_ENDPOINT;
  const headers={authorization:"Bearer "+env(kit,"reader.env").VIBE_READ_TOKEN};
  const index=await (await fetch(endpoint+"api/v1/incidents",{headers})).json();
  assert.equal(index.incidents.length,1);
  const detail=await (await fetch(endpoint+"api/v1/incidents/"+index.incidents[0].id,{headers})).text();
  assert.doesNotMatch(detail,/customer-secret|never-export-query|never-export-exception/);
  const omitted=await setup("omitted","app.js");
  assert.equal((await request("/shop/orders/other","GET",await boot(omitted))).status,503);
  assert.equal((await waitFor(omitted,"commit_only")).location,undefined);
  const replaced=await setup("replaced","helper.js");
  assert.equal((await request("/shop/orders/replace","GET",await boot(replaced))).status,503);
  assert.equal((await waitFor(replaced,"commit_only")).location,undefined);
  const refuses=(args,startEnv=processEnv)=>{
    const refused=spawnSync(process.execPath,args,{env:startEnv,encoding:"utf8",timeout:3000});
    assert.equal(refused.status,1);assert.match(refused.stderr,/Vibe preload refused to start/);
  };
  refuses(bootArgs(kit,preload));
  refuses(bootArgs(kit),{...processEnv,NODE_ENV:"production"});
  clean();
  writeFileSync(join(root,"tracked-change"),"wrong build");
  refuses(bootArgs(kit));
  git("add",".");git("-c","user.name=Fixture","-c","user.email=fixture@example.invalid","-c","commit.gpgsign=false","commit","-qm","Other revision");
  refuses(bootArgs(kit));
});
