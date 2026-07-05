/**
 * Front-to-back test for the deliverability hardening logic (2026 rules).
 * Zero-dependency on Node 24: `node --test tests/deliverability.test.ts`
 *
 * Proves the load-bearing spam-avoidance decisions:
 *   warmup ramp · free-mailbox detection · spam-content lint · NDR/bounce parse ·
 *   pacing jitter bounds · one-click unsubscribe token · SPF/DMARC record parsing.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  warmupDailyCap,
  warmupDayIndex,
  effectiveDailyCap,
  isFreeMailbox,
  spamLintEmail,
  parseBounceNotice,
  nextSendDelayMs,
  unsubscribeToken,
  verifyUnsubscribeToken,
  parseSpf,
  parseDmarc,
} from "../src/lib/deliverability.ts";

const DAY = 24 * 60 * 60 * 1000;

// ── warmup ramp ──
test("warmup ramp climbs over ~4 weeks and never exceeds steady state", () => {
  assert.equal(warmupDailyCap(0), 8, "day 0 is tiny");
  assert.equal(warmupDailyCap(5), 15, "rest of week 1");
  assert.equal(warmupDailyCap(10), 25, "week 2");
  assert.equal(warmupDailyCap(17), 40, "week 3");
  assert.equal(warmupDailyCap(28), 50, "week 4+ steady state");
  assert.equal(warmupDailyCap(28, 35), 35, "steady state is configurable");
  assert.ok(warmupDailyCap(2) < warmupDailyCap(28), "ramp is monotonic-ish up");
});

test("warmupDayIndex counts days since first send, clamped at 0", () => {
  const now = 1_750_000_000_000;
  assert.equal(warmupDayIndex(null, now), 0, "no sends yet → day 0");
  assert.equal(warmupDayIndex(now - 10 * DAY, now), 10);
  assert.equal(warmupDayIndex(now + DAY, now), 0, "future first-send → day 0 (clock skew safe)");
});

test("effectiveDailyCap is the lower of ramp and hard override", () => {
  assert.equal(effectiveDailyCap(28, 50, 20), 20, "hard cap below ramp wins");
  assert.equal(effectiveDailyCap(0, 50, 100), 8, "ramp below hard cap wins");
  assert.equal(effectiveDailyCap(28, 50), 50, "no hard cap → ramp");
});

// ── free mailbox ──
test("isFreeMailbox flags consumer senders (can't pass brand DMARC alignment)", () => {
  assert.equal(isFreeMailbox("someone@gmail.com"), true);
  assert.equal(isFreeMailbox("sender@outreach.example-publisher.com"), false);
});

// ── spam-content lint ──
test("spamLint passes a clean plain-text first-touch", () => {
  const r = spamLintEmail("loved your track — quick question", "Hi Sam,\n\nHad your single on repeat. I scout for a sync/publishing company and think there's a fit. Worth a quick reply?\n\n— Jacob");
  assert.equal(r.pass, true, `expected pass, got issues: ${r.issues.join("; ")}`);
});
test("spamLint flags the scam fingerprint (caps + links + shortener + hype)", () => {
  const r = spamLintEmail("100% FREE GUARANTEE!!!", "ACT NOW winner!! http://bit.ly/x http://a.com http://b.com http://c.com click here");
  assert.equal(r.pass, false);
  assert.ok(r.score >= 6, `expected high score, got ${r.score}`);
  assert.ok(r.issues.some((i) => /shortener/.test(i)));
  assert.ok(r.issues.some((i) => /links/.test(i)));
});
test("spamLint flags inline images in the body", () => {
  const r = spamLintEmail("hi", 'see <img src="x.png"> here');
  assert.ok(r.issues.some((i) => /image/.test(i)));
});

// ── bounce / NDR parse ──
test("parseBounceNotice extracts the failed recipient from a Gmail NDR", () => {
  const ndr = parseBounceNotice({
    from: "Mail Delivery Subsystem <mailer-daemon@googlemail.com>",
    subject: "Delivery Status Notification (Failure)",
    text: "Final-Recipient: rfc822; deadinbox@nope.com\nStatus: 5.1.1\nThe email account that you tried to reach does not exist.",
  });
  assert.equal(ndr.isBounce, true);
  assert.equal(ndr.failedRecipient, "deadinbox@nope.com");
  assert.equal(ndr.hard, true, "5.1.1 / does not exist → hard bounce");
});
test("parseBounceNotice ignores a normal reply", () => {
  const r = parseBounceNotice({ from: "Sam <sam@band.com>", subject: "Re: your email", text: "sounds good, let's talk" });
  assert.equal(r.isBounce, false);
  assert.equal(r.failedRecipient, null);
});

// ── pacing jitter ──
test("nextSendDelayMs stays within bounds", () => {
  assert.equal(nextSendDelayMs(1000, 5000, () => 0), 1000, "rand 0 → min");
  assert.equal(nextSendDelayMs(1000, 5000, () => 1), 5000, "rand 1 → max");
  assert.equal(nextSendDelayMs(1000, 5000, () => 0.5), 3000, "rand .5 → midpoint");
});

// ── unsubscribe token ──
test("unsubscribe token round-trips and rejects tampering", () => {
  const secret = "s3cr3t";
  const tok = unsubscribeToken("Artist@Band.com", secret);
  assert.equal(verifyUnsubscribeToken("artist@band.com", tok, secret), true, "case-insensitive match");
  assert.equal(verifyUnsubscribeToken("artist@band.com", "deadbeef", secret), false, "wrong token rejected");
  assert.equal(verifyUnsubscribeToken("other@band.com", tok, secret), false, "wrong email rejected");
});

// ── SPF / DMARC parsing ──
test("parseSpf finds the SPF record among TXT records", () => {
  const r = parseSpf([["some=verification"], ["v=spf1 include:_spf.google.com -all"]]);
  assert.equal(r.present, true);
  assert.match(r.record ?? "", /_spf\.google\.com/);
  assert.equal(parseSpf([["unrelated"]]).present, false);
});
test("parseDmarc extracts the policy", () => {
  assert.equal(parseDmarc([["v=DMARC1; p=quarantine; rua=mailto:x@y.com"]]).policy, "quarantine");
  assert.equal(parseDmarc([["v=DMARC1; p=reject"]]).policy, "reject");
  assert.equal(parseDmarc([["nope"]]).present, false);
});
