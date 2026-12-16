// Optional, local-only reader. This module never stores an event or a token.
import { ImportError, MAX_BYTES, importSentryCase, readOptions } from "../public/sentry-case.js";

const sites = Object.freeze({ us: "https://us.sentry.io", de: "https://de.sentry.io" });
const messages = Object.freeze({
  selector: "Choose US or DE and provide a Sentry organization, numeric issue ID, and exact event ID.",
  token: "Set VIBE_SENTRY_READ_TOKEN to a Sentry token with event:read permission.",
  request: "The Sentry event request failed or timed out. No case was created.",
  redirect: "Sentry returned a redirect. Check the selected region. No case was created.",
  authentication: "Sentry could not authorize this request. Check the token and event access.",
  not_found: "Sentry did not return this event. Check the exact event and region.",
  throttled: "Sentry is rate limiting requests. Try again later.",
  size: "The Sentry API response exceeded the 512 KiB limit.",
  response: "Expected one matching Sentry API exception event. Try a raw event file if this response is unsupported.",
});
export class SentryEventReadError extends Error {
  constructor(code) {
    super(messages[code]);
    this.code = code;
  }
}
const fail = code => { throw new SentryEventReadError(code); };
const validOrg = value => typeof value === "string" && value.length <= 63 &&
  /^[a-z0-9]+(?:[-_][a-z0-9]+)*(?![\s\S])/.test(value);
const validIssue = value => typeof value === "string" && /^[1-9][0-9]{0,19}(?![\s\S])/.test(value);
const validEvent = value => typeof value === "string" && /^[0-9a-f]{32}(?![\s\S])/i.test(value);
const isRecord = value => value !== null && typeof value === "object" && !Array.isArray(value);

export function parseSentryEventLink(link) {
  if (typeof link !== "string" || link.length > 2048 || !/^https:\/\/[a-z0-9_.-]+\//.test(link) ||
      /[%\s\\#@]/.test(link) || /\/\.\.?(?:\/|$)/.test(link)) fail("selector");
  let url;
  try { url = new URL(link); } catch { fail("selector"); }
  if (url.protocol !== "https:" || url.username || url.password || url.port ||
      !/^(?:\?project=[1-9][0-9]{0,19})?$/.test(url.search)) fail("selector");
  let match, org, issueId, eventId;
  if (url.hostname === "sentry.io") {
    match = url.pathname.match(/^\/organizations\/([^/]+)\/issues\/([^/]+)\/events\/([^/]+)\/?$/);
    if (match) [, org, issueId, eventId] = match;
  } else {
    const tenant = url.hostname.match(/^([a-z0-9-]+)\.sentry\.io$/);
    match = url.pathname.match(/^\/issues\/([^/]+)\/events\/([^/]+)\/?$/);
    if (tenant && !["www", "us", "de", "api"].includes(tenant[1]) && match) {
      org = tenant[1];
      [, issueId, eventId] = match;
    }
  }
  if (!validOrg(org) || !validIssue(issueId) || !validEvent(eventId)) fail("selector");
  return { org, issueId, eventId: eventId.toLowerCase() };
}

function matchingRawShape(value, issueId, eventId) {
  if (!isRecord(value) || value.type !== "error" || value.groupID !== issueId ||
      !validEvent(value.eventID) || value.eventID.toLowerCase() !== eventId ||
      !Array.isArray(value.entries) || value.entries.length > 64 ||
      !value.entries.every(isRecord)) fail("response");
  // The API's eventID is the client event ID; do not use its distinct id field.
  const exceptions = value.entries.filter(entry => entry.type === "exception");
  if (exceptions.length !== 1 || !isRecord(exceptions[0].data) ||
      !Array.isArray(exceptions[0].data.values) || !exceptions[0].data.values.length ||
      exceptions[0].data.values.length > 16 || !exceptions[0].data.values.every(isRecord)) fail("response");
  const raw = { event_id: eventId, type: "error", exception: { values: exceptions[0].data.values.map(item => {
    const result = { type: typeof item.type === "string" && item.type.length <= 32 ? item.type : undefined };
    const stack = item.stacktrace;
    if (stack === undefined || stack === null) return result;
    if (!isRecord(stack) || !Array.isArray(stack.frames) || stack.frames.length > 1000 ||
        !stack.frames.every(isRecord)) fail("response");
    result.stacktrace = { frames: stack.frames.map(frame => {
      // If both serialized and raw names appear inconsistently, withhold source rather than trust the hybrid.
      if ((Object.hasOwn(frame, "in_app") && frame.in_app !== frame.inApp) ||
          (Object.hasOwn(frame, "lineno") && frame.lineno !== frame.lineNo)) fail("response");
      return {
        in_app: frame.inApp === true,
        filename: typeof frame.filename === "string" && frame.filename.length <= 752 ? frame.filename : undefined,
        lineno: typeof frame.lineNo === "number" ? frame.lineNo : undefined,
      };
    }) };
    return result;
  }) } };
  if (isRecord(value.release) && typeof value.release.version === "string") raw.release = value.release.version;
  return raw;
}

async function readBytes(response) {
  const length = response.headers.get("content-length");
  if (length !== null && /^\d+$/.test(length) && Number(length) > MAX_BYTES) fail("size");
  if (!/^application\/json(?:\s*;|$)/i.test(response.headers.get("content-type") ?? "") || !response.body) fail("response");
  const reader = response.body.getReader();
  const data = new Uint8Array(MAX_BYTES);
  let total = 0, doneReading = false;
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) { doneReading = true; return data.subarray(0, total); }
      if (value.byteLength > MAX_BYTES - total) fail("size");
      data.set(value, total);
      total += value.byteLength;
    }
  } finally {
    if (!doneReading) void reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}

export async function getSentryEventCase({
  site, org, issueId, eventId, token, reviewed,
} = {}, fetchEvent = globalThis.fetch) {
  if (!Object.hasOwn(sites, site) || !validOrg(org) || !validIssue(issueId) || !validEvent(eventId)) fail("selector");
  if (typeof token !== "string" || !/^[A-Za-z0-9._~+/-]{1,500}={0,2}(?![\s\S])/.test(token)) fail("token");
  const definition = readOptions(reviewed);
  const id = eventId.toLowerCase();
  const url = new URL("/api/0/organizations/" + org + "/issues/" + issueId + "/events/" + id + "/", sites[site]);
  url.searchParams.set("collapse", "adjacentEvents");
  const abort = new AbortController();
  const timer = setTimeout(() => abort.abort(), 5000);
  let response;
  try {
    response = await fetchEvent(url, {
      method: "GET", redirect: "manual", cache: "no-store", credentials: "omit", signal: abort.signal,
      headers: { "Authorization": "Bearer " + token, "Accept": "application/json" },
    });
    if (response.redirected || (response.status >= 300 && response.status < 400)) fail("redirect");
    if (response.status === 401 || response.status === 403) fail("authentication");
    if (response.status === 404) fail("not_found");
    if (response.status === 429) fail("throttled");
    if (response.status !== 200) fail("request");
    let body;
    const bytes = await readBytes(response);
    try { body = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes)); }
    catch { fail("response"); }
    const raw = matchingRawShape(body, issueId, id);
    return importSentryCase(new TextEncoder().encode(JSON.stringify(raw)), definition);
  } catch (error) {
    if (error instanceof SentryEventReadError || error instanceof ImportError) throw error;
    fail("request");
  } finally {
    clearTimeout(timer);
    if (response?.body && !response.bodyUsed) void response.body.cancel().catch(() => {});
  }
}
