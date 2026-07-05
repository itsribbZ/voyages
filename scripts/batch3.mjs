#!/usr/bin/env node
/**
 * batch3.mjs — produce a THIRD net-new, highest-accuracy contact batch.
 *
 * Identical accuracy machinery to batch2.mjs (import-best ranking + verify-emails tiering + the
 * daily-send guard helpers + local-LLM wrong-entity guard) but:
 *   • scans FIVE FRESH sync-friendly genre trios that overlap NEITHER batch 1 NOR batch 2,
 *   • hard-excludes every artist already surfaced in batch 1 AND batch 2 — harvested straight from
 *     the durable on-disk CSVs (both confirmed sets, both highest_chance sets, both import sets) so
 *     the exclude-set survives even if the old per-session scratchpad temp dirs were cleaned,
 *   • writes only NEW *_batch3 files (never overwrites batch 1 or batch 2),
 *   • the wrong-entity guard stays ADVISORY (flags, never drops a lead).
 *
 * Order is CSVs-FIRST, then optional DB import — the deliverable exists before any DB mutation.
 *
 *   node scripts/batch3.mjs                 # scan → rank → verify → guard → CSVs → import
 *   node scripts/batch3.mjs --no-import     # everything except the DB PUT
 *   node scripts/batch3.mjs --no-guard      # skip the Ollama wrong-entity pass
 *   node scripts/batch3.mjs --runs 2        # only the first N genre runs (faster smoke)
 *   node scripts/batch3.mjs --top 40        # cap the ranked CSV (default 30)
 *   node scripts/batch3.mjs --from-cache    # finish from qualified_batch3.json without re-scanning
 */
import { isLikelyValidContact, contactType } from "./daily-send.mjs";
import net from "node:net";
import dns from "node:dns";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const BASE = "http://localhost:3000";
const OLLAMA = process.env.OLLAMA_URL || "http://localhost:11434";
// gemma4:26b — proven on this box to fit VRAM and REASON correctly at concurrency 1 (yes for a
// name+country-matched gmail, no for a health-company domain / generic mismatched local). Runs
// SERIALLY so it never OOM-crashes Ollama the way 3-wide qwen3.6:35b did. llama3.2:3b is too weak
// (emits valid JSON but hollow reasons); override with GUARD_MODEL=… if needed.
const GUARD_MODEL = process.env.GUARD_MODEL || "gemma4:26b";

// this run's scratchpad — where the new raw pool + intermediate JSON land
const SCRATCH_OUT = process.env.SCRATCH_DIR ?? "./.cache/scratch";

const NO_IMPORT = process.argv.includes("--no-import");
const NO_GUARD = process.argv.includes("--no-guard");
// SMTP RCPT probe is OFF by default: this residential ISP blocks outbound port 25 (proven 0/8),
// so it only adds latency + a libuv teardown assertion. MX-validity is checked separately.
// Pass --smtp to force it (e.g. from a connection where port 25 is open).
const SMTP = process.argv.includes("--smtp");
// Finish from the last scanned pool (qualified_batch3.json) WITHOUT re-scanning — for resuming
// after a post-scan hiccup, or re-running verify/guard cheaply.
const FROM_CACHE = process.argv.includes("--from-cache");
const TOP = (() => { const i = process.argv.indexOf("--top"); return i > -1 ? parseInt(process.argv[i + 1], 10) : 30; })();
const RUNS_N = (() => { const i = process.argv.indexOf("--runs"); return i > -1 ? parseInt(process.argv[i + 1], 10) : 99; })();

