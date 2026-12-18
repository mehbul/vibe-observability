import { createHash, createHmac, randomUUID } from "node:crypto";
import { closeSync, lstatSync, openSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { DatabaseSync } from "node:sqlite";

const width = 300_000, grace = 180_000, lifetime = 86_400_000, attempts = 5;
const iso = n => new Date(n).toISOString();
const digest = value => createHash("sha256").update(value).digest("hex");
const endpoint = value => {
  const url = new URL(value);
  if (url.protocol !== "http:" || url.hostname !== "127.0.0.1" || !url.port ||
      url.username || url.password || url.search || url.hash) throw new Error("Use an explicit loopback HTTP endpoint.");
  return url;
};

export function monitorConfig(env) {
  const source = endpoint(env.VIBE_MONITOR_WORKSPACE), to = endpoint(env.VIBE_MONITOR_WEBHOOK);
  if (!["/", "/env/staging/"].includes(source.pathname)) throw new Error("Use a workspace root.");
  const stage = source.pathname !== "/";
  source.pathname += "api/v1/request-window";
  if (source.href === to.href) throw new Error("Use a separate webhook endpoint.");
  const scope = {service:env.VIBE_MONITOR_SERVICE,route:env.VIBE_MONITOR_ROUTE,
    method:env.VIBE_MONITOR_METHOD,release:env.VIBE_MONITOR_RELEASE};
  const label = /^[A-Za-z0-9][A-Za-z0-9._-]{0,62}$/;
  if (![scope.service,scope.release].every(x=>typeof x==="string"&&label.test(x)) ||
      !/^\/[A-Za-z0-9_/:.\-]{0,159}$/.test(scope.route??"") ||
      !/^(GET|HEAD|POST|PUT|PATCH|DELETE|OPTIONS)$/.test(scope.method??""))
    throw new Error("Set one registered service, route, method and release.");
  const target = env.VIBE_MONITOR_TARGET_BPS;
  if (typeof target!=="string" || !/^(?:9\d{3}|10000)$/.test(target)) throw new Error("Set the availability target in basis points.");
  const read = env.VIBE_READ_TOKEN, secret = env.VIBE_MONITOR_SIGNING_SECRET, file = env.VIBE_MONITOR_STATE;
  if (![read,secret].every(v=>typeof v==="string"&&/^[!-~]{32,256}$/.test(v)) || read===secret ||
      typeof file!=="string" || !file.endsWith(".sqlite")) throw new Error("Set distinct private credentials and a dedicated SQLite path.");
  const key = digest(JSON.stringify([source.href,to.href,scope,target]));
  return {source,to,stage,scope,target,read,secret,file,key};
}

function transaction(db, fn) {
  db.exec("BEGIN IMMEDIATE");
  try { const result=fn(); db.exec("COMMIT"); return result; }
  catch (e) { db.exec("ROLLBACK"); throw e; }
}
function open(c) {
  try { closeSync(openSync(c.file,"ax",0o600)); }
  catch (e) { if (e.code!=="EEXIST") throw e; }
  const file=lstatSync(c.file);
  if (!file.isFile()||file.nlink!==1||(file.mode&0o077)) throw new Error("Use a private, regular monitor database.");
  const db=new DatabaseSync(c.file);
  try {
    db.exec("PRAGMA busy_timeout=5000; PRAGMA secure_delete=ON;");
    transaction(db,()=>{
      const id=db.prepare("PRAGMA application_id").get().application_id;
      if (id===0&&!db.prepare("SELECT 1 FROM sqlite_schema LIMIT 1").get()) db.exec(`
        PRAGMA application_id=1447641666;
        CREATE TABLE monitor (only INTEGER PRIMARY KEY CHECK(only=1), key TEXT NOT NULL,
          end INTEGER NOT NULL, health TEXT NOT NULL, streak INTEGER NOT NULL, cycle TEXT);
        CREATE TABLE notice (id TEXT PRIMARY KEY, cycle TEXT NOT NULL, kind TEXT NOT NULL,
          end INTEGER NOT NULL, due INTEGER NOT NULL, attempts INTEGER NOT NULL,
          state TEXT NOT NULL, UNIQUE(cycle,kind));
      `);
      else if (id!==1447641666) throw new Error("Use a dedicated monitor database.");
    });
    return db;
  } catch(e) { db.close(); throw e; }
}

async function readWindow(c,end) {
  const url=new URL(c.source.href);
  url.search=new URLSearchParams({...c.scope,minutes:"5",end:iso(end),targetBps:c.target});
  const res=await fetch(url,{headers:{authorization:"Bearer "+c.read},redirect:"error",signal:AbortSignal.timeout(4000)});
  if (!res.ok) { void res.body?.cancel().catch(()=>{}); throw new Error("Request window unavailable."); }
  if (!res.body || !/^application\/json\b/i.test(res.headers.get("content-type")??"")) throw new Error("Invalid request window.");
  const chunks=[]; let bytes=0;
  for await(const chunk of res.body) {
    bytes+=chunk.length;
    if(bytes>8192) throw new Error("Request window too large.");
    chunks.push(chunk);
  }
  const row=JSON.parse(Buffer.concat(chunks,bytes));
  if (!Object.keys(c.scope).every(k=>row?.scope?.[k]===c.scope[k]) || row?.window?.to!==iso(end) ||
      row.window.from!==iso(end-width) || row.window.expectedMinutes!==5 ||
      row.objective?.targetBps!==Number(c.target)) throw new Error("Wrong request-window scope.");
  if (row.state!=="measured") {
    if (!["missing","incomplete","measured_zero","unavailable"].includes(row.state) ||
        row.objective.status!=="unknown") throw new Error("Invalid request window.");
    return "unknown";
  }
  const {requests,serverErrors}=row.totals??{};
  if (row.coverage?.complete!==5 || row.coverage.partial!==0 || row.coverage.missing!==0 ||
      !Number.isSafeInteger(requests) || requests<1 || requests>5e9 ||
      !Number.isSafeInteger(serverErrors) || serverErrors<0 || serverErrors>requests) throw new Error("Invalid measured counts.");
  const reading=serverErrors<=Math.floor(requests*(10_000-Number(c.target))/10_000)?"met":"missed";
  if (row.objective.status!==reading) throw new Error("Invalid objective status.");
  return reading;
}

function advance(db,key,end,reading,now) {
  transaction(db,()=>{
    const previous=db.prepare("SELECT * FROM monitor").get();
    if (previous.key!==key) throw new Error("Use separate state for a different monitor.");
    if (previous.end>=end) return;
    let {streak,cycle}=previous;
    if (previous.end!==end-width) streak=0;
    streak=reading===(cycle?"met":"missed")?streak+1:0;
    if (streak===2) {
      const firing=!cycle;
      const id=firing?randomUUID():cycle;
      const kind=firing?"firing":"recovery";
      // Cap histories, including blocked/terminal, rather than discard pending work.
      if (db.prepare("SELECT count(*) AS n FROM notice").get().n>=640) throw new Error("Monitor outbox capacity reached.");
      db.prepare("INSERT INTO notice VALUES(?,?,?,?,?,0,'pending')")
        .run(digest(id+":"+kind),id,kind,end,now);
      cycle=firing?id:null;
      streak=0;
    }
    db.prepare("UPDATE monitor SET end=?,health=?,streak=?,cycle=?").run(end,reading,streak,cycle);
  });
}

async function deliver(db,c,clock) {
  for(let i=0;i<8;i++) {
    const now=clock(), floor=now-lifetime;
    const job=transaction(db,()=>{
      db.prepare("UPDATE notice SET state='failed' WHERE state='pending' AND (end<=? OR (attempts>=? AND due<=?))")
        .run(floor,attempts,now);
      db.prepare(`UPDATE notice AS r SET state='blocked' WHERE r.kind='recovery' AND r.state='pending'
        AND NOT EXISTS(SELECT 1 FROM notice f WHERE f.cycle=r.cycle AND f.kind='firing' AND f.state IN ('pending','sent'))`).run();
      // Keep a firing acknowledgement while its cycle is active, or while its
      // recovery is still pending. This is the durable ordering witness.
      db.prepare(`DELETE FROM notice AS r WHERE end<=?
        AND NOT EXISTS(SELECT 1 FROM monitor m WHERE m.cycle=r.cycle)
        AND NOT EXISTS(SELECT 1 FROM notice n WHERE n.cycle=r.cycle AND n.state='pending')`).run(floor);
      return db.prepare(`UPDATE notice SET attempts=attempts+1,due=? WHERE id=(
        SELECT r.id FROM notice r WHERE r.state='pending' AND r.due<=? AND r.end>? AND r.end<=? AND r.attempts<?
        AND (r.kind='firing' OR EXISTS(SELECT 1 FROM notice f WHERE f.cycle=r.cycle AND f.kind='firing' AND f.state='sent'))
        ORDER BY r.due,r.end,r.kind LIMIT 1) RETURNING *`).get(now+30_000,now,floor,now,attempts);
    });
    if (!job) break;
    const timestamp=String(Math.floor(now/1000));
    const body=JSON.stringify({version:2,id:job.id,cycle:job.cycle,kind:job.kind,
      windowEnd:iso(job.end),environment:c.stage?"staging":"workspace"});
    const signature=createHmac("sha256",c.secret).update(timestamp+":"+body).digest("hex");
    let result="pending", retry=0;
    try {
      const res=await fetch(c.to,{method:"POST",body,redirect:"manual",signal:AbortSignal.timeout(4000),
        headers:{"content-type":"application/json","idempotency-key":job.id,
          "x-vibe-timestamp":timestamp,"x-vibe-signature":"sha256="+signature}});
      void res.body?.cancel().catch(()=>{});
      const after=res.headers.get("retry-after")??"";
      if (/^\d{1,8}$/.test(after)) retry=Math.min(900_000,Number(after)*1000);
      result=res.ok?"sent":[408,425,429].includes(res.status)||res.status>=500?"pending":"failed";
    } catch {}
    if (result==="pending"&&job.attempts>=attempts) result="failed";
    db.prepare("UPDATE notice SET state=?,due=? WHERE id=? AND attempts=? AND state='pending'")
      .run(result,result==="pending"?clock()+Math.max(retry,60_000*2**(job.attempts-1)):0,job.id,job.attempts);
  }
}

export async function runLocalMonitor(config,clock=Date.now) {
  const db=open(config);
  try {
    const now=clock(),end=Math.floor((now-grace)/width)*width;
    const previous=transaction(db,()=>{
      db.prepare("INSERT OR IGNORE INTO monitor VALUES(1,?,?,'unknown',0,NULL)").run(config.key,end-width);
      return db.prepare("SELECT * FROM monitor").get();
    });
    if (previous.key!==config.key || previous.end>end) throw new Error("Monitor config or clock changed.");
    // Recheck scoped authorization each sweep, including retries.
    const reading=await readWindow(config,end);
    advance(db,config.key,end,reading,now);
    await deliver(db,config,clock);
    const row=db.prepare("SELECT health,end,cycle FROM monitor").get();
    return {health:row.health,windowEnd:iso(row.end),monitor:row.cycle?"firing":"not_firing",
      delivery:db.prepare("SELECT kind,state,count(*) AS count FROM notice GROUP BY kind,state ORDER BY kind,state").all()};
  } finally { db.close(); }
}

if (process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href) {
  try {
    if(process.argv.length!==2) throw new Error("Unexpected arguments.");
    const status=await runLocalMonitor(monitorConfig(process.env));
    console.log(JSON.stringify(status));
    if(status.delivery.some(row=>["failed","blocked"].includes(row.state))) process.exitCode=2;
  } catch {
    console.error("Local monitor stopped. Check the scope, reader, clock, configuration and private state.");
    process.exitCode=1;
  }
}
