# Release candidate checkpoint

Branch `feat/evidence-workbench` started at `593beef` on main. Use `git log --oneline main..HEAD` after checking out the branch. The branch is published in [draft PR #2](https://github.com/mehbul/vibe-observability/pull/2). The implementation checkpoints are:

| Commit | Verified increment |
| --- | --- |
| 921d032 | Reviewed, pinned and re-ran the project-local Codex skills bootstrap |
| 9e9b65e | SQLite SDK-to-browser investigation, copy, export, offline replay and restart tests |
| a4812b4 | Two SQL migrations, shared transaction/retention plans, optional Workers/D1 implementation and emulator verification |
| 153c962 | Official stdio MCP client exercises discovery and evidence tools, CI covers both backends |
| a3cdebe | Setup, free-tier comparison, operations, screenshot and checkpoint |

## Resume from a clean clone

```sh
git switch feat/evidence-workbench
git status --short --branch
git log -5 --oneline
node --version
npm test
npm run replay -- fixtures/example.json
npm run demo
```

Use the Node version in `.node-version`. Open `http://127.0.0.1:3000` while the demo runs. In a second shell, use the following checks for the optional targets. They use only temporary synthetic data. Stop the demo with Ctrl-C when finished.

```sh
npm ci --prefix agent --ignore-scripts --no-audit --no-fund
node agent/test.mjs
npm ci --prefix cloudflare --ignore-scripts --no-audit --no-fund
npm ci --prefix test/a11y --ignore-scripts --no-audit --no-fund
python3 -m venv /tmp/vibe-qa
/tmp/vibe-qa/bin/pip install --only-binary=:all: -r test/requirements.txt
/tmp/vibe-qa/bin/python test/browser_smoke.py
/tmp/vibe-qa/bin/python test/worker_smoke.py
```

Both Python checks require Chromium or Google Chrome on PATH, or set `CHROME_BIN` to an installed executable. For the optional development skills, use `sh tools/skills/bootstrap.sh`. Installed skill text is excluded from Git. [Review and pins](skills.md)

## Local test evidence

On December 8, 2026, Node 24.22.3 and Chromium in the Codex cloud environment exercised this branch.

- All ten Node tests passed, including idempotent concurrent SDK retries, cross-role denials, rejected inputs, snapshot privacy, retention, quotas, and v1-to-v2 database migration with existing rows.
- Chromium passed search, empty results, keyboard selection, evidence anchor focus, copy, download, replay and refresh at 1440×920, 390×844 and 320×740. The private browser session started empty, accepted a fictional SDK event, displayed its span and preserved the group across restart.
- Both D1 migrations applied under pinned Wrangler 4.171.1. The Worker ran locally with protected static assets, distinct reader/writer capabilities, idempotent ingest and conflict handling. Chromium loaded the investigation and exported a replayable fixture. The local scheduled handler was invoked.
- The pinned official MCP SDK client launched a real stdio subprocess, initialized, discovered two read-only tools, filtered the inbox, inspected cited evidence and rejected an invalid ID.
- The fictional demo screenshot came from the running browser entry. The chart total was confirmed against 80 seeded events.

The GitHub-hosted PR and branch workflows passed the full suite at `a3cdebe`. A separate Python MCP 1.29.0 client interoperated with the stdio server and resolved the twelve-event checkout investigation. Axe-core 4.10.3 reported zero automated WCAG 2/2.1 A/AA violations on the expanded checkout evidence at desktop and phone widths. [PR workflow](https://github.com/mehbul/vibe-observability/actions/runs/48052025001) · [Branch workflow](https://github.com/mehbul/vibe-observability/actions/runs/48051960841)

## SQLite recovery checkpoint

Run `node --test test/recovery.test.js` on Node 24.22.3. The test starts the production SQLite entry point, sends two synthetic failures across releases, takes a backup with a live WAL, and restores to a fresh database. It checks that the original and restored evidence and export match, credentials stay separate, a retried event deduplicates, and new writes survive restart. A second test checks rejection of corrupt input and destinations that already contain a database or sidecar. Both run with `npm test`.

Snapshot and restore usage is documented in the [operations guide](operations.md). Remote D1 recovery still requires a separate staging restore.

## Incident catalog checkpoint

Run `node --test test/catalog.test.js`, `node agent/test.mjs`, `python3 test/browser_smoke.py`, `python3 test/worker_smoke.py`, and `node cloudflare/catalog-cost.mjs`. The private API found a group at position 256 and traversed all 256 IDs exactly once across timestamp ties. The mobile browser verified next and previous navigation, focus, and search. MCP paginated with a real stdio client. Local D1 measured 53 rows read on page one and 54 on page two versus 15,256 for the previous two inbox queries on 5,000 synthetic events. [Catalog contract and workload](catalog.md)

## Investigation checkpoint

On Node 24.22.3, `npm test` passed 16 tests. The private SDK and API tests ingested failed requests, successful requests, coded logs and release markers, rejected inadmissible signals, checked the shared quota and retention, and replayed a redacted fixture. Chromium exercised a natural-language question and opened its successful-request citation at desktop and mobile sizes. The MCP client resolved the same comparison, and the local Workers/D1 smoke test ingested and read a successful-request signal. [Investigation contract](investigation.md)

## Release verification checkpoint

The private setup CLI, 16 Node regression tests, desktop and mobile Chromium, axe checks, MCP and the local D1 migration, browser and recovery tests passed. Synthetic mixed traffic passed on SQLite and the D1 emulator with eight concurrent lanes and 1,300 measured HTTP calls per backend. The D1 restore test used a Wrangler SQL export into an empty local instance. [Commands, latency, row measurements and restore details](release-verification.md)

## OpenTelemetry checkpoint

Run `node --test test/otel.test.js`, `python3 test/browser_smoke.py` and `python3 test/worker_smoke.py`. The private HTTP entry accepted a synthetic OTLP JSON failure, matching successful request and coded log on SQLite and the local D1 emulator. The same fixtures exercised role denials, body and record caps, invalid JSON, partial success, idempotency, and omission of URLs, raw IDs and log bodies. SQLite additionally exercised the shared quota response. Chromium verified the public `npm run private:otel-sample` onboarding path and its successful-request citation. [Supported fields and exporter settings](opentelemetry.md)

## Optional local model checkpoint

Run `node --test test/local-model.test.js` and `python3 test/browser_smoke.py`. The private Node entry point was tested with a real HTTP mock on numeric loopback. The default issued no model requests. The opt-in path sent only the projected evidence, rejected unknown and unsupported references, oversized and malformed output, redirects and timeouts, and preserved the baseline. Chromium tested keyboard opt-in, citation focus, fallback and accessibility at three viewport sizes. MCP and Workers remain deterministic. [Setup and limits](investigation.md#optional-local-model-hypotheses)

## Final pre-staging sweep

The official Linux x86-64 Collector `otelcol-otlp` 0.166.0 forwarded the trace and log fixtures into SQLite using OTLP/HTTP JSON. The authenticated reader API confirmed deduplication and cited log and success evidence. The Worker passed Wrangler's account-free bundle dry run. The local emulator denied requests without the required role for static assets, incident routes, the SDK and both OTLP routes. [Collector gate](opentelemetry.md#reproduce-the-official-collector-release-gate) · [Private staging and rollback](staging.md)

No local Ollama executable, model installation or container image was available. The official Linux x86-64 Ollama 0.40.21 runtime archive is 1,678,084,821 bytes before model weights. The sweep skipped the download and retained the transport-mock verification.

## Workstation redesign checkpoint

The browser smoke test exercises the real local entry point at 1440, 390 and 320 CSS pixels. It checks loading and retry, private onboarding, incident search and pagination, keyboard search and question suggestions, citation focus, and review, copy, text download and dismissal of the handoff dialog. It also checks redacted replay and the opt-in local model's fallback. Axe runs on the expanded evidence, handoff dialog, empty/error states and model hypothesis states. The reference documents and design decisions are recorded in [DESIGN.md](../DESIGN.md).

[Desktop](images/incident-workspace.png) · [Mobile](images/workstation-mobile.png) · [Handoff dialog](images/agent-brief.png)

## Private Vercel preview checkpoint

`npm run build:vercel-preview` creates a standalone read-only Node function in `vercel-stage/.vercel/output`. `node --test test/vercel-preview.test.js` exercises its packaged HTTP entry, including anonymous asset and API denial, bad configuration, search, pagination, evidence and download, and rejected ingest and model requests. `python3 test/browser_smoke.py` covers app-authenticated preview search, keyboard navigation, evidence, handoff, export, replay and axe at desktop and two phone widths. Vercel routing and Deployment Protection still require acceptance against an authorized protected Preview URL. The project must already have a READY Production deployment because Vercel classifies a project's first deployment as Production. The runbook includes packaging, exact host checks, rollback and a durable storage comparison. [Private Vercel preview](vercel-preview.md)

## Incident-to-code checkpoint

`node --test test/source-map.test.js` exercises the private HTTP reader, write-token denial, fail-closed map validation, exact and ambiguous matches, and absence of configured source data in replay artifacts. The Chromium smoke suite checks fictional mappings and private permalink markup, and `node agent/test.mjs` checks source provenance in stdio MCP. `node scripts/benchmark-incidents.js 20` measures search, evidence and redacted export for three fictional incidents. [Source map contract and measurements](source-connections.md)

## Healthy versus failing cohort checkpoint

Incident detail and read-only MCP compare recent failures and successes for the same release, service, route and method. The browser and brief show sample sizes, the time window, median latency or insufficient-data status, and the evidence rows. Run `npm test`, `node agent/test.mjs`, `python3 test/browser_smoke.py`, and `python3 test/worker_smoke.py`. In the dense local D1 fixture the cohort queries each read 13 rows. Run `node cloudflare/catalog-cost.mjs` and `node scripts/benchmark-handoff.js` for cost and scripted handoff reproduction. [Contract, migration and local measurements](request-cohorts.md)

## Remaining release work

A real Cloudflare account, custom domain, remote D1, live free-plan enforcement and scheduled retention under production traffic have not been exercised. Load, D1 restoration, client-specific MCP configuration and assistive-technology compatibility need installation-specific verification. Use the deployment checklist before connecting sensitive workloads. [Operations](operations.md)
