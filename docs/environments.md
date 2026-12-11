# Separate production and staging

Use separate sources of telemetry and separate reader, ingest, and optional
operator credentials. In opt-in **two-environment mode**, the existing root URL
is production and `/env/staging/` is staging. The dashboard identifies the
current environment and links to the other login. Each environment has its own
DB, quotas, retention, source map, incident history, release timeline, and
evidence. An identical trace or incident ID in two databases does not join them.
A dashboard pin created in one environment does not work in the other.

Endpoints and credentials choose the environment. A payload, header, or search
parameter cannot change it. Ingest the wrong telemetry into the right endpoint
and Vibe cannot tell it was mislabeled: configure the SDK/exporter and token
separately in each application. Existing single-workspace installs and the
fictional demo keep their original URLs and behavior. Nothing moves existing
data out of the default workspace automatically. Do not enable two-environment
mode over an existing mixed database and call the old data production.

## Node on localhost

Start with a working [private workspace](setup.md). Put these settings in a
separate private, ignored env file. Use newly generated secrets from your local
secret store; the illustrative identifiers are not actual token values.

| Add to the environment | Purpose |
|---|---|
| `VIBE_STAGING_DB` | A separate on-disk SQLite path, e.g. `.vibe/staging.sqlite` |
| `VIBE_STAGING_READ_TOKEN` | Staging login; username `viewer` |
| `VIBE_STAGING_INGEST_TOKEN` | Staging telemetry writer |
| `VIBE_STAGING_OPERATOR_TOKEN` | Optional staging incident operator; leave unset to disable writes |
| `VIBE_STAGING_CATALOG`, `VIBE_STAGING_SOURCE_MAP` | Optional per-environment catalog/file maps |

Run `node --env-file=.vibe/reader.env --env-file=.vibe/ingest.env --env-file=.vibe/staging.env src/server.js`.
Leave `VIBE_STAGING_*` variables unset for single-workspace mode. The service
refuses to start if configured hosts share any role secret or point to the same
SQLite file or a database marked for the other environment. Existing incident data and backups are not moved by
scoping; back up each database separately. Staging defaults to the production
catalog and limits, not to its credentials, source map, or optional local model.

Pass the root or staging URL (with trailing slash) as the SDK's `send` base.
For OTLP, set the explicit HTTP endpoints `/env/staging/v1/traces` and
`/env/staging/v1/logs`, or keep the original `/v1/{traces,logs}` paths for
production. For stdio MCP, set `VIBE_ENVIRONMENT=staging` and use the staging
secret in `VIBE_READ_TOKEN`. Launch both MCP entries independently if you need
both. Neither entry probes or falls back to the other environment.

## Cloudflare Workers with D1 (local emulator)

The checked-in default is still single workspace. In a private copy of the
Wrangler config, add a second binding `STAGING_DB` with a different database ID,
point both databases at the repo migrations, and apply all migrations to both
locally. In each DB, initialize the scope marker once with the corresponding
name:

```sql
-- DB only
INSERT INTO workspace_scope VALUES (1, 'production');
-- STAGING_DB only, in a separate command
INSERT INTO workspace_scope VALUES (1, 'staging');
```

Provide `VIBE_STAGING_READ_TOKEN` and `VIBE_STAGING_INGEST_TOKEN` in the private
env file, along with optional `VIBE_STAGING_OPERATOR_TOKEN`,
`VIBE_STAGING_DAILY_LIMIT`, and `VIBE_STAGING_SOURCE_MAP_JSON`.
Do not reuse role tokens. Requests fail closed if the D1 scope marker is missing
or mismatched, and cron validates each binding before pruning. Backup and restore
each database independently, retaining its marker.
`python test/worker_environments.py` provisions disposable **local** Wrangler
state and checks the two modes of failure plus an actual staging browser.
No deployment is necessary to test this.

Both paths on a single host use the same site origin. Use different hostnames,
separate Worker/service deployments and independent access policies when teams
or trust boundaries differ, rather than exposing staging and production on one
public origin. Cloudflare account-wide provider quotas are still shared. Do not
map either route publicly without the hosting and privacy review.
