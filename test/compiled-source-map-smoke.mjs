import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { recordArtifacts, verifyArtifacts } from "../scripts/verify-build-artifacts.js";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { buildManifest } from "../scripts/ci-deployment.js";
import { startFixtureWorkspace } from "../scripts/fixture-workspace.js";
import { capture, registerCiDeployment, send } from "../src/sdk.js";

const compiler = process.argv[2];
if (process.argv.length!==3) throw new Error("Pass an absolute or checkout-relative path to a trusted tsc.");
const sdk = new URL("../src/sdk.js", import.meta.url).href;
const root=mkdtempSync(join(tmpdir(),"vibe-ts-"));
const exec=(cmd,args)=>execFileSync(cmd,args,{cwd:root,encoding:"utf8",timeout:20000,stdio:["ignore","pipe","pipe"]}).trim();
const path="src/checkout.mts", js="dist/checkout.mjs", map=js+".map";
const service="checkout-api",release="v2.9.0",repository="fixture/typescript-checkout";
const checkout=(more,text)=>Array.from({length:more},(_,i)=>`type Fixture${i} = string;`).join("\n")+"\nexport function checkout(): never {\n  throw new Error("+JSON.stringify(text)+");\n}\n";
let workspace;
try {
  exec("git",["init","--quiet"]);mkdirSync(join(root,"src"));writeFileSync(join(root,".gitignore"),"dist/\n");
  const recordedSource=checkout(6,"synthetic recorded error"), newerSource=checkout(1,"synthetic different build");
  const writeCommit=(source,message)=>{
    writeFileSync(join(root,path),source);
    exec("git",["add",path,".gitignore"]);
    exec("git",["-c","user.name=Fixture","-c","user.email=fixture@example.invalid","-c","commit.gpgsign=false","commit","-qm",message]);
    return exec("git",["rev-parse","HEAD"]);
  };
  const compile=()=>exec(resolve(compiler),["--strict","--target","ES2022","--module","NodeNext","--sourceMap","--rootDir","src","--outDir","dist",path]);
  const throwLine=source=>source.split("\n").findIndex(s=>s.includes("throw new Error"))+1;
  const rev=writeCommit(recordedSource,"Registered TypeScript service");
  const knownLine=throwLine(recordedSource), variationLine=throwLine(newerSource);
  assert.equal(knownLine,8);assert.equal(variationLine,3);
  compile();
  const originalJs=readFileSync(join(root,js)), originalMap=readFileSync(join(root,map));
  const privateManifest = join(root,"artifact-manifest.json");
  const canonical = JSON.stringify(recordArtifacts(root,rev,[js]));
  const expected = createHash("sha256").update(canonical).digest("hex");
  writeFileSync(privateManifest,canonical);
  const check = () => verifyArtifacts(root,rev,privateManifest,expected);
  assert.deepEqual(check(),{state:"matched",pairs:1});
  const manifest=buildManifest({checkout:root,repository,service,release,commit:rev,paths:[path]});
  assert.throws(()=>buildManifest({checkout:root,repository,service,release,commit:rev,paths:[js]}),/tracked blob/);
  const deploy="d".repeat(64);
  workspace=await startFixtureWorkspace(join(root,"workspace.sqlite"),{modelEnv:{VIBE_DEPLOY_TOKEN:deploy,VIBE_DEPLOY_SERVICE:service,VIBE_DEPLOY_REPOSITORY:repository}});
  assert.equal((await registerCiDeployment(workspace.url,deploy,manifest)).duplicate,false);

  const runner=(commit)=>{
    const command=`import {captureSourceFrame} from ${JSON.stringify(sdk)};
      import {checkout} from ${JSON.stringify(pathToFileURL(join(root,js)).href)};
      try { checkout(); } catch (e) {
        console.log(JSON.stringify(captureSourceFrame(e,${JSON.stringify({root,service,release,commit})})));
      }`;
    return JSON.parse(exec(process.execPath,["--enable-source-maps","--input-type=module","--eval",command]));
  };
  const stamp=Date.now()-3000;let i=0;
  async function record(frame) {
    const item={...capture({service,release,route:"/checkout",method:"GET",kind:"http_error",status:502,durationMs:3,sourceFrame:frame}),
      occurredAt:new Date(stamp+(++i)*100).toISOString()};
    const {incident}=await send(workspace.url,workspace.write,item);
    const url=workspace.url+"/api/v1/incidents/"+incident;
    const d=await (await fetch(url,{headers:{authorization:"Bearer "+workspace.read}})).json();
    return d.sources[0];
  }
  const matching=await record(runner(rev));
  assert.deepEqual(matching.location,{path,line:knownLine});
  rmSync(join(root,map));
  assert.throws(check);
  const missing=await record(runner(rev));
  assert.equal(missing.status,"registered_commit");assert.equal(missing.location,undefined);
  const other=writeCommit(newerSource,"Other synthetic TypeScript build");
  compile();
  assert.throws(check,/differs from the trusted build/);
  const mismatch=await record(runner(other));
  assert.equal(mismatch.status,"registered_commit");assert.equal(mismatch.location,undefined);
  // Pair the first JS payload with the other map and keep claiming the first SHA.
  writeFileSync(join(root,js),originalJs);
  assert.throws(check,/differs from the trusted build/);
  const stale=await record(runner(rev));
  assert.deepEqual(stale.location,{path,line:variationLine});
  writeFileSync(join(root,map),originalMap);
  assert.equal(check().state,"matched");
  assert.deepEqual((await record(runner(rev))).location,{path,line:knownLine});
  console.log(JSON.stringify({matching:matching.location,missing:missing.status,mismatchedBuild:mismatch.status,
    unguardedStaleMap:stale.location,guardRejectedStaleMap:true,correctLine:knownLine,restoredMap:knownLine}));
} finally {
  await workspace?.close();
  rmSync(root,{recursive:true,force:true});
}
