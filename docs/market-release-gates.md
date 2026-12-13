# Vibe Observability market and release gates

The v1 target is a single private incident workspace for developers who work with coding agents. Compete on the path from a failure to reviewable evidence, exact code when the mapping is known, and a portable redacted replay. Do not claim parity with enterprise telemetry platforms or treat a passing dashboard demo as production verification.

## Competitive checks

| Official reference | Vibe verified baseline at `c70cbf3` | Release gap / acceptance check |
| --- | --- | --- |
| [Sentry issue details](https://docs.sentry.io/product/issues/issue-details/) and [issue status API](https://docs.sentry.io/api/events/update-an-issue/) | Operator-configured immutable release and file mappings can be cited in investigations and handoffs. | Add explicit resolve/reopen and verifiable regression on a later deployment. A reader and coding agent cannot change incident state. |
| [Honeycomb BubbleUp](https://www.honeycomb.io/blog/introducing-ai-bubbleup) and [OTLP support](https://docs.honeycomb.io/send-data) | Bounded same-release cohorts expose individual samples rather than claiming a production error rate. The documented JSON trace/log projection passes the official Collector gate. | Keep the small cohort limits and show insufficient coverage. A fresh install should reach its first cited incident through one documented route. Do not claim full OTLP support or general high-cardinality exploration. |
| [Better Stack investigations](https://betterstack.com/docs/uptime/incidents/ai-sre/) and [Grafana Investigations](https://grafana.com/docs/grafana-cloud/platform/grafana-assistant/platform/investigation/) | A local, no-key investigation distinguishes evidence, hypotheses, and limits. The coding-agent bridge is read-only. | Protect the handoff from silently changing evidence on later reads. Include source/evidence provenance. Automatic remediation, broad query permissions, and on-call are not release requirements. |

## Release evidence, not certification

Use [OWASP ASVS](https://owasp.org/projects/asvs/) as a technical control checklist; this repository does not claim an independent audit or ASVS certification. Use [WCAG 2.2 AA](https://www.w3.org/TR/WCAG22/) as the UI target; automated checks are necessary evidence, not a complete accessibility audit. Use the [OpenTelemetry OTLP specification](https://opentelemetry.io/docs/specs/otlp/) for the explicitly supported transport subset.

| Gate | Required evidence before release |
| --- | --- |
| Access and secrets | Verify role boundaries through the app entry points across assets, API, and ingest. An anonymous caller gets no private content, a reader cannot write telemetry or state, and the MCP server cannot mutate. Secrets stay out of URLs, artifacts, screenshots, logs and fixtures. Test production misconfiguration fails closed. |
| Telemetry and privacy | Test documented OTLP/HTTP JSON traces and logs with the pinned official Collector; cover bounded bodies/records, partial success, documented retry behavior and duplicate retry semantics. Verify allowlisted projection, separate credentials and no external network destinations chosen by telemetry. Demonstrate that a redacted export never carries internal source mappings, private labels, timestamps or raw IDs. |
| Onboarding | Run the exact published path from clean storage. Capture elapsed machine time separately from operator steps, register a fictional release/source connection, ingest a failure and find it in the browser. Test recovery guidance if credentials or configuration are missing; use no account for the local demo. |
| Lifecycle | Through browser and API, resolve, observe a later release regression, reopen and verify durable state. Test duplicate and delayed telemetry, no invented ordering between opaque releases, role separation, and clear chronological evidence. An acceptance test may use fictional checkout timeout incidents only. |
| Agent handoff | Copy a brief, use MCP on the reviewed evidence, then ingest a newer related event or change a source mapping. Do not silently reuse changed citation labels. Document if pinned snapshots require a fresh brief. Verify offline redacted replay independently. |
| Accessibility | Run automated axe and manual keyboard flows at desktop, common mobile, and 320 CSS px. Inspect focus order, docked content not hiding focus, control target size, dialog focus return, reduced motion, accessible announcements and non-color status labels. Record manual assistive-technology coverage separately. |
| Durability and operations | Test multiple independent function instances against the same store, idempotent ingest and state transitions, UTC quotas, retention, safe migration, recovery to fresh storage, and a tested rollback path. Mark emulator evidence separately. Verify actual provider enforcement and restore only on authorized private synthetic staging and never deliberately exhaust shared provider quotas. |
| Release readiness | Use a clean checkout at the exact PR head, record commands and CI links, and run an authenticated production-shaped smoke at the exact private preview URL. No payment, public launch, real telemetry, or extra provider account without approval. Distinguish code ready for self-hosting, protected synthetic demo, and verified writable hosted service. |

## Reproducible comparison

Start with the three fictional cases in [source connections](source-connections.md) and [request cohorts](request-cohorts.md). For each, capture the same output from Vibe and from separate logs and a local Git checkpoint: failing span, deployed revision, file/line if known, comparable healthy samples and a reproducible fixture. Count operator steps or scripted actions separately from local execution time. This checks workflow coverage; without independent participants it is not usability research or a claim that people work faster.

This page defines acceptance gates. The release record must give each gate an observed result and scope. Unknown remains unknown.

## Five competitor workflow checks

| Reference | Vibe acceptance check | What the check does not prove |
| --- | --- | --- |
| [Sentry environments](https://docs.sentry.io/api/environments/list-a-projects-environments/) | Send the same event ID and a staging-only deploy to isolated localhost stores. Production and staging show independent incidents, credentials, release evidence, and state. Reject a misbound database. | The two paths are not different browser origins. |
| [SigNoz trace details](https://signoz.io/docs/userguide/span-details/) | Use two instrumented services with a real OTLP parent/child chain, timing, and a span-linked log. Display missing edges without inventing a parent. | Missing or dropped spans cannot be reconstructed. |
| [SigNoz application metrics](https://signoz.io/docs/apm-and-distributed-tracing/application-details/) | Show pre/post request volume and 5xx rates with complete comparable aggregate counts. Withhold rates when coverage is partial, missing, or zero. | A higher error rate is observed evidence, not proof a deployment caused it. |
| [Sentry GitHub integration](https://sentry.io/integrations/github/) | Use exact source paths and revision-specific CODEOWNERS data for suggested ownership. A scoped operator can attach or remove a same-repository GitHub issue; readers cannot write. | A suggestion is not a team assignment or GitHub sync. |
| [SigNoz alerting](https://signoz.io/docs/setup-alerts-notification/) | Show observed regression and qualified rate-spike alerts in the environment inbox, with durable deduplication and no alert for insufficient metrics. | An in-app feed is not paging, webhook delivery, or an on-call suite. |

## Focused follow-up checks

| Official reference | Local acceptance check | Boundary |
| --- | --- | --- |
| [Grafana webhook contact points](https://grafana.com/docs/grafana/latest/alerting/configure-notifications/manage-contact-points/integrations/webhook-notifier/) | Start the optional [relay](alert-relay.md) before recording a deploy-backed recurrence. A loopback receiver verifies the signed, minimized envelope; a second relay run does not redeliver an accepted alert. Validate retry limits and the separate feed role against a local Node workspace and local D1. | One operator-configured destination per relay. No provider-specific routing, paging, guaranteed delivery, or hosted integration verification. |
| [Sentry JavaScript source maps](https://docs.sentry.io/platforms/javascript/sourcemaps/) | Compile and throw from a synthetic same-origin Chromium/TypeScript app. [Resolve the generated frame](browser-source-maps.md) against checked local artifacts and exact approved Git blobs; refuse missing, mismatched or stale maps. | Not browser/runtime-wide coverage; a reported frame is not proof of execution or cause. |
| [Honeycomb Service Map](https://www.honeycomb.io/platform/service-map) | In the [trace waterfall](trace-waterfall.md), group observed cross-service parent-child links and make each link lead to its span using the keyboard. Withhold when the trace is capped. | Incident-scoped evidence from one trace, not fleet topology or service health. |

Next release gate: after the draft passes CI, run the same synthetic incidents in private Cloudflare staging. Verify real Access denial and scoped credentials, telemetry persistence and recovery, and optional alert delivery only against an approved synthetic receiver. Keep the decision to launch publicly separate.
