import { NextRequest, NextResponse } from "next/server";
import { findContacts, type ContactFinderResult } from "@/lib/contact-finder";

interface BatchArtist {
  name: string;
  spotify_url: string;
}

export async function POST(req: NextRequest) {
  const { artists } = (await req.json()) as { artists: BatchArtist[] };

  if (!artists?.length) {
    return NextResponse.json({ error: "artists array is required" }, { status: 400 });
  }

  const CONCURRENCY = 3;
  const DELAY_MS = 1500;
  const results: ContactFinderResult[] = new Array(artists.length);

  for (let i = 0; i < artists.length; i += CONCURRENCY) {
    const batch = artists.slice(i, i + CONCURRENCY);
    const batchResults = await Promise.all(
      batch.map((a) =>
        findContacts(a.name, { spotifyUrl: a.spotify_url }).catch(
          (err): ContactFinderResult => ({
            artist_name: a.name,
            candidates: [],
            instagram: null,
            website: null,
            socials: {},
            debug: [`Error: ${err instanceof Error ? err.message : String(err)}`],
          })
        )
      )
    );

    for (let j = 0; j < batchResults.length; j++) {
      results[i + j] = batchResults[j];
    }

    // Rate-limit between batches
    if (i + CONCURRENCY < artists.length) {
      await new Promise((resolve) => setTimeout(resolve, DELAY_MS));
    }
  }

  // Summary stats
  const withEmail = results.filter((r) => r.candidates.length > 0).length;
  const withInstagram = results.filter((r) => r.instagram && r.candidates.length === 0).length;
  const manual = results.filter((r) => r.candidates.length === 0 && !r.instagram).length;

  return NextResponse.json({
    success: true,
    total: artists.length,
    with_email: withEmail,
    with_instagram_only: withInstagram,
    manual_lookup: manual,
    results,
  });
}
