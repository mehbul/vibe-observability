import { readFileSync } from "node:fs";
import { parseSourceMap } from "./source-map-core.js";

export { sourceConnections } from "./source-map-core.js";

export function loadSourceMap(file, catalog, fictional) {
  if (!file) return null;
  const raw = readFileSync(file);
  if (raw.length > 65_536) throw new Error("Invalid source map configuration.");
  return parseSourceMap(raw.toString("utf8"), catalog, fictional);
}
