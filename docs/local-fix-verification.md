# Verify one fix locally

A redacted Vibe bundle preserves evidence; it does not execute a real application. Use this offline check to test a separate, **operator-reviewed** case against two running builds of your application. A coding agent can run it after you supply the case and start the two disposable local instances. It does not discover a repro automatically, and a pass does not validate the entire application.

1. Start the known-bad build and the candidate on different IPv4 loopback ports, with the **same synthetic seed data** and isolated local state. Do not point it at any live service or use real customer data.
2. Copy [the inventory example](../examples/release-proof/inventory.json). Set a normalized GET path and a top-level JSON field. For each build, assert the exact HTTP status and a short scalar field value. The two expectations must differ. Prefer a field that identifies the specific bug, rather than only checking that a request returned 200.
3. Run this from the repository root (replace the ports with the two actual local ports).

```sh
node scripts/verify-local-fix.js examples/release-proof/inventory.json 4101 4102
```

The command checks the known-bad instance first. It prints `passed` only when the defect reproduces there and the same request meets the good expectation on the candidate. It prints `failed` for a different readable candidate result, or `unverified` if the known defect did not reproduce, a response was invalid, or a connection failed. Exit codes: 0 passed, 1 failed/unverified, 2 invalid invocation. It never sends credentials, executes anything embedded in a case, follows a redirect, loads a public URL, or reports response contents. It caps the case and each response at 8 KiB.

The [localhost proof test](../test/verify-local-fix.test.js) starts ephemeral inventory handlers, shows a faulty result (21) and a corrected result (3), and verifies that still-broken, unreproduced, redirected and oversized cases never pass. This is a narrow JSON/GET check, not session replay or general-purpose validation.

## Attach the check to a pinned incident

In a private workspace, open an incident with a non-fictional deployed
revision on E1 and expand **Verify a fix locally**.

1. Enter one synthetic GET path and a top-level JSON field. For the
   known-bad build and candidate, enter the expected HTTP status and a
   JSON scalar, such as `21`, `false` or `"ready"`. Use **Review fix
   handoff** to see the pinned agent evidence, command and case together.
   No request is run from the browser.
2. **Download fix request** to save the exact case, or **Copy fix handoff**
   to hand the evidence and instructions to your local coding agent.
   Review the private source and case before sharing. Run two disposable
   instances from clean local Git checkouts with identical synthetic
   fixtures. Have the **local test adapter** send the immutable SHA of
   its build in `X-Vibe-Local-Revision` on each case response; don't add
   that header to a public service for this check.
3. From the Vibe checkout, run the printed command after setting the
   four port and checkout variables. For example:

```sh
BAD_PORT=4101
CANDIDATE_PORT=4102
BAD_CHECKOUT=/path/to/known-bad
CANDIDATE_CHECKOUT=/path/to/candidate
node scripts/prove-incident-fix.js vibe-fix-request.json "$BAD_PORT" "$CANDIDATE_PORT" "$BAD_CHECKOUT" "$CANDIDATE_CHECKOUT" > vibe-fix-report.json
```

The CLI checks both checkout HEADs and working-tree cleanliness, requires
the known-bad commit to match E1, checks each response's revision and uses
the localhost-only probe. If the defect does not reproduce, the result is
**Unverified** and the candidate is not probed. A wrong or missing response
revision is also **Unverified**. **Failed** means the baseline reproduced
but the candidate returned a readable result that did not match. **Passed**
means the baseline reproduced and the candidate matched the case.

The report includes revisions, the evidence pin, the case's SHA-256 digest
and outcomes. It excludes response bodies, case contents, credentials and
checkout paths. Attach it in step 3 of the same panel, then preview the
agent brief. The browser checks the report against both the reviewed case
and the current evidence pin. Keep the exported case unchanged during the
run; editing the form clears the attachment and requires a new review.
Refreshing the page clears local state; recreate the same synthetic case
to reattach its report if the evidence pin has not changed.

The attachment stays in memory for that incident view. Nothing is uploaded,
added to MCP or included in the redacted export.

A report is **operator-supplied, not an attestation**. It does not prove a
running process was built from its claimed revision, that ignored files or
dependencies were identical, or that the reviewed case covers another
operation. Keep the builds and their headers under your own control.

The automated exercise is `node --test test/prove-incident-fix.test.js`.
It uses three disposable, known-cause regressions and checks that a
non-reproducing case does not reach the candidate.
