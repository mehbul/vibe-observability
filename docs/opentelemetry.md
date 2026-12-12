# OpenTelemetry HTTP JSON intake

Vibe accepts a bounded OTLP/HTTP JSON subset at `POST /v1/traces` and `POST /v1/logs` on a private workspace. Use the ingest bearer token over loopback or an operator-configured TLS ingress. Each request may contain at most 8 KiB of uncompressed UTF-8 JSON and 16 records across all resource and scope groups. Both routes enforce the same retention, storage and accepted-record quotas as the SDK. Trace and log IDs are used for deduplication and correlation, and identifying trace values are hashed before storage. [OTLP specification](https://opentelemetry.io/docs/specs/otlp/)

## Try a synthetic export

From a checkout where `npm run setup` has already run, start `npm run private`. In a second terminal, run:

```sh
npm run private:otel-sample
```

The script sends one fictional HTTP 504, one HTTP 200 comparison, and a coded log on the failed request's trace. It uses the local ingest credential file and targets loopback. Refresh the inbox and open **HTTP request failed** to see S1 for the successful comparison and L1 for the log.

To see an actual three-span cross-service trace, run `npm run private:otel-sample -- --distributed` and open the newest **HTTP request failed** incident. The [waterfall](trace-waterfall.md) reveals the checkout server → client → order server relationship and the coded log attached to the order span.

The trace/log exporter does not populate request volume or HTTP 5xx rates.
[Verify a complete denominator on localhost](release-traffic.md#verify-the-denominator-on-localhost)
before enabling rate-based alerts.

## Map an exporter

Use a service and release already registered in your workspace. For both signals, send `service.name` and `service.version` as resource attributes. These projections preserve the following fields:

| Signal | Supported inputs |
| --- | --- |
| Traces | Server spans (`kind: 2`) with hexadecimal trace and span IDs, start/end nanosecond timestamp strings, and the stable HTTP attributes `http.route`, `http.request.method`, and `http.response.status_code`. Use a registered route template and HTTP method. HTTP 2xx supplies a success sample. HTTP 4xx/5xx creates or updates a failure group. An optional `vibe.error.kind` selects a [registered failure class](telemetry.md), with `http_error` as the default. |
| Timing spans | Internal, client, producer and consumer spans (kinds 1, 3, 4 and 5) with a registered service and release, hexadecimal IDs and bounded start/end times. Optional registered `vibe.stage`; never a free-form operation name. |
| Logs | Hexadecimal trace ID, optional span ID, `timeUnixNano`, severity number 9–24, and the registered attributes `vibe.stage` and `vibe.log.code`. The code and normalized severity appear in the evidence timeline. |

Span names, span events, URLs, headers, log bodies and other free-form attributes are outside the stored projection. Filter or remove them upstream when possible. Deployment markers use the SDK. OTLP binary protobuf, gzip, gRPC, metrics and profiles are outside this subset. [HTTP span conventions](https://opentelemetry.io/docs/specs/semconv/http/http-spans/)

For an existing Collector, point its HTTP exporter to the workspace origin, use JSON encoding and disable compression. Keep the ingest token in the Collector environment. Send only the traces and logs pipelines to this exporter. Configure batching and selection upstream so encoded requests fit the limits. The example uses the Collector's current exporter name. [Collector exporter settings](https://raw.githubusercontent.com/open-telemetry/opentelemetry-collector/main/exporter/otlphttpexporter/README.md)

```yaml
exporters:
  otlp_http/vibe:
    endpoint: http://127.0.0.1:3000
    encoding: json
    compression: none
    headers:
      Authorization: "Bearer ${env:VIBE_INGEST_TOKEN}"
```

Use HTTPS when the Collector and workspace are on separate hosts. The example above is an exporter fragment for a loopback installation. Verification uses the repository's synthetic HTTP client and the official Collector exporter.

## Response and retries

A completely accepted batch returns HTTP 200 with an empty JSON object. Rejected records in a valid envelope produce HTTP 200 with `partialSuccess` and the rejected count. OTLP clients treat that response as final. An entirely quota-blocked valid batch returns HTTP 429 with `Retry-After`. In a batch that fills the remaining quota, accepted records stay committed and excess records appear in the rejected count. Malformed envelopes, unsupported encodings, and oversized batches return an error before admission. Repeating an unchanged accepted export does not consume extra accepted-record quota. Duplicate trace identity is scoped to the projected failure or success type. Coded logs with the same projected identity are treated as a retry.

Both server runtimes only store the allowlisted projection and make no outbound request using telemetry data.

## Reproduce the official Collector release gate

The pinned Linux x86-64 `otelcol-otlp` 0.166.0 binary forwarded the fixture through the configured HTTP JSON exporter into SQLite. Use the official `otelcol-otlp_0.166.0_linux_amd64.tar.gz` release asset with SHA-256 `6297c34a70e4ac5444f40ceadfc85c69a09eeac5a45e1d77acb78fe5d139ef0d`, extract its executable, then run `node test/collector-smoke.js /absolute/path/to/otelcol-otlp`. The test starts both processes on loopback, retries trace and log exports, and checks linked evidence and redaction through the reader API. [Official Collector release](https://github.com/open-telemetry/opentelemetry-collector-releases/releases/tag/v0.166.0)
