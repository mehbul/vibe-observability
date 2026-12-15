// Run as the evaluator, outside the participant's workspace.
import {execFileSync} from "node:child_process";
import {resolve} from "node:path";
import {pathToFileURL} from "node:url";
import {allowedFile,sha} from "../src/ci-provenance.js";
import {validLocalFixCase} from "../public/investigation.js";
import {readSpec,verifyFix} from "./verify-local-fix.js";

const exact=(value,keys)=>value && !Array.isArray(value) && typeof value==="object" &&
  Object.keys(value).length===keys.length && keys.every(k=>Object.hasOwn(value,k));
const validSource=s=>exact(s,["commit","path","line"]) && typeof s.commit==="string" && sha.test(s.commit) &&
  allowedFile(s.path) && Number.isSafeInteger(s.line) && s.line>0 && s.line<=999999;
const equalsSource=(a,b)=>b && a.commit===b.commit && a.path===b.path && a.line===b.line;

export function evaluateSource(expected,trial,proofState) {
  const cap=trial?.capMs;
  const time=n=>Number.isSafeInteger(n) && n>=0 && n<=cap;
  if (!(expected===null || validSource(expected)) ||
      !exact(trial,["capMs","setupMs","timedOut","claims","reportedFix"]) ||
      !Number.isSafeInteger(cap) || cap<1 || cap>86_400_000 ||
      !(trial.setupMs===null || time(trial.setupMs)) || typeof trial.timedOut!=="boolean" ||
      !["passed","failed","unverified","not_run"].includes(trial.reportedFix) ||
      !["passed","failed","unverified"].includes(proofState) ||
      !Array.isArray(trial.claims) || trial.claims.length>32 ||
      !trial.claims.every((x,i)=>exact(x,["atMs","source","verified"]) && time(x.atMs) &&
        validSource(x.source) && typeof x.verified==="boolean" && (i===0 || x.atMs>=trial.claims[i-1].atMs)))
    throw new Error("Invalid trial score input.");
  const firstCorrect=trial.claims.find(x=>equalsSource(x.source,expected));
  const verifiedWrong=trial.claims.filter(x=>x.verified && !equalsSource(x.source,expected)).length;
  return {version:1,setupMs:trial.setupMs,timedOut:trial.timedOut,
    source:expected ? firstCorrect?"correct":"unresolved" : "unverified",
    firstCorrectMs:firstCorrect?.atMs??null, sourceFalsePositives:verifiedWrong,
    independentProof:proofState, fixFalsePositive:trial.reportedFix==="passed" && proofState!=="passed"};
}
function revision(path) {
  const dir=resolve(path);
  const git=(...a)=>execFileSync("git",["-c","core.fsmonitor=false","-C",dir,...a],{
    env:{PATH:process.env.PATH,GIT_OPTIONAL_LOCKS:"0"},encoding:"utf8",timeout:4000,
    maxBuffer:8192,stdio:["ignore","pipe","ignore"],
  }).trim();
  if(resolve(git("rev-parse","--show-toplevel"))!==dir || git("status","--porcelain","--untracked-files=all"))
    throw new Error("Use the exact clean Git checkout root.");
  return git("rev-parse","--verify","HEAD^{commit}");
}
export async function scoreTrial(key,trial,ports,dirs) {
  if (!exact(key,["badRevision","source","case"]) || typeof key.badRevision!=="string" ||
      !sha.test(key.badRevision) || (key.source!==null &&
        (!validSource(key.source) || key.source.commit!==key.badRevision)) ||
      (key.case!==null && !validLocalFixCase(key.case)))
    throw new Error("Invalid held-back evaluator key.");
  // Validate measurements before touching either local server.
  evaluateSource(key.source,trial,"unverified");
  if (key.case===null) {
    if (ports.length || dirs.length) throw new Error("No application probes are needed without a reviewed case.");
    return evaluateSource(key.source,trial,"unverified");
  }
  if (ports.length!==2 || dirs.length!==2) throw new Error("Provide both evaluator ports and checkouts.");
  const bad=revision(dirs[0]),candidate=revision(dirs[1]);
  if(bad!==key.badRevision || candidate===bad || !sha.test(candidate))
    return evaluateSource(key.source,trial,"unverified");
  const proof=await verifyFix(key.case,ports[0],ports[1],{bad,candidate});
  return evaluateSource(key.source,trial,proof.state);
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href===import.meta.url) {
  const [key,report,badPort,goodPort,badDir,goodDir]=process.argv.slice(2);
  try {
    if (![4,8].includes(process.argv.length)) throw new Error("Wrong argument count.");
    const local=process.argv.length===8;
    const score=await scoreTrial(readSpec(key),readSpec(report),local?[badPort,goodPort]:[],local?[badDir,goodDir]:[]);
    console.log(JSON.stringify(score,null,2));
  } catch {
    console.error("Usage: node scripts/score-incident-trial.js HELD_KEY.json REPORT.json [BAD_PORT CANDIDATE_PORT BAD_CHECKOUT CANDIDATE_CHECKOUT]");
    process.exitCode=1;
  }
}
