# Agent guidance

## Product context

Build Vibe Observability: an AI-native production observability and debugging platform for developers shipping applications with Claude Code, Codex, Cursor, and Google Antigravity.

The core user is a vibe coder who needs to understand production failures without a dedicated SRE team. Help them move from a symptom to evidence, a plausible explanation, and a reproducible issue. AI output must link to supporting logs, traces, releases, or code context and clearly label uncertainty.

## Product constraints

- Favor a small, end-to-end, self-hostable first release over a broad feature surface.
- Prefer OpenTelemetry and portable formats when they fit the use case.
- Treat production data as sensitive: minimize collection, redact secrets and personal data, and document retention and access behavior.
- Do not make production-changing actions automatic. Keep human approval in the loop.
- Keep agent integrations documented and tool outputs useful to both humans and coding agents.

## Working in this repository

- Read the README and existing project docs before making architecture choices.
- Preserve existing local changes. Inspect Git status before editing or committing.
- Document setup, configuration, and operational behavior alongside new features.
- Do not claim an AI diagnosis is proven unless its supporting evidence is available to the user.
