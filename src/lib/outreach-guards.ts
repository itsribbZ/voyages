/**
 * Outreach guards — pure decision logic for the send + auto-save pipeline.
 *
 * Extracted into pure functions so every load-bearing safety decision
 * (what to auto-save, what to send, what counts as a bounce) is unit-testable
 * without a live SMTP server or database. The API routes wire Supabase/nodemailer
 * results into these; the functions themselves take plain data.
 *
 * Phase A "stop the bleeding" — see the internal contact-audit blueprint, §5.
 */

import type { ContactCandidate } from "./contact-finder";

/**
 * Escape HTML-significant characters so scraped/templated artist data
 * (artist_name, top_song, genre, signature fields) can never inject markup
 * into the outbound email body. Audit finding: HTML injection in formatEmailHtml.
 * Lives here (dependency-free) rather than in email.ts so it's testable without
 * loading the nodemailer transport.
 */
export function escapeHtml(s: string): string {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

/**
 * Pick the best contact safe to AUTO-SAVE to the artist record.
 *
 * Critical fix (audit finding #1): Phase 4.5 pattern-guesses (info@/booking@/mgmt@…)
 * and guessed-URL emails are compiled with confidence "low". They must NEVER be
 * auto-saved or auto-mailed — an MX record is not deliverability, and bouncing
 * guessed addresses torches the single Gmail sender's reputation.
 *
 * candidates arrive pre-sorted by relevance descending (compileResults). We return
 * the highest-relevance candidate that is NOT low-confidence and clears the floor,
 * or null (→ leave for manual lookup) if none qualify.
 */
export function selectAutoSaveCandidate(
  candidates: ContactCandidate[],
  minRelevance = 30,
): ContactCandidate | null {
  for (const c of candidates) {
    if (c.confidence !== "low" && c.relevance >= minRelevance) return c;
  }
  return null;
}

/** Minimal shape of a nodemailer SentMessageInfo (SMTP transport, nodemailer 8). */
export interface SendInfoLike {
  accepted?: string[];
  rejected?: string[];
  messageId?: string;
  response?: string;
}

/**
 * Classify a single-recipient send result.
 *
 * NOTE: Gmail SMTP usually ACCEPTS-THEN-ASYNC-BOUNCES, so a dead address typically
 * returns "sent" here and bounces later via a Mailer-Daemon email. This only catches
 * SYNCHRONOUS rejections (the minority). Async bounce detection belongs in the IMAP
 * NDR scan (gmail-replies) — a recommended fast-follow, not part of Phase A.
 */
export function classifySend(info: SendInfoLike, toEmail: string): "sent" | "bounced" {
  const rejected = Array.isArray(info?.rejected) ? info.rejected : [];
  const accepted = Array.isArray(info?.accepted) ? info.accepted : [];
  const target = toEmail.toLowerCase();
  if (rejected.some((r) => (r || "").toLowerCase() === target)) return "bounced";
  if (rejected.length > 0 && accepted.length === 0) return "bounced";
  return "sent";
}

/** True when a thrown send error looks like a hard recipient rejection (mailbox doesn't exist). */
export function isRecipientRejection(message: string): boolean {
  const m = (message || "").toLowerCase();
  return /\b(550|551|553|recipient|mailbox|no such user|user unknown|does not exist|rejected)\b/.test(m);
}

/** Daily send-cap check — protects the sender from blowing past Gmail's rolling limit. */
export function isOverDailyCap(sentInWindow: number, cap: number): boolean {
  return sentInWindow >= cap;
}

export interface OutreachRowLike {
  status: string;
  sent_at: string | null;
}

/**
 * Decide whether to SKIP sending to an address based on prior outreach.
 *  - Skip PERMANENTLY if it ever bounced (a dead address stays dead — try once, not repeatedly).
 *  - Skip if already contacted/responded within the window (default 30d) — re-emailing the
 *    same person is the #1 spam-complaint driver.
 */
export function shouldSkipSend(
  rows: OutreachRowLike[],
  opts: { nowMs: number; windowDays?: number },
): { skip: boolean; reason: string } {
  const windowDays = opts.windowDays ?? 30;
  const windowMs = windowDays * 24 * 60 * 60 * 1000;
  if (rows.some((r) => r.status === "bounced")) {
    return { skip: true, reason: "previously bounced — address is dead" };
  }
  for (const r of rows) {
    if ((r.status === "sent" || r.status === "responded") && r.sent_at) {
      const age = opts.nowMs - new Date(r.sent_at).getTime();
      if (age >= 0 && age < windowMs) {
        return { skip: true, reason: `already contacted within ${windowDays}d` };
      }
    }
  }
  return { skip: false, reason: "" };
}
