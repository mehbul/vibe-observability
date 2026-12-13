import test from "node:test";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { createServer } from "node:http";
import { execFile, execFileSync } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { once } from "node:events";
import { promisify } from "node:util";
import { pathToFileURL } from "node:url";
import { fixBinding, matchesFixReport } from "../public/investigation.js";
import { capture, captureSuccess, registerCiDeployment, captureSourceFrame, send } from "../src/sdk.js";
import { startFixtureWorkspace } from "../scripts/fixture-workspace.js";
import { buildManifest } from "../scripts/ci-deployment.js";
import { proveIncident } from "../scripts/prove-incident-fix.js";

test("three real code regressions prove one case each; unprovable and mismatched revisions stay unverified", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "vibe-proof-"));
  t.after(() => rm(root, {recursive:true, force:true}));
  const badDirectory = join(root, "bad"), candidateDirectory = join(root, "candidate");
  const git = (cwd, ...args) => execFileSync("git", ["-C", cwd, ...args], {encoding:"utf8", stdio:["ignore","pipe","pipe"]}).trim();
  git(root,"init",badDirectory);
  git(badDirectory,"config","user.email","fixture@example.invalid");
  git(badDirectory,"config","user.name","Fixture");
  const source = (bad) => `
export function app(path) {
  if(path==="/checkout") return [${bad?502:200}, {count: [2,1].reduce((a,b)=>a${bad?"*":"+"}b,${bad?7:0})}];
  if(path==="/search") return [${bad?503:200}, {ready: ${!bad}}];
  if(path==="/thumbnail") return [${bad?500:200}, {quoted: ${bad?350:35}}];
  return [404, {ready:false}];
}
export function failingFrame() { throw new Error("Fictional sampled fault"); }
`;
  await writeFile(join(badDirectory,"app.mjs"),source(true));
  git(badDirectory,"add","app.mjs"); git(badDirectory,"commit","-m","Known bad");
  const bad = git(badDirectory,"rev-parse","HEAD");
  git(badDirectory,"worktree","add","-b","candidate",candidateDirectory);
  await writeFile(join(candidateDirectory,"app.mjs"),source(false));
  git(candidateDirectory,"add","app.mjs"); git(candidateDirectory,"commit","-m","Candidate");
  const candidate = git(candidateDirectory,"rev-parse","HEAD");

  const serve = async (directory, reported) => {
    const {app} = await import(pathToFileURL(join(directory,"app.mjs")));
    const server = createServer((req,res)=>{
      const [status, body] = app(req.url);
      res.writeHead(status, {"Content-Type":"application/json","X-Vibe-Local-Revision":reported});
      res.end(JSON.stringify(body));
    }).listen(0,"127.0.0.1");
    t.after(() => new Promise(done => server.close(done)));
    await once(server,"listening");
    return server.address().port;
  };
  const [badPort, goodPort, mislabeled] = await Promise.all([
    serve(badDirectory,bad), serve(candidateDirectory,candidate), serve(candidateDirectory,bad),
  ]);
  const role = randomBytes(32).toString("hex");
  const service = "checkout-api", release = "v2.9.0", repository = "fixture/workshop";
  const workspace = await startFixtureWorkspace(join(root,"vibe.sqlite"), {modelEnv:{
    VIBE_DEPLOY_SERVICE:service,VIBE_DEPLOY_REPOSITORY:repository,VIBE_DEPLOY_TOKEN:role,
  }});
  t.after(workspace.close);
  const manifest = buildManifest({checkout:badDirectory,repository,commit:bad,service,release,paths:["app.mjs"]});
  assert.equal((await registerCiDeployment(workspace.url,role,manifest)).duplicate,false);
  const {failingFrame} = await import(pathToFileURL(join(badDirectory,"app.mjs")));
  let frame;
  try { failingFrame(); } catch (error) {
    frame = captureSourceFrame(error,{root:badDirectory,service,release,commit:bad});
  }
  assert.ok(frame);
  async function make(path,field,old,newer,oldStatus) {
    const at = Date.now() - 20_000;
    const common = {service, release, route:path, method:"GET"};
    for (let i=0;i<3;i++) await send(workspace.url,workspace.write,captureSuccess({
      ...common,status:200,durationMs:5,occurredAt:new Date(at+i).toISOString(),
      dimensions:{region:"us-west-2",runtime:"node-24"},
    }));
    let incident;
    for (let i=0;i<3;i++) ({incident} = await send(workspace.url,workspace.write,{
      ...capture({...common,kind:"http_error",status:oldStatus,durationMs:10,sourceFrame:frame,
        dimensions:{region:"us-east-1",runtime:"node-24"}}),
      occurredAt:new Date(at+10+i).toISOString(),
    }));
    const response = await fetch(workspace.url+"/api/v1/incidents/"+incident,{
      headers:{authorization:"Bearer "+workspace.read},
    });
    assert.equal(response.status,200);
    const detail = await response.json();
    const source = detail.sources.find(item => item.ref === "E1");
    assert.equal(source.status,"reported_ci_frame");
    assert.deepEqual(source.location,{path:"app.mjs",line:frame.line});
    assert.ok(detail.comparison.breakdowns.find(row=>row.field==="region").values
      .some(value=>value.value==="us-east-1" && value.failed===3 && value.healthy===0));
    const binding = fixBinding(detail);
    assert.equal(binding.badRevision,bad);
    return {type:"vibe-local-fix-request/v1",binding,
      case:{path,field,reproduces:{status:oldStatus,value:old},fixed:{status:200,value:newer}}};
  }
  const cases = await Promise.all([make("/checkout","count",14,3,502),
    make("/search","ready",false,true,503),make("/thumbnail","quoted",350,35,500)]);
  for(const request of cases) {
    const {binding}=request;
    const r = await proveIncident(request,badPort,goodPort,badDirectory,candidateDirectory);
    assert.equal(r.state,"passed");
    assert.equal(r.candidateRevision,candidate);
    assert.equal(matchesFixReport(r,binding),true);
    assert.equal(matchesFixReport(r,{...binding,evidenceVersion:"e".repeat(64)}),false);
    assert.equal(matchesFixReport({...r,candidate:"different"},binding),false);
    assert.equal(matchesFixReport({...r,rawResponse:"private"},binding),false);
    assert.ok(!JSON.stringify(r).includes('"quoted"'));
  }
  const fixture = join(root,"request.json");
  await writeFile(fixture,JSON.stringify(cases[0]));
  const run = await promisify(execFile)(process.execPath,
    ["scripts/prove-incident-fix.js",fixture,badPort,goodPort,badDirectory,candidateDirectory],
    {encoding:"utf8",timeout:12000});
  const cli = JSON.parse(run.stdout);
  assert.equal(cli.state,"passed");
  assert.equal(matchesFixReport(cli,cases[0].binding),true);
  const unknown = await proveIncident({
    ...cases[0], case:{...cases[0].case,reproduces:{status:502,value:99}},
  },badPort,goodPort,badDirectory,candidateDirectory);
  assert.deepEqual([unknown.state,unknown.baseline,unknown.candidate],["unverified","different","not_run"]);
  const badHeader = await proveIncident(cases[0],badPort,mislabeled,badDirectory,candidateDirectory);
  assert.deepEqual([badHeader.state,badHeader.baseline,badHeader.candidate],["unverified","matched","unverified"]);
  await assert.rejects(proveIncident(cases[0],goodPort,badPort,candidateDirectory,badDirectory),/Known-bad/);
  await writeFile(join(candidateDirectory,"app.mjs"),source(true));
  await assert.rejects(proveIncident(cases[0],badPort,goodPort,badDirectory,candidateDirectory),/clean local/);
});
