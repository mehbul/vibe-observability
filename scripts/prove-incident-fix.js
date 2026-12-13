import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { validFixBinding } from "../public/investigation.js";
import { readSpec, verifyFix } from "./verify-local-fix.js";

function revision(directory) {
  const git = (...args) => execFileSync("git", ["-c", "core.fsmonitor=false", "-C", resolve(directory), ...args], {
    encoding: "utf8", env: { PATH: process.env.PATH, GIT_OPTIONAL_LOCKS: "0" },
    stdio: ["ignore", "pipe", "ignore"], timeout: 4000, maxBuffer: 8192,
  }).trim();
  const commit = git("rev-parse", "--verify", "HEAD^{commit}");
  if (!/^[a-f0-9]{40}$/.test(commit) || git("status", "--porcelain", "--untracked-files=all"))
    throw new Error("Use a clean local checkout at an exact commit.");
  return commit;
}

export async function proveIncident(request, badPort, candidatePort, badDirectory, candidateDirectory) {
  if (!request || Object.keys(request).length !== 3 || request.type !== "vibe-local-fix-request/v1" ||
      !validFixBinding(request.binding) || !Object.hasOwn(request, "case"))
    throw new Error("Use a reviewed incident fix request.");
  const bad = revision(badDirectory), candidate = revision(candidateDirectory);
  if (bad !== request.binding.badRevision || candidate === bad)
    throw new Error("Known-bad checkout must match the incident revision; candidate must differ.");
  const result = await verifyFix(request.case, badPort, candidatePort, { bad, candidate });
  return {
    type: "vibe-local-fix-report/v1", binding: request.binding, candidateRevision: candidate,
    caseSha256: createHash("sha256").update(JSON.stringify(request.case)).digest("hex"),
    ...result,
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    if (process.argv.length !== 7) throw new Error("Supply the request, ports and checkouts.");
    const [path, bad, candidate, badDir, candidateDir] = process.argv.slice(2);
    const result = await proveIncident(readSpec(path), bad, candidate, badDir, candidateDir);
    console.log(JSON.stringify(result));
    if (result.state !== "passed") process.exitCode = 1;
  } catch {
    console.error("Invalid proof inputs. Use a reviewed incident request, different loopback ports, and clean checkouts matching the expected revisions.");
    process.exitCode = 2;
  }
}
