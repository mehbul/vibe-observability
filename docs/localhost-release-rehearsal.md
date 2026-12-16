# Private localhost release rehearsal

From a clean checkout, use the Node version in `.node-version`. Install the
checked-in development dependencies and run the release workflow:

```sh
npm ci --prefix agent --ignore-scripts
npm ci --prefix cloudflare --ignore-scripts
python3 -m venv .venv-release
.venv-release/bin/pip install --only-binary=:all: -r test/requirements.txt
.venv-release/bin/python test/worker_release_rate.py
```

The rehearsal starts a real loopback gateway and two fictional services.
One observed HTTP 503 is represented in an OTLP/HTTP JSON span with a
synthetic timestamp and a structured, span-linked log. Unsampled gateway
counts feed the separate, bounded before/after deployment comparison.
The complete run verifies the same incident throughout:

1. The reader sees the failure, its exact span-to-log link, the deployment
   and measured request/error counts. The raw trace ID is not exposed.
2. Two local scheduled evaluations yield one measured spike alert linked
   to the incident. Partial or missing counts yield no spike; a measured
   idle minute contributes zero rather than invalidating the window.
3. The read-only MCP server returns the same pinned incident evidence.
4. Local Wrangler exports SQL to a temporary file and restores it into
   fresh state. The incident evidence and alert match after restoration.
   The old reader and writer-as-reader are denied. The old pin is rejected;
   a refreshed pin works through HTTP and MCP. A copy of the production
   database attached to the staging binding fails closed even for the correct
   staging credentials, without returning the incident.

The acceptance run uses only synthetic traffic, disposable credentials and
local D1. It uses simulated UTC windows, not a real rollout, and tests
restoration, not Cloudflare's hosted backup service or recovery objectives.
It does not verify SLOs, hosted load, Cloudflare Access, paging delivery or any
production change. The same gateway/counting fixture runs against Node and
SQLite in `npm test`; the complete backup and MCP gate above is for local
Workers/D1 and runs in the **Verify workspace** workflow.
