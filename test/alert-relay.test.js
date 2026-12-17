import test from "node:test";
import assert from "node:assert/strict";
import { createHmac, randomBytes } from "node:crypto";
import { once } from "node:events";
import { mkdtempSync, rmSync, readFileSync } from "node:fs";
import { spawn } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createServer } from "node:http";
import { Store } from "../src/store.js";
import { capture, captureDeployment } from "../src/sdk.js";
import { refreshRegressionAlerts } from "../src/regression-alerts.js";
import { transitionPlan } from "../src/lifecycle.js";
import { startFixtureWorkspace } from "../scripts/fixture-workspace.js";
import { relayConfig, runRelay } from "../scripts/alert-relay.js";

const catalog = JSON.parse(readFileSync(new URL("../fixtures/catalog.json",import.meta.url)));
const secret = () => randomBytes(32).toString("hex");
const ms = 60_000;
const iso = n => new Date(n).toISOString();

async function listen(t, fn) {
  const server = createServer(fn).listen(0,"127.0.0.1");
  await once(server,"listening");
  t.after(() => new Promise(resolve => server.close(resolve)));
  return "http://127.0.0.1:"+server.address().port;
}
async function launch(settings) {
  const child = spawn(process.execPath,["scripts/alert-relay.js"],{env:settings,stdio:["ignore","pipe","pipe"]});
  let out="", err="";
  child.stdout.on("data", chunk=>out+=chunk);
  child.stderr.on("data", chunk=>err+=chunk);
  const [code] = await once(child,"close");
  return {code,out,err};
}

async function recurrence(store, time, service, now) {
  const [before,release] = catalog.releases.slice(0,2);
  const event = (occurred, label) => ({...capture({
    service, method:"POST", route:"/checkout", kind:"timeout", release:label,status:504,durationMs:20,
  }),occurredAt:iso(occurred)});
  const {incident} = store.ingest(event(time-5*ms,before));
  const {anchor,revision} = store.detail(incident).lifecycle;
  store.execute(transitionPlan(incident,{anchor,revision,status:"resolved"},store, time-4*ms),true);
  store.ingestSignal(captureDeployment({service,previousRelease:before,release,occurredAt:iso(time)}));
  store.ingest(event(time+ms,release));
  await refreshRegressionAlerts((p,w)=>store.execute(p,w),store,now);
  return incident;
}

test("relay CLI delivers a signed minimal alert through the private Node feed and persists dedupe", async t=>{
  const dir=mkdtempSync(join(tmpdir(),"vibe-relay-"));
  const database=join(dir,"workspace.sqlite");
  const token=secret(), signing=secret();
  const ws=await startFixtureWorkspace(database,{modelEnv:{VIBE_ALERT_FEED_TOKEN:token}});
  t.after(async()=>{await ws.close();rmSync(dir,{recursive:true,force:true});});
  const received=[];
  const destination=await listen(t,async(req,res)=>{
    let data="";
    for await(const chunk of req) data+=chunk;
    received.push({headers:req.headers,data});
    res.writeHead(202).end();
  });
  const settings={VIBE_ALERT_LOCAL_TEST:"1",VIBE_ALERT_WORKSPACE:ws.url,VIBE_ALERT_WEBHOOK:destination+"/alerts",
    VIBE_ALERT_FEED_TOKEN:token,VIBE_ALERT_SIGNING_SECRET:signing,VIBE_ALERT_RELAY_STATE:join(dir,"relay.sqlite")};
  const feedUrl=ws.url+"/api/v1/alerts/delivery";
  const get=(url,bearer,extra={})=>fetch(url,{headers:{...extra,authorization:"Bearer "+bearer}});
  for(const unprivileged of ["",ws.read,ws.write]) assert.equal((await get(feedUrl,unprivileged)).status,401);
  assert.equal((await get(feedUrl,token,{origin:ws.url})).status,403);
  for(const endpoint of ["/api/v1/alerts","/api/v1/incidents"]) assert.equal((await get(ws.url+endpoint,token)).status,401);
  assert.deepEqual(await (await get(feedUrl,token)).json(),{version:1,environment:"workspace",alerts:[]});
  const old=Date.now()-30*ms;
  const store=new Store(database,{catalog,clock:()=>Date.now()});
  try {
    const archived=await recurrence(store,old,"order-sync",Date.now()-5_000);
    const first=await launch(settings);
    assert.equal(first.code,0,first.err);
    assert.equal(JSON.parse(first.out).attempted,0);
    const clock=Date.now;
    const enrollment=clock();
    // Distinct observation time after enrollment, following a real alert evaluation.
    await new Promise(r=>setTimeout(r,25));
    const incident=await recurrence(store,old,"checkout-api",clock());
    assert.notEqual(incident,archived);
    const next=await launch(settings);
    assert.equal(next.code,0,next.err);
    assert.deepEqual(JSON.parse(next.out),{attempted:1,sent:1,pending:0,failed:0});
    const [message]=received;
    const body=JSON.parse(message.data);
    assert.deepEqual(Object.keys(body).sort(),["detectedAt","environment","id","incident","kind","version"]);
    assert.equal(body.kind,"recurrence");
    assert.equal(body.incident,incident);
    assert.equal(body.environment,"workspace");
    assert.ok(body.detectedAt>enrollment);
    const time=message.headers["x-vibe-timestamp"];
    assert.equal(message.headers["x-vibe-signature"],"sha256="+createHmac("sha256",signing)
      .update(time+":"+message.data).digest("hex"));
    assert.equal(message.headers["idempotency-key"],body.id);
    assert.equal(message.headers.authorization,undefined);
    assert.equal(message.headers["cf-access-client-secret"],undefined);
    assert.equal(JSON.parse((await launch(settings)).out).attempted,0);
    assert.equal(received.length,1);
    assert.equal((await launch({...settings,VIBE_ALERT_WEBHOOK:destination+"/different"})).code,1);
    assert.equal((await launch({...settings,VIBE_ALERT_RELAY_STATE:database})).code,1);
  } finally {store.db.close();}
});

