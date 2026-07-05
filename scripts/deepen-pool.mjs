// Deepen the candidate pool — extra scans across fresh sync-friendly genres. Accumulates → JSON.
const BASE = "http://localhost:3000";
const OUT = `${process.env.SCRATCH_DIR ?? "./.cache/scratch"}/qualified_more.json`;
import fs from "node:fs";

const RUNS = [
  { genres: ["indie folk", "lo-fi", "chillwave"], minFollowers: 40000, maxResults: 90 },
  { genres: ["singer-songwriter", "shoegaze", "neo soul"], minFollowers: 40000, maxResults: 90 },
];

const all = [];
for (let i = 0; i < RUNS.length; i++) {
  const r = RUNS[i];
  console.log(`\n══ SCAN ${i + 1}/${RUNS.length}: ${r.genres.join(", ")} ══`);
  const t0 = Date.now();
  try {
    const res = await fetch(BASE + "/api/spotify/scan", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(r) });
    const j = await res.json();
    console.log(`  ${((Date.now() - t0) / 1000).toFixed(0)}s · HTTP ${res.status} · qualified ${j.totalQualified ?? "?"}`);
    if (j.success) {
      for (const a of (j.qualified || [])) {
        console.log(`   • ${a.name} [${a.tier}] ${a.monthly_listeners?.toLocaleString() ?? "?"} · pub:${a.publishing_status} · ${a.contact_email} (${a.contact_relevance}%, ${a.contact_confidence})`);
        all.push(a);
      }
    } else console.log("  FAILED:", JSON.stringify(j).slice(0, 200));
  } catch (e) { console.log("  ERROR:", e.message); }
}
fs.writeFileSync(OUT, JSON.stringify(all, null, 2));
console.log(`\n✓ deepen done — ${all.length} new qualified → qualified_more.json`);
