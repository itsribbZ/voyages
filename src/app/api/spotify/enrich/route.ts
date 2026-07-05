import { NextRequest, NextResponse } from "next/server";
import { searchArtist, getArtist, getArtistTopTracks } from "@/lib/spotify";
import { createClient } from "@supabase/supabase-js";
import { calculateScore, computeTier } from "@/lib/scoring";
import { scrapeMonthlyListeners } from "@/lib/spotify-listeners";
import { checkPublishing } from "@/lib/publishing-check";

const supabase = createClient(
  process.env.NEXT_PUBLIC_SUPABASE_URL!,
  process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!
);

export async function POST(req: NextRequest) {
  const { artistId, artistName, spotifyUrl } = await req.json();

  if (!artistId || !artistName) {
    return NextResponse.json({ error: "artistId and artistName required" }, { status: 400 });
  }

  try {
    let spotifyId: string | null = null;

    // Extract Spotify ID from URL if provided
    if (spotifyUrl) {
      const match = spotifyUrl.match(/artist\/([a-zA-Z0-9]+)/);
      if (match) spotifyId = match[1];
    }

    // If no Spotify ID from URL, search by name
    let artistData;
    if (spotifyId) {
      artistData = await getArtist(spotifyId);
    } else {
      const results = await searchArtist(artistName);
      if (results.length > 0) {
        artistData = results[0];
        spotifyId = artistData.id;
      }
    }

    if (!artistData || !spotifyId) {
      return NextResponse.json({ error: "Artist not found on Spotify" }, { status: 404 });
    }

    // Get top tracks (may 403 if Spotify app is in development mode)
    let trackData: { name: string; url: string; preview_url: string | null }[] = [];
    try {
      const topTracks = await getArtistTopTracks(spotifyId);
      trackData = topTracks.slice(0, 5).map((t: { name: string; external_urls?: { spotify?: string }; preview_url?: string }) => ({
        name: t.name,
        url: t.external_urls?.spotify || "",
        preview_url: t.preview_url || null,
      }));
    } catch {
      // Top tracks endpoint restricted — continue without track data
    }

    // Fetch current artist data to preserve has_publishing/has_sync
    const { data: existing } = await supabase
      .from("artists")
      .select("email, manager_email")
      .eq("id", artistId)
      .single();

    const genres = artistData.genres || [];
    const popularity = artistData.popularity || 0;
    const followers = artistData.followers?.total || 0;

    // Re-qualify: TRUE monthly listeners → tier, and publishing verdict from album credits.
    const monthlyListeners = await scrapeMonthlyListeners(spotifyId);
    const { tier, tier_basis } = computeTier(monthlyListeners, followers || null);
    const pub = await checkPublishing(spotifyId);

    const score = calculateScore({
      monthly_listeners: monthlyListeners,
      publishing_status: pub.status,
      genres,
      last_release_date: pub.latestRelease,
      has_contact: !!(existing?.email || existing?.manager_email),
    });

    // Update artist in database
    const { error } = await supabase.from("artists").update({
      spotify_id: spotifyId,
      spotify_url: `https://open.spotify.com/artist/${spotifyId}`,
      spotify_popularity: popularity,
      spotify_followers: followers,
      monthly_listeners: monthlyListeners,
      genres,
      top_tracks: trackData,
      image_url: artistData.images?.[0]?.url || null,
      tier,
      tier_basis,
      publishing_status: pub.status,
      publishing_confidence: pub.confidence,
      publishing_evidence: pub.evidence,
      last_release_date: pub.latestRelease,
      has_publishing: pub.status === "has_deal",
      score,
      updated_at: new Date().toISOString(),
    }).eq("id", artistId);

    if (error) throw error;

    // Log activity
    await supabase.from("activity_log").insert({
      artist_id: artistId,
      action: "Enriched with Spotify data",
      details: `${followers.toLocaleString()} followers, popularity ${popularity}/100`,
    });

    return NextResponse.json({ success: true, spotifyId });
  } catch (error) {
    console.error("Spotify enrich error:", error);
    return NextResponse.json({ error: "Enrichment failed" }, { status: 500 });
  }
}
