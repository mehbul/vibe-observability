import { capture, send } from "../src/sdk.js";

const token = process.env.VIBE_INGEST_TOKEN;
if (!token) {
  console.error("Set VIBE_INGEST_TOKEN for your local workspace.");
  process.exitCode = 1;
} else {
  const event = capture({
    service: "checkout-api",
    route: "/checkout",
    kind: "timeout",
    method: "POST",
    release: "v2.9.0",
    status: 504,
    durationMs: 2410,
    spans: [{ stage: "upstream", durationMs: 2389, outcome: "error" }],
  });
  try {
    const port = Number(process.env.PORT ?? 3000);
    if (!Number.isInteger(port) || port < 1 || port > 65535)
      throw new Error("Invalid local port.");
    const result = await send("http://127.0.0.1:" + port, token, event);
    console.log("Fictional event accepted for incident " + result.incident);
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
