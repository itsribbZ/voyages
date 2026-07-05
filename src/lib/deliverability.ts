/**
 * Deliverability — battle-hardening for mass-ish A&R outreach (2026 rules).
 *
 * Verified against Gmail/Yahoo/Microsoft sender guidelines + cold-outreach best practice
 * (research 2026-06-23). Goal: keep the sender out of the spam folder and UNDER every
 * enforcement trigger. Pure decision logic here is unit-tested in tests/deliverability.test.ts;
 * the DNS auth check wraps the pure record parsers.
 *
 * Hard facts this encodes:
 *  - Deliverability ceiling ≈ 30-50 emails/day per mailbox (NOT the 2000/day policy limit).
 *  - New sending domains must warm up over ~4 weeks; never jump volume.
 *  - Spam-complaint cliff 0.3% (target <0.1%); bounce sustained >2% suppresses to ALL Gmail.
 *  - Bulk (>5k/day) requires SPF+DKIM+DMARC + one-click unsubscribe; a raw @gmail can't comply.
 */
import dns from "node:dns";
import crypto from "node:crypto";

const DAY_MS = 24 * 60 * 60 * 1000;

// ── Warmup ramp ────────────────────────────────────────────────
// Blasting a fresh authenticated domain = instant reputation burn. Ramp ~4 weeks.
// dayIndex = days since the sender's FIRST send on this domain.
export function warmupDailyCap(dayIndex: number, steadyState = 50): number {
  const d = dayIndex < 0 ? 0 : dayIndex;
  if (d < 3) return 8;    // days 0-2: tiny, engaged recipients only
  if (d < 7) return 15;   // rest of week 1
  if (d < 14) return 25;  // week 2
  if (d < 21) return 40;  // week 3
  return steadyState;     // week 4+: steady state (default 50, the deliverability ceiling)
}

export function warmupDayIndex(firstSentAtMs: number | null, nowMs: number): number {
  if (!firstSentAtMs || firstSentAtMs > nowMs) return 0;
  return Math.floor((nowMs - firstSentAtMs) / DAY_MS);
}

// The cap actually enforced: the lower of the warmup ramp and any hard override (env DAILY_SEND_CAP).
export function effectiveDailyCap(dayIndex: number, steadyState: number, hardCap?: number): number {
  const ramp = warmupDailyCap(dayIndex, steadyState);
  return hardCap && hardCap > 0 ? Math.min(ramp, hardCap) : ramp;
}

// ── Free-mailbox detection (a free From: can't pass brand DMARC alignment) ──
const FREE_MAILBOX_DOMAINS = new Set([
  "gmail.com", "googlemail.com", "yahoo.com", "yahoo.co.uk", "ymail.com",
  "hotmail.com", "outlook.com", "live.com", "msn.com", "aol.com",
  "icloud.com", "me.com", "proton.me", "protonmail.com", "gmx.com", "mail.com",
]);
export function isFreeMailbox(email: string): boolean {
  const d = (email.split("@")[1] || "").toLowerCase().trim();
  return FREE_MAILBOX_DOMAINS.has(d);
}

