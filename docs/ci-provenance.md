# From a deployed Git revision to a reported exception line

Opt in to recording an immutable release manifest after a **successful deployment**. An instrumented Node service can then report the first V8 stack frame of an actual exception without sending its message, stack, absolute path or arbitrary file URL. Vibe links to a line only if the reported file key matches a file in that release manifest and its line is in range. No GitHub account, API call, source fetch or AI provider is needed by the workspace.

## 1. Set one narrow deployment identity

On the private Node workspace or local Worker, configure:

| Setting | Value |
| --- | --- |
| `VIBE_DEPLOY_SERVICE` | One existing catalog service, e.g. `checkout-api` |
| `VIBE_DEPLOY_REPOSITORY` | Trusted GitHub `owner/repository`, e.g. `example/checkout` |
| `VIBE_DEPLOY_TOKEN` | A separately generated 32–256 character secret shared **only** with the trusted release job |

For staging use separate `VIBE_STAGING_DEPLOY_*` settings, a different token, the staging DB and the endpoint ending in `/env/staging/`. The deploy bearer cannot read incidents, ingest failures, resolve issues or update a registration. Readers, ingest clients and incident operators cannot register a deployment. No credential is enabled by default; do not share any credentials between roles or environments. Node applies migration 012 on startup; for a disposable Wrangler workspace first apply the checked-in migrations with **local** D1. No production workflow, hosted secret or environment is created by this feature.

## 2. Register the revision that was actually shipped

Use a trusted checkout of the **application** at the deployed revision. Select up to 32 JS/TS sources (including emitted JS if it is tracked and shipped unchanged). The helper reads these exact Git blobs, not uncommitted working files. It rejects non-regular blob entries, dependency paths, unexpected extensions, oversized or binary files, and a different checkout HEAD. Application releases must already exist in the environment's catalog. Use immutable release labels.

Optional snippet for a **protected, successful** GitHub Actions release job; not a workflow to run on pull requests. The runner must be able to reach the configured workspace privately. Keep the Vibe helper on a trusted, pinned local checkout, not in code controlled by a pull request. The job itself must establish that the deployed artifact corresponds to `GITHUB_SHA`; Vibe does not verify signatures or contact the deployment provider.

```yaml
# After deploying this same revision, with the application checked out into GITHUB_WORKSPACE:
- name: Register shipped checkout revision
  if: success()
  env:
    VIBE_DEPLOY_TOKEN: ${{ secrets.VIBE_CHECKOUT_DEPLOY_TOKEN }}
    VIBE_ENDPOINT: ${{ vars.VIBE_WORKSPACE_URL }}
    RELEASE_LABEL: ${{ vars.CHECKOUT_RELEASE_LABEL }}
  run: |
    node "$VIBE_TOOLS/scripts/ci-deployment.js" --register checkout-api "$RELEASE_LABEL" src/checkout.mjs
```

`VIBE_TOOLS` is the trusted path to the Vibe repository. Set `RELEASE_LABEL` to the exact version embedded in the shipped application (use a trusted release output in real CI). Use `--print` instead of `--register` to inspect a manifest **without sending it**. For other CI systems supply `GITHUB_WORKSPACE`, `GITHUB_REPOSITORY`, and the full 40-character lowercase `GITHUB_SHA` explicitly. To remain entirely local, point `VIBE_ENDPOINT` to a loopback workspace; do not configure credentials on a public CI runner just to try the example.

The standalone endpoint is `POST /api/v1/ci/deployments` with JSON `{service,release,repository,commit,files:[{path,lines}]}` and a deploy bearer. The first registration returns 201, an identical retry returns 200, and a conflicting registration returns 409 without changing the first one. Manifests are bounded to 32 approved paths per release and 8 KiB per request. They include private filenames, repo names, commits and line counts, not source contents; protect workspace backups accordingly. The deployment timestamp/rollout signal is separate: keep reporting actual deployment markers via the normal signal path.

### Rotate the active release catalog

Up to 128 release labels can be active for the configured service. The private inbox footer and reader-authorized `deploymentRegistry` response show active slots, archived entries and total storage. The dashboard warns near active or stored capacity.

1. Back up the workspace. Keep labels in the catalog while any producer still sends their requests, logs, or deployment markers. In particular, keep both the current label and the preceding label until the deploy and comparison window no longer needs fresh telemetry for either.
2. Add the new label and remove only labels that should no longer be admitted. On Node change the file named by `VIBE_CATALOG` and restart against the same SQLite file. On Workers change the bundled catalog in the next normal Worker release; retain the same D1 database and deploy trust scope. Keep separately scoped catalogs and databases independent.
3. Register the new manifest with the normal CI credential. Removed labels free active slots immediately. Their complete manifests remain in the same database, so retained incidents still resolve to their original SHA/file, and existing evidence pins are not changed by rotation alone. Identical registration retries still succeed even if a label is no longer in the catalog. Never rebind a label, even if you re-add it later.

Archiving is logical, not a source export, telemetry purge, or backup. Rows outside the configured service and current release catalog still count against storage. There is no overwrite or delete API. The workspace retains up to 4,096 manifests total (active plus archived); at four distinct releases per day that is about 2.8 years, not a Cloudflare provider limit. Near that hard ceiling, export a private backup and plan a separate replacement workspace rather than deleting old bindings. At the ceiling, new registrations fail with 429 but historical links and exact retries still work. Apply migration `014-ci-registry-capacity.sql` before starting the new app against an existing database; Node applies it at startup. This migration preserves historical manifests and backfills the usage counter. A local D1 cost check with the full 128-label allowlist measured 258 rows read for the summary, unchanged after inserting 4,000 archived manifests.

