import { NextRequest, NextResponse } from "next/server";
import { createClient } from "@supabase/supabase-js";
import { discoverArtists, type QualifiedArtist } from "@/lib/spotify-scanner";
import { findContacts } from "@/lib/contact-finder";
import { calculateScore, computeTier } from "@/lib/scoring";
import { scrapeMonthlyListeners } from "@/lib/spotify-listeners";
import { checkPublishing } from "@/lib/publishing-check";

const supabase = createClient(
  process.env.NEXT_PUBLIC_SUPABASE_URL!,
  process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!
);

export const maxDuration = 300; // 5 min max for edge runtime

// ── Major label / too-big detection ──────────────────────────
// Artists signed to major labels already have sync teams — skip them
const MAJOR_LABEL_INDICATORS = [
  "umg", "universal", "sony", "warner", "wmg", "republic",
  "interscope", "capitol", "atlantic", "columbia", "rca",
  "def jam", "island", "geffen", "elektra", "parlophone",
  "virgin", "epic", "arista", "hollywood", "polydor",
];

// Max followers to filter out artists too big for indie sync outreach
const MAX_FOLLOWERS_CAP = 500_000;

function isMajorLabelArtist(artist: { name: string; genres: string[]; followers: number }): string | null {
  // Follower cap — artists with 500k+ are almost certainly signed
  if (artist.followers > MAX_FOLLOWERS_CAP) {
    return `${artist.followers.toLocaleString()} followers (over ${MAX_FOLLOWERS_CAP.toLocaleString()} cap)`;
  }
  return null;
}

export async function POST(req: NextRequest) {
  const { genres, minFollowers = 40000, maxResults = 200 } = await req.json();

  if (!genres || !Array.isArray(genres) || genres.length === 0) {
    return NextResponse.json({ error: "genres array is required" }, { status: 400 });
  }

  try {
    // Phase 1: Discover artists from Spotify
    const discovery = await discoverArtists({ genres, minFollowers, maxResults });

    // Check which artists already exist in our DB
    const spotifyIds = discovery.artists.map((a) => a.spotify_id);
    const { data: existing } = await supabase
      .from("artists")
      .select("spotify_id")
      .in("spotify_id", spotifyIds);

    const existingSet = new Set((existing || []).map((e) => e.spotify_id));

    // Filter out artists already in our pipeline
    let newCandidates = discovery.artists.filter((a) => !existingSet.has(a.spotify_id));

    // Filter out major label / too-big artists
    const beforeMajorFilter = newCandidates.length;
    const majorFiltered: string[] = [];
    newCandidates = newCandidates.filter((a) => {
      const reason = isMajorLabelArtist(a);
      if (reason) {
        majorFiltered.push(`${a.name}: ${reason}`);
        return false;
      }
      return true;
    });
    if (majorFiltered.length > 0) {
      discovery.debug.push(
        `Filtered ${majorFiltered.length} major/too-big artists: ${majorFiltered.slice(0, 5).join(", ")}${majorFiltered.length > 5 ? "..." : ""}`
      );
    }

    discovery.debug.push(
      `${existingSet.size} already in DB, ${beforeMajorFilter - newCandidates.length} too big, ${newCandidates.length} indie candidates to verify`
    );

    // Phase 2a — SIZE the pool: scrape true monthly listeners, discard sub-40k, SORT smallest-first.
    // Smaller in-tier artists are far likelier to be genuinely unsigned + self-distributed, so we
    // verify them BEFORE the famous big acts that crowd the top of genre search — the time budget
    // then fills the batch with real prospects, not canonical signed artists.
    const qualified: QualifiedArtist[] = [];
    const passed: string[] = [];
    const scanStart = Date.now();
    const TIME_BUDGET_MS = 240_000;
    const SIZE_BUDGET_MS = 90_000;
    const TARGET_QUALIFIED = Math.min(maxResults, 20);

    const sized: {
      candidate: (typeof newCandidates)[number];
      ml: number;
      tier: QualifiedArtist["tier"];
      tier_basis: QualifiedArtist["tier_basis"];
    }[] = [];
    for (const candidate of newCandidates) {
      if (Date.now() - scanStart > SIZE_BUDGET_MS) {
        discovery.debug.push(`Sizing budget ${SIZE_BUDGET_MS / 1000}s reached — remaining candidates left unsized.`);
        break;
      }
      const ml = await scrapeMonthlyListeners(candidate.spotify_id);
      const { tier, tier_basis } = computeTier(ml, candidate.followers || null);
      if (tier === "below" && tier_basis === "monthly_listeners") {
        passed.push(candidate.name);
        discovery.debug.push(`✗ ${candidate.name}: ${ml?.toLocaleString()} monthly listeners — under 40k, discarded`);
        continue;
      }
      sized.push({ candidate, ml: ml ?? 0, tier, tier_basis });
    }
    sized.sort((a, b) => (a.ml || Infinity) - (b.ml || Infinity)); // unsigned-likely smallest-first
    discovery.debug.push(`Sized ${sized.length} in-tier candidates — verifying smallest-first.`);

    // Phase 2b — VERIFY: publishing gate (void signed) → contact gate, time-bounded + target-capped.
    for (let i = 0; i < sized.length; i++) {
      if (qualified.length >= TARGET_QUALIFIED) {
        discovery.debug.push(`Reached target of ${TARGET_QUALIFIED} qualified — stopping (${i}/${sized.length} verified).`);
        break;
      }
      if (Date.now() - scanStart > TIME_BUDGET_MS) {
        discovery.debug.push(`Time budget ${TIME_BUDGET_MS / 1000}s reached at ${i}/${sized.length} — stopping cleanly.`);
        break;
      }
      const { candidate, ml: monthlyListeners, tier, tier_basis } = sized[i];

      try {
        // Gate 2 — PUBLISHING. Void artists who already have a publishing/label deal.
        const pub = await checkPublishing(candidate.spotify_id);
        if (pub.status === "has_deal") {
          passed.push(candidate.name);
          discovery.debug.push(`✗ ${candidate.name}: already signed — ${pub.evidence} (voided)`);
          await new Promise((r) => setTimeout(r, 1000));
          continue;
        }

        // Gate 3 — CONTACT. Must have a reachable email.
        const contacts = await findContacts(candidate.name, {
          spotifyUrl: candidate.spotify_url,
        });

        // Skip junk contacts that slip through the finder
        const SCAN_JUNK = ["@duckduckgo.com", "@bandcamp.com", "lodash@", "error-lite@", ".jpeg", ".png"];
        const bestContact = contacts.candidates.find(
          (c) => !SCAN_JUNK.some((j) => c.email.toLowerCase().includes(j))
        );

        if (
          bestContact &&
          (bestContact.relevance >= 40 || bestContact.confidence === "high")
        ) {
          qualified.push({
            ...candidate,
            monthly_listeners: monthlyListeners,
            tier,
            tier_basis,
            publishing_status: pub.status,
            publishing_confidence: pub.confidence,
            publishing_evidence: pub.evidence,
            last_release_date: pub.latestRelease,
            contact_email: bestContact.email,
            contact_role: bestContact.role,
            contact_confidence: bestContact.confidence,
            contact_relevance: bestContact.relevance,
            contact_source: bestContact.source,
            contact_name: bestContact.name,
            instagram: contacts.instagram
              ? `https://www.instagram.com/${contacts.instagram}`
              : null,
            website: contacts.website,
          });

          discovery.debug.push(
            `✓ ${candidate.name} [${tier}]: ${bestContact.email} (${bestContact.relevance}%) · pub:${pub.status}`
          );
        } else {
          passed.push(candidate.name);
          discovery.debug.push(
            `✗ ${candidate.name}: ${
              bestContact
                ? `best was ${bestContact.relevance}% — too low`
                : "no contacts found"
            }`
          );
        }
      } catch (err) {
        passed.push(candidate.name);
        discovery.debug.push(
          `✗ ${candidate.name}: error — ${err instanceof Error ? err.message : "unknown"}`
        );
      }

      // Rate limit between contact searches
      await new Promise((r) => setTimeout(r, 1000));
    }

    discovery.debug.push(
      `Final: ${qualified.length} qualified, ${passed.length} passed`
    );

    return NextResponse.json({
      success: true,
      qualified,
      totalScanned: discovery.totalScanned,
      totalNew: newCandidates.length,
      totalQualified: qualified.length,
      totalPassed: passed.length,
      totalExisting: existingSet.size,
      debug: discovery.debug,
    });
  } catch (error) {
    console.error("Spotify scan error:", error);
    return NextResponse.json(
      { error: error instanceof Error ? error.message : "Scan failed" },
      { status: 500 }
    );
  }
}

