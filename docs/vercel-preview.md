# Private Vercel preview

Use a dedicated, deployment-protected Vercel project to share the fictional incident workstation with authorized reviewers. The preview serves a frozen snapshot of the 80 demo failures, preserves incident search, evidence and the deterministic investigation and supports agent brief and redacted bundle downloads. Every asset and API response passes through the same read-only function. Its package contains the rendered snapshot and allowlisted application files. There is no database, ingest credential, writable API, inference adapter or runtime filesystem write.

The preview has two access checks. Vercel Authentication controls access to the deployment. The application additionally requires Vercel's runtime `VERCEL_ENV=preview` and a server-only `VIBE_PREVIEW_TOKEN` consisting of 64 lowercase hex characters. A missing or invalid configuration returns `404` across the deployment. With valid configuration, unauthenticated requests receive an app `401`, and authenticated requests may use `GET` or `HEAD`. Responses are marked `no-store`. [Vercel Authentication](https://vercel.com/docs/deployment-protection/methods-to-protect-deployments/vercel-authentication) · [System environment variables](https://vercel.com/docs/environment-variables/system-environment-variables)

## Build and verify locally

From the repository root on the version in `.node-version`:

```sh
npm run build:vercel-preview
node --test test/vercel-preview.test.js
python3 test/browser_smoke.py
```

The build writes `vercel-stage/.vercel/output` in [Build Output API v3](https://vercel.com/docs/build-output-api/v3) format. It uses SQLite in memory to generate the synthetic snapshot locally and closes it before packaging. There is no `static/` directory and no runtime SQLite. The HTTP tests exercise the packaged function and a local implementation of the configured path rewrite. The browser tests use that same package with app authentication. This verifies the application boundary locally. Vercel's own routing, system environment and SSO require the protected preview checks below. [Node.js runtime support](https://vercel.com/docs/functions/runtimes/node-js/node-js-versions)

## Configure an authorized project

1. Use a dedicated project in the authorized Vercel account or team **with an existing completed Production deployment**. Vercel assigns a new project's first deployment to Production even when `--prod` is omitted. If the authorized staging project has no existing Production deployment, stop before deploying. Do not bootstrap one under this preview-only scope. Confirm your plan allows this private staging use. Keep Git auto-deployments disconnected and leave custom domains unconfigured. [First deployment behavior](https://vercel.com/docs/cli/deploy#prod) · [Vercel Hobby plan](https://vercel.com/docs/plans/hobby)
2. In **Settings → Deployment Protection**, enable **Vercel Authentication** for preview deployments. **Standard Protection** covers previews. Review deployment exceptions and keep the preview without bypass links, shared-access links or exception domains. Invite only the intended reviewers through the approved Vercel account or team. [Protection scope and settings](https://vercel.com/docs/deployment-protection/methods-to-protect-deployments/vercel-authentication)
3. Enable automatic exposure of system environment variables for the runtime. Add `VIBE_PREVIEW_TOKEN` as a **Sensitive** variable scoped to **Preview**. Generate 32 random bytes and encode them as lowercase hex (for example, with `openssl rand -hex 32` in a private terminal). Store and share the credential through your approved secret manager. Do not add it to source, `.vercel/output`, or a public link. [System variables](https://vercel.com/docs/environment-variables/system-environment-variables) · [CLI environment variables](https://vercel.com/docs/cli/env)

From the repository root, after confirming the project, team and protection settings:

```sh
npm run build:vercel-preview
cd vercel-stage
vercel link --project "$VERCEL_PREVIEW_PROJECT" --scope "$VERCEL_TEAM"
vercel list "$VERCEL_PREVIEW_PROJECT" --environment production --status READY --scope "$VERCEL_TEAM"
```

Set `VERCEL_PREVIEW_PROJECT` and `VERCEL_TEAM` to the existing authorized project and account slugs. Confirm the link and the listed READY Production deployment belong to that dedicated project. Run the next command only after the preflight succeeds. [CLI list](https://vercel.com/docs/cli/list)

```sh
vercel deploy --prebuilt --archive=tgz --scope "$VERCEL_TEAM"
```

Confirm the dashboard classifies the new deployment as **Preview**, then use its deployment-specific URL. Keep deployment protection enabled and use Preview scope throughout. Leave production aliases, project domains and integrations untouched. [CLI link](https://vercel.com/docs/cli/link) · [CLI deploy](https://vercel.com/docs/cli/deploy)

## Validate the hosted boundary and roll back

Before sharing the URL, check the following against that exact deployment:

- Use a fresh session with no Vercel cookies or authorization. Request `/`, `/style.css`, `/app.js`, `/api/v1/incidents` and `/workstation`, plus a known incident detail and bundle URL. Require Vercel's own protection response with zero workstation or API content. The app Basic challenge alone does not prove Vercel Authentication. Test an unauthorized Vercel account where available.
- Sign in with an authorized Vercel account. Without the app reader credential, the same resources should present the app's Basic challenge. Sign in as `viewer` with the Preview token. Check the **Protected fictional preview** label, 80 demo failures, search, an evidence citation and a redacted download. With both credentials, a POST to `/api/v1/events` or `/v1/traces` must return `405`.
- Keep the preceding verified protected URL during a change. If verification fails, remove the new Preview deployment with the authorized project operator and continue using the preceding verified URL. If the app token was involved, rotate it and redeploy the verified commit to a new protected URL. Remove deployments with older token values. [Remove a deployment](https://vercel.com/docs/cli/remove)

## Durable storage for a future writable staging workspace

Vercel Functions use ephemeral filesystem space. Per-instance SQLite would lose events across instances and restarts. A writable deployment requires an explicitly approved external database, server-only credentials, a retention scheduler, and multi-instance quota, isolation and restore tests. SQLite remains the durable self-hosted option. [Vercel Functions limits](https://vercel.com/docs/functions/limitations)

| Option | Fit and work to verify | Published free limits to plan against |
| --- | --- | --- |
| Remote libSQL (for example Turso) | Closest fit for the existing SQL, catalog summaries and migrations. Check trigger and migration compatibility, transaction semantics for idempotency and quotas under concurrent requests, and prune and restore operations. Use a configured HTTPS endpoint and scoped server token. | Turso lists 5 GB storage, 500M row reads and 10M row writes per month, with one day of point-in-time recovery. Ingest indexes and summaries add write cost. [Pricing](https://turso.tech/pricing) · [Client reference](https://docs.turso.tech/sdk/ts/reference) |
| Serverless Postgres (for example Neon) | A durable option with mature concurrent write semantics. Requires porting the SQLite schema and triggers, retention and keyset queries, and verifying the ingest transaction and plan with concurrent functions. | Neon lists 100 compute-unit hours per project per month and 1 GB storage per project. Sustained ingest can keep compute active. [Pricing](https://neon.com/pricing) · [Serverless driver](https://neon.com/docs/serverless/serverless-driver) |

Recheck the current plan and account eligibility before approving a provider. The estimates above cover database usage only. This release packages no database integration for Vercel and requires no storage service for the private fictional preview.
