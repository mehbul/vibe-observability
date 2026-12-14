import assert from "node:assert/strict";
import {test} from "node:test";
import {createServer} from "node:http";
import {once,EventEmitter} from "node:events";
import {execFileSync} from "node:child_process";
import {lstatSync,mkdtempSync,mkdirSync,readFileSync,rmSync,writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {parseEnv} from "node:util";
import {createExpressProbe} from "../src/express-local.js";
import {prepareExpress} from "../scripts/guide-express.js";

test("rehearsal guide creates a separate private kit without touching the app", t=>{
  const dir=mkdtempSync(join(tmpdir(),"vibe-express-kit-"));t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const root=join(dir,"app");mkdirSync(root);
  writeFileSync(join(root,"package.json"),'{"dependencies":{"express":"^5.2.1"}}\n');
  writeFileSync(join(root,"helper.js"),"export function run() { return 1; }\n");
  writeFileSync(join(root,"route.js"),"throw new Error('fixture');\n");
  const git=(...args)=>execFileSync("git",["-C",root,...args],{encoding:"utf8",stdio:["ignore","pipe","ignore"]}).trim();
  git("init","-q");git("add",".");git("-c","user.name=Fixture","-c","user.email=fixture@example.invalid","-c","commit.gpgsign=false","commit","-qm","Fixture");
  const out=join(dir,"private kit");
  const options={checkout:root,out,repository:"fixture/app",service:"express-app",release:"local-1",route:"/orders/:id",file:["route.js","helper.js"],port:"17001"};
  assert.throws(()=>prepareExpress({...options,out:join(root,"kit")}),/outside/);
  assert.throws(()=>prepareExpress({...options,route:"/a?secret=y"}),/approved/);
  assert.throws(()=>prepareExpress({...options,method:"HEAD"}),/approved/);
  assert.equal(prepareExpress(options).workspace,"http://127.0.0.1:17001/");
  assert.equal(git("status","--porcelain"),"");
  assert.equal(lstatSync(out).mode&0o777,0o700);
  for(const file of ["reader.env","app.env","deploy.env","workspace.env","manifest.json","probe.json","catalog.json"])
    assert.equal(lstatSync(join(out,file)).mode&0o777,0o600);
  const env=(file)=>parseEnv(readFileSync(join(out,file),"utf8"));
  const app=env("app.env"),workspace=env("workspace.env");
  assert.equal(app.VIBE_EXPRESS_CONFIG,join(out,"probe.json"));
  assert.deepEqual(Object.keys(app).sort(),["VIBE_EXPRESS_CONFIG","VIBE_INGEST_TOKEN"]);
  assert.equal(new Set([workspace.VIBE_READ_TOKEN,workspace.VIBE_INGEST_TOKEN,workspace.VIBE_DEPLOY_TOKEN]).size,3);
  const manifest=JSON.parse(readFileSync(join(out,"manifest.json")));
  assert.equal(manifest.commit,git("rev-parse","HEAD"));
  assert.deepEqual(manifest.files.map(f=>f.path),["route.js","helper.js"]);
  assert.throws(()=>prepareExpress(options),{code:"EEXIST"});
});

test("route rehearsal forwards the original error and only queues bounded, finished 5xx metadata",async t=>{
  const recorded=[];
  const trap=createServer(async(req,res)=>{
    let body="";for await(const chunk of req) body+=chunk;
    recorded.push(JSON.parse(body));res.writeHead(201,{"content-type":"application/json"});
    res.end(JSON.stringify({incident:"a".repeat(24)}));
  }).listen(0,"127.0.0.1");
  await once(trap,"listening");t.after(()=>new Promise(r=>trap.close(r)));
  const cfg={workspace:"http://127.0.0.1:"+trap.address().port,token:"r".repeat(64),
    root:"/tmp/app",service:"express-app",release:"local-1",commit:"b".repeat(40),route:"/orders/:id",method:"GET",files:[{path:"route.js",lines:3}]};
  assert.throws(()=>createExpressProbe({...cfg,workspace:"https://example.invalid"}),/loopback/);
  const probe=createExpressProbe(cfg);
  const emit=(method,status,end=true)=>{
    const bodyText="sensitive request text";
    const req={method,body:bodyText,url:"/orders/933?secret=private"};
    const res=new EventEmitter();res.statusCode=status;
    let started=false;
    const error=new Error("sensitive message");
    probe.begin(req,res,()=>{started=true;});assert.ok(started);
    for(let i=0;i<2;i++) probe.onError(error,req,res,err=>assert.equal(err,error));
    if(end) res.emit("finish");
  };
  const statusOnly=new EventEmitter();statusOnly.statusCode=503;
  probe.begin({method:"GET"},statusOnly,()=>{});statusOnly.emit("finish");
  emit("GET",404);emit("POST",502);emit("GET",502,false);
  for(let i=0;i<20;i++) emit("GET",502);
  const summary=await probe.idle();
  assert.equal(summary.accepted,15);
  assert.equal(summary.dropped,5);
  assert.equal(summary.rejected,0);
  assert.equal(summary.lastIncident,"a".repeat(24));
  for(const row of recorded) {
    assert.equal(row.release,"local-1");
    assert.equal(row.route,"/orders/:id");
    assert.equal(row.status,502);
    assert.deepEqual(Object.keys(row).sort(),[
      "durationMs","eventId","kind","method","occurredAt","release","route","service","spans","status","traceId",
    ]);
    // A random trace ID may contain the same digits as a path parameter.
    assert.doesNotMatch(JSON.stringify(row),/sensitive|\/orders\/933|secret|\/tmp\/app/);
  }
});
