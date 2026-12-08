# Vibe Observability

**AI-native production debugging for developers who build with coding agents.**

Vibe Observability is an open-source observability and debugging platform for people shipping software with Claude Code, Codex, Cursor, Google Antigravity, and similar tools. It helps a developer go from “something broke” to a useful explanation, a reproducible path, and a safe fix without having to become an observability specialist first.

> **Project status: idea and repository foundation.** The product implementation has not started yet. The first milestone is to choose and build a small, working end-to-end slice with contributors.

## The problem

AI coding agents make it easier to ship software, but production failures still require developers to piece together logs, traces, metrics, deploy history, and code context. Existing observability tools can be powerful, but their setup and workflows often assume dedicated platform teams and deep operational expertise.

## Product direction

Vibe Observability aims to make production debugging feel natural in both a dashboard and an AI coding agent:

- **Start from the symptom.** Search or describe an error in plain language and find related logs, traces, requests, and deployments.
- **Explain with evidence.** Summaries link back to the events and code context that support them; the product should distinguish evidence from hypotheses.
- **Reproduce locally.** Turn a production issue into a shareable, privacy-aware debugging bundle with the relevant request context.
- **Work where code is written.** Offer agent-friendly context through documented APIs and MCP, with integrations for Claude Code, Codex, Cursor, and Google Antigravity.
- **Keep operators in control.** Use least-privilege access, explicit data retention, redaction, and human approval before any production-changing action.

## Intended first release

The initial release should prove one complete workflow before broadening the platform:

1. Capture structured application errors and request traces through a small SDK or OpenTelemetry-compatible intake.
2. Group related failures and show the request, release, and service context needed to investigate them.
3. Provide an evidence-linked AI explanation and a copyable prompt or MCP tool result for a coding agent.
4. Let a developer export a redacted issue bundle for local reproduction.

The exact stack and deployment model are open design questions. Keep the first implementation small, self-hostable, and friendly to a single developer or small team.

## Design principles

- Useful for one developer before it is useful for a platform team.
- Open standards and portable data formats where practical.
- AI suggestions are inspectable, cite their evidence, and never silently change production.
- Sensitive data is minimized, redacted, access-controlled, and governed by clear retention settings.
- Fast setup, sensible defaults, and a clear path from local development to a cloud deployment.

## Repository map

This repository currently contains the product brief and agent guidance. Application code, architecture decisions, and deployment instructions will be added as the first implementation takes shape.

## Contributing

Contributions and design discussion are welcome. Before opening a large implementation PR, start an issue describing the user problem, proposed workflow, and tradeoffs. Keep changes focused and include setup or usage documentation for any new capability.

## License

This project is licensed under the MIT License. See [LICENSE](LICENSE).
