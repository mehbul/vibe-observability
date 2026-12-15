# Incident-to-fix benchmark

Can a developer or coding agent find the correct Git location and verify a fix
more reliably or quickly with Vibe than with plain logs and Git? A plausible
frame or a passing response from the wrong served revision does not count.

## Automated localhost regression run

From the Vibe repository:

```sh
npm ci --prefix test/express-deps --ignore-scripts --no-audit --no-fund
node scripts/benchmark-incident-fix.js
```

The Workspace CI workflow also runs this command. The script starts two arms
on identical disposable Express checkouts, using three synthetic cases: a
direct synchronous throw, a hidden helper rejection in a mounted router, and a
target error preceded by an unrelated failure. Ordinary logs retain the
useful stack, route and synthetic revision; that arm uses Git to confirm the
frame and an equivalent HTTP test contract. The Vibe arm sets up a private
workspace and reaches source and a reviewed proof using the same fixture.
The fixture runs no model. Both arms already know the route and receive a
supplied candidate; the runner is not evaluating who can author a fix.
Fixtures are disposable and use only localhost. No credentials or app logs
are emitted in the report.

The JSON reports Node and dependency versions, generated fixture revisions,
order and per-arm outcomes. Times in milliseconds: fixture preparation and arm
setup are separate; receipt and source are both measured from the triggering
request; proof includes candidate startup and is measured separately. Total
is measured from arm startup through the passing proof, before the negative
controls. Dependencies are already installed. Do not compare these times to
a person's setup time or pool scripted and independent results.

Controls per case: a status-only 503 is not attributed to a throw; a
candidate serving the wrong revision is **Unverified** even if its response
looks fixed. Vibe must reject a stale evidence pin without sending new event
data. The runner exits nonzero if a proof or control is wrong. Omitted source
helpers are exercised in the [preload suite](express-local.md#verification).
The automated noisy case does not simulate full release triage across
disconnected systems.

## Independent developer or coding-agent trial

Give participants a disposable existing app, the failing route and symptom,
and the assigned arm's instructions. The evaluator alone retains the expected
revision/path/line and test contract. Keep the answer key and evaluator files
outside the participant's workspace. Lock the source answer before giving
both arms the same reviewed contract. Independently rerun the check and
verify both served revisions.

- **Logs + Git:** Keep ordinary logs and stack traces, the same raw request
  and release records, the same checkout, and ordinary local test tools.
  Do not make useful logs worse. No Vibe, MCP or generated brief.
- **Vibe:** Same app and underlying records, plus documented setup, incident
  view or [read-only MCP](agent-first-session.md), and the local verifier.

Use one clear-stack fixture and one with genuinely scattered request, release
and helper clues. Both arms must have access to the same underlying records.
Use matched cases with different routes/files so nobody solves the same bug
twice. Rotate fixture assignment separately from Vibe-first vs logs-first
order. Keep workstation, dependency state, time cap and permissions
comparable. For agents, use a fixed client, model and settings with a fresh
session each time. Report human and agent runs separately.

| Measure | Rule |
| --- | --- |
| Setup | Instructions received to arm ready, including retries and help. |
| First correct source | First exact revision/path/line. Record earlier wrong claims and unresolved cases. |
| Actual fix proof | The same reviewed case reproduces on bad and passes on the intended candidate. Report passed, failed, unverified or timed out. |
| False positives | Count wrong source asserted as verified, stale substitution and unprovable claims of a fix. Include status-only and wrong-build controls. |
| Agent overhead | Tool calls, failed calls, retries and tokens if observable. Leave unknown values blank. |

Publish per-run outcomes with denominators. Keep timeouts in success-rate
denominators and report median timings alongside the count of timed
successes. The scripted benchmark verifies integration; it does not establish
adoption, production reliability or a speed advantage.

### Score a held-out report

Run this as the evaluator, not from the participant's checkout:

```sh
node scripts/score-incident-trial.js KEY.json REPORT.json BAD_PORT CANDIDATE_PORT BAD_CHECKOUT CANDIDATE_CHECKOUT
```

- The private key has `badRevision`, `source` (exact `commit`, repo-relative
  `path`, and positive `line`, or `null`), and `case` (the object described in
  the [local verifier](local-fix-verification.md), or `null` if no proof case
  was reviewable). When the case is null, omit ports and checkouts.
- The report has `capMs`, `setupMs` (or `null`), `timedOut`, `reportedFix`
  (`not_run`, `passed`, `failed`, or `unverified`), and `claims`. Each claim
  has `atMs` from the same start, `source` in the same format, and a boolean
  `verified` indicating whether the participant claimed verification.
  Keep earlier wrong claims rather than editing them out.

The evaluator reruns the reviewed case through the same loopback verifier
and checks the clean Git checkouts and served revisions. The score omits the
answer key and evidence contents. Store per-arm assignment and participant
type separately; score controls even if the participant ran out of time.
