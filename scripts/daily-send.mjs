#!/usr/bin/env node
/**
 * daily-send.mjs — Voyager / SyncScout daily "highest-chance" outreach batch.
 *
 * WHY THIS EXISTS
 *   You cannot mass-send cold A&R outreach from a raw @gmail. The deliverability ceiling
 *   is ~30-50/day/mailbox ONCE WARM, and a free From: can't pass brand DMARC alignment
 *   (a gmail address pitching a Voyager Publishing deal reads as a scam to filters + humans).
 *   The right play is a SMALL daily batch of the highest-probability leads, paced, capped,
 *   and run once per day.
 *
 * THE WARMUP TRAP THIS GUARDS AGAINST
 *   The app's warmup clock is CALENDAR-based (WARMUP_START_DATE), not VOLUME-based. If the
 *   start date is months ago but the mailbox has never actually sent, the app computes a
 *   steady-state cap of 50/day for a mailbox with ZERO sending reputation — which would get
 *   it throttled/blocked. So this tool enforces its OWN cold-safe ceiling (SAFE_DAILY, default
 *   12) BELOW whatever the route allows, and (in --live) ramps only when you raise it.
 *
 * WHAT IT DOES
 *   1. Loads .env.local (standalone node doesn't auto-load it like Next does).
 *   2. Pulls all artists + the chosen template + the last-24h outreach window from Supabase.
 *   3. Ranks the sendable pool by "highest chance to be an unsigned, reachable, responsive lead":
 *        publishing verified_none > unknown  (has_deal is DROPPED — they're signed)
 *        DIY contact (free-mailbox / own-domain) > agency-or-label rep
 *        small tier (basic/dub, the 40k-150k sweet spot) > big > below
 *        score DESC, then smaller listeners first (the DIY unsigned bet)
 *   4. Computes today's safe count = min(route-cap-remaining, SAFE_DAILY, --limit).
 *   5. --dry-run (DEFAULT): prints the batch + a full inventory. SENDS NOTHING.
 *      --live: runs the deliverability preflight (aborts on a free mailbox unless --force),
 *      then POSTs each lead to the existing /api/email/send (reusing ALL its hardened guards:
 *      dedupe, suppression, bounce-skip, daily cap, flagged) with jittered pacing.
 *
 * USAGE
 *   node scripts/daily-send.mjs                 # dry-run preview + inventory (safe)
 *   node scripts/daily-send.mjs --limit 8       # preview the top 8
 *   node scripts/daily-send.mjs --template "<id-or-name>"
 *   node scripts/daily-send.mjs --live          # actually send (preflight-gated)
 *   node scripts/daily-send.mjs --live --force  # send anyway from a free mailbox (accepts the risk)
 *
 * Pure functions (isFreeMailbox / contactType / rankSendableLeads / effectiveDailyCap) are
 * exported for tests/daily-batch.test.ts (Sacred Rule #13 — front-to-back tested).
 */

import { createClient } from "@supabase/supabase-js";
import fs from "node:fs";
import path from "node:path";
import dns from "node:dns";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");

// Cold-@gmail-safe ceiling. Deliberately BELOW the route's warmup cap because that cap is
// calendar-warmed, not volume-warmed. Raise gradually as the mailbox builds real reputation,
// or move to an authenticated domain and restart the ramp. Override per-run with --limit.
const SAFE_DAILY_DEFAULT = 12;
const SERVER_URL = process.env.APP_URL || "http://localhost:3000";

