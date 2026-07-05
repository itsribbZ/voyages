/**
 * Spotify Scanner — Discover artists by genre, verify contacts, import only winners
 *
 * Strategy:
 *   1. Search Spotify with genre keywords → collect seed artists with 40k+ followers
 *   2. Chain via Related Artists API to expand discovery beyond search limits
 *   3. Run contact finder on each candidate
 *   4. Only return artists where real contact was found (relevance >= 40 or high confidence)
 */

interface SpotifyToken {
  access_token: string;
  expires_at: number;
}

let tokenCache: SpotifyToken | null = null;

async function getAccessToken(): Promise<string> {
  if (tokenCache && tokenCache.expires_at > Date.now()) {
    return tokenCache.access_token;
  }

  const clientId = process.env.SPOTIFY_CLIENT_ID!;
  const clientSecret = process.env.SPOTIFY_CLIENT_SECRET!;

  const response = await fetch("https://accounts.spotify.com/api/token", {
    method: "POST",
    headers: {
      "Content-Type": "application/x-www-form-urlencoded",
      Authorization: `Basic ${Buffer.from(`${clientId}:${clientSecret}`).toString("base64")}`,
    },
    body: "grant_type=client_credentials",
  });

  const data = await response.json();
  tokenCache = {
    access_token: data.access_token,
    expires_at: Date.now() + (data.expires_in - 60) * 1000,
  };

  return data.access_token;
}

// ── Types ─────────────────────────────────────────────────────
import type { ArtistTier, PublishingStatus } from "@/types";

export interface ScannedArtist {
  spotify_id: string;
  name: string;
  spotify_url: string;
  followers: number;
  popularity: number;
  genres: string[];
  image_url: string | null;
}

export interface QualifiedArtist extends ScannedArtist {
  contact_email: string;
  contact_role: string;
  contact_confidence: string;
  contact_relevance: number;
  contact_source: string;
  contact_name: string | null;
  instagram: string | null;
  website: string | null;
  monthly_listeners: number | null;
  tier: ArtistTier;
  tier_basis: "monthly_listeners" | "followers_fallback" | "unknown";
  publishing_status: PublishingStatus;
  publishing_confidence: number;
  publishing_evidence: string;
  last_release_date: string | null;
}

export interface ScanProgress {
  phase: "scanning" | "verifying" | "done";
  current: number;
  total: number;
  currentName: string;
  qualified: number;
  passed: number;
}

export interface ScanConfig {
  genres: string[];
  minFollowers: number;
  maxResults: number;
}

// Sync-friendly genres to scan
export const SCAN_GENRES = [
  "indie pop", "indie rock", "indie folk", "dream pop", "bedroom pop",
  "alt pop", "indie soul", "neo soul", "r&b", "alternative r&b",
  "synthpop", "electropop", "chillwave", "lo-fi",
  "folk", "singer-songwriter", "acoustic",
  "ambient", "post-rock", "shoegaze",
  "alternative", "art pop", "chamber pop",
  "blues rock", "psychedelic rock",
  "indie electronic", "electronica",
  "hip hop", "alternative hip hop", "conscious hip hop",
];

// ── Spotify API helpers ───────────────────────────────────────

interface SpotifyArtistRaw {
  id: string;
  name: string;
  followers?: { total: number };
  popularity?: number;
  genres?: string[];
  images?: { url: string }[];
}

async function spotifyFetch(url: string, token: string): Promise<Response> {
  return fetch(url, { headers: { Authorization: `Bearer ${token}` } });
}

async function searchArtists(
  query: string,
  token: string,
  debug: string[],
  limit = 10,
  offset = 0
): Promise<SpotifyArtistRaw[]> {
  const url = `https://api.spotify.com/v1/search?q=${encodeURIComponent(query)}&type=artist&limit=${limit}&offset=${offset}`;
  const res = await spotifyFetch(url, token);

  if (!res.ok) {
    const errBody = await res.text().catch(() => "");
    debug.push(`  search HTTP ${res.status} for "${query}" — ${errBody.slice(0, 200)}`);
    return [];
  }

  const data = await res.json();
  const partials: SpotifyArtistRaw[] = data.artists?.items || [];
  debug.push(`  search "${query}": ${partials.length} partials`);
  if (partials.length === 0) return [];

  // Dev-mode Spotify apps restrict /v1/artists endpoints (403)
  // Search results lack followers/popularity — try batch fetch, fall back to partials
  const ids = partials.map((a) => a.id).join(",");
  const fullRes = await spotifyFetch(
    `https://api.spotify.com/v1/artists?ids=${ids}`,
    token
  );
  if (fullRes.ok) {
    const fullData = await fullRes.json();
    return fullData.artists || partials;
  }

  // Try individual fetch for first artist to detect if endpoint works
  const testRes = await spotifyFetch(
    `https://api.spotify.com/v1/artists/${partials[0].id}`,
    token
  );
  if (testRes.ok) {
    // Individual works — fetch all
    const full: SpotifyArtistRaw[] = [];
    full.push(await testRes.json());
    for (let i = 1; i < partials.length; i++) {
      const r = await spotifyFetch(`https://api.spotify.com/v1/artists/${partials[i].id}`, token);
      full.push(r.ok ? await r.json() : partials[i]);
      await new Promise((r) => setTimeout(r, 50));
    }
    return full;
  }

  // Both restricted — return partials with unknown followers
  debug.push("  Artist detail endpoints restricted (dev mode) — using search data only");
  return partials;
}

