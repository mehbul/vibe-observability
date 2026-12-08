import { openSync, readSync, closeSync, fstatSync, constants } from "node:fs";
import { replay } from "../src/model.js";
try {
  if (process.argv.length !== 3)
    throw new Error("Usage: npm run replay -- path/to/fixture.json");
  const fd = openSync(
    process.argv[2],
    constants.O_RDONLY | constants.O_NONBLOCK,
  );
  const bytes = Buffer.alloc(65537);
  let n = 0;
  try {
    if (!fstatSync(fd).isFile())
      throw new Error("Choose a regular fixture file.");
    while (n < bytes.length) {
      const k = readSync(fd, bytes, n, bytes.length - n, null);
      if (!k) break;
      n += k;
    }
  } finally {
    closeSync(fd);
  }
  if (n > 65536) throw new Error("Fixture exceeds 64 KiB.");
  console.log(
    JSON.stringify(replay(JSON.parse(bytes.toString("utf8", 0, n))), null, 2),
  );
} catch (err) {
  console.error(
    err instanceof SyntaxError ? "Invalid JSON fixture." : err.message,
  );
  process.exitCode = 1;
}
