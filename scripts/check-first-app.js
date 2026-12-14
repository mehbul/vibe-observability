// Verify a retained incident in a private local workspace, without writing telemetry.
import { closeSync, fstatSync, lstatSync, openSync, readSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { allowedFile, sha } from "../src/ci-provenance.js";
import { replay } from "../src/model.js";

const guidance = Object.freeze({
  discovered: "Reported E1 location matches the approved build and the evidence pin held. This is not proof of root cause.",
  verified: "E1 matches the expected reported Git revision and line, the pin held, and the redacted fixture is valid.",
  configuration: "Supply an incident ID, local CI manifest, expected file and line, loopback URL, and reader token.",
  connection: "Start the local workspace and check its port. Redirects are not accepted.",
  not_private: "Anonymous access was not denied. Start a private workspace, not the fictional demo.",
  wrong_credential: "Use the workspace reader credential, not the ingest, deploy, or operator credential.",
  incident_missing: "Use the incident ID returned by ingest; check the environment, retention and whether intake succeeded.",
  unavailable: "The local workspace did not return the expected response. Check its app logs and migrations.",
  wrong_scope: "E1 differs from the expected service, release or workspace. Use a fresh failure from the intended build and environment.",
  source_unknown: "Check deploy registration and whether the failure included a recognized top source frame.",
  commit_only: "The commit matches, but no registered file and line were reported. Check build artifacts and the first application frame.",
  source_mismatch: "The registered repository, revision or file line differs from the expected build. Do not hand off this evidence as a match.",
  evidence_changed: "Evidence changed during verification. Refresh the incident and recheck the intended E1.",
  fixture_invalid: "The pinned response did not contain a valid matching redacted fixture.",
});
const report = (code) => ({version:1, verified:["verified","discovered"].includes(code), code, message:guidance[code]});
const maxBytes = 256 * 1024;
const hex = (s,n) => typeof s === "string" && s.length===n && /^[a-f0-9]+$/.test(s);
export function reviewedSources(files) {
  if (!Array.isArray(files) || !files.length || files.length>16) return null;
  const reviewed=new Map();
  for(const f of files) {
    if (!allowedFile(f?.path) || !Number.isSafeInteger(f.lines) || f.lines<1 || f.lines>999999 ||
        reviewed.has(f.path)) return null;
    reviewed.set(f.path,f.lines);
  }
  return reviewed;
}
function settings(env, incident, reviewed) {
  const {VIBE_VERIFY_WORKSPACE:base,VIBE_READ_TOKEN:token,VIBE_EXPECTED_REPOSITORY:repository,
    VIBE_EXPECTED_COMMIT:commit,VIBE_EXPECTED_SERVICE:service,VIBE_EXPECTED_RELEASE:release,
    VIBE_EXPECTED_FILE:file,VIBE_EXPECTED_LINE:line,VIBE_EXPECTED_ROUTE:route,VIBE_EXPECTED_METHOD:method} = env;
  if (!hex(incident,24) ||
      !/^http:\/\/127\.0\.0\.1(?::[1-9]\d{0,4})?(?:\/env\/staging)?\/?$/.test(base ?? "") ||
      !/^[!-~]{32,256}$/.test(token ?? "") || !/^[A-Za-z0-9][A-Za-z0-9-]{0,38}\/[A-Za-z0-9_][A-Za-z0-9_.-]{0,99}$/.test(repository ?? "") ||
      !sha.test(commit ?? "") || !/^[a-z][a-z0-9-]{0,47}$/.test(service ?? "") ||
      !/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,47}$/.test(release ?? "") ||
      (!reviewed && (!allowedFile(file) || !/^[1-9]\d{0,5}$/.test(line ?? "")))) return null;
  try { new URL(base); } catch { return null; }
  const prefix=base.replace(/\/$/,"");
  return {url:prefix+"/api/v1/incidents/"+incident,staging:prefix.endsWith("/env/staging"),
    token,repository,commit,service,release,file,line:Number(line),route,method};
}

// Pass an already validated local URL; callers must constrain the destination.
export async function readLocalWorkspace(url, token, pin, {redirect="error"}={}) {
  const headers = {accept:"application/json", ...(token ? {authorization:"Bearer "+token} : {}),
    ...(pin ? {"vibe-evidence-version":pin} : {})};
  const res = await fetch(url,{headers,redirect,signal:AbortSignal.timeout(5000)});
  if (!res.ok || !token || !res.body || !/^application\/json\b/i.test(res.headers.get("content-type") ?? "")) {
    void res.body?.cancel().catch(()=>{});
    return {status:res.status,challenge:res.headers.get("www-authenticate")};
  }
  const reader=res.body.getReader(), chunks=[];
  let count=0;
  try {
    for (;;) {
      const {done,value}=await reader.read();
      if (done) break;
      count+=value.byteLength;
      if (count>maxBytes) return {status:res.status};
      chunks.push(value);
    }
    try {return {status:res.status, body:JSON.parse(Buffer.concat(chunks,count).toString("utf8"))};}
    catch {return {status:res.status};}
  } finally {void reader.cancel().catch(()=>{});}
}

