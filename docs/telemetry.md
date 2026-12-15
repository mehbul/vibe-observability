# Telemetry and agent contract

## Intake

OpenTelemetry clients can use the bounded [OTLP/HTTP JSON intake](opentelemetry.md).

Import `capture` and `send` from `src/sdk.js` in a Node application. Supply only registered labels and structured fields. Use an explicitly configured, operator-owned HTTPS origin or local loopback. The SDK has a four-second timeout and disables redirects. Capture once, then reuse the same object on bounded transport retries. Keep failures in telemetry delivery off your application's critical request path.

```js
import { capture, send } from "./src/sdk.js";

const event = capture({
  service: "checkout-api", route: "/checkout", method: "POST",
  release: "v2.9.0", kind: "timeout", status: 504, durationMs: 2410,
  spans: [{ stage: "upstream", durationMs: 2389, outcome: "error" }]
});
await send("http://127.0.0.1:3000", process.env.VIBE_INGEST_TOKEN, event);
```

`POST /api/v1/events` accepts one `application/json` document of at most 8 KiB, with an ingest Bearer token. The SDK adds a UUID eventId, 32-hex traceId (or accepts the application's trace ID), and UTC occurredAt timestamp. Allowed fields are exact. The request schema accepts failures with status 400–599 and duration 0–600,000 ms. A timestamp must fall within retention with up to one minute of future skew. Up to eight child spans describe duration and outcome (`ok` or `error`) for handler, database, upstream, queue or serialize. Child duration cannot exceed request duration. Methods are GET, POST, PATCH, PUT or DELETE. Kinds are timeout, capacity, invalid_response, missing_resource or http_error. Service, release and route must match the operator's catalog.

Groups use service, method, route template and error kind. A new release stays in the same group. The IDs used for retry and trace correlation are hashed before storage. Retained event IDs have a content digest for conflict detection. A matching retry costs no additional quota. Its deduplication guarantee expires with the record. The budget and retained count update in the same transaction as the event.

| HTTP | Meaning |
| --- | --- |
| 201 / 200 | Accepted / previously accepted, with incident ID and duplicate flag |
| 400 / 413 / 415 | Invalid fields, oversized body or unsupported format |
| 401 / 403 | Credential or intake mode/origin denied |
| 409 | Same event ID submitted with different content |
| 429 | Workspace daily or retained limit reached. Wait for reset/expiry or lower sampling upstream. |
| 5xx | Service or storage unavailable. Retry the identical event with backoff and a finite budget. |

See [comparison telemetry](investigation.md) for successful requests, structured logs and deployment markers.

## Reading evidence

Use the reader Bearer token with the same origin. The browser also supports HTTP Basic, username `viewer`. Only the local, ephemeral demo permits anonymous reads. API responses use no-store.

| GET endpoint | Response |
| --- | --- |
| /api/v1/incidents | Retained groups by latest occurrence, with an opaque next cursor and 24 hourly UTC counts. |
| /api/v1/incidents/{id} | Latest 12 retained events, timestamp, release, route, pseudonymous trace reference, child spans, observations, hypotheses and an export projection for this exact snapshot |
| /api/v1/incidents/{id}/bundle | Current snapshot projected to the portable v1 fixture format |

See the [incident catalog](catalog.md) for search, pagination and measured database costs.

The deterministic analyzer cites the latest request, failed child spans, and any eligible log, deployment or successful-request context. Hypotheses propose a local comparison and remain explicitly uncertain. E1, E2 and later references belong to the displayed snapshot. The browser copies a brief with private workspace labels and local evidence. Review it before sharing with an external coding agent.

Export drops trace, event and incident identifiers, absolute timestamps, service names, releases and routes. It retains a fixed error/method/status vocabulary, rounds timing down to 50 ms and age down to whole minutes, and includes at most twelve events. The download reflects the evidence currently on screen. The output is a reduced debugging fixture. Review the remaining failure pattern before sharing. Run `npm run replay -- path/to/vibe-fixture.json` on an authorized local fixture. Replay validates its schema and renders an offline evidence report. It performs no HTTP requests, shell commands, code execution from a bundle, or changes to a workspace.

## Read-only MCP for coding agents

With a local demo or private workspace running, install the optional official TypeScript SDK dependency using `npm ci --prefix agent --ignore-scripts --no-audit --no-fund`. Register a stdio server in your coding agent with the command `node` and one argument, the absolute path to `agent/server.mjs`. Set `VIBE_PORT` if the workspace uses a port other than 3000. For a private workspace, pass only `VIBE_READ_TOKEN` via the client's environment or secret manager. A forwarded private workspace must terminate on the configured loopback port. The tools have fixed GET routes, a three-second timeout, a response size limit and no redirect support.

Example client configuration using fictional demo data:

```json
{
  "mcpServers": {
    "vibe": {
      "command": "node",
      "args": ["/absolute/path/to/vibe-observability/agent/server.mjs"],
      "env": { "VIBE_PORT": "3000" }
    }
  }
}
```

The client can call `list_incidents` with an optional substring, then `investigate_incident` with the returned ID. A list returns up to 25 items per page. Pass the returned `nextCursor` as `cursor` with the same query to continue. The investigation returns observations, hypotheses, and the evidence needed to check each reference. Tool calls can disclose those results to the coding agent you configure. No credential or matching workspace data is sent to an inference provider by Vibe itself.

For an example you can give directly to a coding agent, see the [first-session playbook](agent-first-session.md).

### Keep your coding agent on the evidence you reviewed

On Node, **Preview agent brief** includes a JSON argument block for the local `investigate_incident` MCP tool. Pass it as written (incident `id` and `expectedEvidenceVersion`; you can add a `question`). The pin represents the retained evidence, cohort samples and configured source locations you reviewed. If they change, MCP reports `evidence_changed` and returns no replacement evidence under the old references. If the incident expired or the server cannot check the pin, MCP reports `evidence_unavailable`. Ask for a refreshed brief rather than retrying without the pin. Unpinned calls remain available to intentionally inspect the latest incident.

For direct Node API calls, pass the pin in the `Vibe-Evidence-Version` header on `GET /api/v1/incidents/{id}`. An authenticated read returns HTTP 409 on mismatch or HTTP 404 if there is no retained incident. If the sample rows and other evidence stay the same, advancing the retention cutoff alone does not change the version. Pins aren't credentials, do not store or prolong retention of old evidence, and do not work across workspaces using different reader keys. Rotating that credential invalidates existing private pins. Keep the internal brief private; the portable redacted fixture intentionally has neither pin nor incident ID, credentials or code locations. No pin is offered in the frozen Vercel preview or Workers deployment.

Try asking your agent “Find checkout failures. Show the observed request and failed span, cite their evidence IDs, and distinguish any hypothesis.” To verify discovery and both tools without an agent account, run `node agent/test.mjs`. [MCP tools specification](https://modelcontextprotocol.io/specification/2025-11-25/server/tools)

### Machine-readable handoff

Both tools return MCP `structuredContent` and an equivalent JSON text fallback.
Use the search's `nextStep`: `select_incident` means review the matching groups
before choosing an ID; `continue_search` means keep the query and use the next cursor;
`refine_search` means there were no matches on the final page. A cursor can also
accompany matches when more results are available.

A successful investigation returns `review_evidence`. `evidenceSelection`
distinguishes `matched_brief` from a deliberate `latest` read. Review the cited
observations separately from the hypotheses. `fixVerification: "not_run"` means
these read-only tools did not run a test or change code. For actual verification,
use a [reviewed local fix case](local-fix-verification.md). A stale or
unavailable pin instead returns an error with `nextStep: "refresh_brief"` and
no replacement evidence. Do not remove the pin to work around the error.

#### Source-link diagnosis

`investigate_incident` may return an optional `sourceDiagnosis` object for
the latest captured request (`E1`), both in structured MCP data and in the
equivalent JSON text. Use its nested `nextStep` as advice; the investigation's
top-level `nextStep` is unchanged.

| `sourceDiagnosis.code` | `sourceDiagnosis.nextStep` | Meaning or next action |
| --- | --- | --- |
| `source_linked` | `review_reported_line` | Review the reported line in the pinned evidence. It does not prove cause or a fix. |
| `mapping_not_configured` | `check_source_configuration` | Ask the operator to check source mapping for this service and release. |
| `build_not_registered` | `register_observed_release` | Ask the operator to register the observed release and its exact revision. |
| `frame_unavailable` | `check_frame_capture` | Check that the failure captured a usable frame for the registered build. Do not guess a line. |
| `source_unavailable` | `review_source_setup` | Review the [source setup](source-diagnosis.md) before assuming why a link is missing. |

If the object is absent, the reason is unknown (including on older workspace
versions). These are read-only hints. The MCP bridge cannot register builds or
change workspace settings. If the evidence pin is stale, stop and follow
`refresh_brief` before using source guidance.


#### Choose a Vibe playbook in a compatible client

The bridge advertises two user-selectable [MCP prompt templates](https://modelcontextprotocol.io/specification/2025-11-25/server/prompts).
They are plain instructions, not tools or automations: listing or fetching one
does not contact the workspace, start a model, or run a local command.

- `vibe_investigate` starts with a scoped search if no incident is selected.
  Pass `incidentId` for an intentional latest read, or pass both `incidentId`
  and `expectedEvidenceVersion` from a reviewed brief for a pinned read.
- `vibe_verify_fix` requires both arguments. It stops on stale evidence or
  absent authorization/case and points to a reviewed localhost check. It
  never marks a fix as verified just because a source link exists.

Select a template in a client that exposes MCP prompts. Other clients can
still use the unchanged tools and the [copyable playbook](agent-first-session.md).
Never use credentials as prompt arguments. The client the user chooses may
send the resulting prompt or MCP evidence to its own model provider.
