# Localhost observability release gates

Vibe's regression feed shows observations, not proof that monitoring has
covered every recent incident. A persisted observation, a scheduler run, a
completed evidence window and notification delivery are separate facts.
The current reader coverage warning describes scan pressure only; it does
not correct missed alerts. No customer data or hosted staging is needed for
the localhost gates below.

| Capability | Current Vibe boundary | First localhost gate |
| --- | --- | --- |
| Search and correlate logs | Bounded OTLP logs and incident/trace-linked excerpts; no general Logs Explorer. | Query one environment with explicit time, service, severity and literal text filters. Use stable pagination with a tie-breaker and a strict result budget; show an exact retained trace/span only within the current scope. Seed two environments, tied timestamps, repeated text, retries, and missing traces; verify no secrets in the UI or exports. Follow [Datadog Log Explorer](https://docs.datadoghq.com/logs/explorer/search_syntax/), [Coralogix Explore](https://coralogix.com/docs/user-guides/data_exploration/search/) and [Loki cardinality guidance](https://grafana.com/docs/loki/latest/get-started/labels/cardinality/). Keep trace IDs out of aggregation labels. |
| Telemetry health | Local quota snapshot and best-effort scan pressure; not collection completeness. | On a controllable clock, distinguish never seen, fresh complete (including zero errors), delayed/partial, stale, and evaluation error. Track admission and downstream/export failures separately. Silence and parser errors cannot mark a service healthy. See [OpenTelemetry Collector telemetry](https://opentelemetry.io/docs/collector/internal-telemetry/) and [Grafana alert states](https://grafana.com/docs/grafana/latest/alerting/fundamentals/alert-rule-evaluation/nodata-and-error-states/). |
| Alert evaluation and delivery | Release-backed recurrence/spike observations, a bounded scanner, signed delivery; no generic rule lifecycle. | With live local SQLite/D1, sustained breach yields one logical firing; duplicate events and restart do not repeat it; silence and evaluator error do not recover it; fresh complete evidence yields one logical recovery. Inspect attempts separately from rule state and test dropped ticks, backlogs, dedupe and retry. Compare [Datadog missing-data handling](https://docs.datadoghq.com/monitors/guide/on_missing_data/), [Coralogix log thresholds](https://coralogix.com/docs/user-guides/alerting/create-an-alert/logs/threshold-alerts/) and [Coralogix delivery history](https://coralogix.com/docs/user-guides/data-layer/system_dataspace/notification_deliveries/). |
| Request metrics and SLOs | Complete, bounded deployment-window reports support before/after comparisons. The [offline replica reconciler](release-traffic.md#reconcile-replica-reports-offline-opt-in) separates measured zero, missing replicas, and partial counts against a reviewed roster. The [request availability API](request-availability.md) can read one exact 5–60-minute stream without an incident or rollout. Sampled traces are not denominators. | Compare unsampled counts and bounded latency buckets with an authoritative synthetic traffic ledger. Withhold rates and budget state on missing replicas, resets, gaps or partial data. Reconcile duplicates and demonstrate a breach and measured recovery at two windows before calling a burn-rate signal supported. |

Build in this order: make unreliable coverage obvious, establish evaluator
and data-freshness evidence, implement bounded log search, then add
unsampled service metrics and SLOs. Run both localhost Node/SQLite and
local Cloudflare Worker/D1 when changing a shared path. Keep custom query
languages, archive/rehydration, live tail at scale, anomaly models, on-call
routing and agent-authored rules out of the first production gate. A green
branch and localhost proof do not substitute for a private environment's
access, load, restore and rollback tests.
