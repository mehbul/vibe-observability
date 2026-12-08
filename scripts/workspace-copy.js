import {
  chmodSync,
  closeSync,
  fsyncSync,
  linkSync,
  lstatSync,
  mkdtempSync,
  openSync,
  readFileSync,
  rmSync,
  statSync,
} from "node:fs";
import { dirname, join, resolve } from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { backup, DatabaseSync } from "node:sqlite";
import { migrations } from "../src/store.js";

const sizeLimit = 512 * 1024 * 1024;
const timeLimitMs = 60_000;
const schemaSql =
  "SELECT type, name, tbl_name, sql FROM sqlite_schema ORDER BY type, name";

// Compare executable schema objects as well as tables and version. Build the
// reference solely from the release's reviewed migrations.
function verifySchema(db) {
  const { user_version: version } = db.prepare("PRAGMA user_version").get();
  if (!Number.isInteger(version) || version < 1 || version > migrations.length)
    throw new Error("Unsupported workspace schema version.");
  const reference = new DatabaseSync(":memory:");
  try {
    for (const file of migrations.slice(0, version))
      reference.exec(
        readFileSync(new URL("../migrations/" + file, import.meta.url), "utf8"),
      );
    if (
      JSON.stringify(db.prepare(schemaSql).all()) !==
      JSON.stringify(reference.prepare(schemaSql).all())
    )
      throw new Error("Workspace schema differs from its migration history.");
  } finally {
    reference.close();
  }
  return version;
}

function checkSize(db) {
  const pages = db.prepare("PRAGMA page_count").get().page_count;
  const pageBytes = db.prepare("PRAGMA page_size").get().page_size;
  if (pages * pageBytes > sizeLimit)
    throw new Error("Workspace exceeds the 512 MiB snapshot limit.");
}

// Called in a child process so even a busy database or an integrity check in
// native code has a wall-clock deadline. The caller owns the private directory.
export async function stageSnapshot(source, staged) {
  process.umask(0o077);
  const input = lstatSync(source);
  if (!input.isFile() || input.size > sizeLimit)
    throw new Error("Expected a regular workspace file up to 512 MiB.");
  const db = new DatabaseSync(source, { readOnly: true, timeout: 3000 });
  try {
    db.exec("PRAGMA trusted_schema=OFF; PRAGMA query_only=ON; BEGIN");
    const version = verifySchema(db);
    checkSize(db);
    closeSync(openSync(staged, "wx", 0o600));
    await backup(db, staged, { rate: 128 });
    db.exec("ROLLBACK");
    const copy = new DatabaseSync(staged);
    try {
      // Convert the isolated copy to a portable single-file journal format.
      copy.exec(
        "PRAGMA trusted_schema=OFF; PRAGMA journal_mode=DELETE; PRAGMA query_only=ON",
      );
      if (
        verifySchema(copy) !== version ||
        copy.prepare("PRAGMA integrity_check(1)").get().integrity_check !==
          "ok" ||
        copy.prepare("PRAGMA foreign_key_check").get()
      )
        throw new Error("Snapshot integrity check failed.");
    } finally {
      copy.close();
    }
    return version;
  } finally {
    db.close();
  }
}

function requireFresh(destination) {
  for (const suffix of ["", "-wal", "-shm", "-journal"]) {
    if (lstatSync(destination + suffix, { throwIfNoEntry: false }))
      throw new Error(
        "Choose a fresh destination with no existing database or sidecars.",
      );
  }
}

function syncPath(path) {
  const fd = openSync(path, "r");
  try {
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
}

function publish(mode, input, output) {
  if (
    !["backup", "restore"].includes(mode) ||
    !input ||
    !output ||
    process.argv.length !== 5
  )
    throw new Error(
      "Usage: node scripts/workspace-copy.js backup|restore SOURCE.sqlite FRESH.sqlite",
    );
  const source = resolve(input);
  const destination = resolve(output);
  if (/-(wal|shm|journal)$/.test(destination))
    throw new Error(
      "Choose a database filename distinct from SQLite sidecars.",
    );
  requireFresh(destination);
  const directory = mkdtempSync(join(dirname(destination), ".vibe-copy-"));
  const staged = join(directory, "workspace.sqlite");
  try {
    const work = `import { stageSnapshot } from ${JSON.stringify(import.meta.url)};
      try { console.log(await stageSnapshot(process.argv[1], process.argv[2])); }
      catch (error) { console.error(error.message); process.exitCode = 1; }`;
    const result = spawnSync(
      process.execPath,
      ["--input-type=module", "--eval", work, source, staged],
      {
        timeout: timeLimitMs,
        killSignal: "SIGKILL",
        maxBuffer: 8192,
        encoding: "utf8",
      },
    );
    if (result.error?.code === "ETIMEDOUT")
      throw new Error("Snapshot exceeded its 60-second deadline.");
    if (result.error) throw result.error;
    if (result.status !== 0)
      throw new Error(result.stderr.trim() || "Snapshot worker failed.");
    chmodSync(staged, 0o600);
    syncPath(staged);
    requireFresh(destination);
    // link() fails atomically if a competing operator published this name.
    linkSync(staged, destination);
    syncPath(dirname(destination));
    console.log(
      JSON.stringify({
        operation: mode,
        schema: Number(result.stdout.trim()),
        bytes: statSync(destination).size,
      }),
    );
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}

if (
  process.argv[1] &&
  resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  try {
    publish(...process.argv.slice(2));
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
