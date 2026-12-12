# Release verification

Run the repository checks from a clean installation using Node 24.22.3 and Chromium. The setup check creates a temporary checkout and uses the public npm commands. It verifies fresh credential permissions, refuses a second initialization, sends a sample, signs in with the reader credential, and checks restart persistence. It also forces a recoverable inbox error and verifies the retry. The Node suite covers credential scopes, intake bounds, database isolation across the recovery boundary, quotas, retention, migration, and SQLite backup and restore.

```sh
npm test
node agent/test.mjs
npm run replay -- fixtures/example.json
python3 test/browser_smoke.py
python3 test/worker_smoke.py
```

Install the optional MCP, Wrangler, axe and Python test dependencies using the commands in the [checkpoint](checkpoint.md). Chromium passed keyboard selection, evidence focus, clipboard, export, replay, and paginated mobile navigation. Axe-core 4.10.3 reported zero configured WCAG A/AA rule violations in the expanded incident at 1440×920, 390×844 and 320×740, the private empty state, and the retryable error state.

## Synthetic HTTP load

```sh
node scripts/load-workspace.js 1000 8
VIBE_D1_LOAD=1 python3 test/worker_smoke.py
node cloudflare/catalog-cost.mjs
```

Each HTTP run starts a fresh loopback workspace and uses eight concurrent lanes. It sends 800 failures across four incident groups and 200 successful-request samples. It retries 100 records and reads 100 inbox pages and 100 incident details while intake is active. Both backends reported zero unexpected failures and returned HTTP 429 for the extra write. Timings below include loopback network and application work, omit startup, and are observations from this machine.

| Backend | Requests/s | Elapsed | Intake p50 / p95 / p99 | Read p50 / p95 / p99 |
| --- | ---: | ---: | --- | --- |
| Node SQLite | 1263.9 | 1028.5 ms | 5.32 / 12.55 / 20.35 ms | 5.21 / 12.84 / 19.54 ms |
| Local Workers + D1 | 240.6 | 5403.1 ms | 32.17 / 50.86 / 68.72 ms | 32.44 / 50.65 / 63.13 ms |

The separate cold-catalog test uses 5,000 seeded failures in 256 groups and reads D1 emulator SQL metadata. It records rows for the prior implementation, first and next pages, matching search, and search miss. It measures the catalog fixture rather than HTTP traffic. [Catalog measurements](catalog.md)

## D1 recovery

The Worker smoke test uses two separate temporary Wrangler configurations and their default state directories. It migrates and populates the source through HTTP, exports its local database with `wrangler d1 export DB --local --output …`, and imports the SQL into an empty local instance via `wrangler d1 execute DB --local --file …`. After checking the migration ledger, it connects to the fresh Worker with new credentials and verifies matching incident evidence, restored counters, a deduplicated retry, and a new write. Remote D1 import, Time Travel, live quota behavior and a private Cloudflare route still await authorized staging. [Cloudflare CLI reference](https://developers.cloudflare.com/d1/cli-commands/)
