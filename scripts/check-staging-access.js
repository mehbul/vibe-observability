import { pathToFileURL } from "node:url";

const paths = new Map([
  ["/", /^text\/html(?:;|$)/i],
  ["/app.js", /^(?:text|application)\/javascript(?:;|$)/i],
  ["/style.css", /^text\/css(?:;|$)/i],
  ["/api/v1/incidents", /^application\/json(?:;|$)/i],
]);
const modes = ["anonymous", "reader_only", "access_only", "access_and_ingest", "access_and_reader"];
const accessNames = ["STAGING_ACCESS_ID", "STAGING_ACCESS_SECRET", "VIBE_READ_TOKEN", "VIBE_INGEST_TOKEN"];

function settings(origin, env) {
  let url;
  try { url = new URL(origin); } catch { throw new Error("Supply an approved HTTPS staging origin."); }
  if (url.protocol !== "https:" || url.username || url.password || url.port ||
      url.href !== url.origin + "/" || !/^[a-z0-9-]+(?:\.[a-z0-9-]+)+$/.test(url.hostname) ||
      /^\d+(?:\.\d+){3}$/.test(url.hostname))
    throw new Error("Supply an approved HTTPS staging origin without a path, port, or credentials.");
  const values = accessNames.map(name => env[name]);
  if (!values.every(value => typeof value === "string" && /^[\x21-\x7e]{16,512}$/.test(value)) ||
      new Set(values).size !== values.length) throw new Error("Load distinct staging and Vibe credentials from secure storage.");
  return { origin: url.origin, values };
}
function denied(response, origin) {
  if ([401, 403].includes(response.status)) return true;
  if (![302, 303, 307].includes(response.status)) return false;
  try {
    const login = new URL(response.headers.get("location") ?? "", origin);
    return login.protocol === "https:" && !login.username && !login.password &&
      (login.origin === origin || login.hostname.endsWith(".cloudflareaccess.com")) &&
      login.pathname.startsWith("/cdn-cgi/access/login/");
  } catch { return false; }
}
export async function checkStagingAccess(origin, env, request = fetch) {
  const config = settings(origin, env);
  const [id, secret, reader, writer] = config.values;
  const access = { "CF-Access-Client-Id": id, "CF-Access-Client-Secret": secret };
  const headers = [{}, {Authorization: "Bearer " + reader}, access, {...access, Authorization: "Bearer " + writer},
    {...access, Authorization: "Bearer " + reader}];
  let count = 0;
  for (const [index, mode] of modes.entries()) {
    for (const [path, media] of paths) {
      let response;
      try {
        response = await request(new URL(path, config.origin), {
          method: "GET", headers: headers[index], redirect: "manual",
          credentials: "omit", cache: "no-store", signal: AbortSignal.timeout(6000),
        });
        const passed = (mode === "anonymous" || mode === "reader_only") ? denied(response, config.origin) :
          mode === "access_and_reader" ? response.status === 200 && !response.redirected &&
            media.test(response.headers.get("content-type") ?? "") :
            response.status === 401 && !response.redirected;
        if (!passed || response.redirected) throw new Error();
        count++;
      } catch {
        throw new Error("Staging access check failed: " + mode + " " + path + ".");
      } finally {
        if (response?.body) void response.body.cancel().catch(() => {});
      }
    }
  }
  return { scope: "read_only_access_preflight", checks: count, state: "passed" };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    if (process.argv.length !== 4 || process.argv[2] !== "--origin")
      throw new Error("Usage: node scripts/check-staging-access.js --origin APPROVED_HTTPS_ORIGIN");
    console.log(JSON.stringify(await checkStagingAccess(process.argv[3], process.env)));
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
