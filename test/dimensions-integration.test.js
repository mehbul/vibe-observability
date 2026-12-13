import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { example } from "../scripts/otel-sample.js";
import { otlpPlan } from "../src/otel.js";
import { Store } from "../src/store.js";
import { capture, captureSuccess } from "../src/sdk.js";
import { makeBundle } from "../src/model.js";
import { sampleBreakdowns } from "../src/dimensions.js";
const catalog = JSON.parse(readFileSync(new URL("../fixtures/catalog.json",import.meta.url)));

test("recognized breakdowns disclose unknowns and cap what each side can show", () => {
  const row = {region:"us-east-1"};
  const rows = Array.from({length:12},()=>row);
  assert.equal(sampleBreakdowns(rows,[],8,3)[0].state,"insufficient");
  assert.deepEqual(sampleBreakdowns(rows,[],8,3)[0].values,[]);
  const result = sampleBreakdowns([...rows], [row,row,row,{region:"private-office"}],8,3)[0];
  assert.equal(result.state,"partial");
  assert.deepEqual(result.coverage,{failed:{labeled:8,total:8,missing:0},healthy:{labeled:3,total:4,missing:1}});
  assert.equal(result.values[0].failed,8);
  assert.ok(!JSON.stringify(result).includes("private-office"));
});

test("measured sample differences exclude other releases, methods and routes; exports remain redacted", () => {
  const now=Date.now(),time=new Date(now-5_000).toISOString();
  const store=new Store(":memory:",{catalog,clock:()=>now});
  try {
    const same = {service:"checkout-api",route:"/checkout",method:"GET",release:"v2.9.0"};
    const healthy = changes => captureSuccess({...same,status:200,durationMs:8,occurredAt:time,
      dimensions:{region:"us-west-2",runtime:"node-24"},...changes});
    const failure = changes => ({...capture({...same,kind:"capacity",status:502,durationMs:20,
      dimensions:{region:"us-east-1",runtime:"node-24"},...changes}),occurredAt:time});
    for(let i=0;i<4;i++) {
      store.ingestSignal(healthy({release:"v2.8.1"}));
      store.ingestSignal(healthy({method:"POST"}));
      store.ingestSignal(healthy({route:"/search"}));
    }
    const {incident}=store.ingest(failure());
    store.ingest(failure());
    store.ingest(failure());
    assert.equal(store.detail(incident).comparison.breakdowns[0].state,"insufficient");
    for(let i=0;i<3;i++) store.ingestSignal(healthy());
    store.ingestSignal(healthy({dimensions:{unknown:"private"}}));
    const detail=store.detail(incident);
    const region=detail.comparison.breakdowns[0];
    assert.equal(region.state,"partial");
    assert.deepEqual(region.coverage,{failed:{labeled:3,total:3,missing:0},healthy:{labeled:3,total:4,missing:1}});
    assert.deepEqual(region.values.map(x=>[x.value,x.failed,x.healthy]),[["us-east-1",3,0],["us-west-2",0,3]]);
    assert.ok(!JSON.stringify(makeBundle(detail.events,detail.context)).match(/us-east-1|us-west-2|node-24|breakdowns|dimensions/));
    assert.throws(()=>store.ingest({...failure(),dimensions:{region:"private-workspace"}}),{status:400});
  } finally {store.db.close();}
});

test("OTLP keeps recognized coarse labels without retaining arbitrary values", () => {
  const now=Date.now(), store=new Store(":memory:",{catalog,clock:()=>now});
  const attr=(key,stringValue)=>({key,value:{stringValue}});
  try {
    for(let i=0;i<4;i++) {
      const {traces}=example(now);
      const data=traces.resourceSpans[0];
      const [success,failure]=data.scopeSpans[0].spans;
      const clone=(span,region)=>({
        resource:{attributes:[...data.resource.attributes, attr("cloud.region",region),
          attr("process.runtime.name","nodejs"),attr("process.runtime.version","24.2.1")]},
        scopeSpans:[{spans:[span]}],
      });
      const projected=store.execute(otlpPlan("/v1/traces",{resourceSpans:[
        clone(success,"eu-west-1"),clone(failure,i===3?"private-region":"us-east-1"),
      ]},store,now),true);
      assert.deepEqual(projected,{});
    }
    const [incident]=store.overview().incidents;
    const {breakdowns:[region,runtime]}=store.detail(incident.id).comparison;
    assert.equal(region.state,"partial");
    assert.equal(runtime.state,"compared");
    assert.deepEqual(runtime.values.map(x=>[x.value,x.failed,x.healthy]),[["node-24",4,4]]);
    assert.ok(!JSON.stringify(region).includes("private-region"));
  } finally {store.db.close();}
});