## 3. Capture a minimized frame from your own Node service

```js
import { capture, captureSourceFrame, send } from "./vibe/src/sdk.js";

try {
  await checkout();
} catch (error) {
  // These values come from trusted application/deployment configuration.
  const scope = {root: APP_ROOT, service: "checkout-api", release: APP_VERSION, commit: BUILD_SHA};
  const sourceFrame = captureSourceFrame(error, scope);
  const failure = capture({ service:scope.service, release:scope.release,
    method:"POST", route:"/checkout", kind:"http_error", status:502, durationMs, sourceFrame });
  await send(VIBE_ENDPOINT, VIBE_INGEST_TOKEN, failure);
  throw error;
}
```

Only use a native, unmodified server-side error; never wrap a browser/user-submitted stack as trusted instrumentation. `APP_ROOT` must be the absolute deployed repository root. The helper considers only the top Node/V8 frame on a POSIX path. A recognized path becomes a SHA-256 file key scoped to service, release and deployed commit, plus the reported positive line. The raw stack, message, function, column and filesystem root stay in the app. For compiled TypeScript, use the artifact check below before trusting mapped positions. OTLP exception text, remote source maps and inline/eval frames are **not** supported by this Node capture helper. For same-origin Chromium and trusted TypeScript builds, use the separate [browser source-map helper](./browser-source-maps.md).

Only a successful intake-time match stores an approved manifest index and line (no raw key/path on the event). Register before serving traffic if first-request coverage matters: unmatched historical frames are never backfilled. The private incident, pinned agent handoff and UI show **reported stack frame matched** and an immutable GitHub file/line when available. The link authenticates the release/file association, **not** code execution, rollout completion, who sent a failure, or cause; the reported position still depends on trustworthy application instrumentation. Missing, foreign or out-of-range frames get at most the registered **commit**, never a guessed file. An unregistered release with no operator mapping is explicitly unknown. CI registrations take priority over manual file heuristics for the same release. If a manual mapping disagrees on repository or SHA, both source links are withheld. Existing operator-only mappings retain their prior behavior. Redacted offline evidence never includes the repo, commit, filename, key or line.

## Compiled Node services: check the deployed files and maps

For a Node service with local maps, register the **original tracked**
TypeScript file. Build once in the trusted release job and keep the emitted
JavaScript and its adjacent external `.map` together. Run Node with
[`--enable-source-maps`](https://nodejs.org/download/release/v24.12.0/docs/api/cli.html#--enable-source-maps).
A disposable TypeScript checkout verified that Node can report the original
tracked line to Vibe. Missing maps or a frame from another reported revision
produce only the registered commit, not a source line.

A stale map paired with the old claimed revision is different: **unguarded
Node can still report a different, valid-looking original line.** Use the
opt-in artifact check to stop startup when a listed file or its map differs
from the trusted build output. Sentry's [source-map troubleshooting and
artifact matching](https://docs.sentry.io/platforms/javascript/guides/node/sourcemaps/troubleshooting_js/)
is the competitor reference. Vibe's check does not upload maps or perform
general symbolication.

```sh
# Trusted build job: run once after compiling the exact commit.
node "$VIBE_TOOLS/scripts/verify-build-artifacts.js" record \
  "$APP_ROOT" "$BUILD_SHA" dist/checkout.mjs > vibe-build-artifacts.json
sha256sum vibe-build-artifacts.json

# Store the resulting digest in protected release metadata separate from
# the artifact, then enforce verification before executing the local app.
node "$VIBE_TOOLS/scripts/verify-build-artifacts.js" verify \
  "$APP_ROOT" "$BUILD_SHA" "$APP_ROOT/vibe-build-artifacts.json" "$MANIFEST_DIGEST" &&
  exec node --enable-source-maps "$APP_ROOT/dist/checkout.mjs"
```

This covers only the 1–16 allowlisted local JavaScript/map pairs, up to 2 MiB
per file. List the emitted files whose application frames you will trust.
The guard expects the pinned manifest digest and build SHA from trusted
release metadata, refuses missing or swapped bytes, and performs no network
IO. It does not establish that the compiler generated a correct map in the
first place, attest which code ran, or monitor filesystem changes after
startup. Keep the verified build directory immutable. The application
should omit frame reporting if it cannot keep these assumptions.

To reproduce with a disposable service, use a trusted TypeScript 5.9.3
compiler and run `node test/compiled-source-map-smoke.mjs /absolute/path/to/tsc`.
It tests matching, missing, cross-revision, stale and restored maps against a
fresh localhost workspace. Regular `npm test` covers the guard without
adding a dependency on TypeScript.

## Verify without deploying

`node --test test/ci-provenance.test.js` creates a temporary Git checkout, throws a real synthetic error on line 2, and sends it to a localhost workspace. It checks the immutable link, role/environment separation, conflict rejection, missing/wrong SHA or invalid line, restart, evidence pins and redaction. With the pinned Wrangler dependencies installed under `cloudflare/` and the test suite's Python Playwright dependency, `python3 test/worker_ci_provenance.py` runs the same Git/error scenario against local Workers and D1. Neither opens GitHub, publishes code nor provisions a hosted resource.
