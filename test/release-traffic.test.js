import assert from "node:assert/strict";
import { once } from "node:events";
import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { sendReleaseTraffic } from "../src/sdk.js";
import { Store } from "../src/store.js";
import { pinEvidence } from "../src/evidence-pin.js";
import { makeServer, config } from "../src/server.js";
import { trafficPlan } from "../src/release-traffic.js";
import catalog from "../fixtures/catalog.json" with { type:"json" };

const minute = 60000, old = "v2.8.1", curr = "v2.9.0";
const anchor = Math.floor(Date.now()/minute)*minute-12*minute;
const scope = { service:"checkout-api", route:"/checkout", method:"POST" };
const iso = (t) => new Date(t).toISOString();
const count = (time, release=curr, extra={}) => ({
  ...scope, release, minuteStart:iso(time), totalRequests:100, serverErrors:3, coverage:"complete", ...extra,
});
const failure = (at, release=curr) => ({...scope, release, occurredAt:iso(at), eventId:randomUUID(), traceId:"a".repeat(32), kind:"timeout",status:504,durationMs:5,spans:[]});
const deploy = (at, release=curr, previousRelease=old) => ({ type:"deployment",service:scope.service,release,previousRelease, occurredAt:iso(at),eventId:randomUUID() });
function workspace(t, overrides={}) {
  const store = new Store(":memory:",{catalog,clock:()=>anchor+10*minute,...overrides});
  t.after(()=>store.db.close()); return store;
}
const put = (s, row) => s.execute(trafficPlan(row,s,s.clock()),true);

test("release counts only compare fully instrumented matched minutes; rates are weighted and pinned",t=>{
  const s=workspace(t);
  s.ingestSignal(deploy(anchor+1));
  const {incident}=s.ingest(failure(anchor+minute*7));
  const get=()=>s.detail(incident);
  const first=get(), initial=first.releaseTraffic;
  assert.equal(initial.before.coverage,"missing"); assert.equal(initial.before.requests,null);
  s.ingestSignal({...scope,release:curr,eventId:randomUUID(),occurredAt:iso(anchor+minute*6), type:"success",status:200,durationMs:10});
  assert.deepEqual(get().releaseTraffic,initial, "sampled traces are not a denominator");
  const key=pinEvidence(get(),"test");
  for(let n=1;n<=5;n++){
    put(s,count(anchor-minute*n,old,{totalRequests:n===5?0:10,serverErrors:n===5?0:1}));
    put(s,count(anchor+minute*n,curr,{totalRequests:n===5?1000:100,serverErrors:n===5?100:0}));
  }
  put(s,count(anchor,curr,{totalRequests:1000,serverErrors:1000})); // deploy's straddling minute excluded
  put(s,count(anchor+minute,old,{totalRequests:5,serverErrors:5}));
  for (const different of [{service:"search-api"},{method:"GET"},{route:"/search"}])
    put(s,count(anchor+minute,curr,{...different,totalRequests:5,serverErrors:5}));
  const d=get(); assert.notEqual(pinEvidence(d,"test"),key);
  assert.equal(d.releaseTraffic.ref,"D1"); assert.equal(d.releaseTraffic.state,"compared");
  assert.deepEqual([d.releaseTraffic.before.requests,d.releaseTraffic.before.serverErrors,d.releaseTraffic.before.errorRate],[40,4,0.1]);
  assert.deepEqual([d.releaseTraffic.after.requests,d.releaseTraffic.after.serverErrors,d.releaseTraffic.after.errorRate],[1400,100,100/1400]);
  assert.equal(d.releaseTraffic.before.from,anchor-5*minute);
  assert.equal(d.releaseTraffic.after.to,anchor+6*minute);
  // Another service does not invalidate; a second activation in this service does.
  s.ingestSignal({...deploy(anchor+2*minute),service:"search-api"});
  assert.equal(get().releaseTraffic.state,"compared");
  s.ingestSignal(deploy(anchor-2*minute,old,"v2.8.0"));
  assert.equal(get().releaseTraffic.reason,"overlap");
});

