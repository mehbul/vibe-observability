# Find the original TypeScript line for a browser failure

Vibe can match the first generated Chromium/V8 frame in a **same-origin TypeScript build** to a tracked source line. Unlike artifact upload and server symbolication in [Sentry's JavaScript source-map workflow](https://docs.sentry.io/platforms/javascript/sourcemaps/), Vibe keeps maps in the application backend and sends only the existing minimized frame to the private workspace. No new public endpoint, database migration, Vibe browser credential, third-party SDK or map fetch is needed.

## Build and pin the exact deployment

Use a trusted checkout and an external, adjacent TypeScript version 3 map with inline **source contents**, not an inline map. The map and source contents must not be exposed by the web server. A browser can report the deployed JavaScript's position without seeing its map:

```sh
tsc --target ES2022 --module ES2022 --sourceMap --inlineSources \
  --rootDir src --outDir dist src/checkout.ts
node "$VIBE_TOOLS/scripts/verify-build-artifacts.js" record \
  "$APP_ROOT" "$BUILD_SHA" dist/checkout.js > browser-artifacts.json
sha256sum browser-artifacts.json
```

Pin that manifest digest in protected release metadata. Pass the same digest as a **public build identifier** to the page (for example, in a deployment-generated HTML script tag), outside the recorded JS to avoid a self-reference. Do not put credentials or the manifest itself in the page. Scope each deployed asset URL to its revision so a previous page cannot accidentally load a newer asset under the same URL. For this example the application may serve `dist/checkout.js` from `/builds/BUILD_SHA/dist/checkout.js` and must deny `.map` requests. Keep the backend's private checkout, manifest and build files read-only.

Use [CI provenance](./ci-provenance.md) to register the service/release and approved original sources (`src/checkout.ts`), not the generated JavaScript. Enable that registration before traffic; earlier events are not backfilled.

## Capture a hint in the browser

```js
import { captureBrowserFrame } from "./browser-frame.js";

// The app supplies these values through trusted build configuration.
const hint = captureBrowserFrame(error, {
  assetBase: new URL("/builds/" + buildSha + "/", location.href).href,
  assets: ["dist/checkout.js"],
  buildDigest,
});
```

Ship `src/browser-frame.js` with your browser code. On a matching first frame the helper returns only `{asset,line,column,buildDigest}`. It sends nothing by itself. Never send the raw stack, exception message, full URL, DOM, request body or credentials. Use an existing authenticated, same-origin app telemetry channel if you choose to forward the hint. Apply the app's normal authentication, CSRF protections, body limits and rate limits before processing it. Never trust service, release, commit, paths or deployment configuration supplied by that client. Even genuine browsers can fabricate hints; they are neither proof of execution nor evidence of cause.

## Resolve on the application backend

```js
import { prepareBrowserSource } from "./vibe/src/browser-source.js";
import { capture, send } from "./vibe/src/sdk.js";

const service = "checkout-api";
const release = APP_VERSION;
const resolveFrame = prepareBrowserSource({
  checkout: APP_ROOT, commit: BUILD_SHA, service, release,
  manifestPath: PRIVATE_ARTIFACT_MANIFEST, manifestDigest: PINNED_MANIFEST_DIGEST,
  paths: ["src/checkout.ts"],
});

// Inside existing trusted server instrumentation, with one validated client hint.
// The application should only forward a failure it wants to record in Vibe.
const sourceFrame = resolveFrame(hint);
await send(VIBE_ENDPOINT, VIBE_INGEST_TOKEN, capture({
  service, release, method: "POST", route: "/checkout",
  kind: "http_error", status: 502, durationMs, sourceFrame,
}));
```

Initialize once per trusted release before accepting telemetry. Initialization rejects stale/missing/swapped bytes; it checks every original source embedded in the map against an explicitly approved regular Git blob at that revision. If initialization fails, fail the release check or continue normal telemetry **without** source frames; never fall back to another map. An unknown asset, old/missing digest, invalid position or unsupported frame yields no file location (a registered commit can still be shown). A mapped location is the source-map segment on the same generated line at or before the reported column. It is still displayed as a *reported* frame. Vibe never receives the map, source contents, build digest, generated asset name or raw browser hint. The existing ingest role and workspace-specific registered release remain mandatory.

This first target intentionally does not handle Safari/Firefox stack formats, cross-origin/CDN frames, query-string asset URLs, eval, inline maps, indexed maps, nonempty source roots, arbitrary bundles or shared-worker stacks. It uses the existing limit of 1–16 local JS/map pairs (2 MiB each, up to 65,536 generated lines per asset) and uses only approved originals. Artifact verification proves equality to the pinned bytes, not compiler behavior or which bytes a particular browser executed; deployment and same-revision cache setup remain your responsibility. The Vibe application itself remains unchanged at runtime; the browser helper is for the customer application and the resolver runs on its trusted Node backend.

## Verify entirely on localhost

`node --test test/browser-source.test.js` tests generated-coordinate resolution, privacy, stale-map rejection, wrong build fallback and the private GitHub link against a real local Vibe workspace. To add a real Chromium stack from a compiled TypeScript file, use a trusted TypeScript 5.9.3 compiler, Chromium executable, and Python Playwright:

```sh
VIBE_BROWSER_TSC=/absolute/path/to/tsc CHROME_BIN=/absolute/path/to/chromium \
  node --test test/browser-source.test.js
```

The fixture serves a synthetic page and its JavaScript over loopback, keeps the map private, throws in Chromium, and resolves the resulting sanitized hint on the backend.
