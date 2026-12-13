import { execFileSync } from "node:child_process";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { allowedFile, sha } from "../src/ci-provenance.js";
import { registerCiDeployment } from "../src/sdk.js";

export function buildManifest({checkout, repository, commit, service, release, paths}) {
  const git = (...args) => execFileSync("git", ["-C",checkout,...args], {maxBuffer:1048577,stdio:["ignore","pipe","ignore"],timeout:5000});
  if (!sha.test(commit ?? "") || git("rev-parse","--verify","HEAD").toString().trim() !== commit)
    throw new Error("Checkout HEAD must equal the full deployed SHA.");
  if (!Array.isArray(paths) || paths.length < 1 || paths.length > 32 || !paths.every(allowedFile) || new Set(paths).size !== paths.length)
    throw new Error("Choose 1–32 unique tracked, repository-relative JS/TS paths.");
  const files = paths.map(path => {
    const record = git("ls-tree","-z",commit,"--",path).toString();
    const expected = /^(100644|100755) blob ([a-f0-9]{40})\t([^\0]+)\0$/.exec(record);
    if (!expected || expected[3] !== path) throw new Error("Selected file is not a regular tracked blob in the deployed commit.");
    const size = Number(git("cat-file","-s",expected[2]).toString());
    if (!Number.isInteger(size) || size < 1 || size > 1048576) throw new Error("Manifest files must be nonempty text blobs of at most 1 MiB.");
    const bytes = git("cat-file","blob",expected[2]);
    const text = new TextDecoder("utf-8",{fatal:true}).decode(bytes);
    if (/\0|\r(?!\n)|[\u2028\u2029]/.test(text)) throw new Error("Select ordinary UTF-8 source with LF or CRLF lines.");
    const lines = text.split("\n").length - (text.endsWith("\n") ? 1 : 0);
    if (lines < 1 || lines > 999999) throw new Error("File exceeds line-count limit.");
    return {path,lines};
  });
  return {service,release,repository,commit,files};
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const [mode, service, release, ...paths] = process.argv.slice(2);
    if (!["--print", "--register"].includes(mode) || !service || !release)
      throw new Error("Usage: node scripts/ci-deployment.js (--print|--register) SERVICE RELEASE TRACKED_FILE [...]");
    const manifest = buildManifest({checkout:process.env.GITHUB_WORKSPACE ?? process.cwd(), repository:process.env.GITHUB_REPOSITORY,
      commit:process.env.GITHUB_SHA, service, release, paths});
    if (mode === "--print") console.log(JSON.stringify(manifest));
    else {
      if (!process.env.VIBE_ENDPOINT || !process.env.VIBE_DEPLOY_TOKEN) throw new Error("Set the trusted workspace endpoint and a scoped deploy credential.");
      const result = await registerCiDeployment(process.env.VIBE_ENDPOINT,process.env.VIBE_DEPLOY_TOKEN,manifest);
      console.log(result.duplicate ? "Identical CI deployment already registered." : "CI deployment registered.");
    }
  } catch (error) { console.error(error.message); process.exitCode=1; }
}
