# Rehearse a real Express 5 regression on localhost

Use this with an existing Express 5 app and one explicitly chosen route. Across the integration, Vibe never needs request bodies, URL parameters, headers, error messages or raw stacks. No dependency is installed in the app by the guide. It creates a fresh private local workspace kit and makes no source edits, commits, deployments or hosted calls.

## 1. Add one route probe

In your app's local Node 24 checkout, import the probe from the Vibe checkout. For ES modules:

```js
import { expressProbeFromEnv } from "/absolute/path/to/vibe-observability/src/express-local.js";

const probe = expressProbeFromEnv();
app.get("/orders/:id", probe.begin, existingOrdersHandler, probe.onError);
```

For CommonJS use a dynamic `import()` inside your async local bootstrap. Preserve your normal Express error handler after the routes. If the route is under a mounted router, use that router's relative path in code, but pass its **full mount plus route template** to the guide. Commit the reviewed wiring **locally** before preparing the kit. Don't ship this example as production middleware; use a local app listener bound to `127.0.0.1`.

The probe observes synchronous throws and rejected promises that [Express 5 forwards to error handling](https://expressjs.com/en/guide/error-handling/). It records a final 5xx only when the opted-in method and route pass through the error handler and the response finishes. It doesn't alter the reply, it doesn't monitor all routes, and it doesn't capture errors before the probe, 4xx, explicit status-only failures or abandoned responses. The request doesn't wait for telemetry; the one-sender in-memory queue can drop bursts and isn't suitable as a production transport. `probe.receipt()` provides only local counts and the latest opaque incident ID for debugging.

## 2. Prepare, start, register

Set `VIBE` to your Vibe checkout and `APP` to your clean Express app checkout. Pick an **unused private kit path outside the app** and a free workspace port. Use the expected original source file (where the test failure actually throws), not a generated bundle. From a shell:

```sh
node "$VIBE/scripts/guide-express.js" prepare \
  --checkout "$APP" --out "$KIT" --repository your-org/your-app \
  --service orders --release rehearsal-1 --route /orders/:id \
  --file src/orders.js --port 3000
node --env-file="$KIT/workspace.env" "$VIBE/src/server.js"
```

In a second terminal:

```sh
node "$VIBE/scripts/guide-express.js" register "$KIT"
node --env-file="$KIT/app.env" "$APP/path-to-local-entry.js"
```

Adapt the last command to the application's normal local startup entry. The guide takes the app Git HEAD, reads the selected tracked blob, bounds its line count and writes a CI manifest. It makes new ingest, deploy and reader credentials and keeps them separate. Never commit the kit. It only works with the explicitly configured Vibe loopback URL and is intentionally separate from any deployed workspace or hosted credential.

## 3. Verify the reported line, then the fix

Trigger one known safe failure in the local application. Run:

```sh
node "$VIBE/scripts/guide-express.js" check "$KIT" EXPECTED_SOURCE_LINE
```

The checker requires one incident in the fresh local workspace and validates the latest reported file and line against the kit manifest; if evidence is missing or the build is wrong, it won't pass. It prints a small JSON result without raw incident data. For broader workspaces use the [incident-ID checker](first-app-check.md) instead. Then open the private workspace with its reader credential, preview the agent brief and use the [reviewed bad-vs-candidate case](local-fix-verification.md) against two clean localhost checkouts. A verified reported frame is not a proof of root cause.

## Two example-app trials

The benchmark adapts two [existing official Express examples](https://expressjs.com/en/starter/examples/) from [Express 5.2.1, exact upstream commit](https://github.com/expressjs/express/tree/dbac741a49a5a64336b70c06e85c2e2706e36336/examples): Hello World and Multi-router. It reads only their named Git blobs and makes disposable, local copies. The copies add one known regression each (synchronous throw vs rejected promise), a JSON response contract, and the scoped probe. It doesn't export raw data or alter upstream. The generated local commit references are not published GitHub links.

| Local trial | Reported line | Wrong expected build | Bad / fixed case | Wrong served revision |
| --- | --- | --- | --- | --- |
| Hello World, adapted `GET /hello` | `index.js:9`, verified | Rejected | 503 / 200, proof passed | Unverified |
| Multi-router, `GET /api/v1/users` | `controllers/api_v1.js:13`, verified | Rejected | 503 / 200, proof passed | Unverified |

Re-run (requires a reviewed copy of the exact upstream tag and an installed Express 5.2.1 package, supplied explicitly; the benchmark itself does not install or download):

```sh
node scripts/benchmark-express.js /path/to/pinned-express-checkout /path/to/node_modules/express
```

An example automated run reached first correct source verification in about 1.49 s and 1.13 s after dependency setup, including fixture checkouts, kit creation, local workspace startup and a request. This is **machine time on adapted official examples**, not installation time for a developer, independently observed adoption, or production validation. The next product test is a developer onboarding an existing service without help, using only an approved synthetic failure.