// Phase 3: Import qualified artists into Supabase
export async function PUT(req: NextRequest) {
  const { artists } = await req.json() as { artists: QualifiedArtist[] };

  if (!artists || !Array.isArray(artists) || artists.length === 0) {
    return NextResponse.json({ error: "artists array is required" }, { status: 400 });
  }

  try {
    const rows = artists.map((a) => ({
      name: a.name,
      spotify_id: a.spotify_id,
      spotify_url: a.spotify_url,
      spotify_followers: a.followers,
      spotify_popularity: a.popularity,
      monthly_listeners: a.monthly_listeners,
      genres: a.genres,
      image_url: a.image_url,
      email: a.contact_role === "booking" || a.contact_role === "press"
        ? a.contact_email : null,
      manager_email: a.contact_role === "management" || a.contact_role === "general"
        ? a.contact_email : null,
      manager_name: a.contact_name,
      social_links: {
        ...(a.instagram ? { instagram: a.instagram } : {}),
        ...(a.website ? { website: a.website } : {}),
      },
      tier: a.tier,
      tier_basis: a.tier_basis,
      publishing_status: a.publishing_status,
      publishing_confidence: a.publishing_confidence,
      publishing_evidence: a.publishing_evidence,
      last_release_date: a.last_release_date,
      has_publishing: a.publishing_status === "has_deal",
      has_sync: false,
      notes: `[Scanner] ${a.tier} tier · ${a.monthly_listeners?.toLocaleString() ?? "?"} listeners · pub:${a.publishing_status} · ${a.contact_email} (${a.contact_role}, ${a.contact_relevance}%, via ${a.contact_source})`,
      score: calculateScore({
        monthly_listeners: a.monthly_listeners,
        publishing_status: a.publishing_status,
        genres: a.genres,
        last_release_date: a.last_release_date,
        has_contact: true,
      }),
      status: "qualified",
    }));

    const { data: inserted, error } = await supabase
      .from("artists")
      .insert(rows)
      .select("id, name");

    if (error) throw error;

    // Log activity
    if (inserted) {
      await supabase.from("activity_log").insert(
        inserted.map((a) => ({
          artist_id: a.id,
          action: "Imported via Spotify Scanner",
          details: `Auto-qualified with verified contact`,
        }))
      );
    }

    return NextResponse.json({
      success: true,
      imported: inserted?.length || 0,
    });
  } catch (error) {
    console.error("Import error:", error);
    return NextResponse.json(
      { error: error instanceof Error ? error.message : "Import failed" },
      { status: 500 }
    );
  }
}
