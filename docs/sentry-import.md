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
The screen makes no network requests while you work and does not save a
draft. The file name may appear in your browser's file picker, but not in the
case. The exact shared parser and schema are also used by the terminal
command. The case is not a Vibe workspace record or an MCP incident.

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
