import { NextRequest, NextResponse } from "next/server";
import { createClient } from "@supabase/supabase-js";

const supabase = createClient(
  process.env.NEXT_PUBLIC_SUPABASE_URL!,
  process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!
);

export async function POST(req: NextRequest) {
  const { artistId, email, name, role, source } = await req.json();

  if (!artistId || !email) {
    return NextResponse.json({ error: "artistId and email are required" }, { status: 400 });
  }

  try {
    const updates: Record<string, unknown> = {
      updated_at: new Date().toISOString(),
    };

    if (role === "management" || role === "general") {
      updates.manager_email = email;
      if (name) updates.manager_name = name;
    } else {
      // Booking/press — save as primary email if no manager email exists
      updates.email = email;
    }

    // Tag notes with verification source
    const { data: existing } = await supabase
      .from("artists")
      .select("notes")
      .eq("id", artistId)
      .single();

    const tag = `[Verified] ${email} (${role}, via ${source})`;
    const existingNotes = existing?.notes || "";
    if (!existingNotes.includes(email)) {
      updates.notes = existingNotes ? `${existingNotes}\n${tag}` : tag;
    }

    await supabase.from("artists").update(updates).eq("id", artistId);

    await supabase.from("activity_log").insert({
      artist_id: artistId,
      action: "Contact verified",
      details: `${email} (${role}) from ${source}`,
    });

    return NextResponse.json({ success: true });
  } catch (error) {
    console.error("Contact verify error:", error);
    return NextResponse.json(
      { error: error instanceof Error ? error.message : "Failed to save contact" },
      { status: 500 }
    );
  }
}
