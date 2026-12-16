// Local CLI: credentials are read from the environment, never a command-line argument.
import { parseArgs } from "node:util";
import { ImportError } from "../public/sentry-case.js";
import { getSentryEventCase, parseSentryEventLink, SentryEventReadError } from "./sentry-event-api.js";

const usage = "Usage: node scripts/import-sentry-event.js --site us|de (--link EXACT_EVENT_LINK | --org ORG --issue ISSUE_ID --event EVENT_ID) [--source src/file.js ...] [--strip-prefix PREFIX/] [--revision FULL_SHA]";
try {
  const { values: opts } = parseArgs({ args: process.argv.slice(2), options: {
    help: { type: "boolean" }, site: { type: "string" }, link: { type: "string" },
    org: { type: "string" }, issue: { type: "string" }, event: { type: "string" },
    source: { type: "string", multiple: true },
    "strip-prefix": { type: "string" }, revision: { type: "string" },
  } });
  if (opts.help) console.log(usage);
  else {
    if (opts.link !== undefined && [opts.org, opts.issue, opts.event].some(x => x !== undefined)) throw new Error();
    const location = opts.link !== undefined ? parseSentryEventLink(opts.link) : {
      org: opts.org, issueId: opts.issue, eventId: opts.event,
    };
    const result = await getSentryEventCase({
      ...location, site: opts.site, token: process.env.VIBE_SENTRY_READ_TOKEN,
      reviewed: { sources: opts.source, prefix: opts["strip-prefix"], revision: opts.revision },
    });
    console.log(JSON.stringify(result, null, 2));
  }
} catch (error) {
  console.error(error instanceof SentryEventReadError || error instanceof ImportError ? error.message : usage);
  process.exitCode = 1;
}
