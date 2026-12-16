import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { startFixtureWorkspace } from "../scripts/fixture-workspace.js";
import { Store } from "../src/store.js";
import { capture, captureDeployment } from "../src/sdk.js";
import { transitionPlan } from "../src/lifecycle.js";
import { alertFeedPlan, refreshRegressionAlerts, spikeQualified } from "../src/regression-alerts.js";
import { trafficPlan } from "../src/release-traffic.js";
import { day } from "../src/model.js";

const catalog = JSON.parse(readFileSync(new URL("../fixtures/catalog.json",import.meta.url)));
const minute = 60_000;
const iso = ms => new Date(ms).toISOString();
const scope = {service:"checkout-api",method:"POST",route:"/checkout"};
const failure = (at,release,extra={}) => ({...capture({...scope,kind:"timeout",status:504,durationMs:11,release,...extra}),occurredAt:iso(at)});
const deploy = (at,previousRelease,release) => captureDeployment({service:scope.service,release,previousRelease,occurredAt:iso(at)});
const feed = (store,now) => store.execute(alertFeedPlan(store,now));
const scan = (store,now) => refreshRegressionAlerts((p,w) => store.execute(p,w),store,now);
const transition = (store,id,status,now) => {
  const {revision,anchor} = store.detail(id).lifecycle;
  return store.execute(transitionPlan(id,{status,revision,anchor},store,now),true);
};
const before = "v2.8.0", after = "v2.8.1";
function totals(store,at,old=before,next=after) {
  for(let n=-5;n<5;n++) {
    const plan=trafficPlan({...scope, release:n<0?old:next, minuteStart:iso(at+n*minute),
      coverage:"complete", totalRequests:20, serverErrors:n<0?0:1},store,store.clock());
    store.execute(plan,true);
  }
}

test("spike eligibility requires two closed, equally sized, completely measured comparisons", () => {
  const T = 15*minute;
  const side = (from,to,requests,serverErrors) => ({from,to,requests,serverErrors,coverage:"complete"});
  const a={state:"compared",previousRelease:"one",release:"two",deployment:T,
    before:side(T-5*minute,T,100,5),after:side(T,T+5*minute,100,10)};
  assert.equal(spikeQualified(a,T+5*minute),true);
  for(const b of [{requests:99}, {serverErrors:9}, {coverage:"partial"}, {to:T+4*minute},
    {from:T-1},{serverErrors:101},{requests:NaN}])
    assert.equal(spikeQualified({...a,after:{...a.after,...b}},T+5*minute),false);
  assert.equal(spikeQualified({...a,before:{...a.before,serverErrors:6}},T+5*minute),false);
  assert.equal(spikeQualified(a,T+4*minute),false);
  assert.equal(spikeQualified({...a,state:"insufficient"},T+5*minute),false);
  // A zero baseline qualifies on the absolute, volume and error-count guards, not an infinite ratio.
  assert.equal(spikeQualified({...a,before:{...a.before,serverErrors:0},after:{...a.after,serverErrors:5}},T+5*minute),true);
});

test("release-backed recurrence and measured spike survive refresh/restart; similar nearby releases, retry and extra incident types do not duplicate", async t => {
  const dir = mkdtempSync(join(tmpdir(),"vibe-alerts-"));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const path = join(dir,"workspace.sqlite"), T = Math.floor(Date.now()/minute)*minute-60*minute;
  let now = T-10*minute;
  const store = new Store(path,{catalog,clock:()=>now});
  let closed=false;
  t.after(()=>{if(!closed)store.db.close();});
  const {incident}=store.ingest(failure(now,before));
  now+=minute;
  transition(store,incident,"resolved",now);
  now=T;
  store.ingestSignal(deploy(now,before,after));
  now+=minute;
  const failed=failure(now,after);
  store.ingest(failed);
  store.ingest(failed);
  now=T+6*minute;
  await scan(store,now);
  assert.deepEqual(feed(store,now).alerts.map(a=>a.kind),["recurrence"]);
  totals(store,T);
  store.ingest(failure(now-1,after,{kind:"http_error"})); // same route metrics
  await scan(store,now);
  let rows=feed(store,now).alerts;
  assert.deepEqual(rows.map(a=>a.kind).sort(),["rate_spike","recurrence"]);
  const spike=rows.find(a=>a.kind==="rate_spike");
  assert.deepEqual(spike.before,{from:T-5*minute,to:T,requests:100,serverErrors:0});
  assert.deepEqual(spike.after,{from:T,to:T+5*minute,requests:100,serverErrors:5});
  const ids=rows.map(a=>a.id);
  await scan(store,now);
  assert.deepEqual(feed(store,now).alerts.map(a=>a.id),ids);
  transition(store,incident,"open",now);
  now++;
  transition(store,incident,"resolved",now);
  now=T+15*minute;
  store.ingestSignal(deploy(now,after,"v2.9.0"));
  now+=6*minute;
  store.ingest(failure(now,"v2.9.0"));
  totals(store,T+15*minute,after,"v2.9.0");
  await scan(store,now);
  assert.deepEqual(feed(store,now).alerts.map(a=>a.id),ids); // same two groups, <30 minutes
  assert.equal(store.detail(incident).lifecycle.status,"resolved");
  assert.equal(feed(store,now+8*day).alerts.length,0); // expired data hidden before physical sweep
  store.db.close(); closed=true;
  const ws=await startFixtureWorkspace(path);
  try {
    const url=ws.url+"/api/v1/alerts";
    for(const credential of ["",ws.write])
      assert.equal((await fetch(url,{headers:{authorization:"Bearer "+credential}})).status,401);
    const result=await fetch(url,{headers:{authorization:"Bearer "+ws.read}});
    assert.equal(result.status,200);
    const response=await result.json();
    assert.deepEqual(response.alerts.map(a=>a.id),ids);
    assert.equal(response.coverage.nominalPassesPerDay,1440);
    assert.equal(response.coverage.assurance,"best_effort");
    assert.equal((await fetch(url,{method:"POST",headers:{authorization:"Bearer "+ws.read}})).status,405);
    const bundle=await fetch(ws.url+"/api/v1/incidents/"+incident+"/bundle",{headers:{authorization:"Bearer "+ws.read}});
    assert.ok(!(await bundle.text()).includes("rate_spike"));
  } finally {await ws.close();}
});

