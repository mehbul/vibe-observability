# Private Cloudflare staging

Use a dedicated synthetic workspace in an existing Workers Free account. An administrator must designate the account, confirm the plan and available D1 allowance, and authorize the staging changes. Prefer the account’s built-in `workers.dev` namespace, so no custom domain or DNS change is needed. Use an existing Cloudflare Zero Trust Free organization within its allowance. If Zero Trust is not already enabled, pause for the account owner: [Free onboarding asks for payment details](https://developers.cloudflare.com/learning-paths/secure-internet-traffic/initial-setup/create-zero-trust-org/). The read-only `wrangler whoami` check reported no authenticated identity in this environment.

Creating a Worker requires Workers product **Admin**. Deploying to an existing Worker requires **Editor**. D1 creation and migration require **D1 Write**. If a custom domain was explicitly selected instead, attaching it requires **Workers Routes Write** on its zone and a Workers role with Custom Domains access. An Access administrator can manage the Access policy independently. Supply the approved deployment credential through the operator's secure credential mechanism. [Workers roles](https://developers.cloudflare.com/workers/authorization/workers/) · [D1 permissions](https://developers.cloudflare.com/api/d1/methods/create/) · [Access pricing](https://www.cloudflare.com/plans/zero-trust-services/)

## Protect the hostname first

Deploy the new Worker with all hostnames and previews disabled. Then enable [per-Worker Cloudflare Access](https://developers.cloudflare.com/workers/configuration/cloudflare-access/#protect-one-worker) for **All traffic** on this Worker only, without path exceptions or Bypass policies. Never enable account-wide protection. A custom-domain setup may instead use a self-hosted Access application for the entire staging hostname. Allow only the designated human identities. Give command-line probes a time-limited service token under a dedicated **Service Auth** policy. The two Cloudflare Access headers carry the service token and HTTP Authorization carries the separate Vibe token. Keep `run_worker_first: true` and `preview_urls: false` throughout. Leave `workers_dev: false` until Access is in place, and do not add any other entry point. [Access service tokens](https://developers.cloudflare.com/cloudflare-one/access-controls/service-credentials/service-tokens/) · [Worker-first routing](https://developers.cloudflare.com/workers/static-assets/binding/#run_worker_first)

## Prepare the approved account

Run from the reviewed checkout. Set `CLOUDFLARE_ACCOUNT_ID` and the approved credential in the environment. Set `STAGING_HOST` to the exact hostname for the new Worker under the account's [built-in `workers.dev` namespace](https://developers.cloudflare.com/workers/configuration/routing/workers-dev/), unless an explicitly approved custom hostname is being used. These commands create and deploy resources only after explicit staging authorization.

```sh
npm ci --prefix cloudflare --ignore-scripts --no-audit --no-fund
export WRANGLER_SEND_METRICS=false
wrangler=cloudflare/node_modules/.bin/wrangler
config=cloudflare/wrangler.private.json
"$wrangler" whoami
"$wrangler" deploy --config cloudflare/wrangler.json --dry-run --outdir "$(mktemp -d)"
"$wrangler" d1 create vibe-obs-staging
```

Set `STAGING_D1_ID` to the new database UUID. The first deploy keeps all hostname mappings disabled.

```sh
node --input-type=module <<'NODE'
import {readFileSync,writeFileSync} from "node:fs";
const {CLOUDFLARE_ACCOUNT_ID,STAGING_D1_ID}=process.env;
if(!/^[a-f0-9]{32}$/i.test(CLOUDFLARE_ACCOUNT_ID??"") ||
   !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(STAGING_D1_ID??""))
  throw new Error("Set the approved account ID and staging database UUID.");
const cfg=JSON.parse(readFileSync("cloudflare/wrangler.json","utf8"));
cfg.name="vibe-obs-staging";
cfg.account_id=CLOUDFLARE_ACCOUNT_ID;
cfg.workers_dev=false;
cfg.preview_urls=false;
delete cfg.routes;
delete cfg.route;
Object.assign(cfg.d1_databases[0],{database_name:"vibe-obs-staging",database_id:STAGING_D1_ID});
writeFileSync("cloudflare/wrangler.private.json",JSON.stringify(cfg,null,2)+"\n",{flag:"wx",mode:0o600});
NODE
"$wrangler" d1 migrations apply DB --config "$config" --remote
"$wrangler" deploy --config "$config"
"$wrangler" secret put VIBE_READ_TOKEN --config "$config"
"$wrangler" secret put VIBE_INGEST_TOKEN --config "$config"
```

Use distinct randomly generated values in the secret prompts and store them securely. Optionally set `VIBE_OPERATOR_TOKEN` to a third independent secret and `VIBE_SOURCE_MAP_JSON` to a small synthetic map as documented in [source connections](source-connections.md). For a quota exercise, set Wrangler's non-secret `VIBE_DAILY_LIMIT` string to 1–1,000 in the ignored staging configuration; leave enough room for the happy-path probes first. Omit it to use 1,000. Redeploy while leaving Access protection in place. Once per-Worker Access is confirmed for all traffic, enable only the approved hostname. For the no-DNS path, check that the dashboard shows the exact `workers.dev` hostname expected. Set `STAGING_CUSTOM_DOMAIN=1` only for a separately approved, already-protected custom hostname.

```sh
node --input-type=module <<'NODE'
import {readFileSync,writeFileSync} from "node:fs";
const host=process.env.STAGING_HOST;
if(!/^[a-z0-9-]+(?:\.[a-z0-9-]+)+$/i.test(host??""))
  throw new Error("Set the approved Access-protected hostname.");
const path="cloudflare/wrangler.private.json";
const cfg=JSON.parse(readFileSync(path,"utf8"));
if (process.env.STAGING_CUSTOM_DOMAIN === "1") {
  cfg.workers_dev=false;
  cfg.routes=[{pattern:host,custom_domain:true}];
} else {
  if (!/^vibe-obs-staging\.[a-z0-9-]+\.workers\.dev$/i.test(host))
    throw new Error("Set STAGING_HOST to the exact protected workers.dev hostname.");
  cfg.workers_dev=true;
  delete cfg.routes;
  delete cfg.route;
}
cfg.preview_urls=false;
writeFileSync(path,JSON.stringify(cfg,null,2)+"\n");
NODE
"$wrangler" deploy --config "$config"
"$wrangler" deployments list --config "$config"
```

## Verify both credential layers

Load `STAGING_ACCESS_ID`, `STAGING_ACCESS_SECRET`, `VIBE_READ_TOKEN` and `VIBE_INGEST_TOKEN` from secure storage. The probe disables redirects and sends only generated data.

Before any synthetic write, run the read-only access preflight from the reviewed checkout after the approved hostname and both credential layers are in place:

```sh
node scripts/check-staging-access.js --origin "https://$STAGING_HOST"
```

It checks the workspace, two static assets and the incident API with no credentials, a Vibe reader alone, Access alone, Access plus ingest, and Access plus reader. It stops if a forbidden read succeeds, never follows redirects, and does not print credentials or response bodies. Passing this check does not establish tenant isolation, ingestion, durability, or launch readiness; continue the synthetic rehearsal below.

```sh
node --input-type=module <<'NODE'
import assert from "node:assert/strict";
import {example} from "./scripts/otel-sample.js";
const {STAGING_HOST,STAGING_ACCESS_ID,STAGING_ACCESS_SECRET,VIBE_READ_TOKEN,VIBE_INGEST_TOKEN,VIBE_OPERATOR_TOKEN}=process.env;
assert.match(STAGING_HOST,/^[a-z0-9-]+(?:\.[a-z0-9-]+)+$/i);
assert([STAGING_ACCESS_ID,STAGING_ACCESS_SECRET,VIBE_READ_TOKEN,VIBE_INGEST_TOKEN].every(Boolean));
const gate={"CF-Access-Client-Id":STAGING_ACCESS_ID,"CF-Access-Client-Secret":STAGING_ACCESS_SECRET};
const read={Authorization:"Bearer "+VIBE_READ_TOKEN};
const write={Authorization:"Bearer "+VIBE_INGEST_TOKEN};
const call=(path,headers,body)=>fetch("https://"+STAGING_HOST+path,{
  redirect:"manual",signal:AbortSignal.timeout(10000),
  method:body===undefined?"GET":"POST",
  headers:body===undefined?headers:{...headers,"Content-Type":"application/json"},
  body:body===undefined?undefined:JSON.stringify(body),
});
const status=async(...args)=>{
  const result=await call(...args);
  await result.body?.cancel();
  return result.status;
};
const blocked=code=>[302,303,307,401,403].includes(code);
for(const path of ["/","/index.html","/app.js","/style.css","/investigation.js","/api/v1/incidents"]){
  assert(blocked(await status(path,read)));
  assert.equal(await status(path,gate),401);
  assert.equal(await status(path,{...gate,...write}),401);
}
for(const path of ["/api/v1/events","/api/v1/signals","/v1/traces","/v1/logs"]){
  assert(blocked(await status(path,write,{})));
  assert.equal(await status(path,{...gate,...read},{}),401);
}
const sample=example();
for(const signal of ["traces","logs","traces","logs"]){
  const r=await call("/v1/"+signal,{...gate,...write},sample[signal]);
  assert.equal(r.status,200);
  assert.deepEqual(await r.json(),{});
}
const headers={...gate,...read};
const index=await call("/api/v1/incidents?q=http_error",headers).then(r=>r.json());
const id=index.incidents[0]?.id;
assert.match(id,/^[a-f0-9]{24}$/);
for(const suffix of ["","/bundle"]){
  assert.equal(await status("/api/v1/incidents/"+id+suffix,gate),401);
  assert.equal(await status("/api/v1/incidents/"+id+suffix,headers),200);
}
const detail=await call("/api/v1/incidents/"+id,headers).then(r=>r.json());
assert(detail.context.some(e=>e.ref==="L1") && detail.context.some(e=>e.ref==="S1"));
assert.match(detail.evidenceVersion,/^[a-f0-9]{64}$/);
assert.equal(await status("/api/v1/incidents/"+id,{
  ...headers,"Vibe-Evidence-Version":detail.evidenceVersion,
}),200);
if (VIBE_OPERATOR_TOKEN) {
  const actionPath="/api/v1/incidents/"+id+"/status";
  const operator={...gate,Authorization:"Bearer "+VIBE_OPERATOR_TOKEN,"X-Vibe-Operator":"1"};
  const action=(current,status)=>({status,revision:current.revision,anchor:current.anchor});
  assert.equal(detail.lifecycle.status,"open","Use a fresh synthetic staging incident");
  const resolve=action(detail.lifecycle,"resolved");
  assert.equal(await status(actionPath,{...headers,"X-Vibe-Operator":"1"},resolve),401);
  assert.equal(await status(actionPath,operator,resolve),200);
  const reread=await call("/api/v1/incidents/"+id,headers).then(r=>r.json());
  assert.equal(reread.lifecycle.status,"resolved");
  assert.equal(await status(actionPath,operator,action(reread.lifecycle,"open")),200);
  const reopened=await call("/api/v1/incidents/"+id,headers).then(r=>r.json());
  assert.equal(reopened.lifecycle.status,"open");
}
console.log("Private stage passed ingress, role scope, OTLP retry and evidence checks.");
NODE
```

Record the deployed version, measure D1 usage during the bounded synthetic probe, and verify the scheduled sweep. The [daily free-tier D1 allowance is account-wide](https://developers.cloudflare.com/changelog/post/2026-09-01-d1-free-tier-limit-enforcement/). A dedicated database isolates staging data, not quota consumption. Verify the app-level limit with a low staging-only setting, and do not deliberately exhaust the account’s provider quota. Confirm that the browser requires both the Access login and the Vibe reader credential.

## Roll back or close staging

Keep Access protection in place. On a first deployment without a known-good previous version, block ingestion and disable the staging hostname (`workers_dev: false` and no custom route). For a later code-only rollback, use the previous Worker version with a compatible schema.

```sh
"$wrangler" deployments list --config "$config"
"$wrangler" d1 time-travel info vibe-obs-staging --config "$config"
"$wrangler" rollback "$STAGING_PREVIOUS_VERSION" --config "$config"
```

Record the D1 bookmark before migration. Worker rollback does not undo a database migration. If a schema change is incompatible, suspend ingestion and retain a protected export. An authorized operator may restore the staging database using the following command. This replaces database state and discards later writes.

```sh
"$wrangler" d1 time-travel restore vibe-obs-staging --bookmark "$STAGING_D1_BOOKMARK" --config "$config"
```

Verify the compatible version and database together before reopening traffic, then revoke temporary service tokens and remove the staging hostname when the exercise ends. [Worker rollback](https://developers.cloudflare.com/workers/versions-and-deployments/rollbacks/) · [D1 Time Travel](https://developers.cloudflare.com/d1/reference/time-travel/)