// Fresh sync-friendly genre runs — overlap NEITHER batch 1 (dream pop / indie folk / lo-fi /
// chillwave / singer-songwriter / shoegaze / neo soul) NOR batch 2 (bedroom-indie-art pop /
// ambient-cinematic-post-rock / folk-pop-americana-alt-country / indie-electronic-downtempo-future-
// bass / indie-soul-contemporary-r&b-chamber-pop). These are tiers sync/pub supervisors pull from
// and where self-distributed unsigned artists in the 40k-250k band actually live.
const ALL_RUNS = [
  { genres: ["synthpop", "synthwave", "new wave"], minFollowers: 40000, maxResults: 80 },
  { genres: ["neo-psychedelia", "psychedelic rock", "garage rock"], minFollowers: 40000, maxResults: 80 },
  { genres: ["trip hop", "electronica", "idm"], minFollowers: 40000, maxResults: 80 },
  { genres: ["nu jazz", "jazz fusion", "soul jazz"], minFollowers: 40000, maxResults: 80 },
  { genres: ["indie rock", "math rock", "midwest emo"], minFollowers: 40000, maxResults: 80 },
];
const RUNS = ALL_RUNS.slice(0, RUNS_N);

const norm = (s) => String(s || "").toLowerCase().replace(/[^a-z0-9]/g, "");
const idFromUrl = (u) => (String(u || "").match(/artist\/([A-Za-z0-9]+)/) || [])[1] || null;

// ── 1. Build the EXCLUDE set from batches 1 AND 2 (durable on-disk CSVs only) ──
const excludeIds = new Set(), excludeNames = new Set();
function harvestCsvText(p) {
  if (!fs.existsSync(p)) return 0;
  const before = excludeIds.size;
  const txt = fs.readFileSync(p, "utf8");
  for (const m of txt.matchAll(/artist\/([A-Za-z0-9]+)/g)) excludeIds.add(m[1]);
  // name = 2nd column of each data row (rank,name,...) — light parse, good enough for the guard
  txt.split(/\r?\n/).slice(1).forEach((line) => {
    const m = line.match(/^\s*\d+\s*,\s*("([^"]*)"|[^,]*)/);
    if (m) excludeNames.add(norm((m[2] ?? m[1] ?? "").trim()));
  });
  return excludeIds.size - before;
}
// batch 1 + batch 2 delivered + imported artists — the durable record
const EXCLUDE_CSVS = [
  "highest_chance_candidates.csv", "confirmed_emails.csv", "import_batch.csv",           // batch 1
  "highest_chance_candidates_batch2.csv", "confirmed_emails_batch2.csv", "import_batch2.csv", // batch 2
];
for (const f of EXCLUDE_CSVS) { const n = harvestCsvText(path.join(ROOT, f)); if (fs.existsSync(path.join(ROOT, f))) console.log(`  exclude ← ${f}: +${n} ids`); }
console.log(`Exclude-set from batches 1+2: ${excludeIds.size} spotify_ids · ${excludeNames.size} names`);

// ── 2. Scan the fresh genre runs (or reuse the cached pool with --from-cache) ──
let raw = [];
fs.mkdirSync(SCRATCH_OUT, { recursive: true });
const CACHE_PATH = path.join(SCRATCH_OUT, "qualified_batch3.json");
if (FROM_CACHE) {
  raw = JSON.parse(fs.readFileSync(CACHE_PATH, "utf8"));
  console.log(`--from-cache: loaded ${raw.length} qualified from qualified_batch3.json (no re-scan)`);
} else {
  for (let i = 0; i < RUNS.length; i++) {
    const r = RUNS[i];
    console.log(`\n══ SCAN ${i + 1}/${RUNS.length}: ${r.genres.join(", ")} ══`);
    const t0 = Date.now();
    try {
      const res = await fetch(BASE + "/api/spotify/scan", {
        method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(r),
      });
      const j = await res.json();
      console.log(`  ${((Date.now() - t0) / 1000).toFixed(0)}s · HTTP ${res.status} · qualified ${j.totalQualified ?? "?"} (scanned ${j.totalScanned ?? "?"}, new ${j.totalNew ?? "?"})`);
      for (const a of (j.qualified || [])) {
        console.log(`   • ${a.name} [${a.tier}] ${a.monthly_listeners?.toLocaleString() ?? "?"} · pub:${a.publishing_status} · ${a.contact_email} (${a.contact_relevance}%, ${a.contact_confidence})`);
        raw.push(a);
      }
    } catch (e) { console.log("  ERROR:", e.message); }
    if (i < RUNS.length - 1) await new Promise((r) => setTimeout(r, 5000)); // be gentle to Spotify
  }
  fs.writeFileSync(CACHE_PATH, JSON.stringify(raw, null, 2));
  console.log(`\nScanned pool: ${raw.length} qualified across ${RUNS.length} runs → qualified_batch3.json`);
}

