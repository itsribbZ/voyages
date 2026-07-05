#!/usr/bin/env node
/**
 * clear-clients.mjs — wipe the client pipeline (artists + outreach + activity_log).
 * KEEPS templates + suppressions. Requires --confirm. BACK UP FIRST (scripts/export-backup.mjs).
 * Resets the warmup clock to an honest day-0 (no outreach history → fresh ramp).
 */
import { createClient } from "@supabase/supabase-js";
import fs from "node:fs"; import path from "node:path"; import { fileURLToPath } from "node:url";
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

if (!process.argv.includes("--confirm")) {
  console.error("Refusing to wipe without --confirm. Run: node scripts/clear-clients.mjs --confirm"); process.exit(1);
}
const env = {};
for (const l of fs.readFileSync(path.join(ROOT, ".env.local"), "utf8").split(/\r?\n/)) {
  const m = l.match(/^\s*([A-Za-z0-9_]+)\s*=\s*(.*?)\s*$/); if (m && !l.trim().startsWith("#")) env[m[1]] = m[2].replace(/^["']|["']$/g, "");
}
const sb = createClient(env.NEXT_PUBLIC_SUPABASE_URL, env.SUPABASE_SERVICE_ROLE_KEY || env.NEXT_PUBLIC_SUPABASE_ANON_KEY);
const NONE = "00000000-0000-0000-0000-000000000000"; // delete needs a filter; this matches all real rows

for (const t of ["activity_log", "outreach", "artists"]) {
  const { count: before } = await sb.from(t).select("*", { count: "exact", head: true });
  const { error } = await sb.from(t).delete().neq("id", NONE);
  const { count: after } = await sb.from(t).select("*", { count: "exact", head: true });
  console.log(`  ${t}: ${before ?? "?"} → ${after ?? "?"} ${error ? "ERR " + error.message : "✓"}`);
}
console.log("✓ pipeline cleared (templates + suppressions kept; warmup clock reset to day-0).");
