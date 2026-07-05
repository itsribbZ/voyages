/**
 * Contact-finder efficacy harness — the GATE for "the best one".
 *
 * Runs the real findContacts() against a sample of real leads from an import CSV and
 * reports the metrics that matter: real-lead rate, decision-maker rate, and WHY it fails
 * (failure-mode tally). Re-run before/after every improvement to PROVE the lift — no estimates.
 *
 * Usage:  node scripts/measure-contact-finder.mjs [csvPath] [sampleSize]
 *   e.g.  node scripts/measure-contact-finder.mjs imports/batch_2026-03-28.csv 8
 *
 * Notes: runs from a residential IP — a datacenter/Vercel IP scores WORSE on IG/DDG.
 */
import { readFileSync } from "node:fs";
import Papa from "papaparse";
import { findContacts } from "../src/lib/contact-finder.ts";

const csvPath = process.argv[2] || "imports/batch_2026-03-28.csv";
const N = Number(process.argv[3]) || 8;
const PER_ARTIST_TIMEOUT_MS = 55_000;

const rows = Papa.parse(readFileSync(csvPath, "utf8"), { header: true, skipEmptyLines: true })
  .data.filter((r) => r.spotify_url);
if (rows.length === 0) {
  console.error(`No rows with spotify_url in ${csvPath}`);
  process.exit(1);
}
const step = Math.max(1, Math.floor(rows.length / N));
const sample = [];
for (let i = 0; i < rows.length && sample.length < N; i += step) sample.push(rows[i]);

const igFromNotes = (n) => {
  const m = (n || "").match(/IG:\s*@?([A-Za-z0-9_.]+)/i);
  return m ? `https://www.instagram.com/${m[1]}` : null;
};
const withTimeout = (p, ms) =>
  Promise.race([p, new Promise((_, rej) => setTimeout(() => rej(new Error("timeout")), ms))]);

const fail = { igWall: 0, ddgBlocked: 0, noMusicBrainz: 0, error: 0 };
const results = [];

console.log(`\nMeasuring findContacts on ${sample.length} real leads from ${csvPath}\n${"=".repeat(60)}`);
for (const r of sample) {
  const socials = {};
  const ig = igFromNotes(r.notes);
  if (ig) socials.instagram = ig;
  const t0 = Date.now();
  let res;
  try {
    res = await withTimeout(findContacts(r.name, { spotifyUrl: r.spotify_url, socials }), PER_ARTIST_TIMEOUT_MS);
  } catch (e) {
    res = { candidates: [], debug: ["ERROR: " + e.message] };
    fail.error++;
  }
  const ms = Date.now() - t0;
  const top = res.candidates[0] || null;
  const real = res.candidates.find((c) => c.confidence !== "low") || null;
  const dm = res.candidates.find((c) => (c.role === "management" || c.role === "booking") && c.confidence !== "low") || null;
  const dbg = res.debug.join(" | ");
  if (/no bio in JSON or meta tags|login wall/i.test(dbg)) fail.igWall++;
  if (/DDG.*fail|search failed/i.test(dbg)) fail.ddgBlocked++;
  if (/MB\]: (lookup failed|artist not linked|no MBID)/i.test(dbg)) fail.noMusicBrainz++;

  results.push({ name: r.name, real: !!real, dm: !!dm });
  console.log(`\n[${r.name}]  ${(ms / 1000).toFixed(1)}s  ${res.candidates.length} cand`);
  console.log(`   real(non-guess): ${real ? `${real.email} (${real.role}/${real.relevance}%)` : "—"}   decision-maker: ${dm ? dm.email : "—"}`);
}

const n = results.length;
const realN = results.filter((r) => r.real).length;
const dmN = results.filter((r) => r.dm).length;
const pct = (x) => `${((x / n) * 100).toFixed(0)}%`;
console.log(`\n${"=".repeat(60)}\nMEASURED (n=${n})`);
console.log(`  Real email (non-guess):  ${realN}/${n}  (${pct(realN)})   <-- the real-lead rate`);
console.log(`  Decision-maker email:    ${dmN}/${n}  (${pct(dmN)})`);
console.log(`  Found nothing usable:    ${n - realN}/${n}  (${pct(n - realN)})`);
console.log(`\nFailure modes:`);
console.log(`  Instagram login wall:    ${fail.igWall}`);
console.log(`  DuckDuckGo blocked:      ${fail.ddgBlocked}`);
console.log(`  No MusicBrainz entry:    ${fail.noMusicBrainz}`);
console.log(`  Errors/timeouts:         ${fail.error}`);
console.log(`\n(Residential IP — production server IP would score worse on IG/DDG.)`);