// ── 3. Dedup + exclude batches 1+2 + drop signed/junk ──
const seen = new Set(), uniq = [];
for (const a of raw) {
  const id = a.spotify_id || idFromUrl(a.spotify_url);
  const k = id || norm(a.name);
  if (seen.has(k)) continue; seen.add(k);
  if (excludeIds.has(id) || excludeNames.has(norm(a.name))) continue; // already in batch 1 or 2
  uniq.push(a);
}
const FREE = new Set(["gmail.com","googlemail.com","yahoo.com","yahoo.co.uk","yahoo.it","ymail.com","hotmail.com","outlook.com","live.com","icloud.com","me.com","aol.com","proton.me","protonmail.com","gmx.com","mail.com","msn.com"]);
// Extra accuracy gate beyond isLikelyValidContact: a 1-2 char local on a FREE mailbox ("l@gmail.com")
// is always a scrape artifact, never a real artist inbox. A short local on an OWNED domain
// ("x@label.com") can be a real alias, so only free mailboxes are gated.
const junkyLocal = (email) => { const [l, d] = String(email).toLowerCase().split("@"); return FREE.has(d) && (l || "").length <= 2; };
const kept = uniq.filter((a) => a.publishing_status !== "has_deal" && isLikelyValidContact(a.contact_email) && !junkyLocal(a.contact_email));
console.log(`Net-new after exclude+dedup: ${uniq.length} · kept (unsigned + valid contact): ${kept.length}`);

// ── 4. MX check (free deliverability net) ──
async function hasMx(email) {
  const d = (String(email).split("@")[1] || "").toLowerCase(); if (!d) return false; if (FREE.has(d)) return true;
  try { const mx = await Promise.race([dns.promises.resolveMx(d), new Promise((_, r) => setTimeout(() => r(new Error("t")), 4000))]); return Array.isArray(mx) && mx.length > 0; }
  catch { return false; }
}
await Promise.all(kept.map(async (a) => { a._mx = await hasMx(a.contact_email); }));
const valid = kept.filter((a) => a._mx);
console.log(`MX-valid: ${valid.length} (dropped ${kept.length - valid.length} no-MX)`);

// ── 5. Rank highest-chance first (import-best.mjs logic, verbatim ordering) ──
const PUB = { verified_none: 0, unknown: 1 };
const CON = { diy: 0, owned: 1, rep: 2, none: 3 };
const TIER = { basic: 0, dub: 1, big: 2, below: 3 };
valid.sort((x, y) =>
  (PUB[x.publishing_status] ?? 1) - (PUB[y.publishing_status] ?? 1) ||
  (CON[contactType(x.contact_email)] ?? 3) - (CON[contactType(y.contact_email)] ?? 3) ||
  (TIER[x.tier] ?? 3) - (TIER[y.tier] ?? 3) ||
  (y.contact_relevance ?? 0) - (x.contact_relevance ?? 0) ||
  (x.monthly_listeners ?? 1e12) - (y.monthly_listeners ?? 1e12));
const cell = (v) => { if (v == null) return ""; const s = Array.isArray(v) ? v.join("; ") : String(v); return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };
// `best` (ranked CSV + import) is built in step 6 AFTER verify — as the union of the top-N-by-rank
// AND every confirmed artist — so a big-tier high-confidence contact that ranks past TOP is never
// hidden from the ranked list (guarantees confirmed ⊆ ranked; the verifier enforces it).

