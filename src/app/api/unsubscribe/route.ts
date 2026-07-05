import { NextRequest, NextResponse } from "next/server";
import { createClient } from "@supabase/supabase-js";
import { verifyUnsubscribeToken } from "@/lib/deliverability";
import { escapeHtml } from "@/lib/outreach-guards";

/**
 * Unsubscribe endpoint — required for Gmail/Yahoo bulk-sender compliance (2026).
 *  - POST: one-click unsubscribe (RFC 8058) — mail clients call this from the
 *          List-Unsubscribe-Post header. Must verify a token (no auth context).
 *  - GET:  the visible "unsubscribe" link a human clicks; returns a small confirmation page.
 * Both verify an HMAC token so the endpoint can't be used to suppress arbitrary addresses.
 */
const supabase = createClient(
  process.env.NEXT_PUBLIC_SUPABASE_URL!,
  process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!,
);

const SECRET = process.env.UNSUBSCRIBE_SECRET || "dev-secret";

async function suppress(email: string): Promise<boolean> {
  const { error } = await supabase
    .from("suppressions")
    .upsert({ email: email.toLowerCase(), reason: "unsubscribed" }, { onConflict: "email" });
  return !error;
}

function page(title: string, msg: string): NextResponse {
  const html = `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${title}</title></head><body style="font-family:-apple-system,system-ui,sans-serif;background:#0a0a0a;color:#eaeaea"><div style="max-width:520px;margin:18vh auto;text-align:center;padding:0 20px"><h2 style="font-weight:600">${title}</h2><p style="color:#aaa;line-height:1.6">${msg}</p></div></body></html>`;
  return new NextResponse(html, { status: 200, headers: { "Content-Type": "text/html; charset=utf-8" } });
}

export async function POST(req: NextRequest) {
  const { searchParams } = new URL(req.url);
  const email = searchParams.get("e") || "";
  const token = searchParams.get("t") || "";
  if (!email || !verifyUnsubscribeToken(email, token, SECRET)) {
    return NextResponse.json({ error: "Invalid unsubscribe link" }, { status: 400 });
  }
  const ok = await suppress(email);
  return NextResponse.json({ success: ok });
}

export async function GET(req: NextRequest) {
  const { searchParams } = new URL(req.url);
  const email = searchParams.get("e") || "";
  const token = searchParams.get("t") || "";
  if (!email || !verifyUnsubscribeToken(email, token, SECRET)) {
    return page("Invalid link", "This unsubscribe link is invalid or expired.");
  }
  const ok = await suppress(email);
  return ok
    ? page("You're unsubscribed", `${escapeHtml(email)} will no longer receive outreach from Voyager Publishing.`)
    : page("Something went wrong", "Please reply to the email to be removed.");
}
