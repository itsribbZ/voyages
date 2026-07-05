#!/usr/bin/env node
/**
 * export-backup.mjs — full DB snapshot before any destructive op (and a reusable export tool).
 * Writes backups/<stamp>/ with: db.json (all tables, restore-grade) + artists.csv (readable).
 */
import { createClient } from "@supabase/supabase-js";
import fs from "node:fs"; import path from "node:path"; import { fileURLToPath } from "node:url";
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

const env = {};
for (const l of fs.readFileSync(path.join(ROOT, ".env.local"), "utf8").split(/\r?\n/)) {
  const m = l.match(/^\s*([A-Za-z0-9_]+)\s*=\s*(.*?)\s*$/); if (m && !l.trim().startsWith("#")) env[m[1]] = m[2].replace(/^["']|["']$/g, "");
}
const sb = createClient(env.NEXT_PUBLIC_SUPABASE_URL, env.SUPABASE_SERVICE_ROLE_KEY || env.NEXT_PUBLIC_SUPABASE_ANON_KEY);

const d = new Date();
const stamp = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}_${String(d.getHours()).padStart(2, "0")}${String(d.getMinutes()).padStart(2, "0")}`;
const dir = path.join(ROOT, "backups", stamp);
fs.mkdirSync(dir, { recursive: true });

const tables = ["artists", "outreach", "activity_log", "suppressions", "templates"];
const dump = {};
for (const t of tables) {
  const { data, error } = await sb.from(t).select("*");
  dump[t] = error ? { error: error.message } : data;
  console.log(`  ${t}: ${error ? "ERR " + error.message : (data?.length ?? 0) + " rows"}`);
}
fs.writeFileSync(path.join(dir, "db.json"), JSON.stringify(dump, null, 2));

// readable artists CSV (full fidelity)
const cell = (v) => {
  if (v == null) return "";
  const s = Array.isArray(v) ? v.join("; ") : typeof v === "object" ? JSON.stringify(v) : String(v);
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};
const cols = ["name", "status", "tier", "publishing_status", "monthly_listeners", "spotify_followers", "score", "email", "manager_email", "manager_name", "genres", "spotify_url", "notes", "created_at"];
const rows = (dump.artists || []).map((a) => cols.map((c) => cell(a[c])).join(","));
fs.writeFileSync(path.join(dir, "artists.csv"), [cols.join(","), ...rows].join("\n"));

console.log(`\n✓ backup → ${dir}`);
console.log(`  db.json (${tables.length} tables, restore-grade) + artists.csv (${(dump.artists || []).length} rows)`);
