# Trace waterfall

An incident's **Trace waterfall** shows the timed spans received for the latest failure (E1). Expand a row for its release, HTTP status when present, reported parent, and matching coded logs. The text beside each bar shows offset, duration and parent; the bars aren't needed to read the result. Labels W1, W2 and so on are local to that view. Compare the actual reported parent, not just which bar starts first.

**Try it locally:** start the private workspace, run `npm run private:otel-sample -- --distributed`, and open **HTTP request failed**. The fixture sends a checkout server span lasting 2400 ms, an outgoing client call and a downstream order-service span. A coded warning belongs to the downstream span. The zero-account demo has a separate fictional example.

### What is and isn't linked

* Correlation uses full trace identity within the current workspace. A parent link requires a matching span ID, even across different services or releases. An exact log attachment additionally requires matching service and release. Trace-only logs and unmatched logs are labeled separately.
* Missing and ambiguous parents and cycles do not produce inferred edges. On a capped trace, the view withholds all parent and span-log links rather than resolving against an incomplete set. SDK stage durations that lack timestamps or parent IDs do not become waterfall spans.
* Each query is indexed by trace. Consider at most 48 received spans and 24 logs whose end or log time falls within 10 minutes either side of E1 and inside retention. The longest accepted span is 10 minutes. A waterfall is not proof of completeness or causation: sampling, missing instrumentation and cross-service clock skew can affect it.
* OTLP times are stored to microsecond precision. Names, log messages, raw IDs, span links, query strings and arbitrary attributes aren't collected. IDs are retained only as digests; API, agent brief and read-only MCP expose relative timing and presentation refs, not those digests. The offline replay fixture intentionally excludes this trace tree. A changed waterfall invalidates a pinned handoff.
* Migration `008-waterfall.sql` adds nullable timing fields and a table for non-server spans. Older records remain usable; an old export retry does not retroactively add a parent or timings. New timing-only spans consume the same daily and retained budget as a single event or log, do not count as HTTP requests, and expire under the same retention policy. No new network dependencies.

## Observed service dependencies

Open an incident and look above the waterfall for **Service dependencies**.
The map groups parent → child edges between different service labels in the
received E1 spans. The label on each row is a count of observed span links, not
a traffic rate. Select a span pair with the keyboard or mouse to open and focus
its child row in the waterfall, which shows the child timing and parent reference.

This is a trace-local view, not an inventory, a workspace-wide topology, or proof
of causation. Missing, ambiguous and cyclic parent links are not mapped. If the
waterfall caps the received span list, the view withholds all links rather than
guessing which parent is unique. No additional telemetry, endpoint, query, or
permission is needed; no topology is added to the offline replay bundle.
