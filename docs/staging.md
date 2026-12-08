# Private Cloudflare staging

Use a dedicated synthetic workspace in an existing Workers Free account. An administrator must identify the account and an unused hostname in a Cloudflare-managed zone, confirm the plan and available D1 allowance, and authorize the staging changes. Use an existing Cloudflare Access Free organization within its allowance. An existing domain and plan avoid buying resources. The read-only `wrangler whoami` check reported no authenticated identity in this environment.

Creating a Worker requires Workers product **Admin**. Deploying to an existing Worker requires **Editor**. D1 creation and migration require **D1 Write**. Attaching the custom domain requires **Workers Routes Write** on its zone and a Workers role with Custom Domains access. An Access administrator can manage the Access policy independently. Supply the approved deployment credential through the operator's secure credential mechanism. [Workers roles](https://developers.cloudflare.com/workers/authorization/workers/) · [D1 permissions](https://developers.cloudflare.com/api/d1/methods/create/) · [Access pricing](https://www.cloudflare.com/plans/zero-trust-services/)

## Protect the hostname first

Create a self-hosted Access application for the entire staging hostname, without path exceptions or Bypass policies. Allow only the designated human identities. Give command-line probes a time-limited service token under a dedicated **Service Auth** policy. The two Cloudflare Access headers carry the service token and HTTP Authorization carries the separate Vibe token. Keep `run_worker_first: true`, `workers_dev: false` and `preview_urls: false` so all assets pass through Vibe's auth guard and the Access hostname is the only entry. [Access service tokens](https://developers.cloudflare.com/cloudflare-one/access-controls/service-credentials/service-tokens/) · [Worker-first routing](https://developers.cloudflare.com/workers/static-assets/binding/#run_worker_first)

## Prepare the approved account

Run from the reviewed checkout. Set `CLOUDFLARE_ACCOUNT_ID`, `STAGING_HOST` and the approved credential in the environment. These commands create and deploy resources only after explicit staging authorization.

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
Object.assign(cfg.d1_databases[0],{database_name:"vibe-obs-staging",database_id:STAGING_D1_ID});
writeFileSync("cloudflare/wrangler.private.json",JSON.stringify(cfg,null,2)+"\n",{flag:"wx",mode:0o600});
NODE
"$wrangler" d1 migrations apply DB --config "$config" --remote
"$wrangler" deploy --config "$config"
"$wrangler" secret put VIBE_READ_TOKEN --config "$config"
"$wrangler" secret put VIBE_INGEST_TOKEN --config "$config"
```

Use distinct randomly generated values in the secret prompts and store them securely. Once Access covers the whole hostname, attach the route.

```sh
node --input-type=module <<'NODE'
import {readFileSync,writeFileSync} from "node:fs";
const host=process.env.STAGING_HOST;
if(!/^[a-z0-9-]+(?:\.[a-z0-9-]+)+$/i.test(host??""))
  throw new Error("Set the approved Access-protected hostname.");
const path="cloudflare/wrangler.private.json";
const cfg=JSON.parse(readFileSync(path,"utf8"));
cfg.routes=[{pattern:host,custom_domain:true}];
writeFileSync(path,JSON.stringify(cfg,null,2)+"\n");
NODE
"$wrangler" deploy --config "$config"
"$wrangler" deployments list --config "$config"
```

## Verify both credential layers

Load `STAGING_ACCESS_ID`, `STAGING_ACCESS_SECRET`, `VIBE_READ_TOKEN` and `VIBE_INGEST_TOKEN` from secure storage. The probe disables redirects and sends only generated data.

```sh
node --input-type=module <<'NODE'
import assert from "node:assert/strict";
import {example} from "./scripts/otel-sample.js";
const {STAGING_HOST,STAGING_ACCESS_ID,STAGING_ACCESS_SECRET,VIBE_READ_TOKEN,VIBE_INGEST_TOKEN}=process.env;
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
console.log("Private stage passed ingress, role scope, OTLP retry and evidence checks.");
NODE
```

Record the deployed version and monitor D1 usage and the scheduled sweep. Confirm that the browser requires both the Access login and the Vibe reader credential.

## Roll back or close staging

Keep Access protection in place. On a first deployment without a known-good previous version, block ingestion and detach the staging hostname. For a later code-only rollback, use the previous Worker version with a compatible schema.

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
