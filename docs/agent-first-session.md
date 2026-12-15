# Give a coding agent its first Vibe incident

Use the [read-only MCP setup](telemetry.md#read-only-mcp-for-coding-agents)
with the local demo for fictional evidence, or start an [Express rehearsal](express-local.md)
to investigate a real local failure. If private, give the bridge only a reader
credential via its environment. Never paste a credential into an agent prompt.

## Select a playbook or paste your own prompt

If your client shows [Vibe MCP prompts](telemetry.md#choose-a-vibe-playbook-in-a-compatible-client),
choose **Investigate an incident** or **Review a fix verification**. For a
reviewed brief supply its incident ID and evidence version. Other clients
can use the same read-only tools and paste the following instructions.

```text
Investigate the reviewed Vibe incident using the supplied MCP arguments. Keep
the incident ID and expectedEvidenceVersion unchanged. If the tool says
refresh_brief, stop and ask for a fresh brief. Do not retry against latest.

Separate:
1. Observed: cite evidence IDs, and show the exact reviewed commit and source
   line if Vibe has them. Say "source unavailable" if it doesn't.
2. Hypothesis: propose one falsifiable explanation. Don't call it root cause.
3. Proof: summarize the reviewed local test case if supplied. Don't invent one
   or claim a fix was tested. Before doing anything outside read-only MCP,
   confirm the workspace, permitted local action and the requested test case.

Never send private evidence to another service or modify production.
```

Paste the arguments from **Preview agent brief** after the prompt. If no brief
has been reviewed and you intentionally want the latest incident, start with
`list_incidents` and inspect the matching scope before requesting evidence.
If several incidents match, don't pick a candidate silently.

## Starting with a Sentry event instead?

Use **Import Sentry event** in the workbench or the [offline CLI](sentry-import.md)
to make a minimized JSON case. Give the coding agent only the reviewed case and
authorized local checkout. This handoff has no Vibe incident ID or evidence pin,
and the workspace MCP tools cannot resolve its S1–S3 references.

## Finish the loop locally

The MCP bridge does not run commands. When the operator supplies and authorizes
a [reviewed case](local-fix-verification.md), run the local verifier against the
separate known-bad and candidate checkouts. Use only the documented loopback
targets and pinned request. Record **Passed**, **Failed** or **Unverified** as
reported; a wrong served revision is not a test pass. If the brief is stale or
no reviewed case exists, stop at evidence and say what is missing.

Run `node agent/test.mjs` (after installing the optional MCP dependencies) to
check the actual stdio handshake, both tool calls, legacy and structured
results, and stale-pin controls without signing into an AI client.
