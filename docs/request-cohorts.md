# Healthy and failing request cohorts

Open an incident and look for **Healthy vs. failing requests** under the investigation. Both sides use the newest failure's service, route template, HTTP method and release. The failed side uses this incident's failure class. The healthy side uses independently received HTTP 2xx samples. The window ends at the newest failure and starts one hour earlier or at the retention boundary, whichever is later. Both endpoints are included. Samples after the newest failure are outside the window.

Each side uses at most eight recent records, with equal timestamps ordered by the stable stored record key. A ninth record marks the side as capped. Counts describe received samples in the comparison. The widget reports median end-to-end duration only when each side has at least three samples. It cannot estimate production traffic or failure rates, or establish a cause. Instrumentation and sampling policies can influence the comparison. No model or inference key is needed.

Expand each side to review the exact timestamp, status and duration of each sample. These resolve the `F1…F8` and `S1…S8` references in the agent brief and MCP. `F1` refers to the incident's `E1`, and `S1` also resolves to the single successful sample in the existing evidence timeline. The authenticated incident API exposes the cohort in `comparison`, and read-only `investigate_incident` returns the same data. The redacted replay bundle retains its existing format and single successful comparison. Cohort rows carry no trace IDs or new intake fields, and stay out of local model prompts. Source links are still resolved from the configured release and failure evidence.

## Migrations and query bounds

SQLite applies migration 005 when it opens the workspace. For an existing D1 installation, apply `005-cohort.sql` as part of the standard migration step before publishing code that relies on the new index. The extra failure index consumes storage and adds a write on failure intake. The success query reuses the existing partial index. Each cohort query seeks directly into the keyed time range and stops after nine records.

Run `node cloudflare/catalog-cost.mjs` with the repository's installed Cloudflare dependencies. The local D1 emulator reported 13 failed-side and 4 healthy-side rows read before adding 8,000 records. With 4,000 extra failures and 4,000 extra successes, including 2,000 matching rows per side, each query reported 13 rows read. These are emulator measurements for the two cohort queries. The full incident detail also reads its existing timeline and context.

## Reproduce the handoff comparison

Run `node scripts/benchmark-handoff.js` for three fictional incidents. The harness compares the incident API's cohort and source pointers with an independent reconstruction from a JSONL log, a release manifest and an immutable Git lookup. For checkout it reads the mapped file at the simulated GitHub target using a temporary local Git repo. For search it verifies the configured commit. For order sync it records the unknown source and insufficient cohort. The harness checks the window, sample rows, caps, median values and source tuple for equivalence. It uses a fixed clock and no GitHub connection.

| Checkpoint | Workstation steps | Logs plus GitHub equivalent |
| --- | --- | --- |
| Find the case | Filter and open the incident | Filter the logs and identify the newest matching failure |
| Compare requests | Read the scoped comparison and inspect its samples | Partition by release, service, route, method and result, apply the time window and cap, then calculate medians or note insufficient data |
| Connect to source | Read the configured source on the cited failure | Resolve the release manifest and open the fixed commit or file in GitHub when configured |
| Prepare handoff | Preview and copy the agent brief | Assemble the scope, counts, statistics, sample rows and source target in a handoff |

Chromium checks the actual workstation steps, including the matched and insufficient states, sample disclosure and the agent brief. The table describes an explicit workflow for this fixture. It does not measure human completion time or compare real GitHub access latency.
