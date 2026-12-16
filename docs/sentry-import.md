# Bring one Sentry error to a coding agent

Keep Sentry as your monitor. Vibe can turn a single saved Sentry error event
into a small JSON case for an agent working in your local repository. The
importer needs no Sentry API key or model account.

## In the workbench

Open **Import Sentry event** from the incident workspace. Choose a saved raw
event JSON file or try the fictional example. If you want a location or
release comparison, expand the optional controls and specify the paths or
revision you have reviewed. Choose **Build case**, then review the evidence
and preview the exact handoff. You can copy the agent instructions plus case
or download only the case JSON.

Once the screen loads, parsing and case creation run entirely in the browser.
The screen makes no network requests while you work and never saves a draft automatically. The file name may appear in your browser's file picker, but not in the
case. The exact shared parser and schema are also used by the terminal
command. The case is not added to the live Vibe inbox.

## Save, reopen, and hand off a redacted case

On a loopback Vibe workspace, choose **Save redacted case here** after
reviewing a real imported event. The case shelf holds up to 20 cases
in this browser profile and origin. The original event, filename,
and working inputs are never saved. Search by exception type or case ID,
open the case again, or delete it from this browser. Deletion does not
remove previous downloads. Deleting or replacing a saved case in another
tab clears its open preview, export and local proof in this browser when the
storage change arrives. Use a private browser profile for sensitive cases.
The fictional example cannot be saved.

To let a local MCP client read a case, choose **Export saved case for MCP**
and move the downloaded `<case-id>.json` into a dedicated private folder
outside Git and outside any web server's document root. Set the absolute
folder path as `VIBE_SAVED_CASE_DIR` in the MCP server configuration and
restart that client. Share the reviewed handoff's case ID and evidence
SHA-256 with the agent. The new read-only tool requires both values,
returns only the validated minimized case, and never reads browser
storage, lists the folder, runs a test, or contacts Sentry.

## Verify a saved case locally

In an open saved case, expand **Verify a local fix**. Select a reviewed JSON
test like this one and enter the full Git SHAs for the independently
identified known-bad and candidate revisions:

```json
{
  "path": "/checkout",
  "field": "ready",
  "reproduces": { "status": 503, "value": false },
  "fixed": { "status": 200, "value": true }
}
```

Use two clean local checkouts running on two loopback ports. The test
only supports one GET with a known JSON field, exact status and exact
scalar value on either side. Each running app must report its own full
revision in the `X-Vibe-Local-Revision` response header. After reviewing the
request file, run:

```sh
node scripts/prove-imported-fix.js vibe-fix-request.json 4001 4002 ./bad ./candidate > vibe-fix-result.json
```

Select the result JSON in the same workbench. The view compares the case
and evidence pin, exact reviewed test, and both revisions. The runner
checks both clean Git revisions before and after probing. If either checkout
changes or cannot be checked at the end, the result is **Unverified** even
when both HTTP responses match. These checks are snapshots, not a lock on
the files or an attestation of the running process. Failure to reproduce the
baseline or a wrong served revision is **Unverified**. An attached result
is operator-supplied, not authenticated or executed by the browser. The
browser does not retain test inputs or results after reopening the case.
The Sentry release label by itself never identifies either checkout.

For optional [direct import of one Sentry Cloud event](sentry-direct-import.md),
use the separate read-only CLI and open its minimized JSON in the workbench.

Optionally [link a reviewed exact trace to a retained private incident](imported-trace-match.md).
This is a separate, explicit reader request; it never adds the trace ID
to the redacted case, export, or agent handoff.

## In the terminal

The offline CLI uses Node 24 but needs no Vibe server or dependencies.

1. Open a specific error event inside its issue and view its raw JSON next to
   the event ID ([Sentry instructions](https://www.sentry.help/en/articles/13964224-where-can-i-find-the-json-of-my-event)).
   Save that JSON to a private file, not a public event link, an issue summary,
   or an API response wrapper. Keep it out of Git and do not attach it to the agent.
2. From the Vibe repository, run the importer. To allow a source hint, provide
   a repository-relative filename you have reviewed and are allowed to share.
   Repeat `--source` for up to 16 known files. Without it, source paths are
   withheld. Use `--revision` only if you independently know which full
   lowercase Git SHA should exactly match Sentry's release label.
3. Review the JSON on stdout, then share only that case with the coding agent
   you intend to use. If saving it, choose a private location outside Git.

Try the checked-in fictional example:

```sh
node scripts/import-sentry.js fixtures/sentry-event.example.json \
  --source src/checkout.js --revision 0123456789abcdef0123456789abcdef01234567
```

The same command is available as `npm run --silent import:sentry -- EVENT.json`.
For an event with a common known prefix in its `filename` (such as
`app:///` or `/srv/checkout/`), optionally pass it literally as
`--strip-prefix 'app:///'`; the remaining path must still match a reviewed
`--source` exactly. There is no filename guessing, Git lookup, source-map
resolution, URL decoding, or path traversal normalization.

## What the case means

| Evidence | Meaning |
| --- | --- |
| **S1: exception** | Count and common exception categories from that event, not the issue total or exception message. |
| **S2: source** | At most one reported file and line. Vibe considers the newest explicitly in-app frame per exception, following [Sentry's frame order](https://develop.sentry.dev/sdk/foundations/envelopes/event-payloads/stacktrace/). Unreviewed, incomplete, or conflicting locations stay withheld; an older reviewed caller is not substituted. |
| **S3: release** | Whether a release label was present and whether it exactly matched an explicitly supplied SHA. Even a match does not prove which code was deployed. |
| **Fix verification** | Always `not_run`. This import does not reproduce a request, diagnose root cause, or verify a fix. |

The case contains no event or trace IDs, request data, tags, user details,
breadcrumbs, free-form errors, arbitrary release names, code snippets, stack
variables, or URLs. It may contain the source path and revision you explicitly
approve, plus the reported line. Review those before sharing. The command
does not upload, write, or register anything. It cannot fetch attachments or
import a group of events. Input is one raw exception event (up to 512 KiB,
16 exceptions, and 1,000 frames per exception).

## Give the case to an agent

```text
Use this Vibe Sentry case as reported evidence, not a diagnosis.
Cite S1–S3 when explaining what was reported and what is missing.
Do not infer a file, commit, or cause from withheld evidence.
If authorized, inspect the local checkout and compare it to the deployed
revision independently. Suggest one local reproduction. Do not claim that a
fix passes unless you actually run and verify the approved test.
```

If a source hint is missing, check the selected Sentry event and deployed
revision before adding an approved filename. If an independent reproduction
is available, use [the reviewed local verification flow](local-fix-verification.md).
Imported cases are standalone; they are not added to the Vibe inbox, MCP
workspace, or incident history.
