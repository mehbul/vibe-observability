import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { once } from "node:events";
import { resolve,join } from "node:path";
import { tmpdir } from "node:os";
import { test } from "node:test";
import { browserFrameHint, captureBrowserFrame } from "../src/browser-frame.js";
import { prepareBrowserSource } from "../src/browser-source.js";
import { buildManifest } from "../scripts/ci-deployment.js";
import { recordArtifacts } from "../scripts/verify-build-artifacts.js";
import { startFixtureWorkspace } from "../scripts/fixture-workspace.js";
import { capture, registerCiDeployment, send } from "../src/sdk.js";
import { frameKey } from "../src/ci-provenance.js";

const git = (root,...args)=>execFileSync("git",["-C",root,...args],{encoding:"utf8",stdio:["ignore","pipe","pipe"]}).trim();
const asset="dist/checkout.js", path="src/checkout.ts";
const source="type Detail = unknown;\n// A tracked source line\nexport function checkout(): never {\n  throw new Error('synthetic secret message');\n}\n";
const service="checkout-api",release="v2.9.0",repository="fixture/browser-checkout", deploy="g".repeat(64);

function build(root) {
  git(root,"init","--quiet"); mkdirSync(join(root,"src")); mkdirSync(join(root,"dist"));
  writeFileSync(join(root,path),source);
  git(root,"add",path);
  git(root,"-c","user.name=Fixture","-c","user.email=fixture@example.invalid","-c","commit.gpgsign=false","commit","-qm","Synthetic browser source");
  const commit=git(root,"rev-parse","HEAD");
  if (process.env.VIBE_BROWSER_TSC) {
    execFileSync(resolve(process.env.VIBE_BROWSER_TSC),["--noCheck","--target","ES2022","--module","ES2022","--sourceMap","--inlineSources","--rootDir","src","--outDir","dist",path],{cwd:root,timeout:45000});
  } else {
    writeFileSync(join(root,asset),"export function checkout() {\n  throw new Error('synthetic secret message');\n}\n//# sourceMappingURL=checkout.js.map\n");
    writeFileSync(join(root,asset+".map"),JSON.stringify({
      version:3,sources:["../src/checkout.ts"],sourcesContent:[source],names:[],mappings:"AAEA;EACE;AACF",
    }));
  }
  const manifestPath=join(root,"manifest.json");
  const pin=()=>{
    const bytes=JSON.stringify(recordArtifacts(root,commit,[asset]));
    writeFileSync(manifestPath,bytes);
    return createHash("sha256").update(bytes).digest("hex");
  };
  const manifestDigest=pin();
  return {pin,options:{checkout:root,commit,service,release,repository,manifestPath,manifestDigest,paths:[path]}};
}

async function getChromiumHint(root,buildDigest) {
  // Serve only the test page, helper and JavaScript, never the private map.
  const files = {
    ["/"+asset]:readFileSync(join(root,asset)),
    "/capture.js":readFileSync(new URL("../src/browser-frame.js",import.meta.url)),
  };
  const server=createServer((req,res)=>{
    if (req.url==="/") {
      res.setHeader("content-type","text/html");
      res.end(`<script type="module">
        import {checkout} from "/${asset}";
        import {captureBrowserFrame} from "/capture.js";
        try { checkout(); } catch (error) {
          globalThis.fixtureHint = captureBrowserFrame(error,{
            assetBase: new URL("/", location.href).href, assets:[${JSON.stringify(asset)}], buildDigest:${JSON.stringify(buildDigest)}
          });
        }
        globalThis.fixtureReady = true;
      </script>`);
    } else if (Object.hasOwn(files,req.url)) {
      res.setHeader("content-type","text/javascript");res.end(files[req.url]);
    } else { res.writeHead(404); res.end(); }
  });
  server.listen(0,"127.0.0.1"); await once(server,"listening");
  try {
    const child=spawn("python3",["-c",`
import json, os, sys
from playwright.sync_api import sync_playwright
with sync_playwright() as playwright:
    browser=playwright.chromium.launch(executable_path=os.environ["CHROME_BIN"],args=["--no-sandbox"])
    page=browser.new_page()
    page.goto(sys.argv[1])
    page.wait_for_function("window.fixtureReady === true")
    print(json.dumps(page.evaluate("window.fixtureHint")))
    browser.close()
`,"http://127.0.0.1:"+server.address().port],{stdio:["ignore","pipe","inherit"],signal:AbortSignal.timeout(40000)});
    let out="";child.stdout.setEncoding("utf8").on("data",s=>out+=s);
    const [status]=await once(child,"close");
    assert.equal(status,0);
    return JSON.parse(out);
  } finally { await new Promise(ok=>server.close(ok)); }
}

