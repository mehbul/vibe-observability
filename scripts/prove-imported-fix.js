import { execFileSync } from "node:child_process";
import { realpathSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { createImportedFixReport, validImportedFixRequest } from "../public/imported-fix-proof.js";
import { readSpec, verifyFix } from "./verify-local-fix.js";

function cleanRevision(path) {
  try {
    const directory = realpathSync(path);
    const git = (...args) => execFileSync("git",
      ["-c", "core.fsmonitor=false", "-C", directory, ...args], {
        encoding: "utf8", env: { PATH: process.env.PATH, GIT_OPTIONAL_LOCKS: "0" },
        stdio: ["ignore", "pipe", "ignore"], timeout: 4000, maxBuffer: 8192,
      }).trim();
    if (realpathSync(git("rev-parse", "--show-toplevel")) !== directory ||
      git("status", "--porcelain", "--untracked-files=all")) return null;
    return git("rev-parse", "--verify", "HEAD^{commit}");
  } catch {
    return null;
  }
}

export async function proveImportedFix(request, badPort, candidatePort, badDirectory, candidateDirectory) {
  if (!validImportedFixRequest(request)) throw new Error("Use a reviewed imported-case fix request.");
  const { badRevision: bad, candidateRevision: candidate } = request.binding;
  const checkoutsMatch = () =>
    cleanRevision(badDirectory) === bad && cleanRevision(candidateDirectory) === candidate;
  if (!checkoutsMatch()) {
    return createImportedFixReport(request, {
      reason: "checkout_not_verified", state: "unverified", baseline: "not_run", candidate: "not_run",
    });
  }
  const result = await verifyFix(request.case, badPort, candidatePort, { bad, candidate });
  // A server can still report the expected revision after its checkout
  // changed. Discard both observations if either checkout drifted.
  if (!checkoutsMatch()) {
    return createImportedFixReport(request, {
      reason: "checkout_changed", state: "unverified", baseline: "unverified",
      candidate: result.candidate === "not_run" ? "not_run" : "unverified",
    });
  }
  return createImportedFixReport(request, {reason: "probe_result", ...result});
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    if (process.argv.length !== 7) throw new Error("Supply the request, ports and checkouts.");
    const [path, bad, candidate, badDir, candidateDir] = process.argv.slice(2);
    const result = await proveImportedFix(readSpec(path), bad, candidate, badDir, candidateDir);
    console.log(JSON.stringify(result));
    if (result.state !== "passed") process.exitCode = 1;
  } catch {
    console.error("Invalid proof inputs. Use a reviewed imported-case request, distinct loopback ports, and two local checkout roots.");
    process.exitCode = 2;
  }
}
