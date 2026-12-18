import test from "node:test";
import assert from "node:assert/strict";
import {createServer} from "node:http";
import {spawn} from "node:child_process";
import {once} from "node:events";
import {mkdtemp,rm} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {createHmac} from "node:crypto";
import {monitorConfig,runLocalMonitor} from "../scripts/local-availability-monitor.js";
import {startFixtureWorkspace} from "../scripts/fixture-workspace.js";
import {sendReleaseTraffic} from "../src/sdk.js";

const min=60_000, width=5*min, iso=n=>new Date(n).toISOString();
const scope={service:"checkout-api",route:"/checkout",method:"POST",release:"v2.9.0"};
async function setup(t){
  const dir=await mkdtemp(join(tmpdir(),"vibe-monitor-"));
  const ws=await startFixtureWorkspace(join(dir,"vibe.sqlite"));
  const log=[], applied=new Set();
  const secret="s".repeat(32);
  let mode="hold";
  const receiver=createServer(async(req,res)=>{
    let body="";
    for await (const b of req) body+=b;
    const event=JSON.parse(body), stamp=req.headers["x-vibe-timestamp"];
    log.push({...event,body});
    assert.equal(req.headers.authorization,undefined);
    assert.equal(req.headers["idempotency-key"],event.id);
    assert.equal(req.headers["x-vibe-signature"],"sha256="+createHmac("sha256",secret).update(stamp+":"+body).digest("hex"));
    if(mode==="hold") return res.writeHead(503,{"retry-after":"900"}).end();
    if(mode==="retry") return res.writeHead(503).end();
    if(mode==="terminal") return res.writeHead(422).end();
    applied.add(event.id);
    if(mode==="lost") return req.socket.destroy();
    res.writeHead(202).end();
  }).listen(0,"127.0.0.1");
  await once(receiver,"listening");
  t.after(async()=>{await ws.close();await new Promise(r=>receiver.close(r));await rm(dir,{recursive:true,force:true});});
  const env={VIBE_MONITOR_WORKSPACE:ws.url,VIBE_MONITOR_WEBHOOK:"http://127.0.0.1:"+receiver.address().port,
    VIBE_MONITOR_SERVICE:scope.service,VIBE_MONITOR_ROUTE:scope.route,VIBE_MONITOR_METHOD:scope.method,VIBE_MONITOR_RELEASE:scope.release,
    VIBE_MONITOR_TARGET_BPS:"9990",VIBE_READ_TOKEN:ws.read,VIBE_MONITOR_SIGNING_SECRET:secret,VIBE_MONITOR_STATE:join(dir,"monitor.sqlite")};
  const config=monitorConfig(env);
  let end=Math.floor(Date.now()/width)*width-20*width, now=end+3*min;
  const run=()=>runLocalMonitor(config,()=>now);
  async function next(state,release=scope.release){
    end+=width; now=end+3*min;
    if(state!=="missing") for(let i=1;i<=(state==="partial"?1:5);i++)
      await sendReleaseTraffic(ws.url,ws.write,{...scope,release,minuteStart:iso(end-i*min),
        coverage:state==="partial"?"partial":"complete",totalRequests:state==="idle"?0:100,
        serverErrors:state==="bad"?4:0});
    return run();
  }
  return {run,next,log,applied,env,config,offset:n=>{now+=n;},set:m=>{mode=m;}};
}

test("sustained breach and measured recovery are independent of acknowledged delivery, kept in cycle order",async t=>{
  const f=await setup(t);
  assert.equal((await f.run()).health,"unknown");
  assert.equal((await f.next("bad")).monitor,"not_firing");
  assert.equal((await f.run()).monitor,"not_firing"); // repeated anchor
  assert.equal((await f.next("bad")).monitor,"firing");
  assert.deepEqual(f.log.map(x=>x.kind),["firing"]);
  const firstGood=await f.next("good");
  assert.equal(firstGood.monitor,"firing");
  const recovered=await f.next("good");
  assert.equal(recovered.monitor,"not_firing");
  assert.equal(f.log.length,1); // recovery waits behind firing in backoff
  assert.ok(recovered.delivery.some(x=>x.kind==="recovery"&&x.state==="pending"));
  f.set("lost");
  await f.next("missing"); // retry firing and lose acknowledgement
  assert.equal(f.applied.size,1);
  assert.deepEqual(f.log.map(x=>x.kind),["firing","firing"]);
  f.set("ok");
  f.offset(2*min);
  await Promise.all([f.run(),f.run()]);
  assert.deepEqual(f.log.map(x=>x.kind),["firing","firing","firing","recovery"]);
  assert.equal(f.applied.size,2);
  assert.ok(f.log.slice(0,3).every(x=>x.body===f.log[0].body));
  assert.equal(f.log[3].cycle,f.log[0].cycle);
  assert.notEqual(f.log[3].id,f.log[0].id);
  assert.equal((await f.run()).delivery.filter(x=>x.state==="sent").length,2);
});

test("unknown windows never recover a firing cycle; exhausted firing blocks standalone recovery",async t=>{
  const f=await setup(t);
  f.set("retry");
  await f.next("bad");
  await f.next("bad");
  assert.equal((await f.next("good")).monitor,"firing");
  for(const [state,release] of [["idle"],["partial"],["missing"],["good","v2.8.1"]]){
    const r=await f.next(state,release);
    assert.equal(r.health,"unknown");
    assert.equal(r.monitor,"firing");
  }
  assert.equal((await f.next("good")).monitor,"firing");
  assert.equal((await f.run()).monitor,"firing");
  assert.equal((await f.next("good")).monitor,"not_firing");
  const r=await f.next("missing");
  assert.deepEqual(f.log.map(x=>x.kind),Array(5).fill("firing"));
  assert.deepEqual(r.delivery.map(x=>[x.kind,x.state]),[["firing","failed"],["recovery","blocked"]]);
});


test("CLI enrolls safely without traffic and refuses a non-loopback receiver",async t=>{
  const f=await setup(t);
  const run=async env=>{
    const child=spawn(process.execPath,["scripts/local-availability-monitor.js"],{env,stdio:["ignore","pipe","pipe"]});
    let stdout="",stderr="";
    child.stdout.on("data",d=>stdout+=d);
    child.stderr.on("data",d=>stderr+=d);
    const [code]=await once(child,"close");
    return {code,stdout,stderr};
  };
  const invalid=await run({...f.env,VIBE_MONITOR_WEBHOOK:"https://example.invalid/alerts"});
  assert.equal(invalid.code,1);
  assert.doesNotMatch(invalid.stderr,/example\.invalid/);
  const valid=await run(f.env);
  assert.equal(valid.code,0,valid.stderr);
  assert.equal(JSON.parse(valid.stdout).monitor,"not_firing");
  assert.equal(JSON.parse(valid.stdout).health,"unknown");
  assert.equal(f.log.length,0);
});