// ── 5b. Verify → confirmed set (verify-emails.mjs tiering, verbatim) ──
function smtpProbe(email) {
  const domain = (email.split("@")[1] || "").toLowerCase();
  return new Promise(async (resolve) => {
    let mx;
    try { mx = (await dns.promises.resolveMx(domain)).sort((a, b) => a.priority - b.priority)[0]?.exchange; }
    catch { return resolve({ result: "no_mx" }); }
    if (!mx) return resolve({ result: "no_mx" });
    const sock = net.createConnection(25, mx);
    let buf = "", step = 0, targetCode = null, catchAll = false, done = false;
    const finish = (result) => { if (done) return; done = true; try { sock.removeAllListeners(); sock.destroy(); } catch {} resolve({ result, mx }); };
    sock.setTimeout(8000);
    sock.on("timeout", () => finish("probe_blocked"));
    sock.on("error", () => finish("probe_blocked"));
    sock.on("data", (d) => {
      buf += d.toString();
      if (!/\r?\n/.test(buf)) return;
      const code = parseInt(buf.trim().slice(-3) || buf.trim().slice(0, 3), 10);
      const line = buf; buf = "";
      const send = (s) => sock.write(s + "\r\n");
      if (step === 0) { if (code === 220) { send("HELO voyagerpublishing.com"); step = 1; } else finish("probe_blocked"); }
      else if (step === 1) { if (code === 250) { send("MAIL FROM:<probe@voyagerpublishing.com>"); step = 2; } else finish("probe_blocked"); }
      else if (step === 2) { if (code === 250) { send(`RCPT TO:<${email}>`); step = 3; } else finish("probe_blocked"); }
      else if (step === 3) { targetCode = parseInt(line.trim().slice(0, 3), 10); send(`RCPT TO:<nonexistent-probe-xqz9k7@${domain}>`); step = 4; }
      else if (step === 4) {
        const randCode = parseInt(line.trim().slice(0, 3), 10);
        catchAll = randCode === 250;
        if (targetCode === 250 && !catchAll) finish("deliverable");
        else if (targetCode === 250 && catchAll) finish("catch_all");
        else if ([550, 551, 553, 501, 502].includes(targetCode)) finish("dead");
        else finish("probe_blocked");
      }
    });
  });
}
async function pool6(items, fn, n = 6) {
  const out = []; let i = 0;
  await Promise.all(Array.from({ length: n }, async () => { while (i < items.length) { const idx = i++; out[idx] = await fn(items[idx]); } }));
  return out;
}
console.log(`\nVerifying ${valid.length} candidates (${SMTP ? "SMTP probe + " : ""}MX + source confidence)…`);
let probeWorked = 0, probeBlocked = 0, probeSkipped = 0;
const verified = await pool6(valid, async (a) => {
  const probe = SMTP ? await smtpProbe(a.contact_email) : { result: "skipped" };
  if (probe.result === "skipped") probeSkipped++;
  else if (probe.result === "probe_blocked") probeBlocked++;
  else if (["deliverable","catch_all","dead"].includes(probe.result)) probeWorked++;
  const ct = contactType(a.contact_email);
  const hi = a.contact_confidence === "high";
  let verification = "unconfirmed", rank = 7;
  if (probe.result === "deliverable") { verification = "smtp-deliverable"; rank = 0; }
  else if (probe.result === "dead") { verification = "DEAD"; rank = 99; }
  else if (hi && probe.result !== "no_mx") { verification = "high-conf-source"; rank = 1; }
  else if (ct === "diy" && (a.contact_relevance ?? 0) >= 55 && probe.result !== "no_mx") { verification = "diy-gmail"; rank = 2; }
  else if (probe.result === "catch_all") { verification = "catch-all (unconfirmable)"; rank = 5; }
  return { ...a, _ct: ct, _verification: verification, _rank: rank, _probe: probe.result };
});
const confirmed = verified.filter((a) => a._rank <= 2).sort((x, y) =>
  x._rank - y._rank || (y.contact_relevance ?? 0) - (x.contact_relevance ?? 0) || (x.monthly_listeners ?? 1e12) - (y.monthly_listeners ?? 1e12));
