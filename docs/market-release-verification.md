# Market-readiness verification record

Scope: the single-workspace release candidate in draft PR #2. This is not a formal certification, a public launch, or a claim of feature parity with large observability platforms. See [market and industry release gates](market-release-gates.md).

## Integrated local evidence

| Gate | Observed result and boundary |
| --- | --- |
| First incident and exact source | `node scripts/first-incident.js --check` provisions disposable local storage, exercises a real 200/502 checkout pair, correlates deployment, request and log evidence, and checks offline replay. The published sample can map an authorized release to an immutable source line. No runtime API key, hosted account or real telemetry is needed for the local exercise. |
| Incident lifecycle | Operator-only resolve/reopen, a bounded role history, and recurrence supported by a later observed deployment all passed. Reader and ingest roles cannot mutate state; a production change is never triggered by recurrence. Manual keyboard and automated axe tests exercised Node desktop/320 px and local Workers/D1 at 390 px. |
| Agent handoff | Read-only MCP and HTTP tests reject an older pin after evidence, cohort or source mapping changes. Fresh pins work; portable redacted replay contains neither pins nor private source metadata. This rejects a stale snapshot; it does not store immutable archives for later retrieval. |
| Access and accessibility | Authenticated private workflows and anonymous denial are exercised through product entry points. Chromium tested desktop, mobile and 320 px, keyboard dialogs and citation focus, and the tested axe rules. Manual assistive-technology testing and a full WCAG/ASVS audit remain separate. |
| Telemetry | The Node and local Workers/D1 workflow tests exercised the documented OTLP/HTTP JSON path, role checks, bounded projection and retries. The pinned Collector gate remains in CI. This does not imply OTLP gRPC, protobuf, profiles, or other unsupported signals. |
| Durable Vercel adapter | Seven local integration tests passed with the packaged function and independent libSQL instances: scoped intake/read/operator access, evidence-pin consistency, concurrency, quotas, idempotency and backup restored to a new instance. A pinned official sqld binary exercised real HTTP transport and restart persistence locally. The application fails closed when Preview scope or server config is invalid. |

## Remaining hosted gates

Cloudflare Workers and D1 are the only hosted deployment target. The Worker and D1 emulator checks are not a live deployment. The local Worker also issues evidence-version pins, rejects stale pins, supports private source mappings, and permits a bounded staging quota. Follow the [private Cloudflare staging runbook](staging.md) to verify Cloudflare Access denial, scoped application credentials, synthetic OTLP intake and retry, persistence, retention, quota usage, and Time Travel recovery. Start with no routable hostname or preview, keep real telemetry out, and do not change DNS or enable a paid plan for staging.

The earlier protected Vercel demo was read-only. The Vercel adapter tests above are historical local evidence, not an active rollout, and Turso was not provisioned.

## Reproduce

```sh
npm test
node scripts/first-incident.js --check
npm ci --prefix agent --ignore-scripts --no-audit --no-fund
node agent/test.mjs
node agent/evidence-pin.test.mjs
npm ci --prefix vercel-live --ignore-scripts --no-audit --no-fund
npm test --prefix vercel-live
npm run build --prefix vercel-live
```

See the [release verification](release-verification.md), [Vercel runbook](vercel-hosting.md), and [workflow definitions](../.github/workflows/) for the pinned real protocol and browser verification commands. Use fictional fixtures and no production credentials.
