# Send regression alerts to one webhook

Vibe's alert inbox works without this relay. Nothing is sent externally unless an operator starts a separate Node process and explicitly configures a destination. Use one relay and one private state database per workspace/destination. The app never calls the receiver, and telemetry cannot select a URL.

1. Set a distinct, randomly generated `VIBE_ALERT_FEED_TOKEN` on the Node workspace or as a Worker secret, then restart/reload the workspace. For an isolated staging scope use `VIBE_STAGING_ALERT_FEED_TOKEN` on the server; the relay itself still uses `VIBE_ALERT_FEED_TOKEN`. The dedicated bearer can read only the minimized delivery feed, not incidents, evidence, or the full alert inbox. Keep it separate from reader, ingest, deploy, operator and other environment credentials.
2. On a trusted machine that can reach the private workspace, put the settings below in a private file (mode 0600, outside Git). Use an approved HTTPS receiver. Configure the receiver with the signing secret through a separate secure channel; don't put credentials in the URL. The receiver must implement this envelope, not a vendor-specific Slack or PagerDuty format.

   ```dotenv
   VIBE_ALERT_WORKSPACE=https://vibe.example.invalid/
   VIBE_ALERT_FEED_TOKEN=<same random feed token>
   VIBE_ALERT_WEBHOOK=https://receiver.example.invalid/vibe/alerts
   VIBE_ALERT_SIGNING_SECRET=<different random secret, at least 32 printable characters>
   VIBE_ALERT_RELAY_STATE=.vibe/production-relay.sqlite
   ```

   For /env/staging/ append that path to the workspace URL and use a different relay state file. If the HTTPS workspace uses Cloudflare Access with a service-auth policy, the relay can add `VIBE_ALERT_ACCESS_CLIENT_ID` and `VIBE_ALERT_ACCESS_CLIENT_SECRET` to the **feed request only**. Access is additional protection, not a replacement for the application token. For a synthetic test only, `VIBE_ALERT_LOCAL_TEST=1` permits HTTP and requires **both** hosts to be literal `127.0.0.1`.
3. Run `node --env-file=.vibe/relay.env scripts/alert-relay.js` to enroll. First run records the enrollment time without sending historical alerts. Run the same command every minute with your local scheduler and preserve the private SQLite file. No cron job or paid service is set up by Vibe. Stop scheduling the relay to pause delivery; unset the feed credential to revoke access. If you change the source or destination URL, use a new state file (no historical backfill). Keep relay and workspace clocks in sync.

## Receiver contract

The JSON v1 body contains only `version`, `environment` (`workspace`, `production` or `staging`), opaque `id` and `incident` IDs, `kind` (`recurrence` or `rate_spike`) and `detectedAt` (UTC milliseconds). Look up the incident by ID in the private console. No names, routes, counts, user data, logs, trace payloads, stack frames, commit details, or evidence links are sent. The fact that a workspace has an incident and its timing can still be sensitive.

Verify `X-Vibe-Signature: sha256=<hex>` using HMAC-SHA256 over the raw bytes of `X-Vibe-Timestamp + ":" + body`. Reject stale or future timestamps (for example, outside a five-minute clock-skew window), compare signatures in constant time, and deduplicate on `Idempotency-Key` per configured integration. Acknowledge with 2xx **after** durable acceptance; the same ID can be sent again after an ambiguous timeout or process crash. Source credentials are never sent to the receiver. Redirects on either connection are not followed.

## Limits and recovery

- This is a bounded notification adapter, not guaranteed paging. It only sees observations currently retained in the inbox, detected in the last 24 hours, and strictly newer than enrollment. Missing scans, a trimmed inbox (256 records), downtime and quota exhaustion can all cause missed notifications; the inbox and supporting evidence stay authoritative. Worker detection runs on the configured maintenance schedule, not when this relay polls.
- Each sweep makes at most eight attempts, starting with due retries. Before the first attempt, local SQLite journals the minimal envelope and lease. Up to 256 pending deliveries are retained. A retry uses that saved envelope even if a later valid feed omits or changes the observation. Every sweep still requires a valid, authenticated feed: a denied or unreadable feed pauses delivery. A change in feed environment ends pending deliveries rather than moving them across scopes.
- An undelivered envelope that reaches its 24-hour limit is counted as failed and removed. No new retention window starts with a retry. Terminal attempts clear envelope fields and retain only deduplication state until expiration. Pending rows carried over from older relays have no envelope; they can retry only if the authenticated feed supplies the same ID and detection time before expiry. Network errors, 408/425/429 and 5xx retry at increasing delays (starting at one minute), at most five total attempts per ID. Numeric Retry-After delays are respected up to 15 minutes. Other non-2xx responses are terminal. No response body is logged.
- Exit 0 means no issues in the current sweep, 1 means a setup/feed error, and 2 means at least one delivery remains pending or a delivery failed permanently on that sweep. Capture the JSON summary in private operator logs; the app doesn't show it or page on failed delivery. Never reset state to replay a failed event. Inspect the original in the inbox instead.

Verified with `node --test test/alert-relay.test.js` and the local Wrangler/D1 + Chromium flow in `test/regression_alert_browser.py`. The loopback tests cover an empty feed after a 503, process restart, feed revocation, a lost acknowledgement, and overlapping sweeps. The receiver, not the relay, deduplicates at-least-once attempts. No live destination configured. Design reference: [Grafana webhook notifications and HMAC signing](https://grafana.com/docs/grafana/latest/alerting/configure-notifications/manage-contact-points/integrations/webhook-notifier/).
