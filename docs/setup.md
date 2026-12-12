# First private workspace

**New here?** [Get from a real local checkout request to a source-linked incident in one command](first-incident.md). It uses a temporary database and does not change a workspace you already have.

Use Node 24.22.3 in a fresh project checkout. The account-free demo remains available with `npm run demo`. For persistent local data:

```sh
npm run setup
npm run private
```

Open the loopback address printed at startup. The browser prompts for username **viewer** and a password. Read the value after `VIBE_READ_TOKEN=` from `.vibe/reader.env` using your local editor.

From a second terminal in the checkout:

```sh
npm run private:sample
```

Select **Refresh** and open **Upstream timeout**. Expand an evidence reference to inspect its span. The sample uses the built-in fictional service and release catalog. To connect your own application, configure its server-side SDK with the ingest token and register your labels as described in the [telemetry contract](telemetry.md).

Setup creates a fresh `.vibe/` directory and independent 256-bit reader and ingest tokens. The directory and both credential files are private to the current user on POSIX systems. On Windows, restrict the directory using your operating system's access controls. Tokens stay in separate Git-ignored files and are never printed by setup. Any pre-existing `.vibe` entry stops initialization, including a database from a manually managed installation. Restart an initialized workspace with `npm run private`. The service loads both capabilities and the sample sender loads just the ingest capability.

Set `PORT` in both terminals to choose a different port. The commands reuse the existing environment configuration for quotas, retention, catalog and database location. See the [operations checklist](operations.md) before connecting a shared installation.
