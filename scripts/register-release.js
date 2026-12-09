import {
  closeSync, constants, fstatSync, mkdirSync, openSync, readSync,
  rmdirSync, unlinkSync, writeFileSync,
} from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { randomBytes } from "node:crypto";
import { config } from "../src/server.js";

const usage = "Usage: node scripts/register-release.js CATALOG SERVICE RELEASE NEW_DIR (--initial | --previous-map FILE) [--locations FILE]";
function jsonFile(path, label) {
  let fd;
  try {
    fd = openSync(path, constants.O_RDONLY | constants.O_NONBLOCK);
    if (!fstatSync(fd).isFile()) throw new Error();
    const bytes = Buffer.alloc(65537);
    let size = 0;
    while (size < bytes.length) {
      const n = readSync(fd, bytes, size, bytes.length - size, null);
      if (!n) break;
      size += n;
    }
    if (size > 65536) throw new Error();
    return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes.subarray(0, size)));
  } catch {
    throw new Error("Choose a readable " + label + " JSON file of at most 64 KiB.");
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
}

// No network, git credential lookup, activation, or changes to the input files.
// Use the server's own validator on the complete candidate before returning it.
export function registerRelease({catalogFile, service, release, out, previousMap, locationsFile, repository, commit}) {
  if (!/^[a-z0-9][a-z0-9-]{0,38}\/[a-z0-9_][a-z0-9_.-]{0,99}$/i.test(repository ?? "") ||
      !/^(?!0+$)[a-f0-9]{40}$/.test(commit ?? "")) {
    throw new Error("Set GITHUB_REPOSITORY to owner/repo and GITHUB_SHA to the full lowercase 40-hex deployed commit.");
  }
  const catalog = jsonFile(catalogFile, "catalog");
  if (!catalog || Object.keys(catalog).length !== 3 ||
      !["services", "routes", "releases"].every((key) => Array.isArray(catalog[key]))) {
    throw new Error("The catalog must contain services, routes and releases arrays.");
  }
  if (!catalog.services.includes(service)) throw new Error("Register the service in the catalog first.");
  if (!/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,47}$/.test(release)) throw new Error("Use a release label of 1–48 letters, digits, dots, underscores or hyphens starting with a letter or digit.");
  if (!catalog.releases.includes(release)) catalog.releases.push(release);
  const map = previousMap ? jsonFile(previousMap, "previous source map") : [];
  if (!Array.isArray(map)) throw new Error("The previous source map must be an array.");
  if (map.some((entry) => entry?.service === service && entry?.release === release))
    throw new Error("This service and release already have a mapping. Reuse the existing artifact or pick a new immutable release.");
  const locations = locationsFile ? jsonFile(locationsFile, "locations") : [];
  if (!Array.isArray(locations)) throw new Error("Locations must be an array of operator-reviewed rules.");
  map.push({service, release, repository, commit, ...(locations.length ? {locations} : {})});
  try {
    mkdirSync(out, { mode: 0o700 });
  } catch (error) {
    if (error.code === "EEXIST") throw new Error("Output already exists. Choose a new directory; no files were replaced.");
    throw new Error("Cannot create a new output directory. Check its parent and permissions.");
  }
  const generated = [];
  try {
    const emit = (name, data) => {
      const path = join(out, name);
      const fd = openSync(path, "wx", 0o600);
      generated.push(path);
      try { writeFileSync(fd, JSON.stringify(data, null, 2) + "\n"); }
      finally { closeSync(fd); }
      return path;
    };
    const catalogPath = emit("catalog.json", catalog);
    const mapPath = emit("sources.json", map);
    config({VIBE_CATALOG:catalogPath, VIBE_SOURCE_MAP:mapPath,
      VIBE_READ_TOKEN:randomBytes(32).toString("hex"), VIBE_INGEST_TOKEN:randomBytes(32).toString("hex")}, false);
    return {catalogPath, mapPath};
  } catch (error) {
    for (const file of generated) unlinkSync(file);
    rmdirSync(out);
    throw error;
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const [catalogFile, service, release, out, ...args] = process.argv.slice(2);
    if (!out || [catalogFile, service, release, out].some((v) => v.startsWith("--"))) throw new Error(usage);
    const flags = {};
    for (let i = 0; i < args.length; i++) {
      const flag = args[i];
      if (!["--initial", "--previous-map", "--locations"].includes(flag) || Object.hasOwn(flags, flag)) throw new Error(usage);
      if (flag === "--initial") flags[flag] = true;
      else {
        const path = args[++i];
        if (!path || path.startsWith("--")) throw new Error(usage);
        flags[flag] = path;
      }
    }
    if (Boolean(flags["--initial"]) === Boolean(flags["--previous-map"]))
      throw new Error("Specify --initial for a first mapping or --previous-map FILE to preserve release history.");
    registerRelease({catalogFile, service, release, out, previousMap:flags["--previous-map"],
      locationsFile:flags["--locations"], repository:process.env.GITHUB_REPOSITORY, commit:process.env.GITHUB_SHA});
    console.log("Validated catalog.json and sources.json in the new directory. Nothing was activated or deployed.");
  } catch (error) {
    console.error(error.message); process.exitCode = 1;
  }
}
