# Find an existing incident by a reviewed trace ID

The redacted Sentry case and its portable export never contain a trace ID.
The Sentry importer remains offline and does not automatically link incidents.
This separate reader-only operation is for an operator who independently
reviewed one exact trace ID from the event.

In the normal private incident workspace, expand **Find incident by trace ID**.
Enter a reviewed full ID, choose **Check for exact match**, then choose
**Open matched evidence** if Vibe finds one exact, retained failure. The input is
cleared as soon as you submit. The offline Sentry import screen has no lookup.
If the pinned snapshot changes before you open it, Vibe stops rather than
substituting the latest evidence.

Use `POST /api/v1/imported-cases/trace-match` on your existing private
workspace, or prefix it with `/env/staging` for its separately configured
workspace. Send `Content-Type: application/json`, that workspace's reader
credential, `X-Vibe-Trace-Match: 1`, and a JSON body with exactly one field:
`traceId`, a nonzero 32-hex ID. Same-origin browsers can use the normal
reader credential, but cross-origin and same-site cross-origin requests are
denied. The fictional Node demo does not expose the operation.

Do not place the trace hint in a URL, workbench export, downloads, browser
storage, or an agent message. The matcher hashes it before database lookup
and does not write it or include it in a response. Configure any external
reverse proxy, log collector, or browser debugging capture not to record
private request bodies. Keep the hint only until the operator approves and
submits it.

A match returns `{state:"matched", incidentId, evidenceVersion}`. Use the
same workspace's normal incident endpoint with the `Vibe-Evidence-Version`
header to reopen the pinned evidence; on `evidence_changed`, ask before
switching to newer evidence. The pin attests which Vibe evidence was read,
not that Sentry reported the correct root cause, or that a fix passed.

Lookup uses the full canonical trace hash in retained failure rows. It links
only a single incident in the active workspace and only if the trace is in
the same pinned snapshot. A log, successful request, timing-only span, route,
release, or Git revision is not enough. Expired, missing, multiply matched,
over-budget, and out-of-snapshot traces all return just
`{state:"no_exact_match"}`. The operation neither changes Vibe data nor
contacts Sentry or GitHub.

Before enabling this in a hosted environment, apply the indexed migration to
every configured database. The current rollout sequence includes synthetic
Node and Worker scope tests and D1 row-cost assertions; no raw hint is kept in
any public fixture.
