// Express 5, explicit one-route localhost rehearsal; never global instrumentation.
import { readFileSync } from "node:fs";
import { isAbsolute } from "node:path";
import { methods as supportedMethods } from "./model.js";
import { capture, captureSourceFrame, send } from "./sdk.js";
import { allowedFile, frameKey, sha } from "./ci-provenance.js";

export const serviceName = /^[a-z][a-z0-9-]{0,47}$/;
export const releaseName = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,47}$/;
export const routeTemplate = /^\/(?:[A-Za-z0-9_-]+|:[A-Za-z_][A-Za-z0-9_]*)(?:\/(?:[A-Za-z0-9_-]+|:[A-Za-z_][A-Za-z0-9_]*))*$/;
export const methods = new Set(supportedMethods);

export function loopbackOrigin(value) {
  const match=typeof value==="string" && /^http:\/\/127\.0\.0\.1:([1-9][0-9]{0,4})\/?$/.exec(value);
  if (!match || Number(match[1])>65535) throw new Error("Use a literal loopback HTTP workspace and an explicit port.");
  return "http://127.0.0.1:"+match[1]+"/";
}

export function createExpressProbe({workspace,token,root,service,release,commit,route,method,files}) {
  const origin=loopbackOrigin(workspace);
  if (!/^[!-~]{32,256}$/.test(token ?? "") || typeof root!=="string" || !isAbsolute(root) ||
      !serviceName.test(service ?? "") || !releaseName.test(release ?? "") || !sha.test(commit ?? "") ||
      typeof route!=="string" || route.length>96 || !(route==="/" || routeTemplate.test(route)) || !methods.has(method) ||
      !Array.isArray(files) || files.length<1 || files.length>32 ||
      !files.every(f=>allowedFile(f?.path) && Number.isSafeInteger(f.lines) && f.lines>0 && f.lines<=999999))
    throw new Error("Invalid private Express rehearsal configuration.");
  const approved=new Map(files.map(f=>[frameKey(service,release,commit,f.path),f.lines]));
  const requests=new WeakMap();
  const queue=[];
  const state={accepted:0,rejected:0,dropped:0,lastIncident:null};
  let running=null;
  function kick() {
    if (running || !queue.length) return;
    running=Promise.resolve().then(async()=>{
      while(queue.length) {
        try {
          const result=await send(origin,token,queue.shift());
          if (typeof result.incident!=="string" || !/^[a-f0-9]{24}$/.test(result.incident)) throw new Error("Invalid receipt.");
          state.accepted++;
          state.lastIncident=result.incident;
        } catch {state.rejected++;}
      }
    }).finally(()=>{running=null;kick();});
  }
  function enqueue(event) {
    if (queue.length>=15) {state.dropped++;return;}
    queue.push(event);
    kick();
  }
  function beginRequest(res) {
    if (requests.has(res)) return;
    requests.set(res,{started:performance.now(),observed:false});
  }
  function begin(req,res,next) {
    if (req.method===method) beginRequest(res);
    next();
  }
  function observeFailure(res,err,{strict=false}={}) {
    const record=requests.get(res);
    if (record && !record.observed && !res.writableFinished) {
      record.observed=true;
      const frame=captureSourceFrame(err,{root,service,release,commit});
      record.sourceFrame=frame && frame.line<=(approved.get(frame.key)??0) ? frame : null;
      res.once("finish",()=>{
        if (res.statusCode>=500 && res.statusCode<=599) enqueue(capture({service,release,route,method,kind:"http_error",
          status:res.statusCode,durationMs:Math.min(600_000,Math.max(0,Math.round(performance.now()-record.started))),sourceFrame:record.sourceFrame}));
      });
    } else if (strict && record?.observed) {
      // A second origin/replacement makes attribution ambiguous.
      record.sourceFrame=null;
    }
  }
  function observeDiagnostic(res,err,matched) {
    if (!matched && !requests.get(res)?.observed) return;
    if (matched && !res.writableFinished && !res.destroyed) beginRequest(res);
    observeFailure(res,err,{strict:true});
  }
  // Arity 4 is required by Express. Its original handler still owns the response.
  function onError(err,req,res,next) {
    observeFailure(res,err);
    next(err);
  }
  return {begin,onError,beginRequest,observeDiagnostic,receipt:()=>({...state}),async idle(){while(running) await running;return {...state};}};
}
export function expressProbeFromEnv(env=process.env) {
  const conf=JSON.parse(readFileSync(env.VIBE_EXPRESS_CONFIG,"utf8"));
  if (conf.instrumentation==="preload") throw new Error("Use a manual kit with explicit route middleware.");
  return createExpressProbe({...conf,token:env.VIBE_INGEST_TOKEN});
}
