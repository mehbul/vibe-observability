# Evidence-backed investigation

The dashboard, incident API and read-only MCP use a deterministic analyzer. Its inputs are the incident snapshot and an optional question of up to 240 characters. The dashboard and MCP offer questions about timing, deployment, logs, successful requests and sample coverage. The incident API returns the default summary. Questions outside those topics return an evidence-limit message.

The snapshot contains up to 12 recent failed requests. The latest failure, E1, anchors these optional comparators:

- **L1–L4** are the newest four structured logs on the same trace, service and release within five minutes on either side.
- **D1** is the latest preceding deployment marker for that service within 24 hours, when its active release matches E1.
- **S1** is the latest sampled HTTP 2xx request on the same service, release, route and method in the preceding hour. Its status and duration provide a single comparison. The snapshot cannot establish a success rate or typical latency.

Observations and hypotheses cite evidence IDs that resolve inside the snapshot. An evidence-limit section identifies missing comparisons and the boundaries of the sample. Selecting a citation opens and focuses the relevant evidence in the dashboard. In MCP, use `investigate_incident` with `id` and an optional `question`. The analysis has zero inference cost and keeps questions and evidence in the selected workspace or attached MCP client.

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
