# Release traffic and HTTP 5xx rate

Open an incident and look for **Release traffic and error rate** after the deployment comparison. In the local fictional checkout demo, two releases each handled 500 requests in their five-minute window; the HTTP 5xx rate moved from 1% to 9%. This is a comparison, not proof of causation.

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

## What is compared

The panel uses the latest deployment before the selected incident's newest failure, only if its active release matches that failure. It compares the same service, route and method: five full UTC minutes from the previous release before activation against five from the active release after it. A minute straddling activation is discarded. Duplicate/overlapping activations and a retention boundary invalidate the comparison. The view shows pending, partial or missing minutes and withholds a side's totals and rate until all five minutes have complete counts. A side with measured zero traffic displays zero requests and no rate. For complete, nonempty windows, the rate is the sum of HTTP 5xx responses divided by the sum of requests, **not** an average of minute-level percentages.

Incident details, the read-only agent view and the previewed agent brief include this evidence; the offline redacted fixture does not. A new accepted bucket that changes the displayed evidence changes its pin. Neither traffic collection nor the comparison runs a deployment or contacts a third party.
