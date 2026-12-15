# Vibe Observability

**AI-native production debugging for developers who build with coding agents.**

Vibe Observability is an open-source observability and debugging platform for people shipping software with Claude Code, Codex, Cursor, Google Antigravity, and similar tools. It helps a developer go from “something broke” to a useful explanation, a reproducible path, and a safe fix without having to become an observability specialist first.

**First release candidate.** A working incident inbox with optional isolated production and staging with structured failures, trace evidence, a read-only coding-agent interface and offline fixture replay.

## Try the demo

Install Node 24.22.3, then run this from the repository root:

```sh
npm run demo
```

Open **http://127.0.0.1:3000**. The demo seeds 80 fictional failures across four groups in memory. Choose **Upstream timeout**, follow **E1** to its failed span, then choose **Preview agent brief** to review, copy or download it. Use **Export redacted bundle** for offline replay. Replay your download locally:

```sh
npm run replay -- ~/Downloads/vibe-fixture.json
```

The demo requires no account, dependency install or inference key. For an already-shipped fixture, run `npm run replay -- fixtures/example.json`.

![Fictional checkout incident with the investigation composer, cited findings, and evidence timeline](docs/images/incident-workspace.png)

[Mobile workstation](docs/images/workstation-mobile.png) · [Agent brief preview](docs/images/agent-brief.png) · [Design system](DESIGN.md) · [Private Cloudflare staging](docs/staging.md)

## Run it with your own app

Use the Node SDK to capture a failed request and its child spans. Each private workspace uses an ingest credential for writers and a separate credential for readers. The Node service stores data in local SQLite. The hosted target runs the same workflow on Cloudflare Workers and D1. Both use the same grouping, quota and evidence rules. The local emulator and self-hosted entry points are covered by the verification suite.

- [First private workspace](docs/setup.md)
- [Separate production and staging environments](docs/environments.md)
- [Onboard one existing Express 5 route without app code changes](docs/express-local.md) and [diagnose setup](docs/setup-health.md)
- [Record your first checkout incident](docs/first-incident.md) and [verify your own app’s first reported source line](docs/first-app-check.md)
- [Hosted option, free-tier tradeoffs and deployment checklist](docs/operations.md)
- [SDK, HTTP API, export format and read-only MCP tools](docs/telemetry.md)
- [Evidence-backed investigation, comparison telemetry and optional local model](docs/investigation.md)
- [Configure incident source connections](docs/source-connections.md) or [register deployed revisions from CI](docs/ci-provenance.md); [resolve same-origin browser TypeScript frames](docs/browser-source-maps.md)
- [Compare healthy and failing request samples](docs/request-cohorts.md), including [region and runtime](docs/cohort-breakdowns.md)
- [Resolve and reopen incidents with a separate operator credential](docs/incident-lifecycle.md)
- [OpenTelemetry HTTP JSON intake](docs/opentelemetry.md) and [cross-service trace waterfall](docs/trace-waterfall.md)
- [Commit-specific code ownership and GitHub issue links](docs/github-triage.md)
- [In-app regression alerts](docs/regression-alerts.md) and [optional signed webhook relay](docs/alert-relay.md)
- [Pinned Codex skill bootstrap and review](docs/skills.md)
- [Resume checkpoint and test commands](docs/checkpoint.md)
- [Incident-to-fix benchmark: Vibe vs logs + Git](docs/incident-to-fix-benchmark.md)
- [Market and industry release gates](docs/market-release-gates.md)
- [Customer evidence, competitor comparison, and local roadmap](docs/market-research-2026-12.md) · [December agent workflow review](docs/market-agent-workflows-2026-12.md)
- [Instrumented release traffic and HTTP 5xx rates](docs/release-traffic.md)
- [Verify a reviewed fix case on localhost and attach it to a pinned incident](docs/local-fix-verification.md)

## The problem

AI coding agents make it easier to ship software, but production failures still require developers to piece together logs, traces, metrics, deploy history, and code context. Existing observability tools can be powerful, but their setup and workflows often assume dedicated platform teams and deep operational expertise.

## Product direction

Vibe Observability aims to make production debugging feel natural in both a dashboard and an AI coding agent:

- **Start from the symptom.** Search or describe an error in plain language and find related logs, traces, requests, and deployments.
- **Explain with evidence.** Summaries link back to the events and code context that support them; the product should distinguish evidence from hypotheses.
- **Reproduce locally.** Turn a production issue into a shareable, privacy-aware debugging bundle with the relevant request context.
- **Work where code is written.** Offer agent-friendly context through documented APIs and MCP, with integrations for Claude Code, Codex, Cursor, and Google Antigravity.
- **Keep operators in control.** Use least-privilege access, explicit data retention, redaction, and human approval before any production-changing action.

## First release scope

A structured intake event contains a failing request and up to eight typed child spans. The inbox groups related failures across releases. Selecting a group shows recent trace evidence, a deterministic investigation with citations, and a separate hypothesis to check. An optional MCP server lets a coding agent discover groups and inspect their evidence. The redacted bundle preserves a synthetic timing and status pattern for offline replay.

## Design principles

- Useful for one developer before it is useful for a platform team.
- Open standards and portable data formats where practical.
- AI suggestions are inspectable, cite their evidence, and never silently change production.
- Sensitive data is minimized, redacted, access-controlled, and governed by clear retention settings.
- Fast setup, sensible defaults, and a clear path from local development to a cloud deployment.

## Repository map

`src/` contains the SDK, HTTP service, shared validation and query plans. `public/` contains the dashboard. `migrations/` is shared by SQLite and D1. `cloudflare/` contains the optional Worker and its pinned CLI. `agent/` contains the optional MCP server. `vercel-stage/` contains the protected fictional preview adapter. `fixtures/`, `scripts/` and `test/` contain the sample catalog, replay tool and verification suite.

## Contributing

Contributions and design discussion are welcome. Before opening a large implementation PR, start an issue describing the user problem, proposed workflow, and tradeoffs. Keep changes focused and include setup or usage documentation for any new capability.

## License

This project is licensed under the MIT License. See [LICENSE](LICENSE).
