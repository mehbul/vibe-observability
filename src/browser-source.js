// Server-only. Local build inputs are trust roots, never derived from a request.
import { execFileSync } from "node:child_process";
import { SourceMap } from "node:module";
import { posix } from "node:path";
import { readVerifiedArtifacts } from "../scripts/verify-build-artifacts.js";
import { buildManifest } from "../scripts/ci-deployment.js";
import { allowedFile, frameKey } from "./ci-provenance.js";
import { browserFrameHint } from "./browser-frame.js";

const localSourceName = /^(?:\.\.?\/)*[A-Za-z0-9_][A-Za-z0-9_.-]*(?:\/[A-Za-z0-9_][A-Za-z0-9_.-]*)*$/;

// Use the application checkout as artifacts root, including the build directory.
// A valid resolver holds only the prepared maps and approved lines for one revision.
export function prepareBrowserSource({checkout, commit, service, release, manifestPath, manifestDigest, paths}) {
  const {files} = buildManifest({checkout, commit, service, release, paths});
  const texts = new Map(files.map(({path}) => [
    path, new TextDecoder("utf-8",{fatal:true,ignoreBOM:true}).decode(execFileSync(
      "git",["-C",checkout,"cat-file","blob",commit+":"+path],{maxBuffer:1048577,timeout:5000,stdio:["ignore","pipe","ignore"]},
    )),
  ]));
  const assets = new Map(readVerifiedArtifacts(checkout,commit,manifestPath,manifestDigest).map(item=>{
    const {decoded:map, path, source} = item;
    if ((map.file !== undefined && map.file !== posix.basename(path)) || map.sections !== undefined || (map.sourceRoot !== undefined && map.sourceRoot !== "") ||
        !Array.isArray(map.sourcesContent) || map.sourcesContent.length !== map.sources.length ||
        !map.sources.length || map.sources.length > 32 || !Array.isArray(map.names) ||
        !/^[A-Za-z0-9+/;,]+$/.test(map.mappings))
      throw new Error("Unsupported browser map; use external TypeScript maps with inline source contents.");
    const original = map.sources.map((label,i)=>{
      if (typeof label !== "string" || label.length > 192 || !localSourceName.test(label))
        throw new Error("Expected a local source path relative to its adjacent map.");
      const mapped = posix.normalize(posix.join(posix.dirname(path),label));
      if (!allowedFile(mapped) || !texts.has(mapped) || texts.get(mapped) !== map.sourcesContent[i])
        throw new Error("Mapped browser sources must exactly match allowlisted tracked Git blobs.");
      return mapped;
    });
    if (new Set(original).size !== original.length) throw new Error("Expected distinct browser map sources.");
    const generated = source.split(/\r\n|[\r\n\u2028\u2029]/);
    if (generated.length > 65536) throw new Error("Browser bundle exceeds the generated-line limit.");
    return [path,{sourceMap:new SourceMap({version:3,sources:original,names:map.names,mappings:map.mappings}), generated}];
  }));
  const sourceLines = new Map([...texts].map(([path,text])=>[path,text.split(/\r?\n/)]));
  return function resolveBrowserFrame(hint) {
    if (!browserFrameHint(hint) || hint.buildDigest !== manifestDigest) return null;
    const asset = assets.get(hint.asset);
    if (!asset || hint.column > (asset.generated[hint.line-1]?.length ?? 0)) return null;
    try {
      const entry = asset.sourceMap.findEntry(hint.line-1,hint.column-1);
      const { generatedLine, generatedColumn, originalSource, originalLine, originalColumn } = entry;
      if (generatedLine !== hint.line-1 || !Number.isSafeInteger(generatedColumn) || generatedColumn < 0 ||
          generatedColumn >= hint.column || !Number.isSafeInteger(originalLine) || originalLine < 0 ||
          !Number.isSafeInteger(originalColumn) || originalColumn < 0) return null;
      const text = sourceLines.get(originalSource)?.[originalLine];
      if (!text || originalColumn >= text.length) return null;
      return {key:frameKey(service, release, commit, originalSource),line:originalLine+1};
    } catch { return null; }
  };
}
