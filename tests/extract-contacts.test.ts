/**
 * Tests for the local-LLM contact extractor's pure logic — especially the hallucination
 * guard (the model must NEVER introduce an email that wasn't in the source).
 * Zero-dependency on Node 24: `node --test tests/extract-contacts.test.ts`
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { sanitizeLlmContacts, buildExtractionPrompt } from "../src/lib/extract-contacts.ts";

test("hallucination guard: drops emails not in the allowed list", () => {
  const out = sanitizeLlmContacts(
    { contacts: [
      { email: "real@band.com", role: "management", name: "Jane Doe", company: "Doe Mgmt" },
      { email: "invented@scam.com", role: "booking" },
    ] },
    ["real@band.com"],
  );
  assert.equal(out.length, 1, "only the allowed email survives");
  assert.equal(out[0].email, "real@band.com");
  assert.equal(out[0].role, "management");
  assert.equal(out[0].name, "Jane Doe");
  assert.equal(out[0].company, "Doe Mgmt");
});

test("invalid role -> general; placeholder name/company -> null", () => {
  const out = sanitizeLlmContacts(
    { contacts: [{ email: "x@y.com", role: "ceo", name: "Not stated", company: "N/A" }] },
    ["x@y.com"],
  );
  assert.equal(out[0].role, "general");
  assert.equal(out[0].name, null);
  assert.equal(out[0].company, null);
});

test("dedups repeated emails; tolerates non-array", () => {
  assert.deepEqual(sanitizeLlmContacts({ contacts: "nope" }, ["a@b.com"]), []);
  assert.deepEqual(sanitizeLlmContacts(null, ["a@b.com"]), []);
  const out = sanitizeLlmContacts(
    { contacts: [{ email: "a@b.com", role: "general" }, { email: "A@B.com", role: "booking" }] },
    ["a@b.com"],
  );
  assert.equal(out.length, 1, "case-insensitive dedup");
});

test("prompt lists allowed emails and forbids invention", () => {
  const p = buildExtractionPrompt("mgmt: jane@x.com", ["jane@x.com"]);
  assert.match(p, /jane@x\.com/);
  assert.match(p, /Do NOT invent/i);
});
