import { test } from "node:test";
import assert from "node:assert/strict";
import { computeTier, calculateScore } from "../src/lib/scoring.ts";

test("computeTier on monthly listeners — basic/dub/big + discard band", () => {
  assert.deepEqual(computeTier(300_000, null), { tier: "big", tier_basis: "monthly_listeners" });
  assert.deepEqual(computeTier(150_000, null), { tier: "dub", tier_basis: "monthly_listeners" });
  assert.deepEqual(computeTier(50_000, null), { tier: "basic", tier_basis: "monthly_listeners" });
  assert.deepEqual(computeTier(39_999, null), { tier: "below", tier_basis: "monthly_listeners" });
});

test("computeTier falls back to followers (flagged) and reports unknown with no data", () => {
  assert.equal(computeTier(null, 120_000).tier_basis, "followers_fallback");
  assert.equal(computeTier(null, 120_000).tier, "dub");
  assert.equal(computeTier(null, null).tier_basis, "unknown");
});

test("score: verified_none outscores has_deal, all else equal", () => {
  const base = { monthly_listeners: 80_000, genres: ["indie pop"], last_release_date: null, nowMs: 1_700_000_000_000 } as const;
  const clear = calculateScore({ ...base, publishing_status: "verified_none" });
  const signed = calculateScore({ ...base, publishing_status: "has_deal" });
  assert.ok(clear > signed, `verified_none (${clear}) must beat has_deal (${signed})`);
  assert.ok(signed >= 0);
});

test("score: recent release adds recency; cold-start momentum doesn't crash", () => {
  const now = 1_700_000_000_000;
  const recent = new Date(now - 30 * 86_400_000).toISOString().slice(0, 10);
  const s = calculateScore({ monthly_listeners: 50_000, publishing_status: "unknown", genres: [], last_release_date: recent, nowMs: now });
  assert.ok(s >= 15, `recency should add >=15, got ${s}`);
});
