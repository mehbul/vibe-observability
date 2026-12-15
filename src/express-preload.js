// Import only for a private localhost rehearsal, never in production startup.
import { execFileSync } from "node:child_process";
import { tracingChannel } from "node:diagnostics_channel";
import { readFileSync, realpathSync } from "node:fs";
import { isAbsolute, relative, sep } from "node:path";
import { createExpressProbe, routeTemplate } from "./express-local.js";
import { requireExpressTracing } from "./express-runtime.js";

function settings(env,argv) {
  const conf=JSON.parse(readFileSync(env.VIBE_EXPRESS_CONFIG,"utf8"));
  if (conf.instrumentation!=="preload" || env.NODE_ENV==="production" || !argv[1])
    throw new Error("Use a preload kit with a non-production Node entrypoint.");
  const probe=createExpressProbe({...conf,token:env.VIBE_INGEST_TOKEN});
  const root=realpathSync(conf.root), entry=realpathSync(argv[1]), name=relative(root,entry);
  if (root!==conf.root || !name || name===".." || name.startsWith(".."+sep) || isAbsolute(name))
    throw new Error("Launch a tracked Node entrypoint inside the prepared checkout.");
  const git=(...args)=>execFileSync("git",["-c","core.fsmonitor=false","-C",root,...args],{
    encoding:"utf8",timeout:4000,maxBuffer:8192,stdio:["ignore","pipe","ignore"],
  }).trim();
  if (realpathSync(git("rev-parse","--show-toplevel"))!==root ||
      git("rev-parse","--verify","HEAD^{commit}")!==conf.commit ||
      git("status","--porcelain","--untracked-files=all"))
    throw new Error("Preload requires the same clean Git revision used to prepare the kit.");
  git("--literal-pathspecs","ls-files","--error-unmatch","--",name);
  requireExpressTracing(root,entry);
  return {conf,probe};
}

let config;
try {config=settings(process.env,process.argv);}
catch {
  throw new Error("Vibe preload refused to start. Check the private preload kit, installed Express 5 / router 2.3.x, non-production mode and the exact clean tracked entrypoint.");
}

const loopback=address=>address==="127.0.0.1" || address==="::1" || address==="::ffff:127.0.0.1";
const {conf,probe}=config;
function inScope({req,res}) {
  return req?.method===conf.method && loopback(req.socket?.localAddress) &&
    loopback(req.socket?.remoteAddress) && res && !res.destroyed && !res.writableFinished;
}
function matches({req,route,errorHandler,param}) {
  const base=req.baseUrl;
  // Compare an exact mounted prefix locally; never retain or export it.
  return !errorHandler && param===undefined &&
    typeof base==="string" && (base==="" || /^(?:\/[A-Za-z0-9_-]+)+$/.test(base)) &&
    typeof route==="string" && (route==="/" || routeTemplate.test(route)) &&
    (base && route==="/" ? base : base+route)===conf.route;
}
const scoped=new WeakSet();
const channel=tracingChannel("express.router.request");
channel.start.subscribe(ctx=>{
  try {
    if (!inScope(ctx) || !matches(ctx)) return;
    scoped.add(ctx);
    probe.beginRequest(ctx.res);
  } catch {
    // A failed observation must never change the app response.
  }
});
channel.error.subscribe(ctx=>{
  // Subscribers must never throw into the observed app. Async errors use the
  // original handler context, not req.baseUrl after Express started unwinding.
  try {
    if (inScope(ctx) && ctx.error) probe.observeDiagnostic(ctx.res,ctx.error,scoped.has(ctx));
  } catch {
    // A failed observation must never change the app response.
  }
});
