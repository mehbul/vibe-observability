import { createHash } from "node:crypto";
import { closeSync, constants, fstatSync, openSync, readSync, realpathSync } from "node:fs";
import { basename, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

const sha256 = bytes => createHash("sha256").update(bytes).digest("hex");
const revision = value => typeof value === "string" && /^(?!0{40}$)[a-f0-9]{40}$/.test(value);
const digest = value => typeof value === "string" && /^[a-f0-9]{64}$/.test(value);
const fileName = value => typeof value === "string" && value.length <= 160 &&
  /\.(?:mjs|cjs|js)$/.test(value) &&
  value.split("/").every(part => /^[A-Za-z0-9_][A-Za-z0-9_.-]{0,63}$/.test(part));
const keys = (o, list) => o && typeof o === "object" && !Array.isArray(o) &&
  Object.keys(o).length === list.length && list.every(k=>Object.hasOwn(o,k));
const maxFiles = 16, maxArtifact = 2 * 1024 * 1024, maxManifest = 8192;

function readBounded(path, cap) {
  const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const {size} = fstatSync(fd);
    if (!fstatSync(fd).isFile() || size < 1 || size > cap)
      throw new Error("Expected a nonempty bounded regular file.");
    const bytes = Buffer.alloc(size + 1);
    let n = 0, step;
    while (n < bytes.length && (step = readSync(fd, bytes, n, bytes.length-n, null)))
      n += step;
    if (n !== size) throw new Error("File changed while reading.");
    return bytes.subarray(0,n);
  } finally { closeSync(fd); }
}
function artifact(root,path) {
  const absolute=join(root,path);
  if (realpathSync(absolute)!==absolute) throw new Error("Use files inside the build root without symlinks.");
  return readBounded(absolute,maxArtifact);
}
function pair(root, path) {
  const js = artifact(root,path);
  const name = basename(path)+".map";
  const source = new TextDecoder("utf-8",{fatal:true}).decode(js);
  const tags = [...source.matchAll(/^[ \t]*\/\/[#@][ \t]+sourceMappingURL=(\S+)[ \t]*\r?$/gm)];
  if (tags.length!==1 || tags[0][1]!==name || source.slice(tags[0].index+tags[0][0].length).trim())
    throw new Error("Expected one trailing reference to an adjacent local .map file.");
  const map = artifact(root,path+".map");
  const decoded = JSON.parse(new TextDecoder("utf-8",{fatal:true}).decode(map));
  if (decoded?.version!==3 || !Array.isArray(decoded.sources) || typeof decoded.mappings!=="string")
    throw new Error("Expected an ordinary version 3 source map.");
  return { path, javascript: sha256(js), map: sha256(map), source, decoded };
}

export function recordArtifacts(directory, commit, paths) {
  if (!revision(commit) || !Array.isArray(paths) || !paths.length || paths.length>maxFiles ||
      !paths.every(fileName) || new Set(paths).size!==paths.length)
    throw new Error("Choose a commit and 1–16 distinct build-relative JS files.");
  const root=realpathSync(directory);
  return {type:"vibe-build-artifacts/v1",commit,files:[...paths].sort().map(path=>{ const {source,decoded,...record}=pair(root,path); return record; })};
}

export function readVerifiedArtifacts(directory, commit, manifestPath, expectedDigest) {
  if (!revision(commit) || !digest(expectedDigest)) throw new Error("Supply the expected build SHA and manifest digest.");
  const bytes=readBounded(manifestPath,maxManifest);
  if (sha256(bytes)!==expectedDigest) throw new Error("Manifest digest does not match release metadata.");
  const manifest=JSON.parse(new TextDecoder("utf-8",{fatal:true}).decode(bytes));
  if (!keys(manifest,["type","commit","files"]) || manifest.type!=="vibe-build-artifacts/v1" || manifest.commit!==commit ||
      !Array.isArray(manifest.files) || !manifest.files.every(f=>keys(f,["path","javascript","map"])&&digest(f.javascript)&&digest(f.map)))
    throw new Error("Manifest does not describe this build revision.");
  const paths=manifest.files.map(f=>f.path);
  if (!paths.length || paths.length>maxFiles || !paths.every(fileName) || new Set(paths).size!==paths.length)
    throw new Error("Choose 1–16 distinct build-relative JS files.");
  const root=realpathSync(directory);
  const expected=new Map(manifest.files.map(f=>[f.path,f]));
  return paths.map(path=>{
    const item=pair(root,path);
    const before=expected.get(item.path);
    if (item.javascript!==before.javascript || item.map!==before.map)
      throw new Error("Emitted JavaScript or source map differs from the trusted build.");
    return item;
  });
}

export function verifyArtifacts(directory, commit, manifestPath, expectedDigest) {
  return {state:"matched",pairs:readVerifiedArtifacts(directory,commit,manifestPath,expectedDigest).length};
}
if (process.argv[1] && import.meta.url===pathToFileURL(resolve(process.argv[1])).href) {
  try {
    const [mode,root,commit,...args]=process.argv.slice(2);
    if(mode==="record" && args.length) console.log(JSON.stringify(recordArtifacts(root,commit,args)));
    else if(mode==="verify" && args.length===2) console.log(JSON.stringify(verifyArtifacts(root,commit,...args)));
    else throw new Error("Use record ROOT SHA JS [...], or verify ROOT SHA MANIFEST DIGEST.");
  } catch {
    console.error("Build artifacts could not be verified. Check the commit, manifest digest, and local JavaScript/map pairs.");
    process.exitCode=1;
  }
}