console.log(`${SMTP ? `SMTP probe: ${probeWorked} answered · ${probeBlocked} blocked (residential port 25)` : `SMTP probe: skipped (${probeSkipped}; port 25 blocked here — pass --smtp to force)`} · CONFIRMED ${confirmed.length}/${valid.length}`);

// ── 6. Build `best` = union(top-TOP by rank, all confirmed) → write highest_chance_candidates_batch3.csv ──
const validKey = (a) => a.spotify_id || idFromUrl(a.spotify_url) || norm(a.name);
const keepIdx = new Set(valid.map((_, i) => i).slice(0, TOP));
const idxByKey = new Map(valid.map((a, i) => [validKey(a), i]));
confirmed.forEach((c) => { const i = idxByKey.get(validKey(c)); if (i != null) keepIdx.add(i); });
const best = [...keepIdx].sort((a, b) => a - b).map((i) => valid[i]);
const hcCols = ["rank","name","tier","monthly_listeners","publishing_status","contact_email","contact_type","contact_role","contact_confidence","contact_relevance","contact_source","contact_name","instagram","website","spotify_url","genres"];
const hcCsv = [hcCols.join(",")].concat(best.map((a, i) => [i + 1, a.name, a.tier, a.monthly_listeners, a.publishing_status, a.contact_email, contactType(a.contact_email), a.contact_role, a.contact_confidence, a.contact_relevance, a.contact_source, a.contact_name, a.instagram, a.website, a.spotify_url, (a.genres || []).join("; ")].map(cell).join(","))).join("\n");
fs.writeFileSync(path.join(ROOT, "highest_chance_candidates_batch3.csv"), hcCsv);
console.log(`✓ highest_chance_candidates_batch3.csv — ${best.length} (top ${TOP} by rank + all ${confirmed.length} confirmed)`);

// ── 7. Ollama WRONG-ENTITY guard on the confirmed set (advisory; never drops) ──
async function entityGuard(a) {
  const domain = (a.contact_email.split("@")[1] || "").toLowerCase();
  const prompt = `You verify whether a contact email plausibly belongs to a MUSIC ARTIST or their team.
Artist: "${a.name}" (Spotify music artist, ${a.monthly_listeners?.toLocaleString() ?? "?"} monthly listeners, genres: ${(a.genres || []).join(", ") || "unknown"})
Found email: ${a.contact_email}
Email domain: ${domain}
How it was found: ${a.contact_source}
Question: Could this email reasonably be the artist, their manager, booking agent, label, or PR — as opposed to an UNRELATED business/person that merely shares a name or keyword (e.g. a construction company, a health brand, a random person)?
Reply ONLY with JSON: {"match":"yes"|"maybe"|"no","reason":"<=12 words"}`;
  // Manual AbortController + clearTimeout — AbortSignal.timeout() leaks a timer handle that trips
  // a libuv teardown assertion on Windows (async.c:76) and hard-aborts the process past try/catch.
  const attempt = async () => {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 90000);
    try {
      const res = await fetch(OLLAMA + "/api/generate", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ model: GUARD_MODEL, prompt, stream: false, format: "json", options: { temperature: 0 } }),
        signal: ctrl.signal,
      });
      const j = await res.json();
      const parsed = JSON.parse(j.response);
      const m = String(parsed.match || "").toLowerCase();
      return { match: ["yes","maybe","no"].includes(m) ? m : "unchecked", reason: String(parsed.reason || "").slice(0, 80) };
    } finally { clearTimeout(timer); }
  };
  for (let i = 0; i < 2; i++) {
    try { return await attempt(); }
    catch (e) { if (i === 1) return { match: "unchecked", reason: "guard error: " + (e.message || "").slice(0, 40) }; await new Promise((r) => setTimeout(r, 2500)); }
  }
}
// ── 8. Write confirmed_emails_batch3.csv NOW (entity guard pending). Writing before the guard
//        guarantees the deliverable lands even if the Windows-flaky Ollama guard aborts. ──
const cfCols = ["rank","name","verification","tier","monthly_listeners","publishing_status","contact_email","contact_type","contact_role","contact_relevance","contact_source","entity_match","entity_reason","spotify_url","genres"];
function writeConfirmed() {
  const cfCsv = [cfCols.join(",")].concat(confirmed.map((a, i) => [i + 1, a.name, a._verification, a.tier, a.monthly_listeners, a.publishing_status, a.contact_email, a._ct, a.contact_role, a.contact_relevance, a.contact_source, a._entity ?? "pending", a._entityReason ?? "", a.spotify_url, (a.genres || []).join("; ")].map(cell).join(","))).join("\n");
  fs.writeFileSync(path.join(ROOT, "confirmed_emails_batch3.csv"), cfCsv);
  fs.writeFileSync(path.join(SCRATCH_OUT, "confirmed_batch3.json"), JSON.stringify(confirmed.map(({ _ct, _verification, _rank, _probe, _mx, ...a }) => a), null, 2));
}
confirmed.forEach((a) => { a._entity = "pending"; a._entityReason = ""; });
writeConfirmed();
console.log(`✓ confirmed_emails_batch3.csv — ${confirmed.length} confirmed (entity guard pending)`);

