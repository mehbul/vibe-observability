# Why a source line is missing

The incident view and the read-only MCP investigation describe the latest
retained failed request, **E1**. A Git commit link is not a verified line. A
reported frame links to reviewed source; it is not a root-cause or fix claim.
The source check is scoped to the current workspace, service and release.

Use [the Express kit doctor](setup-health.md) to check a prepared localhost kit
without changing it. For generic Node and Cloudflare workspaces, follow the
action for the diagnostic below. The MCP tool exposes the code and action as
structured data; it cannot edit configuration or register builds itself.

## Mapping not configured

`mapping_not_configured` → `check_source_configuration`

Check how this workspace was started. For the Express kit, use the generated
`workspace.env` and check that the process actually loaded it. The CI path
needs a configured deploy scope for this service and a scoped deploy
credential; a reader or ingest token cannot substitute. If you use an
operator-managed map, check its service and release entries instead. See
[CI registration](ci-provenance.md) and [operator source mapping](source-connections.md).
Never share credentials in an agent prompt. Correct the intended local
process before collecting a fresh failure.

## Build not registered

`build_not_registered` → `register_observed_release`

The workspace has CI source registration for this service, but no registration
for this observed release in the current repository scope. Have the operator
register its exact Git revision and reviewed files. For a fresh Express kit,
run `node scripts/guide-express.js register "$KIT"` before triggering another
failure. Registration does not retrofit a frame dropped on an older event.

## Frame unavailable

`frame_unavailable` → `check_frame_capture`

The registered commit is known, but E1 has no usable approved frame. Check that
the instrumented app is running the right checkout, that the test throws or
rejects on the approved route, and that the possible source file is in the
build manifest. Trigger another failure after correcting the capture setup.
A bare 503 or excluded file is not a reason to invent a line.

## Source unavailable

`source_unavailable` → `review_source_setup`

Review the settings and source evidence together. A commit-only operator
mapping, an ambiguous location, or conflicting source configuration can leave
the line unverified. If the CI registration and manual mapping disagree,
correct the mismatch rather than choosing the more convenient line. Continue
with the evidence that is available and keep the location unverified.

## Source linked

`source_linked` → `review_reported_line`

Review the location and its evidence type. A configured operator mapping and
an approved CI stack frame have different provenance. Neither verifies a fix;
that requires a [reviewed local behavior check](local-fix-verification.md).

The diagnostic contains only fixed codes and actions, not raw telemetry,
tokens, or configuration paths. Changing a diagnosis invalidates the pinned
snapshot. A stale result needs a new brief rather than an unpinned retry. The
diagnostic is not included in the redacted offline fixture. Older deployments
may omit it; absence is not proof that mapping is unconfigured.

## Local validation

In a blinded internal agent exercise, a clean Express app began without a
Vibe kit or a known source location. An incomplete launch captured a failure
but returned `mapping_not_configured`. The agent followed that action, found
the missing CI source scope, started the workspace with the complete profile,
registered the build and triggered a fresh failure. The new event matched the
held-back Git revision, file and line. The exercise provided a disposable
launcher so all local processes could run in one shell; it was not a timing
comparison or independent developer validation.
