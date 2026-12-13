# Compare region and runtime within a release

In **Healthy vs. failing requests**, open **Compare region and runtime
version**. It compares the two bounded cohorts already shown on that
incident: up to eight received samples per side, from the same
environment, service, route template, method and release. The comparison
cites individual samples (F1…F8 and S1…S8). It does not regroup other
releases, infer a cause, or estimate traffic rates from sampled data.

An integration can provide `dimensions: {region: "us-east-1", runtime:
"node-24"}` with `capture` and `captureSuccess`. Either label can be
omitted. The OpenTelemetry HTTP server span projection reads recognized
`cloud.region` and supported coarse runtime buckets from
`process.runtime.name` and `process.runtime.version`. The finite
[vocabularies](../src/dimensions.js) are the same on both backends.
The SDK and OTLP omit unknown values; direct JSON rejects unsupported
dimensions. Arbitrary labels, user IDs and patch versions are not retained.

Vibe shows how many samples carry a recognized label on each side.
A dimension needs at least three labeled samples per side; otherwise it
shows **Insufficient** and withholds the value counts. If some reports
omit the label, **Partial coverage** stays visible even when counts are
displayed. An empty bucket on one side means **zero in those received
samples**, not that no requests took place. Region and runtime can be
confounded with one another. A count difference is a lead to investigate,
not a rate, an attribution, or a verification of a fix.

The browser and read-only agent evidence share the same counts. They
are included in the evidence pin and omitted from redacted replay.
