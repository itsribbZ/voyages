/**
 * Front-to-back test for Phase A "stop the bleeding" safety logic.
 * Runs with zero dependencies on Node 24: `node --test tests/outreach-guards.test.ts`
 *
 * Covers every load-bearing decision the audit flagged:
 *   - guessed addresses are never auto-saved        (selectAutoSaveCandidate)
 *   - HTML injection is escaped                       (escapeHtml)
 *   - bounces are classified, not counted as sent     (classifySend / isRecipientRejection)
 *   - dead/recent addresses are skipped               (shouldSkipSend)
 *   - the daily cap halts a blast                      (isOverDailyCap)
 *
 * The API routes wire Supabase/nodemailer results into these pure functions; this
 * suite proves the decision logic that had the bugs. Live SMTP/DB I/O is out of scope.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  selectAutoSaveCandidate,
  classifySend,
  isRecipientRejection,
  isOverDailyCap,
  shouldSkipSend,
  escapeHtml,
} from "../src/lib/outreach-guards.ts";
import type { ContactCandidate } from "../src/lib/contact-finder.ts";

const cand = (
  confidence: "high" | "medium" | "low",
  relevance: number,
  role: ContactCandidate["role"] = "general",
  source = "test",
): ContactCandidate => ({ email: "x@y.com", name: null, role, source, confidence, relevance });

// ── selectAutoSaveCandidate (audit finding #1 — the critical bounce-gun fix) ──
test("auto-save NEVER returns a low-confidence pattern-guess, even at high relevance", () => {
  const guess = cand("low", 56, "management", "Pattern guess (management@x.com) — MX verified");
  assert.equal(selectAutoSaveCandidate([guess]), null, "a low-confidence guess must not be auto-saved");
});

test("auto-save picks the top NON-low candidate, skipping a higher-relevance guess", () => {
  const guess = cand("low", 80, "management");
  const real = cand("high", 55, "booking");
  const picked = selectAutoSaveCandidate([guess, real]);
  assert.equal(picked, real, "should skip the low-confidence guess and take the real contact");
});

test("auto-save respects the relevance floor", () => {
  assert.equal(selectAutoSaveCandidate([cand("medium", 29)]), null, "below floor → null");
  assert.equal(selectAutoSaveCandidate([cand("medium", 30)])?.relevance, 30, "at floor → eligible");
});

test("auto-save returns null when there are no candidates", () => {
  assert.equal(selectAutoSaveCandidate([]), null);
});

// ── escapeHtml (HTML-injection hole) ──
test("escapeHtml neutralizes injected markup from scraped artist data", () => {
  const out = escapeHtml('Foo<img src=x onerror="alert(1)">& "Bar" \'baz\'');
  assert.ok(!out.includes("<img"), "raw tag must be escaped");
  assert.ok(out.includes("&lt;img"), "< becomes &lt;");
  assert.ok(out.includes("&amp;") && out.includes("&quot;") && out.includes("&#39;"));
});

// ── classifySend (bounce vs sent — audit finding #2) ──
test("classifySend flags a rejected recipient as bounced", () => {
  assert.equal(classifySend({ accepted: [], rejected: ["dead@x.com"] }, "dead@x.com"), "bounced");
});
test("classifySend treats a normal accepted send as sent", () => {
  assert.equal(classifySend({ accepted: ["ok@x.com"], rejected: [] }, "ok@x.com"), "sent");
});
test("classifySend is bounced when nothing was accepted", () => {
  assert.equal(classifySend({ accepted: [], rejected: ["other@x.com"] }, "ok@x.com"), "bounced");
});
test("classifySend tolerates missing arrays", () => {
  assert.equal(classifySend({}, "ok@x.com"), "sent");
});

// ── isRecipientRejection (catch-path bounce detection) ──
test("isRecipientRejection detects hard SMTP rejections", () => {
  assert.ok(isRecipientRejection("550 5.1.1 The email account does not exist"));
  assert.ok(isRecipientRejection("Recipient address rejected: User unknown"));
});
test("isRecipientRejection ignores generic network errors", () => {
  assert.ok(!isRecipientRejection("ETIMEDOUT connection timed out"));
  assert.ok(!isRecipientRejection("getaddrinfo ENOTFOUND smtp"));
});

// ── isOverDailyCap ──
test("isOverDailyCap halts exactly at the cap", () => {
  assert.equal(isOverDailyCap(39, 40), false, "39 sent → 40th allowed");
  assert.equal(isOverDailyCap(40, 40), true, "40 sent → 41st blocked");
});

// ── shouldSkipSend (dedupe — never re-mail / never retry a dead address) ──
const DAY = 24 * 60 * 60 * 1000;
const now = 1_750_000_000_000; // fixed epoch ms (no Date.now in determinism)

test("shouldSkipSend skips a previously-bounced address permanently", () => {
  const r = shouldSkipSend([{ status: "bounced", sent_at: new Date(now - 400 * DAY).toISOString() }], { nowMs: now });
  assert.equal(r.skip, true);
  assert.match(r.reason, /bounced/);
});
test("shouldSkipSend skips a recent contact (within window)", () => {
  const r = shouldSkipSend([{ status: "sent", sent_at: new Date(now - 5 * DAY).toISOString() }], { nowMs: now, windowDays: 30 });
  assert.equal(r.skip, true);
  assert.match(r.reason, /already contacted/);
});
test("shouldSkipSend allows a contact older than the window", () => {
  const r = shouldSkipSend([{ status: "sent", sent_at: new Date(now - 45 * DAY).toISOString() }], { nowMs: now, windowDays: 30 });
  assert.equal(r.skip, false);
});
test("shouldSkipSend allows a brand-new address", () => {
  assert.equal(shouldSkipSend([], { nowMs: now }).skip, false);
});