// ── .env.local loader ──────────────────────────────────────────────────────
function loadEnv() {
  const p = path.join(ROOT, ".env.local");
  const env = {};
  if (fs.existsSync(p)) {
    for (const line of fs.readFileSync(p, "utf8").split(/\r?\n/)) {
      const m = line.match(/^\s*([A-Za-z0-9_]+)\s*=\s*(.*?)\s*$/);
      if (m && !line.trim().startsWith("#")) env[m[1]] = m[2].replace(/^["']|["']$/g, "");
    }
  }
  return { ...env, ...process.env }; // a real exported env var wins over the file
}

// ── Free-mailbox / contact-type classification (mirrors src/lib/deliverability.ts) ──
const FREE_MAILBOX = new Set([
  "gmail.com", "googlemail.com", "yahoo.com", "yahoo.co.uk", "ymail.com",
  "hotmail.com", "outlook.com", "live.com", "msn.com", "aol.com",
  "icloud.com", "me.com", "proton.me", "protonmail.com", "gmx.com", "mail.com",
]);

// Known agency / label / distributor / PR domains → a REP contact, not the artist directly.
// Representative, not exhaustive — DIY (= free-mailbox) is the strong signal; this just
// down-ranks obvious gatekept inboxes so the artist-direct DIY leads float to the top.
const REP_DOMAINS = [
  "caa.com", "wmeagency.com", "wmebooking.com", "unitedtalent.com", "uta.com",
  "paradigmagency.com", "icmpartners.com", "thewindish.com", "windishagency.com",
  "umusic.com", "umg.com", "universalmusic.com", "sonymusic.com", "wmg.com",
  "warnerrecords.com", "atlanticrecords.com", "rcarecords.com", "columbiarecords.com",
  "capitolrecords.com", "interscope.com", "republicrecords.com", "futureclassic.com",
  "ninjatune.net", "secretlygroup.com", "beggars.com", "domino.co.uk", "xlrecordings.com",
  "biz3.net", "grandstandhq.com", "shorefire.com", "fanatic.com", "thesyndicate.com",
  "sacksco.com", "bighassle.com", "pitchperfectpr.com", "motormouthmedia.com",
];

export function isFreeMailbox(email) {
  const d = (String(email).split("@")[1] || "").toLowerCase().trim();
  return FREE_MAILBOX.has(d);
}

// "diy"  = artist-direct (free mailbox) — strongest unsigned/reachable tell, delivers gmail→gmail
// "rep"  = a known agency/label/PR domain — gatekept, lower unsigned odds
// "owned"= a non-free, non-rep domain (likely the artist's own site/band domain) — middle
export function contactType(email) {
  if (!email) return "none";
  const d = (String(email).split("@")[1] || "").toLowerCase().trim();
  if (!d) return "none";
  if (REP_DOMAINS.some((r) => d === r || d.endsWith(`.${r}`))) return "rep";
  if (FREE_MAILBOX.has(d)) return "diy";
  return "owned";
}

// ── Contact-validity filter ─────────────────────────────────────────────────
// The contact-finder leaks non-deliverable junk the scan's junk-list doesn't catch:
// placeholder locals (example@/test@), platform/shortener domains (youtu.be), distributor
// domains pattern-guessed as "management@" (ditto.fm), and academic mis-associations (.ac.uk).
// Sending to ANY of these repeats the April mistake. This is the last gate before the rank.
const PLACEHOLDER_LOCALS = new Set([
  "example", "test", "your", "youremail", "sample", "email", "user", "name",
  "noreply", "no-reply", "donotreply", "do-not-reply", "admin", "webmaster", "postmaster", "mailer-daemon",
  "doej", "johndoe", "janedoe", "jdoe", "firstname", "lastname",
]);
// Domains that are platforms / distributors / shorteners — never an artist's real inbox.
// A "management@<distributor>" or "@youtu.be" is always a pattern-guess, not a contact.
const NON_CONTACT_DOMAINS = new Set([
  "youtu.be", "youtube.com", "instagram.com", "facebook.com", "twitter.com", "x.com",
  "tiktok.com", "spotify.com", "apple.com", "soundcloud.com", "linktr.ee", "bit.ly",
  "ditto.fm", "distrokid.com", "tunecore.com", "cdbaby.com", "unitedmasters.com",
  "mysite.com", "yoursite.com", "domain.com", "website.com", "wix.com", "squarespace.com",
  "duckduckgo.com", "bandcamp.com", "wikipedia.org", "discogs.com", "musicbrainz.org",
  "genius.com", "rateyourmusic.com", "allmusic.com", "last.fm", "songkick.com", "bandsintown.com",
]);
export function isLikelyValidContact(email) {
  const e = String(email || "").toLowerCase().trim();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(e)) return false;     // not a real address shape
  const [local, domain] = e.split("@");
  if (/^\.|\.$|\.\./.test(local)) return false;                    // malformed local: .booking@ / .org@ / a..b@
  if (PLACEHOLDER_LOCALS.has(local)) return false;                 // example@, test@, doej@, noreply@…
  if (NON_CONTACT_DOMAINS.has(domain)) return false;              // youtu.be, ditto.fm, mysite.com…
  if (/\.(edu|gov|mil)$/.test(domain) || /\.ac\.[a-z]{2,}$/.test(domain)) return false; // academic/gov mis-assoc
  if (/\.(png|jpe?g|gif|webp)$/.test(domain)) return false;       // image-artifact leak
  return true;
}

// ── Live MX check (free deliverability net — a domain with no MX can't receive mail) ──
const FREE_MX_KNOWN = FREE_MAILBOX; // free mailboxes always have MX; skip the lookup
async function hasMx(email) {
  const domain = (String(email).split("@")[1] || "").toLowerCase().trim();
  if (!domain) return false;
  if (FREE_MX_KNOWN.has(domain)) return true;
  try {
    const mx = await Promise.race([
      dns.promises.resolveMx(domain),
      new Promise((_, rej) => setTimeout(() => rej(new Error("mx-timeout")), 4000)),
    ]);
    return Array.isArray(mx) && mx.length > 0;
  } catch { return false; }
}
async function annotateMx(leads) {
  await Promise.all(leads.map(async (r) => { r.mx = await hasMx(r.toEmail); }));
  return leads;
}

// ── Warmup cap (mirrors src/lib/deliverability.ts so the preview matches the route) ──
export function warmupDailyCap(dayIndex, steadyState = 50) {
  const d = dayIndex < 0 ? 0 : dayIndex;
  if (d < 3) return 8;
  if (d < 7) return 15;
  if (d < 14) return 25;
  if (d < 21) return 40;
  return steadyState;
}
export function effectiveDailyCap(dayIndex, steadyState, hardCap) {
  const ramp = warmupDailyCap(dayIndex, steadyState);
  return hardCap && hardCap > 0 ? Math.min(ramp, hardCap) : ramp;
}

// ── Ranking (pure + testable) ───────────────────────────────────────────────
const PUBLISHING_RANK = { verified_none: 0, unknown: 1 }; // has_deal excluded upstream
const CONTACT_RANK = { diy: 0, owned: 1, rep: 2, none: 3 };
const TIER_RANK = { basic: 0, dub: 1, big: 2, below: 3, undefined: 4, null: 4 };

const SENDABLE_STATUSES = new Set(["new", "researching", "qualified"]);

/**
 * Filter to the sendable pool and rank it best-first.
 * @returns array of { artist, toEmail, contact, publishing, tier, score, reasons }
 */
export function rankSendableLeads(artists, opts = {}) {
  const suppressed = opts.suppressedEmails || new Set();
  const out = [];
  for (const a of artists) {
    if (a.flagged) continue;
    if (!SENDABLE_STATUSES.has(a.status)) continue;       // already contacted/responded/etc.
    if (a.publishing_status === "has_deal") continue;     // signed — never pitch
    const toEmail = (a.manager_email || a.email || "").trim();
    if (!toEmail) continue;
    if (!isLikelyValidContact(toEmail)) continue;         // placeholder/platform/academic junk
    if (suppressed.has(toEmail.toLowerCase())) continue;  // unsubscribed / hard-bounced

    const contact = contactType(toEmail);
    const publishing = a.publishing_status || "unknown";
    const tier = a.tier || "undefined";
    out.push({
      artist: a,
      toEmail,
      contact,
      publishing,
      tier,
      score: typeof a.score === "number" ? a.score : 0,
      listeners: a.monthly_listeners ?? null,
      reasons: [],
    });
  }

  out.sort((x, y) => {
    const p = (PUBLISHING_RANK[x.publishing] ?? 1) - (PUBLISHING_RANK[y.publishing] ?? 1);
    if (p) return p;
    const c = (CONTACT_RANK[x.contact] ?? 3) - (CONTACT_RANK[y.contact] ?? 3);
    if (c) return c;
    const t = (TIER_RANK[x.tier] ?? 4) - (TIER_RANK[y.tier] ?? 4);
    if (t) return t;
    if (y.score !== x.score) return y.score - x.score;        // higher score first
    return (x.listeners ?? 1e12) - (y.listeners ?? 1e12);     // smaller (DIY) first
  });

  for (const r of out) {
    if (r.publishing === "verified_none") r.reasons.push("unsigned✓");
    else r.reasons.push("unsigned?(verify)");
    r.reasons.push(r.contact === "diy" ? "DIY-contact" : r.contact === "owned" ? "own-domain" : "rep-contact");
    if (r.tier && r.tier !== "undefined" && r.tier !== "null") r.reasons.push(r.tier);
  }
  return out;
}

// ── arg parsing ─────────────────────────────────────────────────────────────
function parseArgs(argv) {
  const a = { live: false, force: false, dryRun: true, limit: null, template: null };
  for (let i = 2; i < argv.length; i++) {
    const t = argv[i];
    if (t === "--live") { a.live = true; a.dryRun = false; }
    else if (t === "--dry-run") { a.dryRun = true; a.live = false; }
    else if (t === "--force") a.force = true;
    else if (t === "--limit") a.limit = Math.max(0, parseInt(argv[++i], 10) || 0);
    else if (t === "--template") a.template = argv[++i];
  }
  return a;
}

const C = { dim: "\x1b[2m", red: "\x1b[31m", grn: "\x1b[32m", yel: "\x1b[33m", cyn: "\x1b[36m", b: "\x1b[1m", x: "\x1b[0m" };
const tag = (s, c) => `${c}${s}${C.x}`;

async function main() {
  const args = parseArgs(process.argv);
  const env = loadEnv();

  const url = env.NEXT_PUBLIC_SUPABASE_URL;
  const key = env.SUPABASE_SERVICE_ROLE_KEY || env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
  if (!url || !key) {
    console.error(tag("FATAL: Supabase URL/key not found in .env.local", C.red));
    process.exit(1);
  }
  const supabase = createClient(url, key);

  console.log(tag(`\n━━ Voyager daily-send ${args.dryRun ? "(DRY-RUN — sends nothing)" : "(LIVE)"} ━━`, C.b + C.cyn));

  // 1. Inventory: pull everything we rank on
  const { data: artists, error: aErr } = await supabase.from("artists").select("*");
  if (aErr) { console.error(tag(`Artist query failed: ${aErr.message}`, C.red)); process.exit(1); }
  const all = artists || [];

  const { data: suppRows } = await supabase.from("suppressions").select("email");
  const suppressedEmails = new Set((suppRows || []).map((r) => String(r.email).toLowerCase()));

  // last-24h send window (mirrors the route's rolling cap)
  const cutoff = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString();
  const { count: sent24 } = await supabase
    .from("outreach").select("*", { count: "exact", head: true })
    .eq("status", "sent").gte("sent_at", cutoff);
  const sentLast24h = sent24 || 0;

  // 2. Inventory breakdown
  const byStatus = {}, byTier = {}, byPub = {};
  let withContact = 0;
  for (const a of all) {
    byStatus[a.status || "?"] = (byStatus[a.status || "?"] || 0) + 1;
    byTier[a.tier || "—"] = (byTier[a.tier || "—"] || 0) + 1;
    byPub[a.publishing_status || "—"] = (byPub[a.publishing_status || "—"] || 0) + 1;
    if ((a.manager_email || a.email || "").trim()) withContact++;
  }

  console.log(`\n${tag("INVENTORY", C.b)}  ${all.length} artists total · ${withContact} with a contact email · ${suppressedEmails.size} suppressed`);
  console.log(`  by status: ${Object.entries(byStatus).map(([k, v]) => `${k}:${v}`).join("  ")}`);
  console.log(`  by tier:   ${Object.entries(byTier).map(([k, v]) => `${k}:${v}`).join("  ")}`);
  console.log(`  by publishing: ${Object.entries(byPub).map(([k, v]) => `${k}:${v}`).join("  ")}`);

  // 3. Rank the sendable pool
  const ranked = rankSendableLeads(all, { suppressedEmails });

  // 4. Today's safe count
  const steady = Number(env.WARMUP_STEADY_STATE) || 50;
  const hardCap = Number(env.DAILY_SEND_CAP) || 0;
  // mirror the route's day index from WARMUP_START_DATE (or now)
  let startMs = Date.now();
  if (env.WARMUP_START_DATE && !Number.isNaN(Date.parse(env.WARMUP_START_DATE))) startMs = Date.parse(env.WARMUP_START_DATE);
  const dayIndex = Math.max(0, Math.floor((Date.now() - startMs) / (24 * 60 * 60 * 1000)));
  const routeCap = effectiveDailyCap(dayIndex, steady, hardCap);
  const routeRemaining = Math.max(0, routeCap - sentLast24h);
  const safeDaily = args.limit != null ? args.limit : SAFE_DAILY_DEFAULT;
  const todaysCount = Math.min(routeRemaining, safeDaily, ranked.length);

  const from = env.GMAIL_ADDRESS || "(unset)";
  const free = isFreeMailbox(from);
  console.log(`\n${tag("SENDER", C.b)}  ${from} ${free ? tag("⚠ FREE MAILBOX — can't pass brand DMARC", C.yel) : tag("✓ authenticated domain", C.grn)}`);
  console.log(`${tag("CAP", C.b)}  route allows ${routeCap}/day (warmup day ${dayIndex}, ${sentLast24h} sent in 24h → ${routeRemaining} left) · cold-safe ceiling ${safeDaily} · ${tag(`today's batch = ${todaysCount}`, C.b + C.grn)}`);
  if (free) console.log(tag("  NOTE: route cap is calendar-warmed, not volume-warmed. Real cold-@gmail ceiling is far lower — keeping it to the cold-safe ceiling.", C.dim));

  // 5. The batch
  const batch = ranked.slice(0, todaysCount);
  await annotateMx(batch); // free deliverability net — flag any recipient domain with no mail server
  const verifiedNone = ranked.filter((r) => r.publishing === "verified_none").length;
  console.log(`\n${tag(`TODAY'S BATCH — top ${batch.length} of ${ranked.length} sendable`, C.b + C.cyn)}  (${verifiedNone} confirmed-unsigned in the pool)`);
  if (batch.length === 0) {
    console.log(tag("  (nothing sendable — see inventory above; likely need more discovery/enrichment or the pool is all contacted/signed)", C.yel));
  }
  batch.forEach((r, i) => {
    const verify = r.publishing !== "verified_none" ? tag(" ⚑verify-before-send", C.yel) : "";
    const mx = r.mx === false ? tag(" ✗NO-MX(will-skip)", C.red) : tag(" ✓mx", C.grn);
    const lis = r.listeners != null ? `${(r.listeners / 1000).toFixed(0)}k` : "?";
    console.log(`  ${String(i + 1).padStart(2)}. ${tag(r.artist.name, C.b)}  ${tag(r.toEmail, C.cyn)}  [${r.reasons.join(" · ")} · ${lis} · score ${r.score}]${mx}${verify}`);
  });

  // ── Template (needed only for --live) ──
  const { data: templates } = await supabase.from("templates").select("*");
  const tmplList = templates || [];
  console.log(`\n${tag("TEMPLATES", C.b)}  ${tmplList.map((t) => `${t.name}[${t.id.slice(0, 8)}]`).join("  ") || "(none — create one in the app before --live)"}`);

  if (args.dryRun) {
    console.log(tag(`\n✓ DRY-RUN complete. Nothing sent. Re-run with --live to send (preflight-gated).`, C.grn));
    console.log(tag(`  Ranking: unsigned✓ first, then DIY-contact, then small-tier, then score. has_deal & contacted are excluded.\n`, C.dim));
    return;
  }

  // ───────────────────────── LIVE SEND ─────────────────────────
  // (Reached only with --live. Each lead goes through the existing /api/email/send route,
  //  which re-runs every hardened guard. Preflight blocks a free mailbox unless --force.)
  await liveSend({ batch, tmplList, args, env });
}

async function liveSend({ batch, tmplList, args, env }) {
  // Preflight
  let preflight;
  try {
    preflight = await fetch(`${SERVER_URL}/api/deliverability/status`).then((r) => r.json());
  } catch (e) {
    console.error(tag(`\nFATAL: preflight failed — is the app running at ${SERVER_URL}? (${e.message})`, C.red));
    process.exit(1);
  }
  if (preflight?.sender?.free && !args.force) {
    console.error(tag(`\n⛔ ABORT: sending from a free mailbox (${preflight.sender.from}).`, C.red));
    console.error(tag(`   This can't pass brand DMARC and torches reputation. Move to an authenticated`, C.red));
    console.error(tag(`   subdomain (outreach.voyagerpublishing.com), or re-run with --force to accept the risk.`, C.red));
    process.exit(2);
  }

  // Template selection
  const tmpl = args.template
    ? tmplList.find((t) => t.id === args.template || t.name === args.template)
    : tmplList[0];
  if (!tmpl) { console.error(tag("\nFATAL: no template found. Create one in the app or pass --template.", C.red)); process.exit(1); }
  console.log(tag(`\nUsing template "${tmpl.name}". Sending ${batch.length} with jittered pacing…`, C.cyn));

  const senderVars = {
    sender_name: env.SENDER_NAME || "Jacob Ribbe",
    sender_email: env.GMAIL_ADDRESS || "",
  };
  let ok = 0, skip = 0, fail = 0;
  for (let i = 0; i < batch.length; i++) {
    const r = batch[i];
    if (r.mx === false) { skip++; console.log(`  ${tag("⊘", C.yel)} ${r.artist.name} — skipped (no MX for ${r.toEmail})`); continue; }
    const vars = {
      artist_name: r.artist.name,
      top_song: r.artist.top_tracks?.[0]?.name || "",
      genre: r.artist.genres?.[0] || "",
      listeners: r.artist.monthly_listeners?.toLocaleString() || "a growing number of",
      ...senderVars,
    };
    const subject = personalize(tmpl.subject, vars);
    const body = personalize(tmpl.body, vars);
    try {
      const res = await fetch(`${SERVER_URL}/api/email/send`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ artistId: r.artist.id, toEmail: r.toEmail, subject, body, templateId: tmpl.id, senderVars }),
      });
      const data = await res.json().catch(() => ({}));
      if (res.ok && data.skipped) { skip++; console.log(`  ${tag("⊘", C.yel)} ${r.artist.name} — skipped (${data.reason})`); }
      else if (res.ok) { ok++; console.log(`  ${tag("✓", C.grn)} ${r.artist.name} → ${r.toEmail}`); }
      else { fail++; console.log(`  ${tag("✗", C.red)} ${r.artist.name} — ${data.error || res.status}`); if (res.status === 429) { console.log(tag("    daily cap hit — stopping.", C.yel)); break; } }
    } catch (e) { fail++; console.log(`  ${tag("✗", C.red)} ${r.artist.name} — ${e.message}`); }

    if (i < batch.length - 1) {
      const delay = 45_000 + Math.round(Math.random() * 135_000); // 45s–3min jitter
      await new Promise((res) => setTimeout(res, delay));
    }
  }
  console.log(tag(`\n━━ DONE: ${ok} sent · ${skip} skipped · ${fail} failed ━━\n`, C.b + (fail ? C.yel : C.grn)));
}

// mirror src/lib/template-utils.ts personalizeTemplate (kept in-sync; simple var fill)
function personalize(template, vars) {
  let result = template;
  if (!vars.top_song) {
    result = result.replace(/I've been listening to "\{top_song\}" and your sound immediately stood out[^.]*\./i,
      "I came across your page and saw potential for sync placement and publishing opportunities.");
    result = result.replace(/"\{top_song\}"/g, "your music").replace(/\{top_song\}/g, "your music");
  }
  for (const [k, v] of Object.entries(vars)) result = result.replace(new RegExp(`\\{${k}\\}`, "g"), v);
  return result.replace(/  +/g, " ");
}

// Only run main() when executed directly (not when imported by the test).
const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) main().catch((e) => { console.error(e); process.exit(1); });
