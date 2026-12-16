# From a checkout request to your first incident

**Prerequisite:** Node 24.22.3 and a checkout of this repository. No account, package installation, Collector, API key, Docker, or existing workspace is needed for this exercise.

If you already have a Sentry event, the empty private workspace also links to the [offline importer](sentry-import.md). It creates a redacted case for an agent without adding a failure to the incident inbox. The exercise below goes the other way: it sends actual localhost telemetry to an isolated inbox.

From the repository root:

```sh
node scripts/first-incident.js
```

Open the printed loopback URL. Sign in as **viewer** with the value after `VIBE_READ_TOKEN=` in the private file named by the command. Select **Invalid dependency response**. Unlike the seeded demo, this starts with an empty private database, runs an HTTP checkout handler and sends its measured results through the same authenticated API used by a service.

1. **E1** is the actual local 502. Its upstream span failed the example payment client's response check. **L1** is a structured log on that same trace; it contains no raw response.
2. **D1** identifies the fictional release. Its configured file match is presented as text, not a GitHub link or proof of a faulty line.
3. **S1** is a 200 from the same route and release. One success is a comparator, not a failure-rate estimate. Open the agent brief to see the evidence you can hand to a coding agent.

The sample uses a scripted dependency, not a real payment processor, and makes no external requests. It doesn't read or change your existing workspace. Credentials and SQLite are kept in a new private temporary directory; the password never appears on the command line or in output. **Ctrl+C** removes that directory on graceful shutdown. A hard kill or power loss can leave it in the OS temporary directory; remove only the abandoned `vibe-tutorial-*` directory from this run. On Windows, private file access depends on your user directory's ACLs.

For a non-interactive check that exits and cleans up:

```sh
node scripts/first-incident.js --check
```

**What success means:** the actual HTTP handler returned 200 then 502, release registration and ingestion succeeded, an authenticated read returned E1/L1/D1/S1 and the configured source, an anonymous read was denied, and the downloaded redacted bundle replayed. It is one command **after checkout and Node installation**. Elapsed time is printed for this machine; it is not human time-to-debug, browser timing, an uptime test or an external integration benchmark.

## Move the pattern to your service

When you switch from the sample to your own service and use the [CI source registry](ci-provenance.md), run the [read-only first-app check](first-app-check.md) against a known localhost failure. It distinguishes a healthy connection from a verified source line. A fixture-only or manually configured source match cannot pass this stricter check.

[The runnable handler](../examples/checkout/app.js) records route templates, typed outcomes and durations. It captures the failure once and reuses its trace ID for a fixed-vocabulary log. No URL parameters, bodies, headers or raw exceptions enter telemetry. The three-record in-memory buffer is **only for this two-request workshop**. Use a bounded server-side queue or your existing [OpenTelemetry Collector](opentelemetry.md) for a running service. Never give a reader credential to the application.

### Register the release from deployment metadata

The offline helper prepares **two new files** for your private Node workspace: `catalog.json` and `sources.json`. It adds a release label to an existing service and associates it with the immutable commit; an optional reviewed rule adds a source file. It does not deploy, call GitHub, upload a source map, change running config or emit a deployment marker. This is an operator mapping, not JavaScript stack symbolication.

This copyable example is for a **new, disposable** private workspace and the unmodified workshop in a clone of `mehbul/vibe-observability`. Never send the workshop's simulated deploy marker or fake checkout traffic to a production workspace.

```sh
npm run setup
GITHUB_REPOSITORY=mehbul/vibe-observability GITHUB_SHA="$(git rev-parse HEAD)" \
  node scripts/register-release.js fixtures/catalog.json checkout-api tutorial-2 \
  .vibe/release-tutorial-2 --initial --locations examples/checkout/locations.json
VIBE_CATALOG=.vibe/release-tutorial-2/catalog.json \
  VIBE_SOURCE_MAP=.vibe/release-tutorial-2/sources.json npm run private
```

In a second terminal:

```sh
node --env-file=.vibe/ingest.env examples/checkout/app.js
```

For your **own** service, use its catalog, service, release and reviewed locations. Omit `--locations` for a commit-only link. Register the service and any new route templates in the catalog first. Supply the repository and commit of the code actually deployed, **not necessarily the CI checkout's HEAD**; for example, a pull-request validation job may check out a temporary merge. The helper reads only `GITHUB_REPOSITORY` and `GITHUB_SHA` for deployment identity. It does not read git remotes, use tokens, search request payloads or verify a repository or commit externally. Only an authorized deployment/operator process should choose them.

Use `--initial` only for the very first mapping. For each later release, preserve the active files and write a **new** output directory:

```sh
# In the trusted deploy job, with GITHUB_REPOSITORY and GITHUB_SHA already set:
node scripts/register-release.js .vibe/release-tutorial-2/catalog.json checkout-api tutorial-3 \
  .vibe/release-tutorial-3 --previous-map .vibe/release-tutorial-2/sources.json
```

The command validates the candidate with the Node workspace's startup validator and refuses to overwrite a destination or remap an existing service/release. Activate by pointing **both** config variables at the resulting files and restarting the workspace. Roll back by pointing both at the previous pair. Retain private artifacts as long as their telemetry; if you send activation markers, capture one after the corresponding deploy actually succeeds. See [source connection rules and limits](source-connections.md).

| Symptom | Next check |
| --- | --- |
| Missing or invalid repository/SHA | Use `owner/repository` and the full 40-character lowercase commit of the deployed build, not a branch, URL or abbreviated SHA. |
| Invalid source map configuration | Confirm the rule's route exists in the catalog, the path is repository-relative, and the route/method/failure kind/span stage match the contract. |
| Output already exists / release already mapped | Reuse the validated artifact if it is unchanged. Never point an immutable label at a different commit. |
| Sample can't connect or gets HTTP 401 | Confirm the private service is running on the intended loopback port; load only its matching ingest file into the sender. Never paste tokens into chat, logs or source control. |
| Sample gets HTTP 400 | Start the server with the generated catalog containing both workshop release labels. A source file match additionally requires the generated map. |