async function getRelatedArtists(
  artistId: string,
  token: string
): Promise<SpotifyArtistRaw[]> {
  const res = await spotifyFetch(
    `https://api.spotify.com/v1/artists/${artistId}/related-artists`,
    token
  );
  if (!res.ok) return [];
  const data = await res.json();
  return data.artists || [];
}

function rawToScanned(artist: SpotifyArtistRaw): ScannedArtist {
  return {
    spotify_id: artist.id,
    name: artist.name,
    spotify_url: `https://open.spotify.com/artist/${artist.id}`,
    followers: artist.followers?.total || 0,
    popularity: artist.popularity || 0,
    genres: artist.genres || [],
    image_url: artist.images?.[0]?.url || null,
  };
}

// ── Phase 1: Spotify Discovery ────────────────────────────────

export async function discoverArtists(config: ScanConfig): Promise<{
  artists: ScannedArtist[];
  totalScanned: number;
  debug: string[];
}> {
  const token = await getAccessToken();
  const debug: string[] = [];
  const seen = new Map<string, ScannedArtist>();

  debug.push(`Token: ${token ? token.slice(0, 10) + "..." : "MISSING"}`);
  debug.push(`Target: ${config.maxResults} artists, min ${config.minFollowers.toLocaleString()} followers`);
  debug.push(`Genres: ${config.genres.length}`);

  let totalScanned = 0;

  // ── Step 1: Keyword search across genres ────────────────────
  for (const genre of config.genres) {
    if (seen.size >= config.maxResults) break;

    // Use indie-focused search modifiers to surface unsigned/smaller artists
    const queries = [
      genre,
      `${genre} artist`,
      `${genre} unsigned`,
      `${genre} independent`,
      `${genre} emerging`,
    ];

    for (const query of queries) {
      if (seen.size >= config.maxResults) break;

      for (let offset = 0; offset < 50; offset += 10) {
        if (seen.size >= config.maxResults) break;

        try {
          const items = await searchArtists(query, token, debug, 10, offset);
          totalScanned += items.length;

          if (items.length === 0) {
            debug.push(`"${query}" offset=${offset}: 0 results`);
            break;
          }

          let added = 0;
          const devMode = !items[0]?.followers?.total;
          for (const artist of items) {
            if (seen.has(artist.id)) continue;
            const followers = artist.followers?.total || 0;
            // In dev mode, artist detail endpoints are restricted —
            // skip follower filter and accept all search results
            if (!devMode && followers < config.minFollowers) continue;
            seen.set(artist.id, rawToScanned(artist));
            added++;
          }
          if (devMode && offset === 0) {
            debug.push(`Dev mode detected — follower filter disabled, using search rank as proxy`);
          }
          debug.push(`"${query}" offset=${offset}: ${items.length} results, ${added} new`);
        } catch (err) {
          debug.push(`"${query}" error: ${err instanceof Error ? err.message : "unknown"}`);
        }

        await new Promise((r) => setTimeout(r, 150));
      }
    }

    await new Promise((r) => setTimeout(r, 100));
  }

  debug.push(`Search phase: ${seen.size} artists from keyword search (scanned ${totalScanned})`);

  // ── Step 2: Related Artists expansion ───────────────────────
  if (seen.size < config.maxResults) {
    const seeds = Array.from(seen.values()).slice(0, 30);
    debug.push(`Expanding via related artists from ${seeds.length} seeds...`);

    let relatedWorking = true;
    for (const seed of seeds) {
      if (seen.size >= config.maxResults || !relatedWorking) break;

      const related = await getRelatedArtists(seed.spotify_id, token);
      if (related.length === 0 && seeds.indexOf(seed) === 0) {
        debug.push("Related artists endpoint restricted — skipping expansion");
        relatedWorking = false;
        break;
      }
      totalScanned += related.length;

      for (const artist of related) {
        if (seen.has(artist.id)) continue;
        seen.set(artist.id, rawToScanned(artist));
      }

      await new Promise((r) => setTimeout(r, 100));
    }

    debug.push(`After expansion: ${seen.size} total artists`);
  }

  const results = Array.from(seen.values()).sort((a, b) => b.popularity - a.popularity);
  debug.push(`Final: ${results.length} qualified (${config.minFollowers}+ followers), ${totalScanned} total scanned`);

  return {
    artists: results.slice(0, config.maxResults),
    totalScanned,
    debug,
  };
}

// ── CSV Export ─────────────────────────────────────────────────

export function qualifiedToCSV(artists: QualifiedArtist[]): string {
  const headers = [
    "name", "spotify_url", "followers", "popularity", "genres",
    "contact_email", "contact_role", "contact_confidence", "contact_relevance",
    "contact_source", "contact_name", "instagram", "website",
  ];

  const escape = (val: string) => {
    if (val.includes(",") || val.includes('"') || val.includes("\n")) {
      return `"${val.replace(/"/g, '""')}"`;
    }
    return val;
  };

  const rows = artists.map((a) =>
    [
      escape(a.name),
      a.spotify_url,
      String(a.followers),
      String(a.popularity),
      escape(a.genres.join(", ")),
      a.contact_email,
      a.contact_role,
      a.contact_confidence,
      String(a.contact_relevance),
      escape(a.contact_source),
      a.contact_name || "",
      a.instagram || "",
      a.website || "",
    ].join(",")
  );

  return [headers.join(","), ...rows].join("\n");
}
