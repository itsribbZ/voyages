import { NextRequest, NextResponse } from "next/server";
import { findContacts } from "@/lib/contact-finder";
import { selectAutoSaveCandidate } from "@/lib/outreach-guards";
import { createClient } from "@supabase/supabase-js";

const supabase = createClient(
  process.env.NEXT_PUBLIC_SUPABASE_URL!,
  process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!
);

export async function POST(req: NextRequest) {
  const { artistId, artistName, autoSave } = await req.json();

  if (!artistName) {
    return NextResponse.json({ error: "artistName is required" }, { status: 400 });
  }

  try {
    let spotifyUrl: string | undefined;
    let existingSocials: Record<string, string> = {};

    if (artistId) {
      const { data: artist } = await supabase
        .from("artists")
        .select("spotify_url, social_links")
        .eq("id", artistId)
        .single();

      if (artist) {
        spotifyUrl = artist.spotify_url || undefined;
        existingSocials = artist.social_links || {};
      }
    }

    const result = await findContacts(artistName, {
      spotifyUrl,
      socials: existingSocials,
    });

    // Save discovered socials back to the artist record
    if (artistId && Object.keys(result.socials).length > 0) {
      await supabase
        .from("artists")
        .update({
          social_links: { ...existingSocials, ...result.socials },
          updated_at: new Date().toISOString(),
        })
        .eq("id", artistId);
    }

    // Auto-save the best SAFE contact when called from Enrich All.
    // selectAutoSaveCandidate excludes low-confidence pattern-guesses (audit finding #1 —
    // an MX record is not deliverability) and applies the relevance floor. Never auto-save
    // a guessed address; if none qualify, top is null and we leave it for manual lookup.
    const top = autoSave && artistId ? selectAutoSaveCandidate(result.candidates) : null;
    if (top && artistId) {
      // Check existing contacts — don't overwrite manually verified emails
      const { data: existing } = await supabase
        .from("artists")
        .select("email, manager_email, notes")
        .eq("id", artistId)
        .single();

      const hasManualVerified = existing?.notes?.includes("[Verified]");
      const targetField = (top.role === "management" || top.role === "general")
        ? "manager_email" : "email";
      const currentValue = existing?.[targetField as "email" | "manager_email"];

      // Auto-save only if no existing email OR it wasn't manually verified
      // (relevance + confidence already gated by selectAutoSaveCandidate).
      if (!currentValue || !hasManualVerified) {
        const updates: Record<string, unknown> = {
          updated_at: new Date().toISOString(),
        };

        if (top.role === "management" || top.role === "general") {
          updates.manager_email = top.email;
          if (top.name) updates.manager_name = top.name;
        } else {
          updates.email = top.email;
        }

        // Tag notes with auto-verified source
        const existingNotes = existing?.notes || "";
        const tag = `[Auto-verified] ${top.email} (${top.role}, ${top.relevance}% relevance, via ${top.source})`;
        if (!existingNotes.includes(top.email)) {
          updates.notes = existingNotes ? `${existingNotes}\n${tag}` : tag;
        }

        await supabase.from("artists").update(updates).eq("id", artistId);
        await supabase.from("activity_log").insert({
          artist_id: artistId,
          action: currentValue ? "Contact auto-updated" : "Contact auto-saved",
          details: `${top.email} (${top.role}, ${top.relevance}% relevance)`,
        });
      }
    }

    return NextResponse.json({ success: true, ...result });
  } catch (error) {
    console.error("Contact finder error:", error);
    return NextResponse.json(
      { error: error instanceof Error ? error.message : "Contact search failed" },
      { status: 500 }
    );
  }
}
