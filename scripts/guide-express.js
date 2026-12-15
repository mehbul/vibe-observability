// Prepare a private local integration kit without editing or executing the app.
import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdirSync, readFileSync, realpathSync, writeFileSync, lstatSync } from "node:fs";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { parseArgs, parseEnv } from "node:util";
import { loopbackOrigin, serviceName, releaseName, routeTemplate, methods } from "../src/express-local.js";
import { requireExpressTracing } from "../src/express-runtime.js";
import { doctorExpress } from "./express-doctor.js";
import { checkFirstApp, discoverFirstApp, reviewedSources } from "./check-first-app.js";
import { buildManifest } from "./ci-deployment.js";
import { registerCiDeployment } from "../src/sdk.js";

function privateWrite(path,body) {
  writeFileSync(path,body,{flag:"wx",mode:0o600});
}
const envText=(app)=>Object.entries(app).map(([k,v])=>k+"="+(/^[\w./:-]+$/.test(v)?v:"'"+v+"'")).join("\n")+"\n";
const cleanPath=(p)=>isAbsolute(p)&&!/[\x00-\x1f\x7f']/.test(p);
export function prepareExpress({checkout,out,repository,service,release,route,method="GET",file,port="3000",instrumentation="manual"}) {
  const root=realpathSync(checkout);
  const destination=join(realpathSync(dirname(resolve(out))),resolve(out).split(sep).at(-1));
  const child=relative(root,destination);
  if (!child || (!child.startsWith(".."+sep) && child!==".." && !isAbsolute(child)) ||
      !cleanPath(root) || !cleanPath(destination)) throw new Error("Choose a new private kit directory outside the app checkout.");
  if (!/^[a-zA-Z0-9][a-zA-Z0-9-]{0,38}\/[a-zA-Z0-9_][a-zA-Z0-9_.-]{0,99}$/.test(repository ?? "") ||
      !serviceName.test(service ?? "") || !releaseName.test(release ?? "") || !methods.has(method) ||
      typeof route!=="string" || route.length>96 || !(route==="/" || routeTemplate.test(route))) throw new Error("Supply an approved repository, service, release and one static or parameterized route.");
  if (!["manual","preload"].includes(instrumentation)) throw new Error("Use manual or preload instrumentation.");
  const workspace=loopbackOrigin("http://127.0.0.1:"+port);
  const pkgPath=join(root,"package.json");
  const st=lstatSync(pkgPath);
  if (!st.isFile() || st.size>65536) throw new Error("Use an app checkout with a regular package.json.");
  const pkg=JSON.parse(readFileSync(pkgPath,"utf8"));
  if (!/^(?:[~^])?5(?:\.\d+){0,2}$/.test(pkg.dependencies?.express??""))
    throw new Error("This guide supports a declared Express 5 dependency with a fixed, caret or tilde version.");
  const git=(...a)=>execFileSync("git",["-c","core.fsmonitor=false","-C",root,...a],
    {encoding:"utf8",timeout:4000,maxBuffer:8192,stdio:["ignore","pipe","ignore"]}).trim();
  if (realpathSync(git("rev-parse","--show-toplevel"))!==root || git("status","--porcelain","--untracked-files=all"))
    throw new Error("Prepare from the clean Git root at the exact test revision.");
  if (instrumentation==="preload") requireExpressTracing(root);
  const commit=git("rev-parse","--verify","HEAD^{commit}");
  const paths=Array.isArray(file)?file:[file];
  if(paths.length>16)throw new Error("Review at most 16 tracked JS/TS files.");
  const manifest=buildManifest({checkout:root,commit,repository,service,release,paths});
  const token=()=>randomBytes(32).toString("hex");
  const read=token(),write=token(),deploy=token(),config=join(destination,"probe.json");
  mkdirSync(destination,{mode:0o700});
  const json=(name,value)=>privateWrite(join(destination,name),JSON.stringify(value,null,2)+"\n");
  json("catalog.json",{services:[service],routes:[route],releases:[release]});
  json("manifest.json",manifest);
  json("probe.json",{root,workspace,service,release,commit,route,method,files:manifest.files,...(instrumentation==="preload"?{instrumentation}:{})});
  privateWrite(join(destination,"reader.env"),envText({VIBE_READ_TOKEN:read}));
  privateWrite(join(destination,"app.env"),envText({VIBE_INGEST_TOKEN:write,VIBE_EXPRESS_CONFIG:config}));
  privateWrite(join(destination,"deploy.env"),envText({VIBE_DEPLOY_TOKEN:deploy,VIBE_ENDPOINT:workspace}));
  privateWrite(join(destination,"workspace.env"),envText({PORT:String(port),VIBE_DB:join(destination,"events.sqlite"),
    VIBE_CATALOG:join(destination,"catalog.json"),VIBE_READ_TOKEN:read,VIBE_INGEST_TOKEN:write,
    VIBE_DEPLOY_TOKEN:deploy,VIBE_DEPLOY_SERVICE:service,VIBE_DEPLOY_REPOSITORY:repository}));
  return {directory:destination,workspace,...(instrumentation==="preload"?{instrumentation}:{})};
}

export async function registerExpress(directory) {
  const env=parseEnv(readFileSync(join(directory,"deploy.env"),"utf8"));
  const manifest=JSON.parse(readFileSync(join(directory,"manifest.json"),"utf8"));
  if (!/^[!-~]{32,256}$/.test(env.VIBE_DEPLOY_TOKEN??"")) throw new Error("Missing local deploy credential.");
  return registerCiDeployment(loopbackOrigin(env.VIBE_ENDPOINT),env.VIBE_DEPLOY_TOKEN,manifest);
}

async function inspectExpress(directory,line) {
  const env=parseEnv(readFileSync(join(directory,"reader.env"),"utf8"));
  const config=JSON.parse(readFileSync(join(directory,"probe.json"),"utf8"));
  const manifest=JSON.parse(readFileSync(join(directory,"manifest.json"),"utf8"));
  if (!/^[!-~]{32,256}$/.test(env.VIBE_READ_TOKEN??"") || !reviewedSources(manifest.files) ||
      (line!==undefined && (manifest.files.length!==1 || !/^[1-9][0-9]{0,5}$/.test(line) ||
      Number(line)>manifest.files[0].lines)))
    throw new Error("Invalid local check settings.");
  const workspace=loopbackOrigin(config.workspace);
  const result=await fetch(workspace+"api/v1/incidents",{headers:{authorization:"Bearer "+env.VIBE_READ_TOKEN},
    redirect:"error",signal:AbortSignal.timeout(5000)});
  if (!result.ok) throw new Error("Local reader failed.");
  const data=await result.json();
  if (data?.demo!==false || data.incidents?.length!==1 || data.nextCursor)
    return {version:1,verified:false,code:"single_incident_required",
      message:"Trigger one known failure in the prepared workspace. Use the explicit first-app checker for a workspace with multiple incidents."};
  const expectation={...env,VIBE_VERIFY_WORKSPACE:workspace,VIBE_EXPECTED_REPOSITORY:manifest.repository,
    VIBE_EXPECTED_COMMIT:manifest.commit,VIBE_EXPECTED_SERVICE:manifest.service,VIBE_EXPECTED_RELEASE:manifest.release,
    VIBE_EXPECTED_ROUTE:config.route,VIBE_EXPECTED_METHOD:config.method};
  return line===undefined ? discoverFirstApp(expectation,data.incidents[0].id,manifest.files) :
    checkFirstApp({...expectation,VIBE_EXPECTED_FILE:manifest.files[0].path,VIBE_EXPECTED_LINE:line},data.incidents[0].id);
}
export const checkExpress = (directory,line) => inspectExpress(directory,line);
export const discoverExpress = directory => inspectExpress(directory);
const guide=fileURLToPath(import.meta.url);
const pathKeys=["checkout","out","repository","service","release","route","method","file","port","instrumentation"];
if(process.argv[1] && pathToFileURL(process.argv[1]).href===import.meta.url) {
  try {
    const [command,...args]=process.argv.slice(2);
    if(command==="prepare") {
      const {values}=parseArgs({args,options:Object.fromEntries(pathKeys.map(k=>[k,{type:"string",multiple:k==="file"}]))});
      const result=prepareExpress(values);
      console.log(JSON.stringify({...result,steps:[
        "Start src/server.js with the generated workspace.env.",
        "Run this guide's register command for the new kit.",
        result.instrumentation==="preload" ? "Start the existing Express app with app.env and --import /absolute/path/to/vibe/src/express-preload.js; trigger the opted-in route." :
          "Start the existing Express app with app.env and the manual probe; trigger the opted-in route.",
        "Run this guide’s discover command to see the reported source location.",
      ]}));
    } else if(command==="register" && args.length===1) {
      const result=await registerExpress(args[0]);console.log(result.duplicate?"Already registered.":"Registered the local build.");
    } else if(command==="doctor" && args.length===1) {
      const result=await doctorExpress(args[0]);console.log(JSON.stringify(result,null,2));
      if(!result.ready)process.exitCode=1;
    } else if((command==="check" && args.length===2) || (command==="discover" && args.length===1)) {
      const result=command==="discover" ? await discoverExpress(args[0]) : await checkExpress(args[0],args[1]);console.log(JSON.stringify(result));
      if(!result.verified)process.exitCode=1;
    } else console.log("Usage: node "+guide+" prepare --checkout PATH --out NEW_PATH --repository OWNER/REPO --service NAME --release LABEL --route /path --file FILE [--method GET] [--port 3000] [--instrumentation manual|preload]\nOr: node scripts/guide-express.js register KIT; node scripts/guide-express.js doctor KIT; node scripts/guide-express.js discover KIT (or check KIT LINE for a one-file kit)");
  } catch {
    console.error("Express rehearsal setup failed. Check the documented flags, clean Express 5 checkout, unused kit directory and local workspace readiness. Preload requires installed Express 5 with router 2.3.x; otherwise use the manual probe.");
    process.exitCode=1;
  }
}
