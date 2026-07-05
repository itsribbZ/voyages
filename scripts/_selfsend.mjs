// throwaway — SMTP self-test. Renders the real template + sends ONE to your own inbox.
import { createClient } from "@supabase/supabase-js";
import fs from "node:fs"; import path from "node:path"; import { fileURLToPath } from "node:url";
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const BASE = "http://localhost:3000";
const SELF = "you@example.com";

const env = {};
for (const l of fs.readFileSync(path.join(ROOT, ".env.local"), "utf8").split(/\r?\n/)) {
  const m = l.match(/^\s*([A-Za-z0-9_]+)\s*=\s*(.*?)\s*$/); if (m && !l.trim().startsWith("#")) env[m[1]] = m[2].replace(/^["']|["']$/g, "");
}
const sb = createClient(env.NEXT_PUBLIC_SUPABASE_URL, env.SUPABASE_SERVICE_ROLE_KEY || env.NEXT_PUBLIC_SUPABASE_ANON_KEY);

const { data: tmpls } = await sb.from("templates").select("*");
const t = tmpls.find((x) => x.name === "Initial Outreach") || tmpls[0];

// render with a fictional example lead so you see exactly what a prospect receives
const vars = {
  artist_name: "Sample Artist", listeners: "44,300", genre: "bedroom pop", top_song: "",
  sender_name: env.SENDER_NAME || "Your Name", sender_email: env.GMAIL_ADDRESS || "",
  sender_phone: "+1 000-000-0000", form_link: "https://example.com/your-form",
};
function personalize(tpl) {
  let r = tpl;
  if (!vars.top_song) {
    r = r.replace(/I've been listening to "\{top_song\}" and your sound immediately stood out[^.]*\./i,
      "I came across your page and saw potential for sync placement and publishing opportunities.");
    r = r.replace(/"\{top_song\}"/g, "your music").replace(/\{top_song\}/g, "your music");
  }
  for (const [k, v] of Object.entries(vars)) r = r.replace(new RegExp(`\\{${k}\\}`, "g"), v);
  return r.replace(/\{[a-z_]+\}/g, "").replace(/  +/g, " ");
}
const subject = personalize(t.subject), body = personalize(t.body);

// quick spam-lint (mirror deliverability.spamLintEmail key checks)
const links = (body.match(/https?:\/\/\S+/gi) || []).length;
const caps = (subject.match(/\b[A-Z]{4,}\b/g) || []).length;
const words = body.trim().split(/\s+/).filter(Boolean).length;
console.log(`TEMPLATE "${t.name}"  · links:${links} · caps-words-in-subject:${caps} · body-words:${words} · ${links <= 1 && caps === 0 && words <= 200 ? "LINT OK" : "LINT REVIEW"}`);
console.log("─".repeat(70));
console.log("SUBJECT:", subject);
console.log("─".repeat(70));
console.log(body);
console.log("─".repeat(70));

const res = await fetch(BASE + "/api/email/send", {
  method: "POST", headers: { "Content-Type": "application/json" },
  body: JSON.stringify({ toEmail: SELF, subject, body }), // no artistId → touches no real lead
});
const j = await res.json();
console.log(`\nSELF-SEND → ${SELF}: HTTP ${res.status} ${JSON.stringify(j)}`);