test("browser generation hints use only an allowlisted first same-origin frame",()=>{
  const buildDigest="a".repeat(64), base="http://127.0.0.1:54321/";
  const saved=Object.getOwnPropertyDescriptor(globalThis,"location");
  Object.defineProperty(globalThis,"location",{value:new URL(base),configurable:true});
  const error=new Error("private customer text");
  const opts={assetBase:base,assets:[asset],buildDigest};
  try {
    const take=(frame)=>{
      error.stack="Error: private customer text\n    at "+frame+"\n    at "+base+asset+":2:9";
      return captureBrowserFrame(error,opts);
    };
    assert.deepEqual(take("checkout ("+base+asset+":2:9)"),{asset,line:2,column:9,buildDigest});
    assert.deepEqual(take(base+asset+":2:9"),{asset,line:2,column:9,buildDigest});
    const unsupported="dist/mainxjs";
    error.stack="Error: private customer text\n    at "+base+unsupported+":2:9";
    assert.equal(captureBrowserFrame(error,{...opts,assets:[unsupported]}),null);
    assert.equal(browserFrameHint({asset:unsupported, line:2, column:9, buildDigest}),false);
    for (const frame of [
      base+"other.js:2:9",base+asset+"?token=secret:2:9",base+asset+"#fragment:2:9",
      "http://127.0.0.1:23456/"+asset+":2:9",
      "eval at checkout ("+base+asset+":2:9)",base+"dist/%63heckout.js:2:9",
      base+asset+":02:9",
    ]) assert.equal(take(frame),null);
  } finally {
    if (saved) Object.defineProperty(globalThis,"location",saved);
    else delete globalThis.location;
  }
});

test("registered browser source maps pass pinned artifact and actual Git source checks on localhost",async()=>{
  const root=mkdtempSync(join(tmpdir(),"vibe-browser-source-"));
  let workspace;
  try {
    const {options,pin}=build(root);
    const resolver=prepareBrowserSource(options);
    // CI may advertise CHROME_BIN before Playwright is installed. The real
    // compiled-browser exercise is explicitly selected by providing both tools.
    const hint=(process.env.VIBE_BROWSER_TSC && process.env.CHROME_BIN)
      ? await getChromiumHint(root,options.manifestDigest)
      : {asset,line:2,column:9,buildDigest:options.manifestDigest};
    assert.ok(hint,"Chromium must emit a real first application frame");
    assert.deepEqual(Object.keys(hint).sort(),["asset","buildDigest","column","line"]);
    const frame=resolver(hint);
    assert.deepEqual(frame,{key:frameKey(service,release,options.commit,path),line:4});
    assert.equal(resolver({...hint,buildDigest:"c".repeat(64)}),null);
    assert.equal(resolver({...hint,asset:"../dist/checkout.js"}),null);
    assert.equal(resolver({...hint,line:9999}),null);
    assert.equal(resolver({...hint,column:9999}),null);
    assert.equal(resolver({...hint,stack:"raw data not allowed"}),null);
    const sourceMap=join(root,asset+".map");
    const bytes=readFileSync(sourceMap);
    rmSync(sourceMap);
    assert.throws(()=>prepareBrowserSource(options));
    const stale=JSON.parse(bytes);stale.sourcesContent[0]=source.replace("A tracked source","A stale source");
    writeFileSync(sourceMap,JSON.stringify(stale));
    assert.throws(()=>prepareBrowserSource(options),/differs from the trusted build/);
    assert.throws(()=>prepareBrowserSource({...options,manifestDigest:pin()}),/exactly match allowlisted/);
    writeFileSync(sourceMap,bytes);assert.equal(pin(),options.manifestDigest);

    workspace=await startFixtureWorkspace(join(root,"workspace.sqlite"),{modelEnv:{
      VIBE_DEPLOY_TOKEN:deploy,VIBE_DEPLOY_SERVICE:service,VIBE_DEPLOY_REPOSITORY:repository,
    }});
    await registerCiDeployment(workspace.url,deploy,buildManifest(options));
    async function intake(frame, secondsAgo) {
      const payload={...capture({service,release,route:"/checkout",method:"GET",kind:"http_error",status:502,durationMs:10,sourceFrame:frame}),
        occurredAt:new Date(Date.now()-1000*secondsAgo).toISOString()};
      assert.equal(JSON.stringify(payload).includes("synthetic secret message"),false);
      assert.equal(JSON.stringify(payload).includes(options.manifestDigest),false);
      const {incident}=await send(workspace.url,workspace.write,payload);
      const reply=await fetch(workspace.url+"/api/v1/incidents/"+incident,{headers:{authorization:"Bearer "+workspace.read}});
      assert.equal(reply.status,200);
      return (await reply.json()).sources[0];
    }
    const matching=await intake(frame,20);
    assert.equal(matching.href,"https://github.com/"+repository+"/blob/"+options.commit+"/"+path+"#L4");
    assert.equal(matching.status,"reported_ci_frame");
    const unknown=await intake(resolver({...hint,buildDigest:"f".repeat(64)}),10);
    assert.equal(unknown.status,"registered_commit");
    assert.equal(unknown.location,undefined);
  } finally {
    await workspace?.close();
    rmSync(root,{recursive:true,force:true});
  }
});
