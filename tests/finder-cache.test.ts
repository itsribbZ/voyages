/**
 * Tests for the finder cache's pure logic (the variance-killer).
 * The fs round-trip + real determinism are integration-proven by re-running
 * scripts/measure-contact-finder.mjs (run 2 returns cached found-leads instantly).
 * Zero-dependency on Node 24: `node --test tests/finder-cache.test.ts`
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { cacheKey, isExpired, isSoftFail } from "../src/lib/finder-cache.ts";

test("cacheKey prefers the canonical Spotify URL, normalized", () => {
  assert.equal(cacheKey("Foo Bar", "https://open.spotify.com/artist/ABC"), "https://open.spotify.com/artist/abc");
  assert.equal(cacheKey("  Foo Bar "), "foo bar");
  assert.equal(cacheKey(""), "");
});

test("isExpired respects the TTL window", () => {
  const now = 1_000_000_000;
  assert.equal(isExpired(now - 1000, now, 5000), false, "within TTL");
  assert.equal(isExpired(now - 6000, now, 5000), true, "past TTL");
});

test("isSoftFail flags blocks + empty-200, passes clean content", () => {
  assert.equal(isSoftFail(429, ""), true, "rate limited");
  assert.equal(isSoftFail(403, "Access Denied"), true);
  assert.equal(isSoftFail(503, ""), true);
  assert.equal(isSoftFail(200, ""), true, "empty 200 = degraded/blocked");
  assert.equal(isSoftFail(200, "Attention Required! Cloudflare"), true);
  assert.equal(isSoftFail(200, '{"data":{"user":{"biography":"real bio here"}}}'), false, "genuine content");
});