test("partial, silent, zero and open windows are distinct; ties and retention suppress the comparison",t=>{
  let now=anchor+3*minute;
  const s=workspace(t,{clock:()=>now,days:1});
  s.ingestSignal(deploy(anchor));
  const {incident}=s.ingest(failure(anchor+minute));
  const get=()=>s.detail(incident).releaseTraffic;
  for(let n=1;n<=5;n++) put(s,count(anchor-minute*n,old,{totalRequests:0,serverErrors:0}));
  put(s,count(anchor,curr,{coverage:"partial"}));
  let t0=get(); assert.equal(t0.before.requests,0); assert.equal(t0.before.errorRate,null);
  assert.equal(t0.after.pending,true);assert.equal(t0.after.coverage,"partial"); assert.equal(t0.after.missingMinutes,4);
  now=anchor+6*minute;
  for(let n=1;n<5;n++) put(s,count(anchor+minute*n));
  t0=get();assert.equal(t0.after.pending,false);assert.equal(t0.after.requests,null);
  assert.equal(t0.after.partialMinutes,1);assert.equal(t0.after.completeMinutes,4);assert.equal(t0.after.missingMinutes,0);
  s.ingestSignal(deploy(anchor));
  assert.equal(get().reason,"overlap");
  now=anchor+86400000-2*minute;
  assert.equal(get().reason,"retention");
});

test("final minute identity, bounds, retention and shared quotas",t=>{
  let now=anchor+2*minute;
  const s=workspace(t,{capacity:1,daily:1,days:1,clock:()=>now});
  const first=count(anchor);
  assert.equal(put(s,first).duplicate,false); assert.equal(put(s,first).duplicate,true);
  assert.throws(()=>put(s,{...first,coverage:"partial"}),{status:409});
  assert.throws(()=>put(s,count(anchor-minute)),{status:429});
  assert.throws(()=>s.ingest(failure(anchor)),{status:429});
  for(const extra of [{minuteStart:iso(anchor+1)},{minuteStart:iso(now)},{minuteStart:iso(anchor-86400000)},
    {minuteStart:"2026-02-30T00:00:00.000Z"},{coverage:"sampled"},{route:"/unregistered"},
    {totalRequests:-1},{serverErrors:101},{serverErrors:0.5},{totalRequests:1_000_000_001},{secret:"bad"}])
    assert.throws(()=>put(s,{...first,...extra}),{status:400});
  now+=86400000;
  s.prune();
  assert.equal(s.db.prepare("SELECT used FROM storage_meter").get().used,0);
  assert.equal(put(s,count(now-minute)).duplicate,false);
});

test("loopback API enforces roles and exposes only measured totals outside the redacted export",async t=>{
  const tmp=mkdtempSync(join(tmpdir(),"vibe-release-traffic-")); t.after(()=>rmSync(tmp,{recursive:true,force:true}));
  const privateOptions=config({VIBE_DB:join(tmp,"db"),VIBE_INGEST_TOKEN:"W".repeat(40),VIBE_READ_TOKEN:"R".repeat(40)},false);
  const server=makeServer(privateOptions); server.listen(0,"127.0.0.1"); await once(server,"listening"); t.after(()=>new Promise(r=>server.close(r)));
  const base="http://127.0.0.1:"+server.address().port+"/api/v1/";
  const call=(path,data,token=privateOptions.write,extra={})=>fetch(base+path,{method:data?"POST":"GET",headers:{"content-type":"application/json",authorization:"Bearer "+token,...extra},...(data?{body:JSON.stringify(data)}:{})});
  const first=count(anchor-minute,old);
  assert.equal((await call("release-traffic",first,privateOptions.read)).status,401);
  assert.equal((await call("release-traffic",first,privateOptions.write,{origin:"http://localhost"})).status,403);
  assert.equal((await call("release-traffic",first)).status,201);
  assert.deepEqual(await sendReleaseTraffic(new URL(base).origin,privateOptions.write,first),{type:"release-traffic",duplicate:true});
  assert.equal((await call("release-traffic",{...first,serverErrors:0})).status,409);
  assert.equal((await call("signals",deploy(anchor))).status,201);
  const {incident}=await (await call("events",failure(anchor+5*minute))).json();
  for(let n=1;n<=5;n++) {
    if(n!==1) assert.equal((await call("release-traffic",count(anchor-n*minute,old))).status,201);
    assert.equal((await call("release-traffic",count(anchor+(n-1)*minute,curr,{serverErrors:20}))).status,201);
  }
  const detail=await(await call("incidents/"+incident,null,privateOptions.read)).json();
  assert.equal(detail.releaseTraffic.after.errorRate,0.2);
  assert.equal(detail.releaseTraffic.before.errorRate,0.03);
  assert.ok(!JSON.stringify(detail.bundle).includes("serverErrors"));
});
