# Private Logs Explorer

Search retained structured logs in the current authenticated Node or
Cloudflare workspace. Choose the last hour, 6 hours or 24 hours; filter
by an exact registered service, severity, and a literal case-insensitive
substring of service, release, stage or code. Original log bodies,
event IDs, raw or hashed trace IDs and incident links are not returned.
Demo, preview, writers and alert relays cannot use this reader route.

The UI uses GET /api/v1/logs. Filters are window (1h, 6h, 24h), service,
severity and q (up to 80 characters); continue with the same filters
and the returned cursor. Use filter labels rather than pasting secrets.
A cursor is encrypted, tied to its filter and workspace, and expires
10 minutes after search start. Ordering is newest first with a stable
tie-breaker. The upper time bound is anchored for subsequent pages,
but this is not a snapshot: expiry and late writes can change results.

Each request checks at most 101 recency candidates and displays at most
25 matches. An empty page with a continuation is not the end of the
search. No matches do not prove pipeline health or complete collection.
Incident linking requires a future exact scoped evidence proof. Use
normal reader access controls before running this anywhere beyond localhost.
