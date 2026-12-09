import http from "node:http";
import { once } from "node:events";
import { fileURLToPath } from "node:url";
import { resolve } from "node:path";
import { capture, captureSuccess, captureLog, captureDeployment, send } from "../../src/sdk.js";

const service = "checkout-api", route = "/checkout", method = "POST";
export const release = "tutorial-2", previousRelease = "v2.8.1";
const elapsed = (start) => Math.max(0, Math.round(performance.now() - start));

// An ordinary local HTTP handler with a scripted payment dependency. The
// dependency returns a usable receipt once, then a malformed response. Only
// fixed labels and measured durations are captured, never the receipt itself.
export function checkoutApp(enqueue) {
  let calls = 0;
  async function authorizePayment() {
    return ++calls === 1 ? { accepted: true } : { accepted: null };
  }
  return http.createServer(async (req, res) => {
    if (req.url !== route || req.method !== method) { res.writeHead(404).end(); return; }
    const start = performance.now();
    const upstream = performance.now();
    const receipt = await authorizePayment();
    const spanMs = elapsed(upstream);
    const durationMs = Math.max(spanMs, elapsed(start));
    const fields = {service, route, method, release, durationMs};
    if (receipt.accepted === true) {
      res.writeHead(200).end();
      enqueue(captureSuccess({...fields, status: 200}));
      return;
    }
    res.writeHead(502).end();
    const failure = capture({...fields, kind:"invalid_response", status:502,
      spans:[{stage:"upstream", outcome:"error", durationMs:spanMs}]});
    enqueue(failure);
    enqueue(captureLog({service, release, traceId:failure.traceId, stage:"upstream", severity:"warn", code:"invalid_payload"}));
  });
}

// A bounded two-request harness. Application responses don't await telemetry;
// the harness flushes explicitly so loss isn't mistaken for successful setup.
export async function runCheckout(port, token) {
  if (!Number.isInteger(port) || port < 1 || port > 65535 || !token)
    throw new Error("Set a loopback workspace PORT and an ingest credential.");
  const endpoint = "http://127.0.0.1:" + port;
  const events = [];
  const app = checkoutApp((event) => {
    // This is only a two-request sample; it isn't a production telemetry queue.
    if (events.length < 3) events.push(event);
  });
  app.listen(0, "127.0.0.1");
  await once(app, "listening");
  try {
    await send(endpoint, token, captureDeployment({service, release, previousRelease}));
    for (const status of [200, 502]) {
      const res = await fetch("http://127.0.0.1:" + app.address().port + route,
        {method, redirect:"error", signal:AbortSignal.timeout(4000)});
      await res.arrayBuffer();
      if (res.status !== status) throw new Error("Example checkout did not return its expected statuses.");
    }
    for (const event of events) await send(endpoint, token, event);
  } finally { await new Promise((done) => app.close(done)); }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    await runCheckout(Number(process.env.PORT ?? 3000), process.env.VIBE_INGEST_TOKEN);
    console.log("Accepted the checkout's 200, 502, correlated log and release marker.");
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
