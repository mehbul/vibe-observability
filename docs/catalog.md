# Incident search and pagination

The dashboard searches retained groups by title, service, route, method, kind or ID. Search is a case-insensitive literal substring. Page controls keep the filter and move keyboard focus to the first result. The failure chart remains scoped to the entire workspace.

For the reader API, call `GET /api/v1/incidents` with optional `q` (up to 80 characters), `limit` (1–100, default 25), and `cursor`. Continue with `nextCursor` and the same search until the response cursor is null. MCP's `list_incidents` accepts `query`, `limit` (up to 25), and `cursor`. The cursor orders by latest event time and then incident ID, both descending. Timestamp ties have stable order on unchanged data. Active ingest can move groups between pages. Refresh to restart the traversal.

## Workspace intake limits

On a private Node or Cloudflare workspace, expand **Intake** in the inbox. Refresh to check again. This is a snapshot of Vibe’s limits across the selected environment, not a reservation, an estimate of provider capacity, or proof that telemetry is arriving. Filtering the inbox does not filter usage.

The authenticated inbox API returns `intake` with `asOf` (Unix milliseconds), `daily` and `retained` counters (`used`, `limit`), and `remaining` (the smaller number of unused slots, floored at zero). Each new event, signal, trace segment or release-traffic bucket uses a row. Exact retries do not use another slot. The state is `near_limit` at 80% of either limit, `full` when either is exhausted, or `available` otherwise. Missing or invalid meter data yields `unknown` with no count. Demo and packaged preview omit the field.

- **Daily limit:** the intake budget resets at 00:00 UTC (`daily.resetsAt`, Unix milliseconds). Expiry does not refund that budget.
- **Storage limit:** expired rows stop appearing before the scheduled sweep frees space. Check cleanup if usage stays high. Midnight alone does not clear storage.
- **Both:** wait for both conditions to clear. For example, a Worker admitting 1,000 new current rows daily can fill 5,000 slots in five days, before its seven-day retention window expires. Reduce sustained volume rather than expecting a fresh daily budget to guarantee intake.

## Telemetry receipts

The authenticated Node and Worker inbox lists the last server UTC minute
with a new accepted row: failure events, logs, trace timing, and release
traffic. A timed failure can update both failures and trace timing. A
deployment marker or untimed success does not imply recent logs or traces.
The current minute and prior 14 UTC minutes count as recent. An older
receipt remains visible even after samples expire. No receipt recorded is
not proof that a stream never existed: migration backfills only rows still
present at upgrade. An unavailable meter row, including one ahead of the
server clock, is not a stale or quiet stream.

Exact retries, rejected data and read refreshes do not change receipts.
The meter stores only four workspace-scoped minute values. It adds four
row reads to the private inbox and at most one meter update per channel
per new receipt minute. It does not detect collector drops, verify
coverage or indicate service health; partial release traffic can still
produce a receipt. Demo and packaged preview do not show it.

## Database cost

Migration 003 backfills one summary per incident and one counter per active hour. Triggers maintain both in the same transaction as intake and expiry. Unfiltered pages seek in the recency index. Substring searches inspect up to one summary per retained group. Groups that straddle the retention cutoff use the indexed event range to adjust counts until the sweep runs. Each successful event now also updates the two summaries, which adds write cost.

On local D1 through pinned Wrangler's Miniflare dependency, 5,000 synthetic events formed 256 groups. `node cloudflare/catalog-cost.mjs` compared D1 `rows_read` metadata on the same dataset.

| Request | Rows read |
| --- | ---: |
| Previous inbox and activity queries | 15,256 |
| Default first page | 59 |
| Default next page | 60 |
| Search matching 16 of 256 groups | 279 |
| Search with no matches | 264 |

These are emulator measurements for an active fixture. The private pages include six additional row reads: two for quota counters and four for telemetry receipts, batched with the existing queries. Search scales with group cardinality and expiry corrections can add indexed reads. Remote billing and performance still need staging measurements.
