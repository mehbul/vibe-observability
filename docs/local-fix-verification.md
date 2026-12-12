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
