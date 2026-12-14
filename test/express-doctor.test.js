import assert from "node:assert/strict";
import { test } from "node:test";
import { once } from "node:events";
import { createServer } from "node:http";
import { execFileSync, spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { parseEnv } from "node:util";
import { doctorExpress } from "../scripts/express-doctor.js";
import { prepareExpress, registerExpress } from "../scripts/guide-express.js";
import { loopbackOrigin } from "../src/express-local.js";
import { challenge } from "../src/access.js";
import { frameKey } from "../src/ci-provenance.js";
import { config, makeServer } from "../src/server.js";
import { capture, send } from "../src/sdk.js";

async function listen(app,port=0) {
  app.listen(port,"127.0.0.1");
  await once(app,"listening");
  const p=app.address().port;
  return {port:p,url:"http://127.0.0.1:"+p,close:()=>new Promise(r=>app.close(r))};
}
const rootOf = t => {
  const folder=mkdtempSync(join(tmpdir(),"vibe-express-doctor-"));
  t.after(()=>rmSync(folder,{recursive:true,force:true}));
  const root=join(folder,"app");
  mkdirSync(root);
  writeFileSync(join(root,"package.json"),'{"dependencies":{"express":"5.2.1"}}\n');
  writeFileSync(join(root,"route.js"),"throw new Error('synthetic-private');\n");
  const git=(...a)=>execFileSync("git",["-C",root,...a],{encoding:"utf8",stdio:["ignore","pipe","ignore"]}).trim();
  git("init","-q");git("add",".");git("-c","user.name=Fixture","-c","user.email=fixture@example.invalid","-c","commit.gpgsign=false","commit","-qm","fixture");
  return {root,kit:join(folder,"kit")};
};
const opts={service:"express-app",route:"/orders",release:"fixture-1",repository:"fixture/app"};
const files=(kit,name)=>readFileSync(join(kit,name),"utf8");

test("doctor distinguishes empty, mapped and commit-only evidence in a real private workspace",async t=>{
  const {root,kit}=rootOf(t);
  const stub=await listen(createServer());
  const port=stub.port;
  await stub.close();
  prepareExpress({checkout:root,out:kit,...opts,file:"route.js",port:String(port)});
  const environment=parseEnv(files(kit,"workspace.env"));
  const service=makeServer(config(environment,false));
  let inspecting=false;
  service.on("request",req=>{if(inspecting)assert.equal(req.method,"GET");});
  const live=await listen(service,port);t.after(live.close);
  const check=async(code)=>{
    inspecting=true;
    try {
      const result=await doctorExpress(kit);
      assert.equal(result.code,code);
      const serialized=JSON.stringify(result);
      for(const k of ["VIBE_READ_TOKEN","VIBE_INGEST_TOKEN","VIBE_DEPLOY_TOKEN"])
        assert.ok(!serialized.includes(environment[k]));
      for(const privateValue of [root,opts.repository,opts.release,"route.js","synthetic-private"])
        assert.ok(!serialized.includes(privateValue));
      return result;
    } finally {inspecting=false;}
  };
  await check("no_active_registration");await registerExpress(kit);
  await check("no_matching_failure");
  const fields={...opts,method:"GET",kind:"http_error",status:502,durationMs:10};
  const first=capture(fields);
  await send(live.url,environment.VIBE_INGEST_TOKEN,first);
  assert.deepEqual((await check("commit_only")).steps.map(s=>s.stage),["kit","workspace","registration","intake","source"]);
  const {commit}=JSON.parse(files(kit,"manifest.json"));
  const second=capture({...fields,sourceFrame:{key:frameKey(opts.service,opts.release,commit,"route.js"),line:1}});
  second.occurredAt=new Date(Date.parse(first.occurredAt)+50).toISOString();
  await send(live.url,environment.VIBE_INGEST_TOKEN,second);
  const ok=await check("source_verified");assert.equal(ok.ready,true);
  assert.ok(!JSON.stringify(ok).includes(commit));
  const child=spawn(process.execPath,["scripts/guide-express.js","doctor",kit],{stdio:["ignore","pipe","pipe"]});
  let printed="";child.stdout.on("data",chunk=>printed+=chunk);child.stderr.resume();
  assert.equal((await once(child,"close"))[0],0);
  assert.deepEqual(JSON.parse(printed),ok);
  writeFileSync(join(kit,"reader.env"),"VIBE_READ_TOKEN="+"b".repeat(64)+"\n");
  await check("credential_files_disagree");
});
test("doctor never forwards a credential to an unrelated loopback service or redirect",async t=>{
  const {root,kit}=rootOf(t);
  let attempts=0;
  const redirect=await listen(createServer((_req,res)=>{attempts++;res.writeHead(200).end();}));
  t.after(redirect.close);
  let mode="redirect";
  const seen=[];
  const unrelated=await listen(createServer((req,res)=>{
    seen.push(req.headers.authorization);
    if(mode==="redirect") return res.writeHead(307,{location:redirect.url}).end();
    if(mode==="unrelated") return res.writeHead(401,{"www-authenticate":'Basic realm="other"'}).end();
    if(mode==="vibe") return res.writeHead(401,{"www-authenticate":challenge}).end();
    return res.writeHead(200,{"content-type":"application/json"}).end("{}");
  }));
  t.after(unrelated.close);
  prepareExpress({checkout:root,out:kit,...opts,file:"route.js",port:String(unrelated.port)});
  assert.equal((await doctorExpress(kit)).code,"workspace_not_recognized");
  mode="unrelated";assert.equal((await doctorExpress(kit)).code,"workspace_not_recognized");
  mode="public";assert.equal((await doctorExpress(kit)).code,"workspace_not_private");
  assert.deepEqual(seen,[undefined,undefined,undefined]);assert.equal(attempts,0);
  assert.equal(loopbackOrigin("http://127.0.0.1:80"),"http://127.0.0.1:80/");
  mode="vibe";assert.equal((await doctorExpress(kit)).code,"reader_rejected");
  assert.equal(seen[3],undefined);
  assert.equal(seen[4],"Bearer "+parseEnv(files(kit,"reader.env")).VIBE_READ_TOKEN);
  const file=join(kit,"probe.json");
  const probe=JSON.parse(readFileSync(file,"utf8"));
  writeFileSync(file,JSON.stringify({...probe,workspace:"https://external.invalid/"}));
  assert.equal((await doctorExpress(kit)).code,"kit_unreadable");
  assert.equal(seen.length,5);
});