// ── Spam-content lint (2026: structure/links/images dominate; word lists largely obsolete) ──
export interface SpamLintResult { score: number; issues: string[]; pass: boolean }
export function spamLintEmail(subject: string, body: string): SpamLintResult {
  const issues: string[] = [];
  let score = 0;
  const text = `${subject}\n${body}`;

  const links = (body.match(/https?:\/\/\S+/gi) || []).length;
  if (links >= 3) { score += 3; issues.push(`${links} links — cold first-touch wants ≤1 (3+ strongly trips filters)`); }
  else if (links === 2) { score += 1; issues.push("2 links — 1 or 0 is safer for a first touch"); }

  if (/\b(bit\.ly|tinyurl\.com|goo\.gl|t\.co|ow\.ly|buff\.ly|rebrand\.ly|cutt\.ly|is\.gd)\b/i.test(body)) {
    score += 3; issues.push("link shortener — a classic spam/phishing tell; use full branded HTTPS URLs");
  }
  if (/<img\b|\.(png|jpe?g|gif|webp)(\?|"|'|\s|>|$)/i.test(body)) {
    score += 2; issues.push("image reference in body — keep cold first-touch image-free (text:image ≥ 80/20)");
  }
  const capsWords = (subject.match(/\b[A-Z]{4,}\b/g) || []).length;
  if (capsWords > 0) { score += 2; issues.push(`ALL-CAPS word(s) in subject (${capsWords}) — reads as shouting/spam`); }
  if (/!{2,}/.test(text)) { score += 2; issues.push("multiple exclamation marks — spammy tone"); }

  const words = body.trim().split(/\s+/).filter(Boolean).length;
  if (words > 200) { score += 2; issues.push(`${words} words — cold first-touch lands best under ~150`); }

  const phrases: Array<[RegExp, string]> = [
    [/\b100\s*%\s*free\b/i, '"100% free"'],
    [/\bact now\b/i, '"act now"'],
    [/\brisk[- ]free\b/i, '"risk-free"'],
    [/\blimited[- ]time\b/i, '"limited time"'],
    [/\bclick here\b/i, '"click here" (use specific anchor text)'],
    [/\bcongratulations\b/i, '"congratulations"'],
    [/\bguarantee[ds]?\b/i, '"guarantee(d)"'],
    [/\bwinner\b/i, '"winner"'],
  ];
  for (const [re, label] of phrases) {
    if (re.test(text)) { score += 1; issues.push(`spam-trigger phrase: ${label}`); }
  }

  return { score, issues, pass: score <= 3 };
}

// ── Bounce / NDR parsing (Gmail accepts-then-async-bounces; this reads the bounce-back email) ──
export interface BounceParse { isBounce: boolean; failedRecipient: string | null; hard: boolean }
export function parseBounceNotice(raw: { from?: string | null; subject?: string | null; text?: string | null }): BounceParse {
  const from = (raw.from || "").toLowerCase();
  const subject = (raw.subject || "").toLowerCase();
  const text = raw.text || "";
  const looksLikeNdr =
    /mailer-daemon|postmaster|mail delivery (subsystem|system)/i.test(from) ||
    /(delivery status notification|delivery (has )?failed|undeliverable|returned mail|failure notice|mail delivery failed)/i.test(subject);
  if (!looksLikeNdr) return { isBounce: false, failedRecipient: null, hard: false };

  let failed: string | null = null;
  const patterns = [
    /final-recipient\s*:\s*(?:rfc822\s*;)?\s*([^\s<>]+@[^\s<>]+)/i,
    /original-recipient\s*:\s*(?:rfc822\s*;)?\s*([^\s<>]+@[^\s<>]+)/i,
    /<([^<>@\s]+@[^<>@\s]+)>\s*(?::|host|55[0-3]|recipient|does not exist|user unknown|not found)/i,
    /(?:to|recipient)\s*:?\s*<?([^\s<>]+@[^\s<>]+)>?\s*(?:failed|rejected|not found)/i,
  ];
  for (const p of patterns) {
    const m = text.match(p);
    if (m) { failed = m[1].toLowerCase().replace(/[.,;]+$/, ""); break; }
  }
  const hard = /\b5\.\d{1,3}\.\d{1,3}\b|\b55[0-3]\b|no such user|user unknown|does not exist|mailbox (unavailable|not found)|address rejected|recipient (address )?rejected/i.test(text);
  return { isBounce: true, failedRecipient: failed, hard };
}

// ── Send pacing (spread sends; bursts raise spam-flagging ~26%) ──
// Returns a jittered delay (ms). rand is injectable for deterministic tests.
// NOTE: true pacing across hours needs a background send queue (roadmap) — this is the unit.
export function nextSendDelayMs(minMs = 45_000, maxMs = 180_000, rand: () => number = Math.random): number {
  const hi = maxMs < minMs ? minMs : maxMs;
  return Math.round(minMs + (hi - minMs) * rand());
}

// ── One-click unsubscribe token (HMAC — prevents arbitrary suppression abuse) ──
export function unsubscribeToken(email: string, secret: string): string {
  return crypto
    .createHmac("sha256", secret || "dev-secret")
    .update(email.toLowerCase().trim())
    .digest("hex")
    .slice(0, 24);
}
export function verifyUnsubscribeToken(email: string, token: string, secret: string): boolean {
  const expected = unsubscribeToken(email, secret);
  if (!token || token.length !== expected.length) return false;
  return crypto.timingSafeEqual(Buffer.from(token), Buffer.from(expected));
}

// ── SPF / DMARC record parsing (pure; checkSenderAuth wires DNS) ──
export function parseSpf(txtRecords: string[][]): { present: boolean; record: string | null } {
  const flat = txtRecords.map((parts) => parts.join(""));
  const rec = flat.find((r) => /^v=spf1\b/i.test(r.trim())) || null;
  return { present: !!rec, record: rec };
}
export function parseDmarc(txtRecords: string[][]): { present: boolean; record: string | null; policy: string | null } {
  const flat = txtRecords.map((parts) => parts.join(""));
  const rec = flat.find((r) => /^v=DMARC1\b/i.test(r.trim())) || null;
  let policy: string | null = null;
  if (rec) {
    const m = rec.match(/\bp\s*=\s*(none|quarantine|reject)\b/i);
    policy = m ? m[1].toLowerCase() : null;
  }
  return { present: !!rec, record: rec, policy };
}

export interface SenderAuthStatus {
  domain: string;
  spf: boolean;
  dmarc: boolean;
  dmarcPolicy: string | null;
  spfRecord: string | null;
  dmarcRecord: string | null;
  note: string;
}
export async function checkSenderAuth(domain: string): Promise<SenderAuthStatus> {
  const resolver = dns.promises;
  let spf: { present: boolean; record: string | null } = { present: false, record: null };
  let dmarc: { present: boolean; record: string | null; policy: string | null } = { present: false, record: null, policy: null };
  try { spf = parseSpf(await resolver.resolveTxt(domain)); } catch { /* no TXT / NXDOMAIN */ }
  try { dmarc = parseDmarc(await resolver.resolveTxt(`_dmarc.${domain}`)); } catch { /* no DMARC */ }
  return {
    domain,
    spf: spf.present,
    dmarc: dmarc.present,
    dmarcPolicy: dmarc.policy,
    spfRecord: spf.record,
    dmarcRecord: dmarc.record,
    // DKIM needs the selector (e.g. google._domainkey) so it isn't probed generically here.
    note: "DKIM isn't checked here (needs the selector, e.g. google._domainkey). Confirm DKIM in Google Admin → Apps → Gmail → Authenticate email.",
  };
}
