/**
 * Tests for the contact-finder email extractor — covers the two bugs found in the
 * measured run on Jacob's real leads (2026-06-23):
 *   - the ">support@audiomack.com" JSON-escape leak
 *   - music-platform junk emails slipping through
 * Zero-dependency on Node 24: `node --test tests/contact-finder.test.ts`
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { extractEmails } from "../src/lib/contact-finder.ts";

test("decodes \\uXXXX escapes and kills the u003e leak", () => {
  const out = extractEmails("reach the team \\u003esupport@realband.com today");
  assert.ok(!out.some((e) => e.startsWith("u003e")), "must not emit the u003e-prefixed garbage");
  assert.deepEqual(out, ["support@realband.com"]);
});

test("decodes \\u0040 (@) obfuscation into a real address", () => {
  assert.deepEqual(extractEmails("write info\\u0040artist.co"), ["info@artist.co"]);
});

test("blacklists music distributor / platform junk emails", () => {
  assert.deepEqual(
    extractEmails("via support@audiomack.com or hello@distrokid.com or x@tunecore.com"),
    [],
    "platform addresses are never the artist's real contact",
  );
});

test("keeps a real artist/management email", () => {
  assert.deepEqual(extractEmails("booking: mgmt@coolband.com"), ["mgmt@coolband.com"]);
});

test("rejects version strings from JS bundles (lodash@4.17.21)", () => {
  assert.deepEqual(extractEmails("bundled lodash@4.17.21 and react@18.3.1 here"), []);
});

test("still filters the previously-known junk (noreply, spotify)", () => {
  assert.deepEqual(extractEmails("noreply@x.com and info@spotify.com and real@band.net"), ["real@band.net"]);
});
