// throwaway probe — sharpen the "everyone contacted" finding. read-only.
import { createClient } from "@supabase/supabase-js";
import fs from "node:fs"; import path from "node:path"; import { fileURLToPath } from "node:url";
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const env = {};
for (const l of fs.readFileSync(path.join(ROOT, ".env.local"), "utf8").split(/\r?\n/)) {
  const m = l.match(/^\s*([A-Za-z0-9_]+)\s*=\s*(.*?)\s*$/); if (m && !l.trim().startsWith("#")) env[m[1]] = m[2].replace(/^["']|["']$/g, "");
}
const sb = createClient(env.NEXT_PUBLIC_SUPABASE_URL, env.SUPABASE_SERVICE_ROLE_KEY || env.NEXT_PUBLIC_SUPABASE_ANON_KEY);

const { count: outreachTotal } = await sb.from("outreach").select("*", { count: "exact", head: true });
const { count: sentTotal } = await sb.from("outreach").select("*", { count: "exact", head: true }).eq("status", "sent");
const { count: bouncedTotal } = await sb.from("outreach").select("*", { count: "exact", head: true }).eq("status", "bounced");
const { data: earliest } = await sb.from("outreach").select("sent_at").eq("status","sent").order("sent_at",{ascending:true}).limit(1).maybeSingle();
const { data: latest } = await sb.from("outreach").select("sent_at").eq("status","sent").order("sent_at",{ascending:false}).limit(1).maybeSingle();

const { data: arts, error: aErr } = await sb.from("artists").select("*");
if (aErr) { console.log("ARTISTS QUERY ERROR:", aErr.message); process.exit(1); }
console.log("ARTIST COLUMNS:", Object.keys(arts[0] || {}).join(", "));
const nullLis = arts.filter(a => a.monthly_listeners == null).length;
const hasLis = arts.filter(a => a.monthly_listeners != null);
const distinctEmails = new Set(arts.map(a => (a.manager_email || a.email || "").toLowerCase()).filter(Boolean)).size;

console.log("OUTREACH: total", outreachTotal, "| sent", sentTotal, "| bounced", bouncedTotal);
console.log("  earliest sent:", earliest?.sent_at, "| latest sent:", latest?.sent_at);
console.log("ARTISTS: monthly_listeners NULL:", nullLis, "/ has-listeners:", hasLis.length, "| distinct contact emails:", distinctEmails);
console.log("  listener range (non-null):", hasLis.length ? `${Math.min(...hasLis.map(a=>a.monthly_listeners))} – ${Math.max(...hasLis.map(a=>a.monthly_listeners))}` : "n/a");
console.log("SAMPLE 5:");
for (const a of arts.slice(0, 5)) console.log("  -", a.name, "| status:", a.status, "| lis:", a.monthly_listeners, "| tier:", a.tier, "| pub:", a.publishing_status, "|", (a.manager_email||a.email), "| created:", (a.created_at||"").slice(0,10), "| updated:", (a.updated_at||"").slice(0,10));
