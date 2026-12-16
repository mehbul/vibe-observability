# Running a private workspace

## Node and SQLite

Use Node 24.22.3 (the version exercised in CI) on a host with persistent local disk. For a fresh local install, the [setup CLI](setup.md) generates scoped credentials and launches the workspace. One process and one database serve one trusted team. Each separate workspace needs its own database, process, credentials and port. Readers see every incident in their workspace. The browser and agent share a read capability. The server-side SDK has a separate write capability.

1. Choose two independent random secrets with at least 32 printable ASCII characters, for example using your password manager. Set `VIBE_READ_TOKEN` and `VIBE_INGEST_TOKEN` in the service environment. Keep the read credential available in your password manager for browser login.
2. Start `npm start`. Open `http://127.0.0.1:3000` and enter username `viewer` and the read token as the password. For a throwaway private test, `npm run sample` sends one fictional event to the same loopback port using the ingest token. Press **Refresh**. Re-running sample records a fresh occurrence.
3. Set `VIBE_CATALOG` to a private JSON file shaped like `fixtures/catalog.json` to register your own service names, release labels and route templates. Use public-safe templates such as `/orders/:id`. Restart after changing the catalog. The fixture generator uses the shipped catalog.
4. Keep the Node listener on loopback. A private SSH tunnel can carry browser traffic. For shared service, put an authenticated TLS reverse proxy on the same host, cap body size to 8 KiB, apply caller rate limits, and suppress request bodies, authorization headers and query strings in logs. Restrict direct access to the service host.

| Setting | Default | Accepted |
| --- | --- | --- |
| PORT | 3000 | 1–65535, or 0 for a random local test port |
| VIBE_DB | .vibe/events.sqlite | Local filesystem path |
| VIBE_RETENTION_DAYS | 7 | 1–90 |
| VIBE_DAILY_LIMIT | 10000 | 1–100000 accepted events per UTC day |
| VIBE_MAX_EVENTS | 30000 | 1–100000 retained events |

`npm run demo` starts a disposable in-memory process with synthetic data and read-only HTTP intake. Restarting rebuilds the fixture. The private process starts empty. Both run without npm install or an external account. Node binds to IPv4 loopback. The demo also validates its HTTP Host header.

## Workers and D1

The optional Worker serves the same UI and shares SQL plans, validation, authentication and investigation logic with Node. It uses one D1 database per workspace, seven-day retention, 1,000 accepted events/day and a 5,000-event ceiling. The hourly maintenance tick deletes up to 500 expired records per table; three additional scheduled ticks per hour only run the bounded [regression alert scanner](regression-alerts.md). Reads exclude expired events immediately. The runtime uses no third-party application packages. The development CLI is integrity-locked under `cloudflare/`. npm reports the Wrangler publisher as GitHub Actions and the source as Cloudflare's workers-sdk repository.

To exercise the Worker entirely on your machine from the repository root:

```sh
npm ci --prefix cloudflare --ignore-scripts --no-audit --no-fund
export WRANGLER_SEND_METRICS=false
cloudflare/node_modules/.bin/wrangler d1 migrations apply DB --config cloudflare/wrangler.json --local
cloudflare/node_modules/.bin/wrangler dev --config cloudflare/wrangler.json --local --ip 127.0.0.1 --port 8787
```

Before starting dev, create a private `cloudflare/.dev.vars` with distinct read and ingest tokens as above. Set its permissions to 0600. The checked-in database UUID is a local placeholder. Local state is ignored by Git. Open the local Worker URL, authenticate as `viewer`, then run `PORT=8787 npm run sample` with the matching ingest token in the shell. The automated Worker smoke test provisions its own temporary secrets, database and port.

For an operator-approved hosted installation, use the [private staging runbook](staging.md) for the account and hostname authorization, protected smoke test and rollback commands.

- Confirm the Cloudflare account is on Workers Free, review existing account-wide usage, and read the pricing table below. The checked-in config disables workers.dev, preview URLs and Worker observability. Build from a reviewed commit.
- Create a dedicated D1 database in the chosen account. Copy `cloudflare/wrangler.json` to ignored `cloudflare/wrangler.private.json` and substitute its database ID. Configure an owned hostname/route there. Register your safe label catalog in a private build if you change the example.
- Configure both secrets using the provider's secret management. Keep routes disabled until both secrets and migrations are in place. Use the private config explicitly for all remote operations. Apply the SQL migrations in order via Wrangler's D1 migration command. Deploy the Worker, configure its scheduled trigger and enable only the intended route.
- Confirm an unauthenticated GET and an ingest-token GET return 401, and a reader cannot POST. Check protected static asset URLs directly. Send one fictional event, retry with the same event ID, inspect its evidence, download the projection and replay it locally.
- Inspect scheduled cleanup, D1 row reads/writes, storage and quota denials. Review any account-level request logging, access policies, backup retention and data residency before admitting real traffic. A Free-plan limit can make intake or reads unavailable. The app reports degraded provider/database access as HTTP 503.

