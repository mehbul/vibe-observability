# Verify your own application's first incident

Vibe's workshop proves that Vibe runs. This check answers a different question: **did a failure from my instrumented application reach my private workspace, and does its latest event point to the build and line I expected?**

For a fresh **Express 5** service, start with [guided discovery](express-local.md) when you don't know the file or line. For another service or an existing workspace, use the explicit incident check below.

## Before you run it

- Start a private **localhost** Vibe workspace with the [scoped CI source registry](ci-provenance.md) enabled. See [first workspace setup](setup.md).
- Onboard one service and route, register a specific Git revision with approved files, and instrument the service using the [server SDK](telemetry.md). To check a browser use a supported [same-origin TypeScript build](browser-source-maps.md).
- Trigger one known, safe failure in **your local application**, then use the incident ID returned by intake. Keep the reader token in its own private file. Don't give it to your application, a browser client or a coding agent.

Use the manifest from the build used by your local application, not a branch name or an unrelated checkout. If you haven't saved it, the [CI registration tool](ci-provenance.md) can write it with `--print`. It is the same credential-free document used to register your release; keep it private because it contains internal paths and release metadata.

From the Vibe repo:

```sh
VIBE_VERIFY_WORKSPACE=http://127.0.0.1:3000 \
node --env-file=.vibe/reader.env scripts/check-first-app.js \
  INCIDENT_ID /path/to/build-manifest.json src/checkout.ts 42
```

Replace the incident ID, manifest path, and expected original file and line. For a configured local staging scope append `/env/staging` to the URL. The only supported host is literal loopback `127.0.0.1` over HTTP. The checker only reads the named incident, never follows redirects and doesn't call GitHub, write telemetry, mutate the workspace, invoke an AI service, or upload a file. The output is a short JSON result and never includes your IDs, token, code paths, raw logs or incident response. Exit is zero only for `verified`.

| Result | Where to look |
| --- | --- |
| `not_private` / `wrong_credential` | Use a private workspace, not the demo, and its reader token, not an ingest or deploy token. |
| `incident_missing` / `wrong_scope` | Check the intake receipt, scope and E1's service/release. Another failure in the same group can move E1. |
| `source_unknown` / `commit_only` | Check registration and the top reported frame. A commit link or manually mapped file isn't enough. |
| `source_mismatch` | Compare the revision actually used by the local app and the expected original path and line. For compiled code verify artifacts from the same build. |
| `evidence_changed` / `fixture_invalid` | Refresh and rerun; don't hand off an outdated or invalid fixture. |

A pass verifies the **reported** frame against your declared expectation and rereads the same evidence pin. It also validates the attached redacted fixture through Vibe's offline replay parser. It does not establish root cause, verify the GitHub URL remotely, prove what code production ran, or prove the fixture reproduces application behavior. To test a fix against actual behavior, use the separate [local fix verification](local-fix-verification.md) workflow.

## Why this is the next product test

[Sentry's Next.js setup](https://docs.sentry.io/platforms/javascript/guides/nextjs/) includes guided instrumentation and first-event capture. [Sentry Seer](https://docs.sentry.io/product/ai-in-sentry/seer/) already offers telemetry-aware investigation and agent handoff; a coding-agent connection by itself is not a differentiator. [Jam](https://jam.dev/resolve) captures browser reproduction context and sends it to coding agents. Vibe should not build a broad APM dashboard or a session recorder to compete with either. Its narrower job is to move developers from a server-side deploy regression to a trustworthy line of code and a reviewable fix test, with no required inference provider.

A public [developer report about rebuilding separately from symbolication artifacts](https://github.com/getsentry/sentry-javascript/issues/14027) illustrates why “telemetry received” is not enough. It's one report, not current failure rates, search volume or proof of demand. This check makes the handoff fail clearly when the code identity is wrong; it doesn't remove the remaining installation steps.

**Next validation:** use this workflow in two existing Node services, not Vibe's demo, before expanding frameworks. Give each a known regression plus a wrong-build control. Record installation steps, time to the first correctly cited line, and whether a coding agent can verify a fix without raw customer payloads. Treat success and adoption as separate questions. Keep the work local until private staging is explicitly approved.
