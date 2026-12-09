import { readFileSync, readdirSync } from "node:fs";
import { pruneStatements } from "../src/queries.js";

export const limits = Object.freeze({ days: 7, daily: 1000, capacity: 5000 });

export function databaseUrl(value) {
  const url = new URL(value);
  if (
    !["https:", "libsql:"].includes(url.protocol) ||
    url.port ||
    url.username ||
    url.password ||
    url.search ||
    url.hash ||
    !["", "/"].includes(url.pathname) ||
    !/^[a-z0-9][a-z0-9-]*\.turso\.io$/.test(url.hostname)
  ) {
    throw new Error("A Turso database HTTPS origin is required.");
  }
  // Use HTTPS, never WebSocket, embedded replicas, or a Vercel scratch file.
  return "https://" + url.hostname;
}

export async function executePlan(db, plan, mode) {
  const rows = !plan.statements.length
    ? []
    : (
        await db.batch(
          plan.statements.map(([sql, args]) => ({ sql, args })),
          mode,
        )
      ).map((result) => result.rows.map((row) => ({ ...row })));
  return plan.result(rows);
}

export function migrations() {
  const dir = new URL("../migrations/", import.meta.url);
  const files = readdirSync(dir)
    .filter((name) => /^\d{3}-.+\.sql$/.test(name))
    .sort();
  if (
    !files.length ||
    files.some((name, index) => Number(name.slice(0, 3)) !== index + 1)
  ) {
    throw new Error("Migrations must be sequential.");
  }
  return files.map((name) => readFileSync(new URL(name, dir), "utf8"));
}

export async function migrate(db, scripts = migrations()) {
  // Offline operator command; never create tables as a side effect of an HTTP request.
  const tx = await db.transaction("write");
  try {
    let version = Number(
      (await tx.execute("PRAGMA user_version")).rows[0].user_version,
    );
    if (!Number.isInteger(version) || version < 0 || version > scripts.length)
      throw new Error("Unsupported schema version.");
    if (
      !version &&
      (
        await tx.execute(
          "SELECT 1 FROM sqlite_schema WHERE type='table' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE 'libsql_%' LIMIT 1",
        )
      ).rows.length
    )
      throw new Error("Refusing an unmanaged nonempty database.");
    while (version < scripts.length) {
      await tx.executeMultiple(scripts[version]);
      await tx.execute("PRAGMA user_version=" + ++version);
    }
    await tx.commit();
    return version;
  } finally {
    tx.close();
  }
}

export async function prune(db, now = Date.now()) {
  const result = await db.batch(
    pruneStatements(limits, now, 500).map(([sql, args]) => ({ sql, args })),
    "write",
  );
  return { events: result[0].rowsAffected, signals: result[1].rowsAffected };
}