// ── 9. Import to DB — BOTH CSVs are on disk first (Sacred #12). No process.exit(). ──
if (NO_IMPORT) {
  console.log("(--no-import — CSVs written, nothing sent to DB)");
} else {
  const payload = best.map(({ _mx, _ct, _verification, _rank, _probe, _entity, _entityReason, ...a }) => a);
  if (!payload.length) console.log("(no candidates to import)");
  else {
    const res = await fetch(BASE + "/api/spotify/scan", { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ artists: payload }) });
    const j = await res.json().catch(() => ({}));
    console.log(`IMPORT → HTTP ${res.status} · ${JSON.stringify(j)}`);
  }
}

// ── 10. Ollama WRONG-ENTITY guard (advisory; never drops) → rewrite confirmed CSV. Runs LAST so
//        a guard abort can cost neither the deliverable nor the import. ──
if (!NO_GUARD && confirmed.length) {
  console.log(`\nWrong-entity guard (${GUARD_MODEL}) on ${confirmed.length} confirmed…`);
  const guards = await pool6(confirmed, entityGuard, 1); // SERIAL — never OOM-crash Ollama
  confirmed.forEach((a, i) => { a._entity = guards[i].match; a._entityReason = guards[i].reason; });
  writeConfirmed();
  const no = confirmed.filter((a) => a._entity === "no");
  const maybe = confirmed.filter((a) => a._entity === "maybe");
  if (no.length) console.log(`  ⚠ ${no.length} likely WRONG ENTITY: ${no.map((a) => `${a.name} (${a.contact_email})`).join(", ")}`);
  if (maybe.length) console.log(`  ~ ${maybe.length} uncertain (verify before send): ${maybe.map((a) => `${a.name} (${a.contact_email})`).join(", ")}`);
  if (!no.length && !maybe.length) console.log(`  ✓ all confirmed contacts pass the entity check`);
} else if (NO_GUARD) { confirmed.forEach((a) => { a._entity = "unchecked"; a._entityReason = ""; }); writeConfirmed(); }

console.log(`\n── CONFIRMED BATCH 3 (${confirmed.length}) ──`);
confirmed.forEach((a, i) => console.log(`  ${String(i + 1).padStart(2)}. ${a.name} [${a.tier}] ${a.monthly_listeners?.toLocaleString() ?? "?"} · ${a._verification} · ${a.contact_email} (${a.contact_relevance}%)${a._entity && !["unchecked","pending"].includes(a._entity) ? ` · entity:${a._entity}` : ""}`));
