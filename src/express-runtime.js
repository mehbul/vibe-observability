// Resolve from the selected app, never from Vibe's own dependency tree.
import { createRequire } from "node:module";
import { join } from "node:path";

export function requireExpressTracing(root,entry=join(root,"package.json")) {
  try {
    const app=createRequire(entry);
    const manifest=app.resolve("express/package.json");
    const express=createRequire(manifest);
    const expressVersion=express("./package.json").version;
    const routerVersion=express("router/package.json").version;
    if (/^5\.\d+\.\d+$/.test(expressVersion) && /^2\.3\.\d+$/.test(routerVersion)) return;
  } catch {
    // Don't echo host paths or arbitrary package contents.
  }
  throw new Error("Preload needs installed Express 5 with router 2.3.x; use the manual probe if your lockfile resolves another version.");
}
