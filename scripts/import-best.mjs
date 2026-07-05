#!/usr/bin/env node
/**
 * import-best.mjs — curate the scanned candidate pool → highest-chance-first → import + CSV.
 * Combines scratchpad qualified*.json, dedups, drops signed/invalid contacts, MX-checks,
 * ranks (verified_none > unknown · DIY > owned > rep · smaller tier · higher relevance · smaller).
 * Saves the top N to the DB (status=qualified) via the scan PUT, and writes a full-fidelity CSV.
 *
 *   node scripts/import-best.mjs            # curate + import + CSV
 *   node scripts/import-best.mjs --dry      # preview only, no DB write
 *   node scripts/import-best.mjs --top 20   # cap the import (default 25)
 */
import { isLikelyValidContact, contactType } from "./daily-send.mjs";
import fs from "node:fs"; import path from "node:path"; import dns from "node:dns"; import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const SCRATCH = process.env.SCRATCH_DIR ?? "./.cache/scratch";
const BASE = "http://localhost:3000";
const DRY = process.argv.includes("--dry");
const TOP = (() => { const i = process.argv.indexOf("--top"); return i > -1 ? parseInt(process.argv[i + 1], 10) : 25; })();

// 1. Load + combine the scanned pools
const pool = [];
for (const f of ["qualified.json", "qualified_more.json"]) {
  const p = path.join(SCRATCH, f);
  if (fs.existsSync(p)) { try { pool.push(...JSON.parse(fs.readFileSync(p, "utf8"))); } catch {} }
}
// dedup by spotify_id (fallback name)
const seen = new Set(), uniq = [];
for (const a of pool) { const k = a.spotify_id || a.name; if (!seen.has(k)) { seen.add(k); uniq.push(a); } }

// 2. Filter: drop signed + invalid/junk contacts
const kept = uniq.filter((a) => a.publishing_status !== "has_deal" && isLikelyValidContact(a.contact_email));
const dropped = uniq.length - kept.length;

// 3. MX-check (free deliverability net)
const FREE = new Set(["gmail.com","googlemail.com","yahoo.com","ymail.com","hotmail.com","outlook.com","live.com","icloud.com","me.com","aol.com","proton.me","protonmail.com"]);
async function hasMx(email) {
  const d = (String(email).split("@")[1] || "").toLowerCase(); if (!d) return false; if (FREE.has(d)) return true;
  try { const mx = await Promise.race([dns.promises.resolveMx(d), new Promise((_, r) => setTimeout(() => r(new Error("t")), 4000))]); return Array.isArray(mx) && mx.length > 0; }
  catch { return false; }
}
await Promise.all(kept.map(async (a) => { a._mx = await hasMx(a.contact_email); }));
const valid = kept.filter((a) => a._mx);
const noMx = kept.length - valid.length;

// 4. Rank highest-chance first
const PUB = { verified_none: 0, unknown: 1 };
const CON = { diy: 0, owned: 1, rep: 2, none: 3 };
const TIER = { basic: 0, dub: 1, big: 2, below: 3 };
valid.sort((x, y) =>
  (PUB[x.publishing_status] ?? 1) - (PUB[y.publishing_status] ?? 1) ||
  (CON[contactType(x.contact_email)] ?? 3) - (CON[contactType(y.contact_email)] ?? 3) ||
  (TIER[x.tier] ?? 3) - (TIER[y.tier] ?? 3) ||
  (y.contact_relevance ?? 0) - (x.contact_relevance ?? 0) ||
  (x.monthly_listeners ?? 1e12) - (y.monthly_listeners ?? 1e12)
);
const best = valid.slice(0, TOP);

console.log(`POOL ${uniq.length} unique · dropped ${dropped} (signed/invalid) · ${noMx} no-MX · ${valid.length} clean → importing top ${best.length}`);
best.forEach((a, i) => console.log(`  ${String(i + 1).padStart(2)}. ${a.name} [${a.tier}] ${a.monthly_listeners?.toLocaleString() ?? "?"} · pub:${a.publishing_status} · ${contactType(a.contact_email)} · ${a.contact_email} (${a.contact_relevance}%, ${a.contact_confidence})`));

// 5. CSV (full fidelity)
const cell = (v) => { if (v == null) return ""; const s = Array.isArray(v) ? v.join("; ") : String(v); return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };
const cols = ["rank","name","tier","monthly_listeners","publishing_status","contact_email","contact_type","contact_role","contact_confidence","contact_relevance","contact_source","contact_name","instagram","website","spotify_url","genres"];
const csv = [cols.join(",")].concat(best.map((a, i) => [i + 1, a.name, a.tier, a.monthly_listeners, a.publishing_status, a.contact_email, contactType(a.contact_email), a.contact_role, a.contact_confidence, a.contact_relevance, a.contact_source, a.contact_name, a.instagram, a.website, a.spotify_url, (a.genres || []).join("; ")].map(cell).join(","))).join("\n");
const csvPath = path.join(ROOT, "highest_chance_candidates.csv");
fs.writeFileSync(csvPath, csv);
console.log(`\n✓ CSV → ${csvPath}`);

// 6. Import to DB (unless --dry)
if (DRY) { console.log("(--dry — nothing imported)"); process.exit(0); }
const payload = best.map(({ _mx, ...a }) => a); // strip helper field
const res = await fetch(BASE + "/api/spotify/scan", { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ artists: payload }) });
const j = await res.json();
console.log(`IMPORT → HTTP ${res.status} · ${JSON.stringify(j)}`);
