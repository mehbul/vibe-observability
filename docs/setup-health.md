# Diagnose the first local Express incident

This is for a **prepared one-route Express 5 rehearsal kit**, not a hosted workspace or a general-purpose health endpoint. From the Vibe checkout:

```sh
node scripts/guide-express.js doctor "$KIT"
```

The output is JSON with the completed stages and the first blocker. It never includes tokens, checkout paths, incident IDs, Git revisions, or raw telemetry. Exit 0 means a reported location matches the kit's reviewed manifest and pinned incident. It does **not** prove root cause, a successful fix, or production readiness. For the location use `discover "$KIT"` privately. For behavior use [a reviewed fix check](local-fix-verification.md).

| Stage | Example results | What the check establishes |
| --- | --- | --- |
| Kit | `kit_unreadable`, `kit_scope_mismatch`, `credential_files_disagree` | The prepared files agree on loopback port, route, release, reviewed files and separate roles. It doesn't inspect application source or infer the live process's environment variables. |
| Workspace | `workspace_unreachable`, `workspace_not_recognized`, `workspace_not_private`, `reader_rejected` | Reaches the intended kind of private workspace and confirms reader access. If the anonymous request doesn't return the expected Vibe challenge, no credential is sent. Redirects are not followed. |
| Registration | `registry_unavailable`, `no_active_registration` | The CI registry is enabled and has an active registration. The count isn't evidence of the matching build; that requires the incident's registered source. Register before recording a fresh local failure. |
| Intake | `no_matching_failure`, `wrong_release_or_scope`, `workspace_not_fresh` | An event was retained for the kit's route, method and release. Absence doesn't tell you whether the app ran, skipped a status-only 5xx, failed to enqueue or was rejected upstream. Check the route and the probe's local counters, then retry a synthetic throw or rejection that finishes as a 5xx. |
| Source | `source_unknown`, `commit_only`, `source_mismatch`, `evidence_changed`, `source_verified` | The reported source is checked against the exact build, reviewed paths and evidence pin. If only the commit is known, add the missing approved helper to a fresh kit rather than guessing. |

The [incident source diagnostic](source-diagnosis.md) separately interprets the latest retained failure for the workspace and MCP.

The doctor reads bounded kit files and performs only local GET requests. It uses the reader credential only after an anonymous check, never sends the ingest or deploy token, and writes no events, configuration or source. It cannot prove an ingest credential works until a matching event is already visible; it diagnoses only the small rehearsal workspace, not a busy production inbox. If the listing is paged, it refuses to infer from an incomplete page.

## Market reference and validation

[Sentry CLI](https://cli.sentry.dev/commands/) separates configuration/authentication, event inspection and source map commands. [Datadog's APM connection troubleshooting](https://docs.datadoghq.com/tracing/troubleshooting/connection_errors/) checks whether an agent is reachable before attributing missing traces to instrumentation. [OpenTelemetry Collector troubleshooting](https://opentelemetry.io/docs/collector/troubleshooting/) recommends checking each hop and confirming that data was actually received. Vibe applies that separation to a smaller localhost workflow, with no paid provider and no automatic test traffic. It is not a replacement for production APM or a guarantee of setup parity.

The automated checks cover an unrelated loopback service, a redirect, a rejected reader token, missing registration/incident, successful source verification and received-but-unmapped evidence. The real Express benchmark also diagnoses a missing approved helper. These are local engineering checks. Independent onboarding with an existing developer-owned service and private hosted Access, persistence and recovery checks are still release gates.

Preload kits also check whether the installed Express resolves router 2.3.x.
`preload_unavailable` means install the app dependencies or use the manual probe;
`preload_supported` does not prove the app was launched with the preload.
