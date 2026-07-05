import { NextRequest, NextResponse } from "next/server";
import { sendEmail } from "@/lib/email";
import {
  classifySend,
  isOverDailyCap,
  isRecipientRejection,
  shouldSkipSend,
} from "@/lib/outreach-guards";
import { effectiveDailyCap, warmupDayIndex } from "@/lib/deliverability";
import { createClient } from "@supabase/supabase-js";

const supabase = createClient(
  process.env.NEXT_PUBLIC_SUPABASE_URL!,
  process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!
);

/**
 * Replaces all {variable} placeholders in a string.
 * Any unmatched placeholders are stripped so raw braces never reach the recipient.
 */
function fillVariables(text: string, vars: Record<string, string>): string {
  let result = text;

  // Handle "{top_song}" specially — if no song data, rewrite the phrase naturally
  if (!vars.top_song) {
    // "I've been listening to "{top_song}" and your sound..." → natural rewrite
    result = result.replace(
      /I've been listening to "\{top_song\}" and your sound immediately stood out[^.]*\./i,
      "I came across your page and saw potential for sync placement and publishing opportunities."
    );
    // Catch any remaining "{top_song}" with or without quotes
    result = result.replace(/"\{top_song\}"/g, "your music");
    result = result.replace(/\{top_song\}/g, "your music");
  }

  for (const [key, value] of Object.entries(vars)) {
    result = result.replace(new RegExp(`\\{${key}\\}`, "g"), value);
  }

  // Strip any remaining {placeholders} that weren't matched
  result = result.replace(/\{[a-z_]+\}/g, "");
  // Clean up double spaces left by empty replacements
  result = result.replace(/  +/g, " ");
  return result;
}

// Domains that reject or bounce all inbound mail — block before SMTP attempt
const BLOCKED_EMAIL_DOMAINS = ["bandcamp.com"];

function isBlockedDomain(email: string): boolean {
  const domain = email.toLowerCase().split("@")[1] || "";
  return BLOCKED_EMAIL_DOMAINS.some(d => domain === d || domain.endsWith(`.${d}`));
}

// Deliverability caps. The warmup RAMP governs by default (8 → steady over ~4 weeks);
// DAILY_SEND_CAP is an optional HARD override (0 = off). WARMUP_STEADY_STATE is the
// per-mailbox ceiling once warm (≈50/day is the safe max regardless of the 2000/day policy limit).
const HARD_SEND_CAP = Number(process.env.DAILY_SEND_CAP) || 0;
const WARMUP_STEADY_STATE = Number(process.env.WARMUP_STEADY_STATE) || 50;

// Warmup clock: env override (set this to the date you switch sending domains to restart the
// ramp), else the account's earliest send, else now (day 0 — a brand-new sender starts tiny).
async function getWarmupStartMs(nowMs: number): Promise<number> {
  const envDate = process.env.WARMUP_START_DATE;
  if (envDate) {
    const t = Date.parse(envDate);
    if (!Number.isNaN(t)) return t;
  }
  const { data } = await supabase
    .from("outreach")
    .select("sent_at")
    .eq("status", "sent")
    .order("sent_at", { ascending: true })
    .limit(1)
    .maybeSingle();
  if (data?.sent_at) {
    const t = Date.parse(data.sent_at);
    if (!Number.isNaN(t)) return t;
  }
  return nowMs;
}

// Insert an outreach row, tolerating a not-yet-applied message_id migration (003).
// If the column doesn't exist yet, retry without it so sends never break.
async function insertOutreach(row: Record<string, unknown>): Promise<void> {
  const { error } = await supabase.from("outreach").insert(row);
  if (!error) return;
  if (/message_id|column/i.test(error.message || "")) {
    const without = { ...row };
    delete without.message_id;
    const retry = await supabase.from("outreach").insert(without);
    if (retry.error) throw retry.error;
    return;
  }
  throw error;
}

// Add an address to the suppression list (never contacted again). Best-effort.
async function addSuppression(email: string, reason: string): Promise<void> {
  try {
    await supabase.from("suppressions").upsert({ email: email.toLowerCase(), reason }, { onConflict: "email" });
  } catch {
    // suppressions table may not be migrated yet (004) — bounce row still blocks retries
  }
}

