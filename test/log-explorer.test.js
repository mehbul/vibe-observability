import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { once } from "node:events";
import { browseLogs, logReadBudget } from "../src/log-explorer.js";
import { Store } from "../src/store.js";
import { config, makeServer } from "../src/server.js";
import catalog from "../fixtures/catalog.json" with {type:"json"};

const time = Date.now();
const id = n => "90000000-0000-4000-8000-" + n.toString().padStart(12,"0");
const traceId = "9a".repeat(16);
const log = (n, overrides = {}) => ({
  type:"log", eventId:id(n), traceId, service:"checkout-api",
  release:"v2.9.0", occurredAt:new Date(time-1000).toISOString(), stage:"upstream",
  severity:"warn", code:"retry_scheduled", ...overrides,
});
test("bounded indexed pages with ties, sparse matches and scoped opaque cursors", async t => {
  let now = time;
  const store = new Store(":memory:", {catalog, clock:() => now});
  t.after(() => store.db.close());
  for(let i=1;i<=140;i++) store.ingestSignal(log(i, i <= 3 ? {severity:"error", code:"deadline_exceeded"} : {}));
  const options = {catalog, days:7};
  function run(plan) {
    const [[sql,args]] = plan.statements;
    const rows = store.db.prepare("EXPLAIN QUERY PLAN " + sql).all(...args);
    assert(rows.some(row => row.detail.includes("log_recency")));
    assert(!rows.some(row => row.detail.includes("TEMP")));
    const result = store.execute(plan);
    assert(result.length <= logReadBudget);
    return result;
  }
  const explore = (value="", scope="staging") => browseLogs(new URLSearchParams(value), {
    options, now, scope, secret:"cursor-test", run,
  });
  const first = await explore("severity=error&q=DEADLINE");
  assert.equal(first.logs.length,0);
  assert(first.nextCursor && !first.nextCursor.includes(id(40)));
  await assert.rejects(explore("severity=warn&cursor="+first.nextCursor),{status:400});
  await assert.rejects(explore("severity=error&q=DEADLINE&cursor="+first.nextCursor,"production"),{status:400});
  const second = await explore("severity=error&q=DEADLINE&cursor="+first.nextCursor);
  assert.equal(second.logs.length,3);
  assert.equal(second.nextCursor,null);
  assert.deepEqual(Object.keys(second.logs[0]).sort(),["code","occurred","release","service","severity","stage"]);
  assert(!JSON.stringify(second).includes(traceId));
  let page = await explore(), total=page.logs.length;
  while(page.nextCursor){ page=await explore("cursor="+page.nextCursor); total+=page.logs.length; }
  assert.equal(total,140);
  await assert.rejects(explore("q=x&q=y"),{status:400});
  await assert.rejects(explore("service=made-up"),{status:400});
  now+=600001;
  await assert.rejects(explore("severity=error&q=DEADLINE&cursor="+first.nextCursor),{status:400});
  now=time+2*3600000;
  assert.equal((await explore()).logs.length,0);
});
test("localhost logs route requires reader and does not return private identifiers", async t => {
  const read=randomUUID().replaceAll("-",""),write=randomUUID().replaceAll("-","");
  const dir = mkdtempSync(join(tmpdir(), "vibe-log-http-"));
  const server=makeServer(config({VIBE_READ_TOKEN:read,VIBE_INGEST_TOKEN:write,VIBE_DB:join(dir,"test.sqlite")},false));
  server.listen(0,"127.0.0.1"); await once(server,"listening");
  t.after(async ()=>{ await new Promise(r=>server.close(r)); rmSync(dir,{recursive:true,force:true}); });
  const url="http://127.0.0.1:"+server.address().port;
  const bearer = token => ({authorization:"Bearer "+token});
  assert.equal((await fetch(url+"/api/v1/logs")).status,401);
  assert.equal((await fetch(url+"/api/v1/logs",{headers:bearer(write)})).status,401);
  const sent=await fetch(url+"/api/v1/signals",{method:"POST",headers:{...bearer(write),"content-type":"application/json"},body:JSON.stringify(log(1))});
  assert.equal(sent.status,201);
  const res=await fetch(url+"/api/v1/logs?service=checkout-api&severity=warn&q=retry",{headers:bearer(read)});
  assert.equal(res.status,200);
  const body=await res.text();
  assert.equal(JSON.parse(body).logs.length,1);
  assert(!body.includes(traceId) && !body.includes(id(1)));
});