test("bounded scanner rotates across a small static catalog without claiming full coverage", async () => {
  const now=Date.now(),store=new Store(":memory:",{catalog,clock:()=>now});
  try {
    for(const svc of ["checkout-api","order-sync"]) for(const kind of ["timeout","capacity","http_error","invalid_response","missing_resource"])
      store.ingest(failure(now,before,{kind,service:svc}));
    assert.equal(feed(store,now).coverage.state,"multiple_scans_needed");
    assert.deepEqual(await scan(store,now),{examined:6,more:true});
    assert.equal(feed(store,now).coverage.state,"continuation_saved");
    assert.deepEqual(await scan(store,now),{examined:4,more:false});
    assert.deepEqual(await scan(store,now),{examined:6,more:true});
    assert.equal(feed(store,now).alerts.length,0);
  } finally { store.db.close(); }
});

// Reproduce the old hourly Worker schedule with a frozen clock. This
// exercises the shared query plan, not a live Cloudflare scheduled trigger.
test("quarter-hour continuation reaches 145 groups, but 577 still overloads nominal capacity", async () => {
  const T = Date.parse("2026-12-14T10:17:00Z");
  const labels = Array.from({length: 24}, (_, i) => i);
  const expanded = {
    ...catalog, services: [...catalog.services, ...labels.map(i => "service-" + i)],
    routes: [...catalog.routes, ...labels.map(i => "/route-" + i)],
  };
  for (const [groups, period] of [[144, 60], [145, 60], [145, 15], [577, 15]]) {
    let now = T - 6 * minute;
    const store = new Store(":memory:", {catalog: expanded, clock: () => now,
      days: 7, daily: 1000, capacity: 5000});
    const pressureFeed = () => store.execute(alertFeedPlan(store, now, period === 60 ? "hourly" : "quarter_hour"));
    try {
      const {incident} = store.ingest(failure(now, before));
      now = T - 3 * minute;
      transition(store, incident, "resolved", now);
      now = T - 2 * minute;
      store.ingestSignal(deploy(now, before, after));
      now = T - minute;
      store.ingest(failure(now, after));
      now = T;
      assert.ok(store.detail(incident).lifecycle.recurrence);
      for (let i = 0; i < groups - 1; i++) {
        store.ingest(failure(now, before, {service: "service-" + Math.floor(i/24), route: "/route-" + i%24}));
      }
      const changes = () => store.db.prepare("SELECT total_changes() AS n").get().n;
      const prior = changes();
      const pressure = pressureFeed().coverage;
      const cap = (1440 / period) * 6;
      assert.deepEqual(pressure, {
        state: groups > cap ? "over_nominal_capacity" : "multiple_scans_needed",
        assurance: "best_effort", windowMs: day, nominalPassesPerDay: 1440 / period,
        activeGroupLowerBound: groups, countCapped: groups > cap,
        minimumPasses: Math.ceil(groups / 6),
        continuationSaved: false, hasOlderRetainedGroups: false,
      });
      assert.equal(feed(store,now).coverage.state, "multiple_scans_needed"); // Node is not hourly.
      assert.equal(changes(), prior);
      let first = null;
      for (let tick = 0; tick <= 1440 / period; tick++) {
        now = T + tick * period * minute;
        await scan(store, now);
        const {alerts, coverage} = pressureFeed();
        if (tick === 0) assert.equal(coverage.continuationSaved, true);
        assert.ok(alerts.length <= 1);
        if (alerts.some(a => a.incident === incident) && first === null) first = tick;
      }
      assert.equal(first, groups > cap ? null : Math.ceil(groups / 6) - 1);
      assert.ok(store.detail(incident).lifecycle.recurrence);
      assert.equal(pressureFeed().coverage.state, "outside_window");
      assert.equal(pressureFeed().coverage.hasOlderRetainedGroups, true);
      now += 7 * day;
      assert.equal(pressureFeed().coverage.state, "unverified");
      assert.equal(pressureFeed().coverage.hasOlderRetainedGroups, false);
      assert.equal(pressureFeed().coverage.activeGroupLowerBound, 0);
    } finally { store.db.close(); }
  }
});
