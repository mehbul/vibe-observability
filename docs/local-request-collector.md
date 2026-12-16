# Journal replica request counts on localhost

This opt-in Node tool reconciles finalized, unsampled per-replica minute
reports for one fixed service, route, method and release. Reports and the
publisher queue are stored in a private local SQLite file, separate from
the workspace. No Collector, SDK preload, webhook, cloud service, or
background process is installed or enabled.

1. Create a private directory (for example, `mkdir -m 700 .vibe/collector`).
   Use a fresh `requests.sqlite` inside it. Start a private Node workspace
   using [the local setup](release-traffic.md). Choose an exact catalog
   scope, a reviewed replica roster, and the next full UTC minute (or a
   later one). Save this configuration as `config.json`, replacing `from`
   with an actual UTC minute:

   ```json
   {
     "version": 1,
     "scope": {"service":"checkout-api","route":"/checkout","method":"POST","release":"v2.9.0"},
     "replicas": ["replica-a", "replica-b"],
     "from": "2027-01-01T12:00:00.000Z",
     "minutes": 5,
     "rowBudget": 5,
     "endpoint": "http://127.0.0.1:3000/"
   }
   ```

   ```sh
   node scripts/collect-request-traffic.js init .vibe/collector/requests.sqlite < config.json
   ```

   The run is capped at 1,440 minutes and must fit the explicitly allocated
   row budget at one row per minute. The tool does not reserve rows or
   raise the workspace intake limit. Include other intake in your budget.
   A 24-hour stream needs up to 1,440 rows and does not fit the default
   Worker allowance of 1,000 total rows/day.

2. A trusted producer at the actual request completion boundary counts
   **all** finished responses, including explicit idle minutes, in
   non-overlapping per-replica populations. After each minute ends, feed
   one finalized report per replica to the journal:

   ```sh
   node scripts/collect-request-traffic.js report .vibe/collector/requests.sqlite < replica-minute.json
   ```

   A report has exactly `service`, `route`, `method`, `release`,
   `minuteStart` (UTC ISO with milliseconds), `replica`, `coverage`
   (`complete` or `partial`), `totalRequests`, and `serverErrors`. If a
   producer restarted or missed part of a minute, it must report partial
   or stay silent. No report is not a measured zero. Use a trusted local
   producer and private journal permissions; the journal has no network
   receiver and cannot independently attest to replica identity or
   coverage. Stable UTC clocks and a fixed roster are required. Stop the
   run and create a fresh, non-overlapping journal if that roster changes.

3. Start the publisher with the workspace's existing ingest credential
   in `VIBE_INGEST_TOKEN`. Use `tick` for one bounded batch (at most 20)
   or `watch` to check every 30 seconds until all minutes close and queued
   buckets are acknowledged.

   ```sh
   node --env-file=.vibe/ingest.env scripts/collect-request-traffic.js watch .vibe/collector/requests.sqlite
   node scripts/collect-request-traffic.js status .vibe/collector/requests.sqlite
   ```

   Closed minutes get a 90-second report grace period. A missing replica
   or partial report marks the minute partial; no reports at all leave it
   missing and do not post a bucket. Identical replica reports can be
   replayed, but new late reports and contradictory retries are refused.
   On publisher restart, use the same journal: the workspace deduplicates
   an exact replay if intake succeeded but the acknowledgement was lost.
   No credential is stored in SQLite. Only the configured loopback
   endpoint is used, with redirects rejected. Temporary failures and
   quota pressure keep the bucket queued; a permanent client error stops
   the watch without discarding it. Resume before workspace retention
   expires. Do not use overlapping journals for the same scope and minute.

This covers durable local reconciliation and delivery. It does not automatically instrument
apps, discover scale changes, validate hosted throughput, or schedule an SLO. See the independently scoped
[availability window](request-availability.md) for what is shown when
records are complete, missing, partial or explicitly idle.

## Use the opt-in Node producer on the same machine

For a controlled localhost run, a Node HTTP app can open the same local
journal and attach a meter to the exact configured method and route.
After the server is listening, start one meter per reviewed replica ID.
Call `observe(res)` once before handling each selected request, including
paths that will finish with 4xx or 5xx. Do not overlap two writers with one
replica ID or mix this integration with manual reports for the same replica.

```js
import { openRequestCollector } from "./src/request-collector.js";
import { startNodeRequestMeter } from "./src/node-request-meter.js";

const journal = openRequestCollector(".vibe/collector/requests.sqlite");
const meter = startNodeRequestMeter(journal, "replica-a");

// In the reviewed handler for the exact configured route/method:
meter.observe(res);

// On shutdown, stop observing before closing the journal:
// meter.stop();
// journal.close();
```

The meter counts Node's HTTP `finish` event using the response status, not
traces. It starts at the next full UTC minute after it starts, deliberately
skips the current minute on restart, and only posts whole minutes that it
observed. An interrupted minute can be missing rather than reported zero.
A failed journal write or a detected clock jump stops reporting; inspect
`meter.flush()` for local status. The workspace ingest token is only needed
by the separate publisher. This is an explicit same-machine integration,
not distributed collector discovery or a guarantee that the selected handler
saw all requests. Do not put the SQLite journal on a shared network mount.
