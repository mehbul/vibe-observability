// Diagnose an existing rehearsal kit without writing data, reading app source, or probing live traffic.
import { closeSync, constants, fstatSync, openSync, readSync, realpathSync } from "node:fs";
import { join } from "node:path";
import { parseEnv } from "node:util";
import { challenge } from "../src/access.js";
import { sha } from "../src/ci-provenance.js";
import { loopbackOrigin, methods, releaseName, routeTemplate, serviceName } from "../src/express-local.js";
import { requireExpressTracing } from "../src/express-runtime.js";
import { discoverFirstApp, readLocalWorkspace, reviewedSources } from "./check-first-app.js";

const token = v => typeof v==="string" && /^[!-~]{32,256}$/.test(v);
const label = (name,code,message) => ({stage:name,code,message});
const finish = (steps,step) => ({version:1,ready:step.code==="source_verified",code:step.code,steps:[...steps,step]});
const maxKitBytes=8192;
function bounded(path) {
  const fd=openSync(path,constants.O_RDONLY|constants.O_NONBLOCK|(constants.O_NOFOLLOW??0));
  try {
    const stat=fstatSync(fd);
    if (!stat.isFile() || stat.size>maxKitBytes ||
        (process.platform!=="win32" && (stat.mode&0o077)!==0)) throw new Error("Use a private kit file.");
    const bytes=Buffer.alloc(maxKitBytes+1);
    let count=0;
    while(count<bytes.length) {
      const n=readSync(fd,bytes,count,bytes.length-count);
      if(!n)break;
      count+=n;
    }
    if(count>maxKitBytes)throw new Error("Kit file too large.");
    return new TextDecoder("utf-8",{fatal:true}).decode(bytes.subarray(0,count));
  } finally {closeSync(fd);}
}
function kit(directory) {
  const dir=realpathSync(directory);
  const json=name=>JSON.parse(bounded(join(dir,name)));
  const env=name=>parseEnv(bounded(join(dir,name)));
  const probe=json("probe.json"), manifest=json("manifest.json"), catalog=json("catalog.json");
  const reader=env("reader.env"), app=env("app.env"), deploy=env("deploy.env"), workspace=env("workspace.env");
  const roles=[reader.VIBE_READ_TOKEN,app.VIBE_INGEST_TOKEN,deploy.VIBE_DEPLOY_TOKEN];
  const origin=loopbackOrigin(probe.workspace);
  if (!roles.every(token) || new Set(roles).size!==roles.length ||
      workspace.VIBE_READ_TOKEN!==roles[0] || workspace.VIBE_INGEST_TOKEN!==roles[1] || workspace.VIBE_DEPLOY_TOKEN!==roles[2])
    return {issue:label("kit","credential_files_disagree","Reader, app, deploy and workspace files must agree on three distinct role credentials. Use one prepared kit.")};
  if(loopbackOrigin(deploy.VIBE_ENDPOINT)!==origin || loopbackOrigin("http://127.0.0.1:"+workspace.PORT)!==origin ||
      app.VIBE_EXPRESS_CONFIG!==join(dir,"probe.json") || workspace.VIBE_CATALOG!==join(dir,"catalog.json") ||
      workspace.VIBE_DB!==join(dir,"events.sqlite") || workspace.VIBE_DEPLOY_SERVICE!==manifest.service ||
      workspace.VIBE_DEPLOY_REPOSITORY!==manifest.repository ||
      !serviceName.test(manifest.service??"") || !releaseName.test(manifest.release??"") || typeof manifest.commit!=="string" || !sha.test(manifest.commit) ||
      typeof manifest.repository!=="string" || !/^[A-Za-z0-9][A-Za-z0-9-]{0,38}\/[A-Za-z0-9_][A-Za-z0-9_.-]{0,99}$/.test(manifest.repository) ||
      !reviewedSources(manifest.files) || JSON.stringify(probe.files)!==JSON.stringify(manifest.files) ||
      ["service","release","commit"].some(k=>probe[k]!==manifest[k]) ||
      typeof probe.route!=="string" || probe.route.length>96 || !(probe.route==="/" || routeTemplate.test(probe.route)) || !methods.has(probe.method) ||
      JSON.stringify(catalog.services)!==JSON.stringify([probe.service]) ||
      JSON.stringify(catalog.releases)!==JSON.stringify([probe.release]) ||
      JSON.stringify(catalog.routes)!==JSON.stringify([probe.route]))
    return {issue:label("kit","kit_scope_mismatch","Workspace port, prepared files, catalog and build scope must agree. Prepare a fresh kit if you moved or mixed its files.")};
  return {probe,manifest,origin,reader:roles[0]};
}
export async function doctorExpress(directory) {
  const steps=[];
  let settings;
  try { settings=kit(directory); }
  catch {return finish(steps,label("kit","kit_unreadable","Supply the directory of a complete private Express kit. Non-loopback URLs, symlinks and oversized or unreadable kit files are refused."));}
  if(settings.issue)return finish(steps,settings.issue);
  const {probe,manifest,origin,reader}=settings;
  steps.push(label("kit","kit_consistent","The prepared route, build and role files agree on disk."));
  if (probe.instrumentation==="preload") {
    try {requireExpressTracing(probe.root);}
    catch {return finish(steps,label("app","preload_unavailable","Install the app dependencies and check the resolved router. Preload uses Express 5 with router 2.3.x; use the documented manual probe on older versions."));}
    steps.push(label("app","preload_supported","Installed Express can publish route diagnostics. This does not confirm that the app was launched with the preload."));
  }
  const list=origin+"api/v1/incidents?limit=4";
  let res;
  try {
    const anonymous=await readLocalWorkspace(list,null,undefined,{redirect:"manual"});
    if(anonymous.status===200) return finish(steps,label("workspace","workspace_not_private","The endpoint allowed an anonymous read. Start the private kit workspace, not the demo."));
    if(anonymous.status!==401 || anonymous.challenge!==challenge)
      return finish(steps,label("workspace","workspace_not_recognized","The port did not answer as the expected private Vibe workspace. Check which service is listening; no token was sent."));
    res=await readLocalWorkspace(list,reader,undefined,{redirect:"manual"});
  } catch { return finish(steps,label("workspace","workspace_unreachable","Start Vibe with the kit's workspace.env and check the loopback port.")); }
  if(res.status===401||res.status===403) return finish(steps,label("workspace","reader_rejected","The port is answering, but this kit's reader credential was rejected. Check for a different running workspace or ambient credentials overriding workspace.env."));
  if(res.status!==200 || res.body?.demo!==false || !Array.isArray(res.body.incidents))
    return finish(steps,label("workspace","workspace_unavailable","The private workspace did not return a usable inbox. Check its local service and migration logs."));
  steps.push(label("workspace","reader_accepted","Anonymous access was denied and this kit's reader credential was accepted."));
  const registry=res.body.deploymentRegistry;
  if (!Number.isSafeInteger(registry?.used) || registry.used<0)
    return finish(steps,label("registration","registry_unavailable","Restart using the generated workspace.env with the scoped CI registry enabled."));
  if(registry.used===0)
    return finish(steps,label("registration","no_active_registration","Register this kit's build, then trigger a fresh synthetic exception. Registration cannot repair a frame from an earlier request."));
  steps.push(label("registration","active_registration_seen","An active registration exists. Its exact build is checked against the incident, not inferred from this count."));
  const matches=res.body.incidents.filter(row=>row?.service===probe.service && row.route===probe.route && row.method===probe.method && row.kind==="http_error");
  if(res.body.nextCursor || matches.length>1)
    return finish(steps,label("intake","workspace_not_fresh","The inbox exceeds this one-route diagnostic's scope. Use a fresh kit or check the explicit incident ID."));
  if(!matches.length) return finish(steps,label("intake","no_matching_failure","No retained failure matches this route. Check the app is using app.env, then trigger a synthetic throw or rejection that finishes as a 5xx. A bare 5xx is not captured."));
  const source=await discoverFirstApp({
    VIBE_VERIFY_WORKSPACE:origin,VIBE_READ_TOKEN:reader,VIBE_EXPECTED_REPOSITORY:manifest.repository,
    VIBE_EXPECTED_COMMIT:manifest.commit,VIBE_EXPECTED_SERVICE:probe.service,VIBE_EXPECTED_RELEASE:probe.release,
    VIBE_EXPECTED_ROUTE:probe.route,VIBE_EXPECTED_METHOD:probe.method,
  },matches[0].id,manifest.files);
  if(source.received!==true)
    return finish(steps,label("intake",source.code==="wrong_scope"?"wrong_release_or_scope":"intake_unconfirmed",
      "A matching group exists but its latest event could not be confirmed for this build and scope. Trigger a fresh known failure and retry."));
  steps.push(label("intake","failure_received","The expected release and route have a retained failure."));
  if(source.verified)
    return finish(steps,label("source","source_verified","A reported line matches the reviewed build and pinned evidence. Use discover KIT to view it privately."));
  return finish(steps,label("source",source.code,source.message));
}