export async function POST(req: NextRequest) {
  const { artistId, toEmail, subject, body, templateId, senderVars } = await req.json();

  if (!toEmail || !subject || !body) {
    return NextResponse.json({ error: "toEmail, subject, and body are required" }, { status: 400 });
  }

  if (isBlockedDomain(toEmail)) {
    return NextResponse.json(
      { error: `Cannot send to ${toEmail} — domain does not accept inbound email` },
      { status: 422 }
    );
  }

  try {
    // Pre-send dedupe: never re-email a recent contact, never retry a dead (bounced)
    // address. Re-mailing the same person is the top spam-complaint driver, and retrying
    // bounces destroys sender reputation. Returns 200 skipped so bulk sends continue.
    const { data: priorRows } = await supabase
      .from("outreach")
      .select("status, sent_at")
      .eq("to_email", toEmail);
    const skip = shouldSkipSend(priorRows || [], { nowMs: Date.now() });
    if (skip.skip) {
      return NextResponse.json({ success: true, skipped: true, reason: skip.reason });
    }

    // Suppression gate: never email an address that unsubscribed or hard-bounced.
    // (One-click unsubscribe + bounce auto-suppression keep complaint/bounce rates under cliff.)
    const { data: suppressed } = await supabase
      .from("suppressions")
      .select("reason")
      .eq("email", toEmail.toLowerCase())
      .maybeSingle();
    if (suppressed) {
      return NextResponse.json({ success: true, skipped: true, reason: `suppressed (${suppressed.reason})` });
    }

    // Daily cap = warmup ramp (∧ optional hard override). A fresh sending domain must ramp
    // volume over ~4 weeks; steady-state ceiling ≈ 50/day/mailbox. Rolling 24h window.
    const nowMs = Date.now();
    const warmupStartMs = await getWarmupStartMs(nowMs);
    const dayIndex = warmupDayIndex(warmupStartMs, nowMs);
    const cap = effectiveDailyCap(dayIndex, WARMUP_STEADY_STATE, HARD_SEND_CAP);
    const cutoff = new Date(nowMs - 24 * 60 * 60 * 1000).toISOString();
    const { count: sentInWindow } = await supabase
      .from("outreach")
      .select("*", { count: "exact", head: true })
      .eq("status", "sent")
      .gte("sent_at", cutoff);
    if (isOverDailyCap(sentInWindow || 0, cap)) {
      return NextResponse.json(
        { error: `Daily send cap reached (${cap}/day, warmup day ${dayIndex}) — protects your sender reputation. Resume tomorrow.` },
        { status: 429 },
      );
    }

    // Build variable map — prefer client-sent settings, fall back to env defaults
    const vars: Record<string, string> = {
      sender_name: senderVars?.sender_name || process.env.SENDER_NAME || "Jacob Ribbe",
      sender_email: senderVars?.sender_email || process.env.GMAIL_ADDRESS || "",
      sender_phone: senderVars?.sender_phone || "+1 000-000-0000",
      form_link: senderVars?.form_link || "https://example.com/your-form",
    };

    // If we have an artist, pull their data so every artist variable resolves
    if (artistId) {
      const { data: artist } = await supabase
        .from("artists")
        .select("name, monthly_listeners, genres, top_tracks, flagged")
        .eq("id", artistId)
        .single();

      if (artist?.flagged) {
        return NextResponse.json(
          { error: "Cannot send email to flagged artist — unflag after reviewing" },
          { status: 403 }
        );
      }

      if (artist) {
        vars.artist_name = artist.name;
        vars.listeners = artist.monthly_listeners?.toLocaleString() || "a growing number of";
        vars.genre = artist.genres?.[0] || "";
        // Real song name keeps the template quotes: "Song Name"
        // No song data → we flag it so fillVariables strips the quotes
        vars.top_song = artist.top_tracks?.[0]?.name || "";
      }
    }

    const finalSubject = fillVariables(subject, vars);
    const finalBody = fillVariables(body, vars);

    // Send the email via Gmail SMTP
    const sendInfo = await sendEmail({ to: toEmail, subject: finalSubject, body: finalBody });

    // Classify the result. NOTE: Gmail usually ACCEPTS-THEN-ASYNC-BOUNCES, so this only
    // catches SYNCHRONOUS rejections; async bounces must be caught by the IMAP NDR scan.
    const outcome = classifySend(sendInfo, toEmail);
    const sentAt = new Date().toISOString();

    // Record in outreach (with message_id when migration 003 is applied; defensive otherwise)
    await insertOutreach({
      artist_id: artistId || null,
      template_id: templateId || null,
      to_email: toEmail,
      subject: finalSubject,
      body: finalBody,
      status: outcome,
      sent_at: sentAt,
      message_id: sendInfo.id || null,
    });

    if (outcome === "bounced") {
      // The recipient was rejected — suppress it (never retry) and do NOT advance to "contacted".
      await addSuppression(toEmail, "hard_bounce");
      if (artistId) {
        await supabase.from("activity_log").insert({
          artist_id: artistId,
          action: "Email bounced",
          details: `Recipient ${toEmail} rejected at send time — not delivered`,
        });
      }
      return NextResponse.json(
        { error: `Address rejected by mail server (bounced): ${toEmail}` },
        { status: 422 },
      );
    }

    // Delivered (synchronously accepted). Advance status — but never downgrade a later stage.
    if (artistId) {
      const { data: current } = await supabase
        .from("artists")
        .select("status")
        .eq("id", artistId)
        .single();

      const earlyStatuses = ["new", "researching", "qualified"];
      if (current && earlyStatuses.includes(current.status)) {
        await supabase.from("artists").update({
          status: "contacted",
          updated_at: sentAt,
        }).eq("id", artistId);
      }

      // Log activity
      await supabase.from("activity_log").insert({
        artist_id: artistId,
        action: "Email sent",
        details: `Subject: ${finalSubject}`,
      });
    }

    return NextResponse.json({ success: true });
  } catch (error) {
    const message = error instanceof Error ? error.message : "Failed to send email";
    // A hard recipient rejection (mailbox doesn't exist) — record it as bounced so the
    // dedupe guard never retries this dead address, and don't advance the artist.
    if (isRecipientRejection(message)) {
      await addSuppression(toEmail, "hard_bounce");
      try {
        await insertOutreach({
          artist_id: artistId || null,
          template_id: templateId || null,
          to_email: toEmail,
          subject,
          body,
          status: "bounced",
          sent_at: new Date().toISOString(),
          message_id: null,
        });
        if (artistId) {
          await supabase.from("activity_log").insert({
            artist_id: artistId,
            action: "Email bounced",
            details: `Send to ${toEmail} rejected: ${message}`,
          });
        }
      } catch {
        // best-effort bookkeeping — never mask the original failure
      }
      return NextResponse.json(
        { error: `Address rejected (bounced): ${toEmail}` },
        { status: 422 },
      );
    }
    console.error("Email send error:", error);
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