export const checkFirstApp = (env, incident) => inspect(env,incident);
export function discoverFirstApp(env, incident, files) {
  const reviewed=reviewedSources(files);
  return reviewed ? inspect(env,incident,reviewed) : Promise.resolve(report("configuration"));
}
async function inspect(env,incident,reviewed) {
  const cfg=settings(env,incident,reviewed);
  const mappedState=(code)=>reviewed ? {...report(code),received:true} : report(code);
  if (!cfg) return report("configuration");
  try {
    const anonymous=await readLocalWorkspace(cfg.url);
    if (anonymous.status!==401) return report(anonymous.status===200 ? "not_private" : "unavailable");
    const result=await readLocalWorkspace(cfg.url,cfg.token);
    if ([401,403].includes(result.status)) return report("wrong_credential");
    if (result.status===404) return report("incident_missing");
    const first=result.body;
    if (result.status!==200 || first?.id!==incident || !hex(first.evidenceVersion,64) ||
        !Array.isArray(first.events) || !Array.isArray(first.sources)) return report("unavailable");
    const event=first.events[0], source=first.sources.find(s=>s.ref==="E1");
    if (event?.ref!=="E1" || event.service!==cfg.service || event.release!==cfg.release ||
        (cfg.route && event.route!==cfg.route) || (cfg.method && event.method!==cfg.method) ||
        cfg.staging!==(first.environment==="staging")) return report("wrong_scope");
    if (!source || source.status==="unknown") return mappedState("source_unknown");
    if (source.repository?.toLowerCase()!==cfg.repository.toLowerCase() || source.commit!==cfg.commit)
      return mappedState("source_mismatch");
    if (source.status!=="reported_ci_frame") return mappedState("commit_only");
    const {path,line}=source.location??{};
    const href="https://github.com/"+source.repository+"/blob/"+cfg.commit+"/"+path+"#L"+line;
    if (source.href!==href || (reviewed
      ? !Number.isSafeInteger(line) || line<1 || line>(reviewed.get(path)??0)
      : path!==cfg.file || line!==cfg.line)) return mappedState("source_mismatch");
    const checked=await readLocalWorkspace(cfg.url,cfg.token,first.evidenceVersion);
    if ([404,409].includes(checked.status)) return mappedState("evidence_changed");
    if (checked.status!==200 || !checked.body) return report("unavailable");
    if (checked.body.id!==incident || checked.body.evidenceVersion!==first.evidenceVersion) return mappedState("evidence_changed");
    try {
      const {events}=replay(checked.body.bundle);
      if (events[0].status!==event.status || events[0].method!==event.method) return mappedState("fixture_invalid");
    } catch { return mappedState("fixture_invalid"); }
    if (reviewed) return {...report("discovered"),received:true,
      location:{path,line,commit:cfg.commit}};
    return report("verified");
  } catch {return report("connection");}
}

function manifestArgs(path, file, line) {
  // This is an explicit operator input, not an incident-provided file path.
  if (!path || !lstatSync(path).isFile()) return null;
  const fd=openSync(path,"r");
  try {
    const stat=fstatSync(fd);
    if (!stat.isFile() || stat.size<1 || stat.size>8192) return null;
    const bytes=Buffer.alloc(stat.size+1);
    let count=0;
    while(count<bytes.length) {
      const n=readSync(fd,bytes,count,bytes.length-count);
      if (!n) break;
      count+=n;
    }
    if (count!==stat.size) return null;
    const manifest=JSON.parse(bytes.subarray(0,count).toString("utf8"));
    if (!Array.isArray(manifest?.files) || manifest.files.length>32) return null;
    const matches=manifest.files.filter(x=>x?.path===file);
    if (matches.length!==1 || !Number.isSafeInteger(matches[0].lines) || Number(line)>matches[0].lines) return null;
    return {VIBE_EXPECTED_REPOSITORY:manifest.repository,VIBE_EXPECTED_COMMIT:manifest.commit,
      VIBE_EXPECTED_SERVICE:manifest.service,VIBE_EXPECTED_RELEASE:manifest.release,
      VIBE_EXPECTED_FILE:file,VIBE_EXPECTED_LINE:line};
  } finally {closeSync(fd);}
}

if (process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href) {
  const [incident,path,file,line]=process.argv.slice(2);
  let expected;
  try {if (process.argv.length===6) expected=manifestArgs(path,file,line);} catch {}
  const result=expected ? await checkFirstApp({...process.env,...expected},incident) : report("configuration");
  console.log(JSON.stringify(result));
  if (!result.verified) process.exitCode=1;
}
