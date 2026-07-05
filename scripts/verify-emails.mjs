#!/usr/bin/env node
/**
 * verify-emails.mjs — produce a CONFIRMED-only contact list for a safe batch send.
 *
 * "Confirmed" here, most-trustworthy first:
 *   1. smtp-deliverable — a real SMTP RCPT probe said the mailbox exists (and the domain is NOT
 *      catch-all). Strongest. NOTE: most residential ISPs block outbound port 25, and Gmail won't
 *      answer probes — so this often can't run; we fall back honestly.
 *   2. source+mx       — the contact-finder flagged HIGH confidence (MusicBrainz / official site /
 *      multi-source) AND the domain accepts mail (valid MX). Confirmed the RIGHT contact, deliverable domain.
 *   3. diy+mx          — artist-direct free-mailbox (their own gmail from IG/official), MX-valid,
 *      decent relevance. Can't SMTP-confirm a gmail, but it's a real artist inbox.
 * Everything else (low confidence, catch-all-only, no MX, junk) is EXCLUDED.
 *
 *   node scripts/verify-emails.mjs            # verify pool → confirmed_emails.csv + confirmed.json
 */
import { isLikelyValidContact, contactType } from "./daily-send.mjs";
import net from "node:net"; import dns from "node:dns";
import fs from "node:fs"; import path from "node:path"; import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const SCRATCH = process.env.SCRATCH_DIR ?? "./.cache/scratch";

// ── SMTP mailbox probe (best-effort; gracefully reports when blocked) ──
function smtpProbe(email) {
  const domain = (email.split("@")[1] || "").toLowerCase();
  return new Promise(async (resolve) => {
    let mx;
    try { mx = (await dns.promises.resolveMx(domain)).sort((a, b) => a.priority - b.priority)[0]?.exchange; }
    catch { return resolve({ result: "no_mx" }); }
    if (!mx) return resolve({ result: "no_mx" });

    const sock = net.createConnection(25, mx);
    let buf = "", step = 0, targetCode = null, catchAll = false, done = false;
    const finish = (result) => { if (done) return; done = true; try { sock.write("QUIT\r\n"); sock.destroy(); } catch {} resolve({ result, mx }); };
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

// ── load + dedup pool ──
const pool = [];
for (const f of ["qualified.json", "qualified_more.json"]) {
  const p = path.join(SCRATCH, f);
  if (fs.existsSync(p)) { try { pool.push(...JSON.parse(fs.readFileSync(p, "utf8"))); } catch {} }
}
const seen = new Set(), uniq = [];
for (const a of pool) { const k = a.spotify_id || a.name; if (!seen.has(k)) { seen.add(k); uniq.push(a); } }
const candidates = uniq.filter((a) => a.publishing_status !== "has_deal" && isLikelyValidContact(a.contact_email));

// ── verify with bounded concurrency ──
let probeWorked = 0, probeBlocked = 0;
async function pool6(items, fn, n = 6) {
  const out = []; let i = 0;
  await Promise.all(Array.from({ length: n }, async () => { while (i < items.length) { const idx = i++; out[idx] = await fn(items[idx]); } }));
  return out;
}
console.log(`Verifying ${candidates.length} candidates (SMTP probe + MX + source confidence)…`);
const verified = await pool6(candidates, async (a) => {
  const probe = await smtpProbe(a.contact_email);
  if (probe.result === "probe_blocked") probeBlocked++; else if (["deliverable", "catch_all", "dead"].includes(probe.result)) probeWorked++;
  const ct = contactType(a.contact_email);
  const hi = a.contact_confidence === "high";
  let verification = null, rank = 9;
  if (probe.result === "deliverable") { verification = "smtp-deliverable"; rank = 0; }
  else if (probe.result === "dead") { verification = "DEAD"; rank = 99; }
  else if (hi && probe.result !== "no_mx") { verification = "high-conf-source"; rank = 1; }
  else if (ct === "diy" && (a.contact_relevance ?? 0) >= 55 && probe.result !== "no_mx") { verification = "diy-gmail"; rank = 2; }
  else if (probe.result === "catch_all") { verification = "catch-all (unconfirmable)"; rank = 5; }
  else { verification = "unconfirmed"; rank = 7; }
  return { ...a, _ct: ct, _verification: verification, _rank: rank, _probe: probe.result };
});

const confirmed = verified.filter((a) => a._rank <= 2).sort((x, y) =>
  x._rank - y._rank || (y.contact_relevance ?? 0) - (x.contact_relevance ?? 0) || (x.monthly_listeners ?? 1e12) - (y.monthly_listeners ?? 1e12));

console.log(`\nSMTP probe: ${probeWorked} answered · ${probeBlocked} blocked (likely port 25 closed on residential ISP)`);
console.log(`CONFIRMED: ${confirmed.length} of ${candidates.length}`);
confirmed.forEach((a, i) => console.log(`  ${String(i + 1).padStart(2)}. ${a.name} [${a.tier}] ${a.monthly_listeners?.toLocaleString() ?? "?"} · ${a._verification} · ${a.contact_email} (${a.contact_relevance}%)`));
const dead = verified.filter((a) => a._verification === "DEAD");
if (dead.length) console.log(`\nDEAD (SMTP-rejected, excluded): ${dead.map((a) => a.name + " " + a.contact_email).join(", ")}`);

// ── CSV + JSON ──
const cell = (v) => { if (v == null) return ""; const s = Array.isArray(v) ? v.join("; ") : String(v); return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };
const cols = ["rank", "name", "verification", "tier", "monthly_listeners", "publishing_status", "contact_email", "contact_type", "contact_role", "contact_relevance", "contact_source", "spotify_url", "genres"];
const csv = [cols.join(",")].concat(confirmed.map((a, i) => [i + 1, a.name, a._verification, a.tier, a.monthly_listeners, a.publishing_status, a.contact_email, a._ct, a.contact_role, a.contact_relevance, a.contact_source, a.spotify_url, (a.genres || []).join("; ")].map(cell).join(","))).join("\n");
const csvPath = path.join(ROOT, "confirmed_emails.csv");
fs.writeFileSync(csvPath, csv);
fs.writeFileSync(path.join(SCRATCH, "confirmed.json"), JSON.stringify(confirmed.map(({ _ct, _verification, _rank, _probe, ...a }) => a), null, 2));
console.log(`\n✓ CSV → ${csvPath}  ·  confirmed.json → scratchpad`);
