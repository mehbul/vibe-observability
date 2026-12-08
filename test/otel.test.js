import test from "node:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startFixtureWorkspace } from "../scripts/fixture-workspace.js";
import { verifyOtlp } from "./otel-http.js";

test("private SQLite OTLP HTTP JSON enforces normalization, auth, batch bounds and shared quotas", async () => {
  const folder = mkdtempSync(join(tmpdir(), "vibe-otel-"));
  try {
    const app = await startFixtureWorkspace(join(folder, "workspace.sqlite"), {
      daily: 3,
      capacity: 3,
    });
    try {
      await verifyOtlp(app, true);
    } finally {
      await app.close();
    }
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
});
