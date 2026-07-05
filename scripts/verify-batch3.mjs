#!/usr/bin/env node
/**
 * verify-batch3.mjs — front-to-back gate for the batch-3 deliverable (Sacred Rule #13).
 * Asserts the accuracy invariants on the two batch-3 CSVs against BOTH batch 1 and batch 2. Exits
 * non-zero on any FAIL so it can gate a send. Pure file reads — no network, safe to re-run any time.
 *
 *   node scripts/verify-batch3.mjs
 */
import fs from "node:fs"; import path from "node:path"; import { fileURLToPath } from "node:url";
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

// ── minimal RFC-4180 CSV parser (handles quoted fields, doubled quotes, commas in quotes) ──
function parseCsv(text) {
  const rows = []; let row = [], field = "", inQ = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (inQ) {
      if (c === '"') { if (text[i + 1] === '"') { field += '"'; i++; } else inQ = false; }
      else field += c;
    } else if (c === '"') inQ = true;
    else if (c === ",") { row.push(field); field = ""; }
    else if (c === "\n" || c === "\r") { if (c === "\r" && text[i + 1] === "\n") i++; row.push(field); rows.push(row); row = []; field = ""; }
    else field += c;
  }
  if (field.length || row.length) { row.push(field); rows.push(row); }
  const header = rows.shift() || [];
  return rows.filter((r) => r.length > 1 || (r.length === 1 && r[0] !== "")).map((r) => Object.fromEntries(header.map((h, i) => [h, r[i] ?? ""])));
}
const load = (f) => { const p = path.join(ROOT, f); return fs.existsSync(p) ? parseCsv(fs.readFileSync(p, "utf8")) : null; };
const idOf = (u) => (String(u || "").match(/artist\/([A-Za-z0-9]+)/) || [])[1] || "";
const FREE = new Set(["gmail.com","googlemail.com","yahoo.com","yahoo.co.uk","yahoo.it","ymail.com","hotmail.com","outlook.com","live.com","icloud.com","me.com","aol.com","proton.me","protonmail.com","gmx.com","mail.com","msn.com"]);

const confirmed = load("confirmed_emails_batch3.csv");
const ranked = load("highest_chance_candidates_batch3.csv");
// prior batches (1 AND 2) — the net-new baseline
const priorFiles = ["highest_chance_candidates.csv", "confirmed_emails.csv", "highest_chance_candidates_batch2.csv", "confirmed_emails_batch2.csv"];
const priorIds = new Set(priorFiles.flatMap((f) => (load(f) || [])).map((r) => idOf(r.spotify_url)).filter(Boolean));

let pass = 0, fail = 0;
const check = (name, ok, detail = "") => { console.log(`  ${ok ? "✓ PASS" : "✗ FAIL"}  ${name}${detail ? " — " + detail : ""}`); ok ? pass++ : fail++; };

console.log("── verify-batch3 ──");
check("confirmed CSV exists + non-empty", confirmed && confirmed.length > 0, confirmed ? `${confirmed.length} rows` : "missing");
check("ranked CSV exists + non-empty", ranked && ranked.length > 0, ranked ? `${ranked.length} rows` : "missing");
if (!confirmed || !ranked) { console.log(`\n${fail} FAIL / ${pass} PASS`); process.exitCode = 1; }
else {
  const rankedIds = new Set(ranked.map((r) => idOf(r.spotify_url)));
  // 1. every confirmed email is a valid shape
  const badShape = confirmed.filter((r) => !/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(r.contact_email));
  check("all confirmed emails are valid shape", badShape.length === 0, badShape.map((r) => r.name).join(", "));
  // 2. no junky ≤2-char local on a free mailbox (the l@gmail.com class)
  const junky = confirmed.filter((r) => { const [l, d] = r.contact_email.toLowerCase().split("@"); return FREE.has(d) && (l || "").length <= 2; });
  check("no junky short-local free-mailbox contacts", junky.length === 0, junky.map((r) => `${r.name} <${r.contact_email}>`).join(", "));
  // 3. entity guard ran — every row annotated, none left pending / errored
  const unresolved = confirmed.filter((r) => !["yes","maybe","no","unchecked"].includes(r.entity_match) || /guard error/i.test(r.entity_reason));
  check("entity guard resolved every confirmed row", unresolved.length === 0, unresolved.map((r) => `${r.name}:${r.entity_match}`).join(", "));
  const noEntity = confirmed.filter((r) => r.entity_match === "no");
  check("no confirmed row flagged wrong-entity (no)", noEntity.length === 0, noEntity.map((r) => `${r.name} <${r.contact_email}>`).join(", "));
  // 4. confirmed ⊆ ranked (the confirmed set is the accuracy subset of the ranked list)
  const orphan = confirmed.filter((r) => !rankedIds.has(idOf(r.spotify_url)));
  check("confirmed ⊆ ranked (all confirmed appear in highest_chance)", orphan.length === 0, orphan.map((r) => r.name).join(", "));
  // 5. genuinely net-new vs batches 1 AND 2 (no spotify_id overlap)
  const overlapC = confirmed.filter((r) => priorIds.has(idOf(r.spotify_url)));
  const overlapR = ranked.filter((r) => priorIds.has(idOf(r.spotify_url)));
  check("confirmed are net-new vs batches 1+2", overlapC.length === 0, overlapC.map((r) => r.name).join(", "));
  check("ranked are net-new vs batches 1+2", overlapR.length === 0, overlapR.map((r) => r.name).join(", "));
  // 6. no duplicate artists within confirmed
  const ids = confirmed.map((r) => idOf(r.spotify_url)); const dup = ids.filter((x, i) => x && ids.indexOf(x) !== i);
  check("no duplicate artists within confirmed", dup.length === 0, [...new Set(dup)].join(", "));
  // 7. no signed artists (publishing has_deal) in the batch
  const signed = confirmed.filter((r) => r.publishing_status === "has_deal");
  check("no signed (has_deal) artists in confirmed", signed.length === 0, signed.map((r) => r.name).join(", "));

  const maybe = confirmed.filter((r) => r.entity_match === "maybe");
  console.log(`\n${fail === 0 ? "ALL PASS" : fail + " FAIL"} / ${pass} PASS · ${confirmed.length} confirmed (${maybe.length} 'maybe' — verify before send: ${maybe.map((r) => r.name).join(", ") || "none"})`);
  process.exitCode = fail === 0 ? 0 : 1;
}
