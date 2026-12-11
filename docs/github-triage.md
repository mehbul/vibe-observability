# Suggested owners and manual GitHub issue links

For the newest failure (**E1**), Vibe displays an optional owner suggestion from a **reviewed, operator-supplied snapshot** and a separate issue link. Neither is a diagnosis or an automatic assignment. Vibe never contacts GitHub for this workflow: it does not create issues, fetch their contents, validate that an issue exists, notify owners or check permissions. Following a permalink in your browser is your choice.

## Owner suggestions

Within the appropriate release entry of your [source map](source-connections.md), add a `codeowners` string containing the active CODEOWNERS text **from that mapped commit**, for example:

```json
"codeowners": "* @example-maintainer\n/src/payments/ @example-org/payments"
```

Review the effective file for the revision (GitHub checks `.github/CODEOWNERS`, `CODEOWNERS`, then `docs/CODEOWNERS`, in order). Use the private map, not telemetry. Vibe does not verify the copied contents against GitHub. It suggests the owner(s) from the last matching rule only when an exact file mapping exists for E1. Empty owners on the matching rule clear earlier owners. Other paths in the file are not exposed. A mapping to a commit without a file can link an issue, but never implies an owner.

The supported, case-sensitive subset accepts `@user`, `@org/team`, multiple owners on one line, comments, root-anchored paths, directory patterns, single-component `*` and `?`, and recursive `**` as a whole path component. Each snapshot is limited to 8,192 characters, 128 lines, 192 characters per pattern and eight owners per line; the source map's total byte limit still applies. Email owners, escaped patterns, character ranges and negation are unsupported. Unsupported snapshots reject the configuration instead of falling back to a misleading broader suggestion. **Do not simplify by dropping exceptions.** Omit the optional field if the complete rules cannot be represented. [GitHub CODEOWNERS syntax and precedence](https://docs.github.com/en/repositories/managing-your-repositorys-settings-and-features/customizing-your-repository/about-code-owners)

## Link an issue without sending incident data

In a private workspace with its own operator credential and a repository mapping for E1, open **GitHub triage → Manage issue link**. Enter the existing issue number and operator credential, then save. Readers can follow the link. Update the number to replace it, or select **Remove issue link**. Vibe stores at most one reference per incident in its environment; deleting the last retained event also deletes the reference. The credential is not stored by the client. The localhost demo shows fictional owner suggestions only.

For a server-side client, POST to the current environment's `/api/v1/incidents/{id}/issue` with the same explicit operator controls as [incident status](incident-lifecycle.md), `Content-Type: application/json`, and a body containing exactly `repository` (from `detail.github`), `number` (1 to 2,147,483,647 or null to remove), `revision` (from `detail.github`) and `anchor` (from `detail.lifecycle`). On 409 refresh the incident before deciding again. Other repositories, URLs and free text cannot be attached; the API builds the link from the server's configured repo rather than trusting a URL. A source remap never silently retargets an old link. This is private incident triage metadata, excluded from the redacted replay fixture and copyable agent brief.

Local proof: `node --test test/ownership.test.js`; `python3 test/ownership_browser.py node d1` also exercises the actual browser editor against Node/SQLite and local Workers/D1 with synthetic credentials.
