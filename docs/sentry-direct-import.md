# Optional direct Sentry event import

The regular raw-event file importer and browser workbench are still the account-free, offline paths. This optional CLI runs on your machine and sends one authenticated, read-only request to Sentry Cloud. It does not call an AI model, fetch every issue event, or store the raw response. Only the redacted case JSON is printed to standard output. Review it before saving or sharing it.

Use a minimally scoped Sentry token with **Event: Read (event:read)**, and provide it in the process environment as **VIBE_SENTRY_READ_TOKEN** using a local secret manager or a non-echoing prompt. Don't pass it on the command line, put it in source control, or log it. Choose the organization's US or DE region; the URL used for the authenticated API request is never taken from the link you paste.

    node scripts/import-sentry-event.js --site us --org fictional-team --issue 1234 --event 456789abcdef0123456789abcdef0123

Instead of the three selectors, **--link EXACT_EVENT_LINK** accepts the Sentry Cloud org-path or tenant-subdomain event permalink with explicit issue and 32-hex event IDs. It accepts the optional numeric project query and strips it from the API request. If your Sentry UI produces a different link or you only have an issue link, use the three selectors. The CLI will not select the latest, oldest, or recommended event for you.

As with raw-file import, use **--source src/checkout.js** (repeatable), **--strip-prefix PREFIX/**, and **--revision FULL_SHA** to selectively include reviewed details. A location or matching release label is reported evidence, not confirmation of the deployed version or a passed test. If the scoped API format or 512 KiB cap prevents import, file import remains separate; no credentials are needed for it. Self-hosted Sentry is not supported by this CLI.

To use the output in the browser, save the minimized JSON to a private file
outside Git and choose **Open an already redacted Vibe case** in the
workbench. The browser revalidates the schema, rejects extra fields,
and never makes a Sentry request or needs your token.

Reference: [Retrieve an Issue Event](https://docs.sentry.io/api/events/retrieve-an-issue-event/) and [Selecting the Sentry API region](https://docs.sentry.io/api/).
