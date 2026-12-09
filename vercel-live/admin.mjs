import { createClient } from "@libsql/client/http";
import { databaseUrl, migrate, prune } from "./store.mjs";
const op = process.argv[2];
if (!["migrate", "prune"].includes(op)) {
  console.error("Usage: node admin.mjs migrate|prune");
  process.exitCode = 2;
} else {
  let db;
  try {
    if (!process.env.VIBE_TURSO_MAINT_TOKEN)
      throw new Error("Missing maintenance credential.");
    db = createClient({
      url: databaseUrl(process.env.VIBE_TURSO_URL),
      authToken: process.env.VIBE_TURSO_MAINT_TOKEN,
    });
    if (op === "migrate") console.log("Schema version:", await migrate(db));
    else {
      let total = 0,
        done = false;
      for (let i = 0; i < 12; i++) {
        const { events, signals } = await prune(db);
        total += events + signals;
        if (events < 500 && signals < 500) {
          done = true;
          break;
        }
      }
      console.log("Expired records removed:", total);
      if (!done) throw new Error("Additional prune cycle required.");
    }
  } catch {
    // Vendor errors can include a URL or SQL arguments. Never echo them to logs.
    console.error(
      "Maintenance failed. Verify the target, scoped credential, migration history and quota before retrying.",
    );
    process.exitCode = 1;
  } finally {
    db?.close();
  }
}
