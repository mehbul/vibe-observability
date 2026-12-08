# Development skills

From the root, run `sh tools/skills/bootstrap.sh`. The app runs independently of these optional Codex tools. The bootstrap uses npm's integrity-locked dependency graph, omits lifecycle scripts and telemetry, verifies the selected content by SHA-256, and installs only project-local copies for Codex. Inspect the script and selected files before updating pins. Linux/macOS with GNU sha256sum, git, Node and npm is required for this bootstrap.

The npm registry named GitHub Actions (npm OIDC) as the publisher of skills 1.10.1. Its repository, gitHead and integrity matched the Vercel Labs repository, peeled v1.10.1 tag and npm lock. The CLI and its dependencies live under tools/skills. [CLI documentation](https://www.skills.sh/docs/cli) · [Release source](https://github.com/vercel-labs/skills/tree/71e158fd4abf3aa2f1c9d51d06e83d74a1cfa862)

We used find-skills to identify UI design guidance. Its CLI searches returned no results here and the environment proxy rejected the skills.sh catalog host. Its documented catalog route and official GitHub source were available for review. The find-skills global-install example is outside this project's scope. Frontend Design contains design guidance and a license. We applied its typography, responsive hierarchy and visual review guidance. We excluded the webapp-testing skill because its black-box script guidance conflicts with review-before-execution. Third-party instruction files and temporary local lock paths stay outside Git. [Find Skills](https://www.skills.sh/vercel-labs/skills/find-skills) · [Frontend Design](https://www.skills.sh/anthropics/skills/frontend-design)

## Release verification

The pinned CLI searches for Cloudflare D1, OpenTelemetry, MCP, accessibility and browser testing returned no matches. Direct catalog access from the execution environment returned HTTP 403. The official catalog pages and the pinned GitHub sources were available. The bootstrap verifies each installed file against its content manifest.

- Cloudflare's Workers Best Practices informed the runtime review, particularly request bounds, binding access and auth. Deployment configuration retains private credentials and disables hosted observability by default. Its optional public feedback workflow was outside this work. [Workers skill](https://www.skills.sh/cloudflare/skills/workers-best-practices)
- Addy Osmani's Accessibility skill informed the keyboard checks and local axe run against rendered loading recovery, empty and populated states. The project runs its pinned local axe dependency. [Accessibility skill](https://www.skills.sh/addyosmani/web-quality-skills/accessibility)
- MCP used the official SDK and protocol directly. The catalog's MCP Builder includes external model evaluation, and the OpenTelemetry results were not needed for the SDK-based v1 release. Browser checks use the repository's reviewed Playwright tests. [MCP specification](https://modelcontextprotocol.io/specification/2025-11-25/server/tools)

The scoped Find Skills search for OpenTelemetry returned no matches. The catalog’s Grafana skill targets Alloy and Grafana Cloud. The intake implementation used the OpenTelemetry protocol, HTTP semantic conventions and official Collector exporter reference directly. [Catalog candidate](https://www.skills.sh/grafana/skills/opentelemetry) · [Protocol](https://opentelemetry.io/docs/specs/otlp/)
