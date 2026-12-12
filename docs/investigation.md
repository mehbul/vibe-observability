# Evidence-backed investigation

The dashboard, incident API and read-only MCP use a deterministic analyzer. Its inputs are the incident snapshot and an optional question of up to 240 characters. The dashboard and MCP offer questions about timing, deployment, logs, successful requests and sample coverage. The incident API returns the default summary. Questions outside those topics return an evidence-limit message.

The snapshot contains up to 12 recent failed requests. The latest failure, E1, anchors these optional comparators:

- **L1–L4** are the newest four structured logs on the same trace, service and release within five minutes on either side.
- **D1** is the latest preceding deployment marker for that service within 24 hours, when its active release matches E1.
- **S1** is the latest sampled HTTP 2xx request on the same service, release, route and method in the preceding hour. Its status and duration provide a single comparison. The snapshot cannot establish a success rate or typical latency.

Observations and hypotheses cite evidence IDs that resolve inside the snapshot. An evidence-limit section identifies missing comparisons and the boundaries of the sample. Choose a suggested question or type your own. Selecting a citation opens and focuses the relevant evidence in the dashboard. **Preview agent brief** opens a review dialog with copy and plain-text download. **Export redacted bundle** downloads the separately redacted replay fixture. In MCP, use `investigate_incident` with `id` and an optional `question`. The analysis has zero inference cost and keeps questions and evidence in the selected workspace or attached MCP client.

## Add comparison telemetry

Send SDK events to your configured service as part of the existing bounded telemetry path. These helpers accept explicit metadata and produce one record per call. Retry the same captured object when needed.

```js
import {
  captureDeployment, captureLog, captureSuccess, send,
} from "./src/sdk.js";

await send(origin, token, captureDeployment({
  service: "checkout-api", previousRelease: "v2.8.1", release: "v2.9.0"
}));
await send(origin, token, captureSuccess({
  service: "checkout-api", release: "v2.9.0", route: "/checkout",
  method: "POST", status: 200, durationMs: 250
}));
await send(origin, token, captureLog({
  service: "checkout-api", release: "v2.9.0", traceId: failedRequest.traceId,
  stage: "upstream", severity: "warn", code: "deadline_exceeded"
}));
```

The helpers use `POST /api/v1/signals` with the ingest credential and the same 8 KiB body bound, UTC budget, retained count and expiry as failures. Service, release and route use installed catalog values. Status accepts 200–299 and duration accepts 0–600,000 ms. Log stages use the request span vocabulary, severity is `info`, `warn` or `error`, and code is one of `retry_scheduled`, `deadline_exceeded`, `pool_wait`, `dependency_unavailable`, `invalid_payload` or `resource_missing`. Reject free-text logs and unknown fields at the ingestion boundary. Sample successes upstream so comparison traffic leaves room for failures within the shared budget.

When the snapshot includes comparison context or multiple releases, the download uses `vibe.fixture.v2`. It preserves coded evidence with relative times, bucketed durations and anonymous release slots. The local replay command accepts both v1 and v2 fixtures. Fixture export strips operator labels, identifiers and absolute times.

## Optional local model hypotheses

The private Node workspace can ask an Ollama server on the same computer for model-generated hypotheses alongside its deterministic investigation. Use an already installed model that supports structured output, and run Ollama in local-only mode with `OLLAMA_NO_CLOUD=1` set on the Ollama process. Keep the daemon bound to the loopback interface. Set the installed model's name on Vibe before starting the workspace:

```sh
VIBE_LOCAL_MODEL=qwen2.5:1.5b npm run private
```

The model name above is an example. The optional `VIBE_LOCAL_MODEL_PORT` defaults to 11434 and `VIBE_LOCAL_MODEL_TIMEOUT_MS` defaults to 10000 (accepted range 200–15000). Vibe uses HTTP directly to `127.0.0.1` on the configured port and posts only to `/api/chat`. The demo and Workers deployment use deterministic analysis. The MCP tools continue to return deterministic evidence and hypotheses. [Ollama local mode](https://docs.ollama.com/faq#how-do-i-disable-ollamas-cloud-features) · [Structured outputs](https://docs.ollama.com/capabilities/structured-outputs)

Open an incident, check **Ask local model for hypotheses**, and submit an investigation question. The checkbox starts unchecked. The same-origin, reader-scoped request includes a snapshot version so a model citation cannot link to a different event after a refresh or ingest. The model receives only an internally classified topic and bounded structured evidence with local citation IDs, relative minutes, rounded durations, anonymous release slots and fixed telemetry codes. Service names, routes, raw questions, IDs, absolute timestamps, credentials and raw traces stay out of the model request.

Each workspace process runs one model request at a time. Requests and responses have an 8 KiB limit and the model has a 320-token output request. A valid response returns up to three short hypotheses with citations to the displayed snapshot. Vibe rejects unknown citations, malformed output, tool calls and redirects. The UI presents accepted model output as plain text under **Model hypotheses**, apart from observed facts. Deterministic results stay available if the model is busy, unavailable or returns unusable output. The exported bundle and copied agent brief use the deterministic investigation.

The release checks use a real HTTP loopback mock of the Ollama chat endpoint. They exercise timeouts, oversized or malformed output, invalid citations, strict destination handling, mobile layout and keyboard fallback. Live model latency and hypothesis quality depend on the operator's model and hardware and were not measured in this environment.
