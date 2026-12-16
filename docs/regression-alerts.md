# Regression alerts

Open **Regression alerts** in the incident inbox, then **Inspect incident**. It filters the inbox to the linked incident and opens the current evidence. An alert is a dated observation, not a diagnosis, a page, or an instruction to change production. No external messages are sent by default. Operators can separately opt in to a [single signed webhook relay](alert-relay.md). No GitHub writes are involved.

The reader-authenticated `GET /api/v1/alerts` returns at most 25 newest alerts, with `hasMore` and the active thresholds. On a scoped workspace use the normal environment-specific API prefix. Reads do not run the scanner. Writers and operators do not gain reader access. Alert records are not included in the exported replay fixture.

- **Resolved failure returned:** the same lifecycle evidence that drives the incident panel must confirm a matching later deployment *and* subsequent failure following an operator resolution. Missing deployment, conflicting activation, or a change in a release label alone is insufficient. Reopening is never automatic. The record preserves the deployment and observation times as seen on that check.
- **Release error-rate spike:** explicitly reported, complete request/HTTP 5xx counts for both comparable five-minute release windows. Each side needs at least 100 requests. The later window must have at least five 5xx responses; its rate must rise by **at least five percentage points** and be **at least twice** the older rate. A zero baseline can qualify on the absolute, error and volume guards. Partial, open or missing buckets never qualify. This is an operational threshold, not statistical significance or proof of causation. Counts apply to the service, method and route, not just the linked incident kind.
- **Noise and retention:** a recurrence episode is identified by incident, resolution and deployment; a spike is identified by endpoint and deployment, even when multiple incident types reference it. Repeat observations do not create new rows. Separate deployments less than 30 minutes apart are suppressed for the same alert type and scope, comparing deployment timestamps. At most 256 observations survive in the environment database; retention also hides observations when their earliest supporting timestamp expires. Each alert reflects what was observed when recorded; later telemetry can change present evidence.
- **Coverage:** on startup and every minute, the private local Node service checks a rotating page of up to six incident groups active in the last 24 hours. The Worker uses the same evaluator on its configured maintenance schedule (hourly by default). Only the latest evidence in each examined group qualifies. Changes between checks may be missed; a service with no recorded incident is outside this release's scanner. At large volume, scanning all groups takes multiple cycles. An empty feed is **not an all-clear**. Use **Refresh** to reread results, not to force detection.

## Reading scan pressure

The reader feed includes `coverage` alongside `alerts`. This is a **best-effort
snapshot**, not a heartbeat, an SLA or a count of missed alerts. It does not
run detection, change the cursor, or add fields to the webhook or relay.
The API never reports an all-clear. In the authenticated inbox, open
**Regression alerts** to see coverage separately from recorded alerts.
Missing coverage in an older response and a failed fetch have distinct
messages; neither implies health. Notification delivery is also separate.

| `coverage.state` in priority order | What to do |
| --- | --- |
| `over_nominal_capacity` | Even a single pass over the active groups would need more checks than the default daily schedule. Inspect critical incidents directly; do not rely on notification delivery. |
| `continuation_saved` | A recent cursor exists. The previous rotation had another page; groups may have moved or aged out since. |
| `multiple_scans_needed` | More than six groups are in scope; a single check cannot inspect all of them. |
| `outside_window` | No active groups remain but older retained groups exist. Inspect their incident details separately. |
| `unverified` | None of those conditions applies. This does not establish that even one check ran. |

`windowMs` is 24 hours. `activeGroupLowerBound` counts groups in the scan
window, stopping at 145 (`countCapped: true` means **at least** 145).
`minimumPasses` is a lower bound for one static sweep, not remaining passes
or a time estimate. `continuationSaved` and `hasOlderRetainedGroups` report
those facts independently of the highest-priority state. Expired groups
are excluded even before pruning. No IDs or timestamps from the cursor
are returned. `nominalPassesPerDay` models only the default schedule (24 for
the hourly Worker, 1,440 for Node), not a custom cron or actual uptime.
The capped count cannot establish overload for a large Node installation.
The added indexed query read 147 rows and wrote none with 5,000 events in
256 groups on local D1 (`node cloudflare/catalog-cost.mjs`); this is not a
production billing guarantee.

**Measured limit.** In the SQLite regression test, the same qualifying
recurrence was the oldest group just before simulated hourly checks.
With 144 groups the first alert appeared at hour 23. With 145 groups it
did not appear at all in 25 checks, although the incident still showed the
recurrence. Advancing time, failures on existing groups, delayed cron and
concurrent writes can change the outcome. This test is not a hosted run.
Detection, retention and notification schedules are unchanged.

Local checks: `node --test test/regression-alerts.test.js`; with the project's pinned Wrangler and Chromium/Playwright installed, `python3 test/regression_alert_browser.py` runs a real local D1 cron evaluation and keyboard drilldown.
