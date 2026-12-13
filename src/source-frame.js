// Node-only helper. Never send the error object, message, machine path or raw stack.
import { isNativeError } from "node:util/types";
import { isAbsolute, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { allowedFile, frameKey, sha } from "./ci-provenance.js";

export function captureSourceFrame(error, {root, service, release, commit} = {}) {
  if (!isNativeError(error) || typeof root !== "string" || !isAbsolute(root) ||
      typeof commit !== "string" || !sha.test(commit) || typeof service !== "string" || typeof release !== "string") return null;
  try {
    const stack = error.stack, header = Error.prototype.toString.call(error) + "\n";
    if (typeof stack !== "string" || stack.length > 65536 || !stack.startsWith(header)) return null;
    // Never skip an unknown top frame in favor of a plausible lower app caller.
    const top = stack.slice(header.length).split("\n", 1)[0];
    const match = /^    at (?:[^()\r\n]* \(([^()\r\n]+):([1-9]\d{0,5}):[1-9]\d*\)|([^()\s]+):([1-9]\d{0,5}):[1-9]\d*)$/.exec(top);
    if (!match) return null;
    let file = match[1] ?? match[3];
    if (/[?#%\\\x00-\x1f]/.test(file) || file.split("/").some(p => p === "." || p === "..")) return null;
    if (file.startsWith("file:///")) file = fileURLToPath(file);
    if (!isAbsolute(file)) return null;
    const path = relative(root, file).split(sep).join("/");
    if (!allowedFile(path)) return null;
    return {key:frameKey(service, release, commit, path), line:Number(match[2] ?? match[4])};
  } catch { return null; }
}