test("relay retries bounded failures, never follows redirects or forwards source credentials",async t=>{
  const dir=mkdtempSync(join(tmpdir(),"vibe-relay-failure-"));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  let now=Date.now();
  const rows=[];
  let code=429, calls=0, redirected=0, redirectFeed=false;
  const trap=await listen(t,(_req,res)=>{redirected++;res.end();});
  const source=await listen(t,(_req,res)=>{
    if(redirectFeed) return res.writeHead(307,{location:trap}).end();
    res.writeHead(200,{"content-type":"application/json"}).end(JSON.stringify({version:1,environment:"staging",alerts:rows}));
  });
  const hook=await listen(t,(_req,res)=>{
    calls++;
    res.writeHead(code,{location:trap,"retry-after":"120"}).end();
  });
  const settings={VIBE_ALERT_LOCAL_TEST:"1",VIBE_ALERT_WORKSPACE:source+"/env/staging/",VIBE_ALERT_WEBHOOK:hook,
    VIBE_ALERT_FEED_TOKEN:secret(),VIBE_ALERT_SIGNING_SECRET:secret(),VIBE_ALERT_RELAY_STATE:join(dir,"relay.sqlite")};
  const config=relayConfig(settings);
  const run=()=>runRelay(config,()=>now);
  await run();
  const add=id=>rows.push({id:id.repeat(64),incident:"1".repeat(24),kind:"rate_spike",detectedAt:now});
  now++;
  add("a");
  assert.equal((await run()).pending,1);
  now+=119_999;
  assert.equal((await run()).attempted,0);
  now++;
  code=503;
  for (const delay of [120_000,240_000,480_000]) {
    assert.equal((await run()).pending,1);
    now+=delay;
  }
  assert.equal((await run()).failed,1);
  assert.equal((await run()).attempted,0);
  assert.equal(calls,5);
  add("b");
  code=307;
  assert.equal((await run()).failed,1);
  assert.equal(calls,6);
  assert.equal((await run()).attempted,0);
  redirectFeed=true;
  await assert.rejects(run(),/feed returned HTTP 307/i);
  assert.equal(redirected,0);
  assert.throws(()=>relayConfig({...settings,VIBE_ALERT_WEBHOOK:"https://example.org/"}),/only supports 127.0.0.1/);
  assert.throws(()=>relayConfig({...settings,VIBE_ALERT_WEBHOOK:hook+"?token=secret"}),/no URL credentials/);
});