### Free-tier choice

Figures checked December 8, 2026. The Node build has no provider fees, quotas or hosted inference dependencies. Users supply their own hardware, persistent storage, backups and availability. Small installations on existing hardware can run fully offline.

| Option | Published free allowance and ingest implications |
| --- | --- |
| Workers | 100,000 requests/day and 10 ms CPU per invocation. Protected static assets run through the Worker, so page loads and rejected requests also consume requests. [Workers pricing](https://developers.cloudflare.com/workers/platform/pricing/) |
| D1 | 5M rows read/day, 100K rows written/day, 500 MB per database and 5 GB across the account. Indexes, inserts, quota counters and retention deletes all consume writes. The inbox uses an indexed summary and hourly counters. See the [seeded D1 measurements](catalog.md). The Free plan stops database operations at its cap. [D1 pricing](https://developers.cloudflare.com/d1/platform/pricing/) · [database limits](https://developers.cloudflare.com/d1/platform/limits/) |
| Queues | 10,000 operations/day, with 24-hour retention. Writing, reading and deleting a small message normally takes three operations. This release writes directly to D1. [Queues pricing](https://developers.cloudflare.com/queues/platform/pricing/) |
| Workers AI | 10,000 neurons/day. Model-dependent usage makes an incident count a poor spend estimate. The deterministic investigation uses zero neurons and no inference key. [Workers AI pricing](https://developers.cloudflare.com/workers-ai/platform/pricing/) |
| Supabase Free | 500 MB database per project and free projects pause after one inactive week. Managed Postgres is appealing when SQL concurrency and integrated auth matter more than tiny-install simplicity. [Supabase pricing](https://supabase.com/pricing) |
| Vercel Hobby | Limited to personal, non-commercial use. A team using the platform commercially needs another plan or hosting arrangement. [Hobby plan](https://vercel.com/docs/plans/hobby) |

### Storage, recovery and release checklist

- Run one Node writer process per database on local disk. The CLI sets a restrictive file creation mask. Use a dedicated OS identity and an encrypted volume. Keep personal labels, requests and credentials out of catalogs. The application stores no request bodies, headers, arbitrary messages or stack text.
- Migrations run transactionally on Node startup. Schema v2 adds a meter initialized from actual retained rows and triggers that charge new accepted events and release storage on deletion. A newer database schema fails closed. On D1, Wrangler manages the migration ledger.
- Use the SQLite snapshot procedure below. Encrypt backups and set a backup expiry matching your data policy. The app filters expired records on every read and sweeps locally every minute while running. Physical snapshots and backups have their own lifetime.
- After a migration rollback, restore a known-compatible backup and its matching application revision together. Verify the list, a retained trace, and an idempotent intake retry on a fictional record. Rotate reader and ingest credentials independently. Restart Node after rotation.
- Gate releases with the automated checks in the checkpoint. Review production traffic shape, per-caller throttling at ingress, backup restore time, availability, incident response and provider quota behavior on your own deployment. Shared roles and local agents suit a trusted small team. Per-user auth, audit trails, broader OTLP ingestion, raw log search and high-volume distributed writes remain future work.

### SQLite snapshots and recovery

Use a private directory on local storage. The snapshot command uses SQLite’s online backup API and can run with the source workspace serving traffic. Each copy has a 512 MiB database limit and a 60-second deadline. It checks the release’s schema and the resulting SQLite file’s integrity. Outputs are created with mode 0600 and require a fresh filename with no existing database or sidecars.

```sh
mkdir -m 700 -p .vibe/recovery
node scripts/workspace-copy.js backup .vibe/events.sqlite .vibe/recovery/snapshot.sqlite
node scripts/workspace-copy.js restore .vibe/recovery/snapshot.sqlite .vibe/recovery/restored.sqlite
VIBE_DB=.vibe/recovery/restored.sqlite PORT=3001 npm start
```

Supply the private workspace environment before starting the recovered instance, including distinct reader and ingest tokens. Keep your catalog and credentials separately in protected operator storage. Verify incident counts, sampled evidence and a known idempotent retry before sending traffic to the recovered instance. Preserve the original database during verification. A restore retains the snapshot’s telemetry and quota counters, and startup retention applies the recovered instance’s configured policy. The D1 smoke suite exercises a local Wrangler SQL export and fresh-instance restore. Remote D1 recovery still requires an authorized staging exercise. [SQLite WAL documentation](https://sqlite.org/wal.html)
