# Market review: from failure to verified fix

December 15, 2026. This supplements the [earlier market review](market-research-2026-12.md)
with the agent workflow competitors and a narrower decision. Features are based on
official product documentation, not teardown tests, customer interviews or market share.

## What we're trying to win

- **Founder:** win one job, not every observability category: turn a real server failure into evidence a coding agent can use to verify a fix. Keep the evidence path account-free and provider-free.
- **Solo developer:** setup should not require an application patch, an account, or a paid model. Diagnostics need to explain the next useful action when setup stalls.
- **Senior developer:** show what was observed, what revision and evidence were reviewed, what is still a hypothesis, and what the local test actually checked. Never translate a staleness or attribution failure into a plausible source line.

| Segment | Official product evidence | Decision for Vibe |
| --- | --- | --- |
| Error tracking and code handoff | [Sentry Express](https://docs.sentry.io/platforms/javascript/guides/express/) instruments routes automatically; [Seer](https://docs.sentry.io/api/seer/start-seer-issue-fix/) includes diagnosis and agent handoff/PR options. | Remove the route edit for supported local Express. Make proof a reviewed bad-vs-candidate test, not a suggested fix. |
| Closest code-first alternatives | [Rollbar MCP and Resolve](https://rollbar.com/platform) connect release evidence to a tested pull request; [GlitchTip MCP](https://glitchtip.com/documentation/mcp/) exposes error, performance and log data with optional issue updates; [NestJS Observe MCP](https://www.observe.nestjs.com/documentation/mcp) offers framework-specific tools and a copyable agent prompt. | A tested change, MCP, and prompt handoff are not unique. Compete on simple local verification, narrow credentials and human-reviewed evidence, not automated PR creation or broad telemetry. |
| Investigation | [Honeycomb BubbleUp](https://www.honeycomb.io/blog/introducing-ai-bubbleup) compares dimensions; [Honeycomb agent skills](https://github.com/honeycombio/agent-skills) teach an investigation method; [Grafana Investigations](https://grafana.com/docs/grafana-cloud/platform/grafana-assistant/platform/investigation/) tracks evidence and hypotheses. | Document the actual agent path. Keep observations separate from hypotheses and skip unsupported conclusions. |
| Telemetry MCP and incident response | [Dash0](https://www.dash0.com/docs/dash0/ai/agent0/overview/use-agent0/query-telemetry-via-mcp) separates telemetry queries from investigation delegation; [Better Stack](https://betterstack.com/docs/ai-sre/mcp-server-comparison/) and [Datadog Bits](https://docs.datadoghq.com/bits_ai/bits_investigation/investigate_issues/) go wider into SRE investigation. | Make the read-only path reliable and machine-readable. No shell, write or auto-remediation authority in MCP. |
| Browser and replay | [PostHog](https://posthog.com/learn/error-tracking/agent-prompts-and-mcp) publishes an error-tracking agent playbook; [Jam](https://jam.dev/blog/meet-the-new-jam-mcp/) hands off browser and network context; [Replay](https://docs.replay.io/reference/replay-mcp/tools) inspects real execution recordings. | Make onboarding visible in MCP docs. Do not describe our redacted offline fixture as session replay or application reproduction. |
| Broad observability | [ClickStack](https://clickhouse.com/use-cases/observability) covers broad telemetry; [SigNoz's vendor-run MCP benchmark](https://signoz.io/observability-mcp-benchmark/) uses correctness, failed calls, time, tool count and tokens. | Adopt the measurement idea, not the platform scope. No head-to-head or parity claim. |

## This increment

- [Express preload](express-local.md) observes a supported app's opt-in localhost route without editing the source or installing a production SDK. A legacy router can still use manual setup.
- [MCP evidence results](telemetry.md) and the [agent first-session playbook](agent-first-session.md) use the [structured MCP tool result](https://modelcontextprotocol.io/specification/2025-11-25/server/tools#structured-content) with equivalent JSON text for older clients. Search, pinned evidence, refresh, and local proof are distinct steps. The bridge never runs a fix test itself.

## What to measure before expanding

On an existing Express app, give a developer only the docs, the failing route
and the symptom. Hold back the expected revision/file/line. Compare the current
preload, the old manual setup, and ordinary logs + Git on comparable cases.
Time setup, first retained receipt, first correct Git line and actual local fix
proof separately. For MCP, record calls and failures and whether it stopped on
a stale pin instead of silently substituting evidence. Include clean known-bad
and fixed checkouts, wrong served revision, omitted helper, and status-only 503.

Automated fixture tests and stdio protocol tests verify mechanics, not that teams
adopt Vibe or finish faster than with competitors. No independent timing or
production evidence has been collected for this increment. Private Cloudflare
access, persistence and recovery remain separate launch gates. Additional
frameworks or incident imports are candidates once trials show the need.
Broader dashboards, on-call, full browser replay and automated fixes stay out
of this release.
