import { randomBytes } from "node:crypto";
import {
  closeSync,
  mkdirSync,
  openSync,
  writeFileSync,
  unlinkSync,
  rmdirSync,
} from "node:fs";
import { join } from "node:path";

const folder = ".vibe";

function setup() {
  if (process.argv.length !== 2) throw new Error("Usage: npm run setup");

  // Exclusive directory creation prevents two initializers from changing each
  // other's credentials. It also preserves existing databases and symlinks.
  try {
    mkdirSync(folder, { mode: 0o700 });
  } catch (error) {
    if (error.code === "EEXIST") {
      throw new Error(
        "A .vibe entry already exists. To start a previously initialized workspace, run npm run private.",
      );
    }
    throw error;
  }

  const created = [];
  try {
    for (const [filename, variable] of [
      ["reader.env", "VIBE_READ_TOKEN"],
      ["ingest.env", "VIBE_INGEST_TOKEN"],
    ]) {
      const path = join(folder, filename);
      const fd = openSync(path, "wx", 0o600);
      created.push(path);
      try {
        writeFileSync(
          fd,
          variable + "=" + randomBytes(32).toString("hex") + "\n",
        );
      } finally {
        closeSync(fd);
      }
    }
  } catch (error) {
    for (const path of created) unlinkSync(path);
    // Remove the directory only if our files were the only entries.
    try {
      rmdirSync(folder);
    } catch {
      /* Recovery is up to the operator. */
    }
    throw error;
  }
  console.log(
    "Created a private workspace in .vibe/.\n" +
      "Start it with npm run private. Sign in as viewer using the value in .vibe/reader.env.\n" +
      "In a second terminal, run npm run private:sample to send a fictional failure.",
  );
}

try {
  setup();
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