test("delivery feed is disabled by default",async t=>{
  const dir=mkdtempSync(join(tmpdir(),"vibe-relay-disabled-"));
  const ws=await startFixtureWorkspace(join(dir,"workspace.sqlite"));
  t.after(async()=>{await ws.close();rmSync(dir,{recursive:true,force:true});});
  assert.equal((await fetch(ws.url+"/api/v1/alerts/delivery",{headers:{authorization:"Bearer "+ws.read}})).status,404);
});

test("accepted relay deliveries retry across an empty feed and process restart with the same envelope",async t=>{
  const dir=mkdtempSync(join(tmpdir(),"vibe-relay-restart-"));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  let now=Date.now(), rows=[], revoked=false;
  const source=await listen(t,(_req,res)=>{
    if(revoked) return res.writeHead(401).end();
    res.writeHead(200,{"content-type":"application/json"}).end(JSON.stringify({version:1,environment:"workspace",alerts:rows}));
  });
  const signing=secret(), observed=[], effects=new Set();
  let responseMode="retry";
  const hook=await listen(t,async(req,res)=>{
    let body="";
    for await(const chunk of req) body+=chunk;
    const id=req.headers["idempotency-key"];
    const timestamp=req.headers["x-vibe-timestamp"];
    observed.push({id,body,timestamp,signature:req.headers["x-vibe-signature"]});
    if(responseMode==="retry") return res.writeHead(503).end();
    effects.add(id);
    if(responseMode==="lost") return req.socket.destroy();
    res.writeHead(202).end();
  });
  const args={VIBE_ALERT_LOCAL_TEST:"1",VIBE_ALERT_WORKSPACE:source,VIBE_ALERT_WEBHOOK:hook,
    VIBE_ALERT_FEED_TOKEN:secret(),VIBE_ALERT_SIGNING_SECRET:signing,VIBE_ALERT_RELAY_STATE:join(dir,"relay.sqlite")};
  const sweep=async()=>{
    const runner = 'import {relayConfig,runRelay} from "./scripts/alert-relay.js";' +
      'try {console.log(JSON.stringify(await runRelay(relayConfig(process.env),()=>Number(process.env.TEST_NOW))));}' +
      'catch(e){console.error(e.message);process.exitCode=1}';
    const child=spawn(process.execPath,["--input-type=module","-e",runner],{
      env:{...args,TEST_NOW:String(now)},stdio:["ignore","pipe","pipe"],
    });
    let out="",err="";
    child.stdout.on("data",b=>out+=b);
    child.stderr.on("data",b=>err+=b);
    const [code]=await once(child,"close");
    if(code) throw new Error(err.trim());
    return JSON.parse(out);
  };
  assert.equal((await sweep()).attempted,0);
  const alert={id:"c".repeat(64),incident:"a".repeat(24),kind:"recurrence",detectedAt:++now};
  rows=[alert];
  assert.deepEqual(await sweep(),{attempted:1,sent:0,pending:1,failed:0});
  rows=[];
  now+=ms-1;
  assert.deepEqual(await sweep(),{attempted:0,sent:0,pending:1,failed:0});
  now++;
  revoked=true;
  await assert.rejects(sweep(),/feed returned HTTP 401/i);
  assert.equal(observed.length,1);
  revoked=false;
  responseMode="lost";
  assert.deepEqual(await sweep(),{attempted:1,sent:0,pending:1,failed:0});
  assert.equal(effects.size,1);
  // A changed source row with the same ID must not rewrite the first envelope.
  rows=[{...alert,incident:"b".repeat(24)}];
  responseMode="ack";
  now+=2*ms;
  const racing=await Promise.all([sweep(),sweep()]);
  assert.equal(racing.reduce((n,s)=>n+s.sent,0),1);
  assert.equal(effects.size,1);
  assert.equal(observed.length,3);
  for(const message of observed){
    assert.equal(message.id,alert.id);
    assert.equal(message.body,observed[0].body);
    assert.equal(message.signature,"sha256="+createHmac("sha256",signing).update(message.timestamp+":"+message.body).digest("hex"));
  }
  assert.equal(JSON.parse(observed[0].body).incident,alert.incident);
  assert.equal((await sweep()).attempted,0);

  responseMode="retry";
  rows=[{...alert,id:"d".repeat(64),detectedAt:++now}];
  assert.equal((await sweep()).pending,1);
  rows=[];
  now+=24*60*ms;
  assert.deepEqual(await sweep(),{attempted:0,sent:0,pending:0,failed:1});
  assert.equal((await sweep()).failed,0);
});
