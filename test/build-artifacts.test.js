import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { mkdtempSync,mkdirSync,writeFileSync,rmSync,symlinkSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { recordArtifacts,verifyArtifacts } from "../scripts/verify-build-artifacts.js";
import { deployRegistryPlan, registrationPlan } from "../src/ci-provenance.js";
import { Store } from "../src/store.js";

test("startup guard rejects missing or swapped maps, mismatched code, untrusted manifest and symlink", (t) => {
  const root=mkdtempSync(join(tmpdir(),"vibe-artifact-"));
  t.after(()=>rmSync(root,{force:true,recursive:true}));
  mkdirSync(join(root,"dist"));
  const file=join(root,"dist/app.mjs"), map=file+".map";
  const js='throw new Error("local");\n//# sourceMappingURL=app.mjs.map\n';
  const good=JSON.stringify({version:3,sources:["../src/app.mts"],mappings:"AAAA"});
  writeFileSync(file,js);writeFileSync(map,good);
  const revision="a".repeat(40), path=join(root,"manifest.json");
  const bytes=execFileSync(process.execPath,["scripts/verify-build-artifacts.js","record",root,revision,"dist/app.mjs"]);
  writeFileSync(path,bytes);
  const pin=createHash("sha256").update(bytes).digest("hex");
  const check=()=>verifyArtifacts(root,revision,path,pin);
  assert.deepEqual(check(),{state:"matched",pairs:1});
  assert.deepEqual(JSON.parse(execFileSync(process.execPath,["scripts/verify-build-artifacts.js","verify",root,revision,path,pin])),
    {state:"matched",pairs:1});
  assert.throws(()=>verifyArtifacts(root,"b".repeat(40),path,pin),/revision/);
  assert.throws(()=>verifyArtifacts(root,revision,path,"b".repeat(64)),/digest/);
  writeFileSync(map,good.replace("AAAA","AAEA"));
  assert.throws(check,/differs/);
  writeFileSync(map,good);writeFileSync(file,js.replace("local","changed"));
  assert.throws(check,/differs/);
  writeFileSync(file,js);rmSync(map);assert.throws(check);
  const other=join(root,"other.map");writeFileSync(other,good);symlinkSync(other,map);
  assert.throws(check,/symlinks/);
  rmSync(map);writeFileSync(map,good);
  writeFileSync(file,js.replace("app.mjs.map","https://elsewhere.invalid/a.map"));
  assert.throws(()=>recordArtifacts(root,revision,["dist/app.mjs"]),/adjacent local/);
});

test("registry reports headroom and rejects growth at capacity without breaking immutable retry", () => {
  const scope={repository:"fixture/project",service:"checkout-api"}, releases=Array.from({length:129},(_,i)=>"r"+i);
  const catalog={services:[scope.service],routes:["/checkout"],releases};
  const store=new Store(":memory:",{catalog});
  try {
    const row=i=>({...scope,release:releases[i],commit:"d".repeat(40),files:[{path:"app.mjs",lines:20}]});
    const add=i=>store.execute(registrationPlan(row(i),scope,catalog),true);
    const current=()=>store.execute(deployRegistryPlan(scope,catalog));
    assert.deepEqual(current(),{used:0,limit:128,remaining:128,archived:0,total:0,storageLimit:4096,storageRemaining:4096,state:"available"});
    for(let i=0;i<128;i++) {
      assert.equal(add(i).duplicate,false);
      if(i===111) assert.deepEqual(current(),{used:112,limit:128,remaining:16,archived:0,total:112,storageLimit:4096,storageRemaining:3984,state:"near_capacity"});
    }
    assert.throws(()=>add(128),{status:429});
    assert.equal(add(0).duplicate,true);
    const activeQuery=deployRegistryPlan(scope,catalog).statements[0];
    const details=store.db.prepare("EXPLAIN QUERY PLAN "+activeQuery[0]).all(...activeQuery[1]);
    assert.ok(details.some(row=>/SEARCH ci_deployments USING PRIMARY KEY/.test(row.detail)));
    assert.ok(!details.some(row=>/SCAN ci_deployments/.test(row.detail)));
    assert.deepEqual(current(),{used:128,limit:128,remaining:0,archived:0,total:128,storageLimit:4096,storageRemaining:3968,state:"full"});
  } finally {store.db.close();}
});
