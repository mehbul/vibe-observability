# Incident search and pagination

The dashboard searches retained groups by title, service, route, method, kind or ID. Search is a case-insensitive literal substring. Page controls keep the filter and move keyboard focus to the first result. The failure chart remains scoped to the entire workspace.

For the reader API, call `GET /api/v1/incidents` with optional `q` (up to 80 characters), `limit` (1–100, default 25), and `cursor`. Continue with `nextCursor` and the same search until the response cursor is null. MCP's `list_incidents` accepts `query`, `limit` (up to 25), and `cursor`. The cursor orders by latest event time and then incident ID, both descending. Timestamp ties have stable order on unchanged data. Active ingest can move groups between pages. Refresh to restart the traversal.

## Workspace intake limits

On a private Node or Cloudflare workspace, expand **Intake** in the inbox. Refresh to check again. This is a snapshot of Vibe’s limits across the selected environment, not a reservation, an estimate of provider capacity, or proof that telemetry is arriving. Filtering the inbox does not filter usage.

The authenticated inbox API returns `intake` with `asOf` (Unix milliseconds), `daily` and `retained` counters (`used`, `limit`), and `remaining` (the smaller number of unused slots, floored at zero). Each new event, signal, trace segment or release-traffic bucket uses a row. Exact retries do not use another slot. The state is `near_limit` at 80% of either limit, `full` when either is exhausted, or `available` otherwise. Missing or invalid meter data yields `unknown` with no count. Demo and packaged preview omit the field.

- **Daily limit:** the intake budget resets at 00:00 UTC (`daily.resetsAt`, Unix milliseconds). Expiry does not refund that budget.
- **Storage limit:** expired rows stop appearing before the scheduled sweep frees space. Check cleanup if usage stays high. Midnight alone does not clear storage.
- **Both:** wait for both conditions to clear. For example, a Worker admitting 1,000 new current rows daily can fill 5,000 slots in five days, before its seven-day retention window expires. Reduce sustained volume rather than expecting a fresh daily budget to guarantee intake.

## Database cost

Migration 003 backfills one summary per incident and one counter per active hour. Triggers maintain both in the same transaction as intake and expiry. Unfiltered pages seek in the recency index. Substring searches inspect up to one summary per retained group. Groups that straddle the retention cutoff use the indexed event range to adjust counts until the sweep runs. Each successful event now also updates the two summaries, which adds write cost.

On local D1 through pinned Wrangler's Miniflare dependency, 5,000 synthetic events formed 256 groups. `node cloudflare/catalog-cost.mjs` compared D1 `rows_read` metadata on the same dataset.

| Request | Rows read |
| --- | ---: |
| Previous inbox and activity queries | 15,256 |
| Default first page | 55 |
| Default next page | 56 |
| Search matching 16 of 256 groups | 275 |
| Search with no matches | 260 |

These are emulator measurements for an active fixture. The private pages include two additional row reads for the counters, batched with the existing queries. Search scales with group cardinality and expiry corrections can add indexed reads. Remote billing and performance still need staging measurements.
