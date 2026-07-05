import { test } from "node:test";
import assert from "node:assert/strict";
import { parseMonthlyListeners } from "../src/lib/spotify-listeners.ts";

test("parses abbreviated og:description (the real Spotify format)", () => {
  assert.equal(parseMonthlyListeners("Artist · 38.2M monthly listeners."), 38_200_000);
  assert.equal(parseMonthlyListeners("Artist · 412K monthly listeners."), 412_000);
  assert.equal(parseMonthlyListeners("Artist · 1.2B monthly listeners."), 1_200_000_000);
});

test("parses exact integers too", () => {
  assert.equal(parseMonthlyListeners("Mac Miller · 38,244,179 monthly listeners. Listen now."), 38244179);
  assert.equal(parseMonthlyListeners("Foo Band · 41,002 monthly listeners"), 41002);
});

test("parses monthly listeners from embedded hydration JSON", () => {
  assert.equal(parseMonthlyListeners('{"name":"X","monthlyListeners":250123,"x":1}'), 250123);
});

test("returns null when absent", () => {
  assert.equal(parseMonthlyListeners("no listener data here"), null);
  assert.equal(parseMonthlyListeners(""), null);
});
