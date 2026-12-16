# Read a measured request availability window

In a private Vibe workspace, open **Request availability** above the incident
list. Choose a registered service, route, method and release, then a time
window. Leave **End (UTC, optional)** blank for the latest closed minute
or enter a UTC minute to repeat a historical check. The panel shows each
coverage count separately, and shows the measured rate only for a
complete window with traffic. It is hidden in the fictional demo and previews.

The private Node and Worker API reads already-finalized request counts
independently of the incident feed or rollout comparison. It does not start
a collector, schedule a monitor or configure an SLO.

```sh
curl --get http://127.0.0.1:3000/api/v1/request-window \
  --header "Authorization: Bearer ${VIBE_READ_TOKEN}" \
  --data-urlencode 'service=checkout-api' --data-urlencode 'route=/checkout' \
  --data-urlencode 'method=POST' --data-urlencode 'release=v2.9.0' \
  --data-urlencode 'minutes=5'
```

Supply one exact registered service, route template, method and release.
Choose 5, 15, 30 or 60 minutes. The default end is the start of the current
UTC minute. To reread the same window, use `end` with the response's
`window.to` (ISO UTC with milliseconds, e.g. `2026-12-16T17:00:00.000Z`).
The start is included and the end is excluded. A repeated query may gain
late-arriving buckets; the time anchor is not a database snapshot. A
window crossing retention is unavailable rather than projected from part
of the available data.

| State | Meaning |
| --- | --- |
| `measured` | Every minute has a complete report and there was traffic. The result includes total requests, HTTP 5xx responses, non-5xx responses, and the fraction that were non-5xx. |
| `measured_zero` | Every minute explicitly reported zero traffic. Totals are zero; availability is null. |
| `incomplete` | At least one bucket exists, but at least one minute is missing or partial. Totals and availability are withheld. |
| `missing` | No finalized buckets exist in this window. That isn't zero traffic. |
| `unavailable` | Retention or inconsistent stored counts prevent interpretation. |

The response reports complete, partial and missing minute counts separately.
Only the reader credential can read this API; staging uses the
`/env/staging/api/v1/request-window` path and its own reader. This is one
read of at most 60 rows in the existing compound index; no new storage,
snapshot or background job is added.

A complete result reflects what the [producer reported](release-traffic.md),
not independent proof of coverage. Use an authoritative request counter and
a reviewed replica roster, not sampled traces. Non-5xx includes client
errors and isn't a general success indicator. Releases are never merged,
and the default 1,000 accepted rows/day on the Worker cannot support one
continuously reported 1,440-minute stream. Nothing here enables that stream
or changes the budget.

This is groundwork for the good-events/total-events model described in
[Datadog's metric-based SLOs](https://docs.datadoghq.com/service_level_objectives/metric/)
and [Coralogix's reliable SLO guidance](https://coralogix.com/docs/user-guides/slos/best-practices/).
## Evaluate an availability target

Optionally select **Availability target** with the same route, release and
time window. The API accepts one `targetBps` integer from 9000 (90%) to
10000 (100%); for example, `--data-urlencode 'targetBps=9990'` checks 99.9%.
Without a target the response is unchanged.

When every minute has complete counts and at least one request finished,
the error budget is the maximum whole number of HTTP 5xx responses the
target can tolerate: floor(total requests × (1 − target)). For example, a
99.9% target allows one HTTP 5xx in 1,000 requests but zero in 999. Judgment
uses exact counts, not the displayed rounded percentage. The response
contains `objective.status` (`met`, `missed`, or `unknown`) and the budget
(`allowed`, `used`, `remaining`, `exceededBy`). Empty, idle, incomplete,
expired, or invalid windows have `status: "unknown"` and `budget: null`.
An idle window contributes no errors and no successes.

This is an on-demand, request-based SLO preview for a single stream and
a 5–60 minute window. It uses the existing reader scope and indexed read.
It does not save targets, merge releases, calculate a multi-day budget or
burn rate, or schedule an alert. `met` describes only the selected window
and its producer-reported denominator, not guaranteed service health.
