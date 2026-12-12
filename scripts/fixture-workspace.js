// Test/benchmark support. Always start an isolated loopback service with fresh
// credentials and explicit database path, using the shipped application entry.
import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { once } from "node:events";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";

export async function startFixtureWorkspace(
  dbPath,
  { daily = 10_000, capacity = 30_000, modelEnv = {} } = {},
) {
  const read = randomBytes(32).toString("hex");
  const write = randomBytes(32).toString("hex");
  const child = spawn(
    process.execPath,
    [fileURLToPath(new URL("../src/server.js", import.meta.url))],
    {
      env: {
        ...modelEnv,
        PORT: "0",
        VIBE_DB: dbPath,
        VIBE_READ_TOKEN: read,
        VIBE_INGEST_TOKEN: write,
        VIBE_DAILY_LIMIT: String(daily),
        VIBE_MAX_EVENTS: String(capacity),
      },
      stdio: ["ignore", "pipe", "pipe"],
    },
  );
  child.stderr.resume();
  const lines = createInterface({ input: child.stdout });
  const exited = once(child, "exit");
  async function close() {
    if (child.exitCode === null && child.signalCode === null) {
      child.kill("SIGTERM");
      const timer = setTimeout(() => child.kill("SIGKILL"), 5000).unref();
      try {
        await exited;
      } finally {
        clearTimeout(timer);
      }
    }
  }
  try {
    const line = once(lines, "line", {
      signal: AbortSignal.timeout(10_000),
    }).then(([s]) => s);
    const ready = await Promise.race([
      line,
      exited.then(() => {
        throw new Error("Workspace exited before readiness.");
      }),
    ]);
    const url = /^Vibe workspace: (http:\/\/127\.0\.0\.1:\d+)$/.exec(
      ready,
    )?.[1];
    if (!url)
      throw new Error("Workspace failed to report a loopback endpoint.");
    return { url, read, write, close };
  } catch (error) {
    await close();
    throw error;
  } finally {
    lines.close();
  }
}
