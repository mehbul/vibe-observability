# Incident search and pagination

The dashboard searches retained groups by title, service, route, method, kind or ID. Search is a case-insensitive literal substring. Page controls keep the filter and move keyboard focus to the first result. The failure chart remains scoped to the entire workspace.

For the reader API, call `GET /api/v1/incidents` with optional `q` (up to 80 characters), `limit` (1–100, default 25), and `cursor`. Continue with `nextCursor` and the same search until the response cursor is null. MCP's `list_incidents` accepts `query`, `limit` (up to 25), and `cursor`. The cursor orders by latest event time and then incident ID, both descending. Timestamp ties have stable order on unchanged data. Active ingest can move groups between pages. Refresh to restart the traversal.

## Database cost

Migration 003 backfills one summary per incident and one counter per active hour. Triggers maintain both in the same transaction as intake and expiry. Unfiltered pages seek in the recency index. Substring searches inspect up to one summary per retained group. Groups that straddle the retention cutoff use the indexed event range to adjust counts until the sweep runs. Each successful event now also updates the two summaries, which adds write cost.

On local D1 through pinned Wrangler's Miniflare dependency, 5,000 synthetic events formed 256 groups. `node cloudflare/catalog-cost.mjs` compared D1 `rows_read` metadata on the same dataset.

| Request | Rows read |
| --- | ---: |
| Previous inbox and activity queries | 15,256 |
| Default first page | 53 |
| Default next page | 54 |
| Search matching 16 of 256 groups | 273 |
| Search with no matches | 258 |

These are emulator measurements for an active fixture. Search scales with group cardinality and expiry corrections can add indexed reads. Remote billing and performance still need staging measurements.
