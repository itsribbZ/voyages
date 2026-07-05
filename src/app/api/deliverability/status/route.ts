import { NextResponse } from "next/server";
import { createClient } from "@supabase/supabase-js";
import {
  checkSenderAuth,
  isFreeMailbox,
  warmupDayIndex,
  effectiveDailyCap,
} from "@/lib/deliverability";

/**
 * Deliverability readiness preflight. GET → a checklist of the 2026 spam-avoidance
 * requirements with pass/warn/fail, so you KNOW you're safe before a mass send.
 */
const supabase = createClient(
  process.env.NEXT_PUBLIC_SUPABASE_URL!,
  process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!,
);

type Check = { id: string; label: string; status: "pass" | "warn" | "fail"; detail: string };

export async function GET() {
  const checks: Check[] = [];
  const from = process.env.GMAIL_ADDRESS || "";
  const domain = from.split("@")[1] || "";
  const free = isFreeMailbox(from);
  const nowMs = Date.now();

  // ── Sender identity ──
  if (!from) {
    checks.push({ id: "from", label: "Sender address configured", status: "fail", detail: "GMAIL_ADDRESS is not set" });
  } else if (free) {
    checks.push({
      id: "from", label: "Authenticated sending domain", status: "fail",
      detail: `Sending from a free mailbox (${domain}). Cold/mass mail from a free address can't pass brand DMARC alignment and gets filtered. Move to an authenticated domain (e.g. outreach.voyagerpublishing.com on Workspace).`,
    });
  } else {
    checks.push({ id: "from", label: "Authenticated sending domain", status: "pass", detail: `Custom domain: ${domain}` });
  }

  // ── SPF / DKIM / DMARC (only meaningful for a custom domain) ──
  if (from && !free) {
    const auth = await checkSenderAuth(domain);
    checks.push({ id: "spf", label: "SPF record", status: auth.spf ? "pass" : "fail", detail: auth.spfRecord || "No v=spf1 TXT record found on the sending domain" });
    checks.push({
      id: "dmarc", label: "DMARC record",
      status: auth.dmarc ? (auth.dmarcPolicy === "none" ? "warn" : "pass") : "fail",
      detail: auth.dmarc ? `policy=${auth.dmarcPolicy} (progress none → quarantine → reject)` : "No _dmarc TXT record found",
    });
    checks.push({ id: "dkim", label: "DKIM", status: "warn", detail: auth.note });
  }

  // ── Warmup + volume ──
  const envStart = process.env.WARMUP_START_DATE ? Date.parse(process.env.WARMUP_START_DATE) : NaN;
  const { data: earliest } = await supabase
    .from("outreach").select("sent_at").eq("status", "sent")
    .order("sent_at", { ascending: true }).limit(1).maybeSingle();
  const startMs = !Number.isNaN(envStart) ? envStart : earliest?.sent_at ? Date.parse(earliest.sent_at) : nowMs;
  const dayIndex = warmupDayIndex(startMs, nowMs);
  const cap = effectiveDailyCap(dayIndex, Number(process.env.WARMUP_STEADY_STATE) || 50, Number(process.env.DAILY_SEND_CAP) || 0);
  const cutoff24 = new Date(nowMs - 24 * 60 * 60 * 1000).toISOString();
  const { count: sent24 } = await supabase.from("outreach").select("*", { count: "exact", head: true }).eq("status", "sent").gte("sent_at", cutoff24);
  checks.push({ id: "warmup", label: "Warmup / daily cap", status: "pass", detail: `Warmup day ${dayIndex} → cap ${cap}/day. ${sent24 ?? 0} sent in the last 24h.` });

  // ── Bounce rate (30d) — sustained >2% suppresses you to ALL Gmail ──
  const cutoff30 = new Date(nowMs - 30 * 24 * 60 * 60 * 1000).toISOString();
  const { count: sent30 } = await supabase.from("outreach").select("*", { count: "exact", head: true }).eq("status", "sent").gte("sent_at", cutoff30);
  const { count: bounced30 } = await supabase.from("outreach").select("*", { count: "exact", head: true }).eq("status", "bounced").gte("sent_at", cutoff30);
  const total30 = (sent30 ?? 0) + (bounced30 ?? 0);
  const bounceRate = total30 > 0 ? (bounced30 ?? 0) / total30 : 0;
  checks.push({
    id: "bounce", label: "Bounce rate (30d)",
    status: bounceRate > 0.05 ? "fail" : bounceRate > 0.02 ? "warn" : "pass",
    detail: `${(bounceRate * 100).toFixed(2)}% (${bounced30 ?? 0}/${total30}). Keep under 2%; sustained >5% suppresses you to all Gmail.`,
  });

  // ── Suppression list + one-click unsubscribe ──
  const { count: supp } = await supabase.from("suppressions").select("*", { count: "exact", head: true });
  checks.push({ id: "suppressions", label: "Suppression list", status: "pass", detail: `${supp ?? 0} addresses suppressed (unsubscribes + hard bounces)` });
  const hasAppUrl = !!process.env.APP_URL;
  checks.push({
    id: "unsub", label: "One-click unsubscribe",
    status: hasAppUrl ? "pass" : "warn",
    detail: hasAppUrl ? "https one-click enabled (RFC 8058)" : "APP_URL not set — using mailto unsubscribe only. Set APP_URL to a public URL for compliant one-click.",
  });

  const fails = checks.filter((c) => c.status === "fail").length;
  const warns = checks.filter((c) => c.status === "warn").length;
  return NextResponse.json({
    ready: fails === 0,
    summary: fails > 0 ? `${fails} blocker(s), ${warns} warning(s)` : warns > 0 ? `Operational with ${warns} warning(s)` : "All deliverability checks pass",
    sender: { from, domain, free },
    warmup: { dayIndex, cap, sentLast24h: sent24 ?? 0 },
    bounceRate,
    checks,
  });
}
