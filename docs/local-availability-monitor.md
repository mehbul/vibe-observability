# Local availability monitor and ordered recovery

This opt-in monitor reads one registered service, route, method and release
from a private Vibe workspace. It is separate from the historical regression
feed and its v1 webhook relay. It does not install a scheduler, configure
paging, or send anywhere other than literal 127.0.0.1.

Start the [private workspace and request collector](local-request-collector.md).
Choose one reviewed stream with complete, unsampled counts. Configure a
separate loopback receiver that verifies the signature and deduplicates
before acknowledging; use synthetic data. In a private environment file:

```dotenv
VIBE_MONITOR_WORKSPACE=http://127.0.0.1:3000/
VIBE_MONITOR_WEBHOOK=http://127.0.0.1:3001/alerts
VIBE_MONITOR_SERVICE=checkout-api
VIBE_MONITOR_ROUTE=/checkout
VIBE_MONITOR_METHOD=POST
VIBE_MONITOR_RELEASE=v2.9.0
VIBE_MONITOR_TARGET_BPS=9990
VIBE_READ_TOKEN=<workspace reader>
VIBE_MONITOR_SIGNING_SECRET=<distinct randomly generated 32+ character secret>
VIBE_MONITOR_STATE=.vibe/availability-monitor.sqlite
```

Use a private parent directory. Start one sweep with
`node --env-file=.vibe/monitor.env scripts/local-availability-monitor.js`.
To run continuously, use an operator-managed local scheduler, e.g. every
minute. Keep the SQLite file across restarts. Do not change its scope, target
or destination in place, and do not run overlapping journals for one monitor.

The monitor uses the most recent aligned, non-overlapping five-minute
window ending at least three minutes ago. It never counts the same window
twice or reconstructs missed sweeps. Two consecutive measured windows below
target open a cycle. Two consecutive measured windows at or above target
close it. Missing, partial, idle and expired windows do not clear a firing
cycle; they reset the confirmation streak. Wrong scope and unavailable
HTTP/auth stop the sweep instead of changing state or sending. JSON reports
the latest measured health, the cycle state and notification states separately.

A transition and its notification are written together to SQLite. A
recovery can be visible in the local status while delivery is pending. Its
webhook remains blocked until the firing event for that exact cycle was
acknowledged with 2xx and the acknowledgement was recorded. A terminal or
expired firing never permits a standalone recovery. Retries honor bounded
backoff with at most five attempts per event, eight sends per sweep, and a
24-hour send window. The status includes counts of pending, sent, failed and
blocked events, not customer traffic or credentials. Exit 1 means sweep
error; exit 2 means retained failed or blocked delivery requires inspection.

The signed JSON v2 envelope contains `id`, `cycle`, `kind` (`firing` or
`recovery`), `windowEnd`, `environment`, and `version`. `Idempotency-Key`
is the event ID. A lost reply can result in an identical body and key sent
again, with a fresh timestamp. Validate HMAC-SHA256 of
`X-Vibe-Timestamp + ":" + raw_body`, restrict timestamp skew, and deduplicate
each event ID before returning 2xx. The relay never sends the reader token
to the receiver. This is not PagerDuty’s payload format or an integration
with a SaaS receiver. The ordering constraint addresses the class of issue
described in [PagerDuty’s alert event documentation](https://docs.pagerduty.com/developer/send-alert-event#alert-de-duplication).

The localhost suite uses two real HTTP listeners (Vibe and the synthetic
receiver) with SQLite, a simulated clock, repeated sweeps that reopen the
database, concurrent retries and a deliberately lost acknowledgement. This
does not establish hosted scale, monitor scheduling or external paging.
