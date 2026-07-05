import { test } from "node:test";
import assert from "node:assert/strict";
import { classifyPublishing, songviewSearchUrl } from "../src/lib/publishing-check.ts";

test("songviewSearchUrl builds an encoded ASCAP/Songview verify link", () => {
  assert.match(songviewSearchUrl("Foo Bar"), /ascap\.com\/repertory.*Foo%20Bar/);
});

test("self-distributed (P)-line -> verified_none (good lead)", () => {
  assert.equal(classifyPublishing(["(P) 2025 DistroKid", "(C) 2025 Jane Doe"]).status, "verified_none");
  assert.equal(classifyPublishing(["2024 The Band, distributed by TuneCore"]).status, "verified_none");
});

test("known publisher/admin -> has_deal (void)", () => {
  assert.equal(classifyPublishing(["2024 Artist, under exclusive license to Concord"]).status, "has_deal");
  assert.equal(classifyPublishing(["(P) 2025 Kobalt Music Group"]).status, "has_deal");
});

test("major label in copyright -> has_deal (void)", () => {
  assert.equal(classifyPublishing(["(P) 2025 Sony Music Entertainment"]).status, "has_deal");
});

test("empty or unclear copyright -> unknown (needs manual)", () => {
  assert.equal(classifyPublishing([]).status, "unknown");
  assert.equal(classifyPublishing([]).confidence, 0);
  assert.equal(classifyPublishing(["(P) 2025 My Band Records"]).status, "unknown");
});
