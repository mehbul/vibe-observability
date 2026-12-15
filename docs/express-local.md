# Rehearse a real Express 5 regression on localhost

Use this with an existing Express 5 app and one explicitly chosen route. Across the integration, Vibe never needs request bodies, URL parameters, headers, error messages or raw stacks. No dependency is installed in the app by the guide. It creates a fresh private local workspace kit and makes no source edits, commits, deployments or hosted calls.

## 1. Choose preload or the manual probe

**Preload (no app code changes).** Use a clean Git checkout, an installed
Express 5 dependency, and an installed router version of 2.3.x. That is the
router resolved by the app's actual Express installation, not just the version
range in its package manifest. [Express's tracing channels](https://expressjs.com/en/blog/2026-11-17-express-tracing-channels/)
supply the events. Vibe does not patch Express, change the lockfile, or require
a new app commit. Bind the app to loopback. Use the app's real tracked Node
entrypoint, not a development runner or bundled server with its own router.

This path observes one approved method and route. A parameterized leaf such as
`/orders/:id` is supported; use an exact literal prefix for a mounted route
such as `/shop/orders/:id`. Do not use dynamic mount templates, wildcard
patterns or regex routes. Only the approved template leaves the app. Errors
that occur before an opted-in route handler, handled errors that finish as 2xx,
and status-only 5xx do not create an incident. Multiple error origins for the
same failed request can retain the incident without claiming a source line.
Startup checks the clean Git revision; a reported frame is not runtime
attestation or a root-cause claim. Do not edit the running checkout.

**Manual fallback.** If your lockfile resolves an unsupported router or your
Node launcher doesn't support a direct preload, add one explicit route probe:

In your app's local Node 24 checkout, import the probe from the Vibe checkout. For ES modules:

```js
import { expressProbeFromEnv } from "/absolute/path/to/vibe-observability/src/express-local.js";

const probe = expressProbeFromEnv();
app.get("/orders/:id", probe.begin, existingOrdersHandler, probe.onError);
```

For CommonJS use a dynamic `import()` inside your async local bootstrap. Preserve your normal Express error handler after the routes. If the route is under a mounted router, use that router's relative path in code, but pass its **full mount plus route template** to the guide. Commit the reviewed wiring **locally** before preparing the kit. Don't ship this example as production middleware; use a local app listener bound to `127.0.0.1`.

The probe observes synchronous throws and rejected promises that [Express 5 forwards to error handling](https://expressjs.com/en/guide/error-handling/). It records a final 5xx only when the opted-in method and route pass through the error handler and the response finishes. It doesn't alter the reply, it doesn't monitor all routes, and it doesn't capture errors before the probe, 4xx, explicit status-only failures or abandoned responses. The request doesn't wait for telemetry; the one-sender in-memory queue can drop bursts and isn't suitable as a production transport. `probe.receipt()` provides only local counts and the latest opaque incident ID for debugging.

## 2. Prepare, start, register

Set `VIBE` to your Vibe checkout and `APP` to your clean Express app checkout. Pick an **unused private kit path outside the app** and a free workspace port. Review a shortlist of source files for the route, including directly relevant helpers; you do not need to know which one throws or what line. Repeat `--file` for up to 16 tracked JS/TS files. Wildcards, untracked files and automatic crawling are not supported. From a shell:

```sh
node "$VIBE/scripts/guide-express.js" prepare \
  --checkout "$APP" --out "$KIT" --repository your-org/your-app \
  --service orders --release rehearsal-1 --route /orders/:id \
  --file src/orders.js --file src/availability.js --port 3000 --instrumentation preload
node --env-file="$KIT/workspace.env" "$VIBE/src/server.js"
```

In a second terminal:

```sh
node "$VIBE/scripts/guide-express.js" register "$KIT"
node --env-file="$KIT/app.env" --import "$VIBE/src/express-preload.js" "$APP/path-to-local-entry.js"
```

For the manual fallback, omit `--instrumentation preload` at preparation and omit `--import "$VIBE/src/express-preload.js"` at launch. Do not run both instruments.

Adapt the last command to the application's normal local startup entry. The guide takes the app Git HEAD, reads the selected tracked blob, bounds its line count and writes a CI manifest. It makes new ingest, deploy and reader credentials and keeps them separate. Never commit the kit. It only works with the explicitly configured Vibe loopback URL and is intentionally separate from any deployed workspace or hosted credential.

## 3. Verify the reported line, then the fix

Trigger one known safe failure in the local application. Run:

```sh
node "$VIBE/scripts/guide-express.js" discover "$KIT"
```

Discovery requires one incident in the fresh workspace. It matches E1 to the route, service and release, validates the source within the registered Git manifest and rereads the pinned evidence. The result is for your private terminal: it prints the selected relative file, line and commit, but not raw telemetry, a request or a stack. It distinguishes **received but commit-only**, a location/revision mismatch, and a source location within the reviewed files. An omitted helper stays commit-only rather than pointing at the router or guessing. A status-only 503 is not an observed thrown error and this probe won't report it.

For a one-file kit and an already known answer, `check "$KIT" EXPECTED_SOURCE_LINE` still verifies that exact line. For broader workspaces use the [incident-ID checker](first-app-check.md). Open the private workspace, preview the agent brief and use the [reviewed bad-vs-candidate case](local-fix-verification.md) against two clean localhost checkouts. A reported frame is not proof of cause or of a fix.

[Sentry's Express integration](https://docs.sentry.io/platforms/javascript/guides/express/) instruments routes and middleware automatically. The Vibe rehearsal is intentionally narrower: an operator chooses one route and a small set of tracked files; no remote provider, repo-wide crawling, or automatic production instrumentation is required.

## If setup doesn't reach an incident

Run [the read-only setup health check](setup-health.md) anytime after preparing the kit:

```sh
node "$VIBE/scripts/guide-express.js" doctor "$KIT"
```

It separates kit configuration, localhost workspace/reader access, registration,
a retained matching failure, and pinned source evidence. It does not generate
a test request or use your ingest or deploy credential over the network.

## Verification

The CI fixture uses installed Express 5.2.1/router 2.3.0 with a mounted
parameterized route. It starts the existing app unchanged, follows a rejected
promise to an approved helper line, and checks the result against the private
workspace on localhost. An omitted helper or replaced error stays commit-only.
Other methods/routes, a recovered 200 and a status-only 503 produce no incident.
Changed Git revisions, dirty checkouts, unsupported routers and production-mode
launches are refused. The fixture is not a cold-developer trial.

Install test-only dependencies and run it locally:

```sh
npm ci --prefix test/express-deps --ignore-scripts --no-audit --no-fund
node --test test/express-preload.test.js
```

## Two manual-probe example-app trials

The benchmark adapts two [existing official Express examples](https://expressjs.com/en/starter/examples/) from [Express 5.2.1, exact upstream commit](https://github.com/expressjs/express/tree/dbac741a49a5a64336b70c06e85c2e2706e36336/examples): Hello World and Multi-router. It reads only their named Git blobs and makes disposable, local copies. The copies add one known regression each (synchronous throw vs rejected promise), a JSON response contract, and the scoped probe. It doesn't export raw data or alter upstream. The generated local commit references are not published GitHub links.

| Local trial | Reported line | Wrong expected build | Bad / fixed case | Wrong served revision |
| --- | --- | --- | --- | --- |
| Hello World, adapted `GET /hello` | `index.js:9`, verified | Rejected | 503 / 200, proof passed | Unverified |
| Multi-router, `GET /api/v1/users` | `controllers/availability.js:3`, reported without a line argument | Rejected | 503 / 200, proof passed | Unverified |

Re-run (requires a reviewed copy of the exact upstream tag and an installed Express 5.2.1 package, supplied explicitly; the benchmark itself does not install or download):

```sh
node scripts/benchmark-express.js /path/to/pinned-express-checkout /path/to/node_modules/express
```

The benchmark reports receipt, first source result and actual fix proof separately, from fixture setup after dependencies are available. A sample run took about 1.09 / 1.59 / 1.66 seconds for Hello World and 0.69 / 0.93 / 0.97 seconds for Multi-router. The helper-omitted control accepted the incident but returned commit-only and no line. These are **automated runs on adapted examples**, not cold-developer timing, adoption, production validation or a head-to-head benchmark. A developer supplied only with the route and symptom is still a useful independent next test.
