# Incident source connections

The Node and Cloudflare Workers workspaces can label a failed trace or correlated deployment with a source connection. An operator supplies the release-to-commit map. The workstation matches only retained evidence and lets a reader open the configured GitHub commit or file. The workspace never fetches code or calls GitHub. The public demo uses fictional repository names and displays its mappings as text.

For automatic release registration and actual exception frames, see [CI deploy-to-code provenance](ci-provenance.md). The manual rules below remain available without a deploy credential.

## Configure the local Node workspace

Copy [the fictional mapping example](../fixtures/sources.json) to `.vibe/sources.json`, restrict it to the workspace operator, and replace the samples with your catalog's registered services, routes and immutable release labels. Set `VIBE_SOURCE_MAP=.vibe/sources.json` in the Node server environment and restart. Use a unique release label per deployed commit and keep prior mappings for as long as that release's telemetry is retained. Updating a mapping also updates its interpretation for retained records. An invalid map stops startup. With no setting, private response and UI shapes stay unchanged.

Each entry has `service`, `release`, a GitHub `owner/repository` and a full lowercase 40-hex `commit`. An optional `locations` array supplies exact rules keyed by route template, HTTP method, failure `kind` and failed span `stage`. Each rule has a repository-relative ASCII `path` and an optional positive `line`. Entries must be unique per service and release, and rules unique per route, method, kind and stage. The map is limited to 64 KiB, 128 releases and 32 rules per release. Paths with traversal, encoded segments, query strings or an absolute origin are rejected. Permalinks use a fixed `https://github.com/` origin. [GitHub file permalinks](https://docs.github.com/en/repositories/working-with-files/using-files/getting-permanent-links-to-files)

## Configure Cloudflare Workers

Set `VIBE_SOURCE_MAP_JSON` as a Worker secret containing the compact JSON itself, not a path. Validate against the Worker build's catalog (the bundled catalog by default). Keep the map out of Git, Wrangler config, GitHub Actions logs and public assets. Cloudflare limits an individual [binding to 5 KB](https://developers.cloudflare.com/workers/platform/limits/#environment-variables); this Worker caps the UTF-8 JSON at 5,000 bytes. The larger Node file limit does not apply. Invalid configuration returns 503 on authenticated incident detail without revealing the input. Removing the optional secret disables source mapping.

[Suggest owners and link an existing GitHub issue](github-triage.md) using the mapped repository. No GitHub API credentials are required.

## Read the evidence

- **Exact operator mapping** means one file rule matched a recorded failed span and the request tuple for that service and release. It does not establish that the line executed or caused the incident.
- **Configured release commit** means the operator supplied a commit for the observed release. Deployment markers and failures without a unique file rule use the commit. Ambiguous file rules fall back to this state.
- **Source unknown** means the operator supplied no commit for the observed release. Successful requests and logs have no source projection in this increment.
- **Compare deployed revisions** appears on a correlated deployment when both observed release labels map to distinct commits in the same repository. It opens a direct two-commit GitHub diff, not a suspect-commit ranking. No link is shown if either mapping is missing, both commits are identical, or the repositories differ. The pinned agent brief cites the deployment; the redacted bundle still excludes source metadata. [GitHub direct commit comparisons](https://docs.github.com/en/pull-requests/how-tos/commit-changes/comparing-commits)

When enabled, incident detail and `investigate_incident` over read-only MCP include `sources` keyed by each evidence row's `ref`. The agent brief includes these labels and configured locations, so review them before sharing. The redacted bundle excludes repository names, SHAs, source paths, line numbers and links. Intake cannot submit these fields directly. The opt-in CI flow accepts only a minimized file key and reported line, never a repository, path or link. No source map data is sent to optional model inference or stored in the telemetry database by this manual-map workflow. The frozen Vercel preview has no source mapping.

## Repeatable fictional benchmarks

Run `node scripts/benchmark-incidents.js 20`. The harness seeds the local demo with a fixed clock and performs 20 measured passes plus one warmup per scenario, with one lane. Each pass searches the incident API by service, opens its detail, checks the failed span, computes the existing successful-request comparison and checks its `E1` and `S1` citations, verifies the source mapping state, and downloads and checks the redacted bundle. Each pass includes three HTTP requests. This measures a scripted localhost workflow, with no participants, browser timing or live traffic.

| Fictional incident | Expected evidence | Source state | Median / p95 on Node 24.22.3 |
| --- | --- | --- | --- |
| Checkout gateway deadline | HTTP 504, failed upstream span, same-release HTTP 200 comparator | Exact file and line for `E1` | 3.75 / 5.97 ms |
| Search connection pool saturation | HTTP 503, failed database span, same-release HTTP 200 comparator | Configured commit for `E1` | 3.09 / 4.39 ms |
| Order worker rejects a queue response | HTTP 502, failed queue span, same-release HTTP 200 comparator | Source unknown for `E1` | 3.18 / 4.75 ms |

The same scenarios also exercise the [bounded cohort comparison and offline handoff benchmark](request-cohorts.md).
