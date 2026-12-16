# Release traffic and HTTP 5xx rate

Open an incident and look for **Release traffic and error rate** after the deployment comparison. In the local fictional checkout demo, two releases each handled 500 requests in their five-minute window; the HTTP 5xx rate moved from 1% to 9%. This is a comparison, not proof of causation.

## Verify the denominator on localhost

```sh
node scripts/first-release-rate.js
node scripts/first-release-rate.js --gap
node scripts/first-release-rate.js --missing
node scripts/first-release-rate.js --zero
```

This example starts a fresh local Vibe workspace, a local gateway, and two
fictional loopback replicas. It makes real HTTP requests and counts completed
responses at the gateway instead of estimating totals from spans. A synthetic
clock compresses the ten closed minute buckets into one short exercise. The
complete run reports 15/500 (3%) before and 100/500 (20%) after. The gap run
counts only one replica for one minute, labels that minute partial, and
withholds the after rate. The missing run omits one minute entirely; the zero
run explicitly measures one idle minute and still computes the rate (80/400).
The same finalized payloads can be retried
without consuming quota again. The exercise also admits a deployment, a
sampled failure and a coded log within a combined daily limit of 13 rows.
It represents one observed 503 with a synthetic OTLP span and a span-linked log.
It never uses an existing database, customer traffic, or a hosted service.

For the same contract on local Workers and D1, run
`python3 test/worker_release_rate.py` with the repo's Wrangler and Playwright
installed. It checks one in-app rate alert for the complete and measured-idle cases,
and no rate alert for partial or missing coverage. The complete case also
[rehearses the same incident through MCP and local restore](localhost-release-rehearsal.md).

For an actual integration, retain only the selected scopes' five most recent
finalized pre-deploy minutes and submit them with the five finalized post-deploy
minutes for one observed rollout. On restart or uncertain coverage, do not
backfill silently. This example demonstrates a counting boundary and a budget,
not a production gateway, a durable retry queue, or an OTLP metrics receiver.

## Collect the denominator

At an authoritative server, gateway or metrics collector, count **all completed HTTP requests** by service, registered route template, method, release and UTC completion minute. Count every HTTP 5xx completion in that same population as a server error. A client error (4xx) counts in the total, not as a server error. Client disconnects without a completed response are outside this metric. Assign each request exactly once at the same boundary for both releases. Do not add downstream span counts or sampled failures/successes to the denominator.

One reporter must aggregate every replica for a scoped minute before sending the final record. The API does not merge reporters, query an APM provider, or independently verify the reporter's completeness. A partially instrumented load balancer, sampled trace exporter, service restart, or unknown reporter coverage is not a full count. Mark an observed but incomplete minute `partial`; leave a completely unknown minute missing. A measured idle minute is `complete` with both counts zero. **Never fill silence with zeros.**

Post JSON to `/api/v1/release-traffic` in the selected workspace using its ingest credential. In Node, from a trusted server-side exporter:

```js
import { sendReleaseTraffic } from "./src/sdk.js";
await sendReleaseTraffic(workspaceUrl, ingestToken, {
  service: "checkout-api",
  route: "/checkout",
  method: "POST",
  release: "v2.9.0",
  minuteStart: finalizedMinute.toISOString(), // UTC minute start, already closed
  coverage: "complete",                      // only when every replica contributed
  totalRequests: allCompletedRequests,
  serverErrors: http5xxCompletions
});
```

Use the same payload on retry: first admission is 201, an exact replay returns 200, and contradictory counts for an existing key return 409. A partial minute is a final report too; do not send a provisional count you intend to replace. Per-minute request counts are capped at one billion; server errors cannot exceed requests. No account IDs, URLs, request bodies, span attributes, or raw logs are accepted here. Each new bucket consumes one unit of the same daily and retained-row budgets as a telemetry item. Keep high-cardinality routes out of the catalog and budget for up to **1,440 submissions/day per continuously reported scope**. Select only the scopes and comparison periods you can afford: the default local Worker limit is 1,000 new rows/day shared across all intake. Historical finalized buckets can be submitted within retention; do not claim full coverage for uninstrumented time.

## Reconcile replica reports offline (opt-in)

```sh
node scripts/reconcile-release-traffic.js < fixtures/release-traffic-replicas.json
```

Give the CLI a v1 JSON document for **one closed UTC minute**: an exact
`target` (service, route, method, release, minuteStart), 1–32 expected
`replicas`, and up to one finalized `reports` entry per replica. Each report
repeats those target dimensions and adds `replica`, `coverage`,
`totalRequests`, and `serverErrors`. Counts are per-minute deltas, from a
non-overlapping population at the same counting boundary, not cumulative
counters or sampled trace counts. Supply the roster from an independent,
reviewed source for that minute, not from the replicas that happened to reply.
If the roster or counting boundary is uncertain, do not publish complete coverage.

- Every expected replica reported complete: `complete`, or `measured_zero` if all counted zero.
- Some reports are missing or explicitly partial: `partial`. The reported subtotal is not a traffic denominator.
- No reports: `missing`, with `bucket: null`. Do not submit a bucket.
- Unknown/duplicate replica, mixed scope or minute, or invalid count: the command exits nonzero with no payload.

Only the output `bucket` fits the existing ingest schema; replica IDs stay
local. The CLI does not send anything, check workspace registration or
retention, fetch replicas, or attest that the roster is correct. The dated
fixture illustrates an idle minute; it is not meant for intake. Final reports
cannot be replaced, so close collection before deciding whether to publish
partial data. Nothing runs continuously by default. This follows the distinction
between missing and measured data in the [OpenTelemetry metrics data model](https://opentelemetry.io/docs/specs/otel/metrics/data-model/#no-recorded-value),
but is not an OTLP metrics receiver or an SLO evaluator.

## What is compared

The panel uses the latest deployment before the selected incident's newest failure, only if its active release matches that failure. It compares the same service, route and method: five full UTC minutes from the previous release before activation against five from the active release after it. A minute straddling activation is discarded. Duplicate/overlapping activations and a retention boundary invalidate the comparison. The view shows pending, partial or missing minutes and withholds a side's totals and rate until all five minutes have complete counts. A side with measured zero traffic displays zero requests and no rate. For complete, nonempty windows, the rate is the sum of HTTP 5xx responses divided by the sum of requests, **not** an average of minute-level percentages.

Incident details, the read-only agent view and the previewed agent brief include this evidence; the offline redacted fixture does not. A new accepted bucket that changes the displayed evidence changes its pin. Neither traffic collection nor the comparison runs a deployment or contacts a third party.

For scheduled publishing of finalized local replica reports, see the
[opt-in request collector](local-request-collector.md).
