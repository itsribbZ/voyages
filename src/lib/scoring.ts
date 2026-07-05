import type { ArtistTier, PublishingStatus } from "@/types";

// Tier thresholds on TRUE monthly listeners (Jacob's spec): basic 40k+ / dub 100k+ / big 250k+.
// Under 40k is discarded. Followers fallback is degraded (followers != listeners) and only used
// when listeners couldn't be captured; the scan only DISCARDS on a confirmed monthly-listener tier.
export function computeTier(
  monthlyListeners: number | null,
  followers: number | null,
): { tier: ArtistTier; tier_basis: "monthly_listeners" | "followers_fallback" | "unknown" } {
  const basis = monthlyListeners != null ? "monthly_listeners" : followers != null ? "followers_fallback" : "unknown";
  const n = monthlyListeners ?? followers ?? 0;
  const tier: ArtistTier = n >= 250_000 ? "big" : n >= 100_000 ? "dub" : n >= 40_000 ? "basic" : "below";
  return { tier, tier_basis: basis };
}

// Genres that music supervisors actively seek for sync placements
const SYNC_FRIENDLY_GENRES = [
  "indie", "alternative", "indie pop", "indie rock", "indie folk",
  "electronic", "synthpop", "dream pop", "chillwave", "lo-fi",
  "r&b", "neo soul", "soul", "jazz",
  "folk", "singer-songwriter", "acoustic",
  "ambient", "post-rock", "shoegaze",
  "hip hop", "rap", "trap",
  "pop", "dance pop", "electropop",
  "rock", "blues rock", "psychedelic",
];

// Lead score 0-100 (only meaningful for tier != 'below'). Re-anchored on the publisher-clear
// gate since size is now handled by the tier and popularity is dev-mode-stripped.
export function calculateScore(a: {
  monthly_listeners: number | null;
  publishing_status: PublishingStatus;
  genres: string[];
  last_release_date?: string | null;
  listener_delta?: number | null; // momentum from listener_history; 0 on cold start
  has_contact?: boolean;
  nowMs?: number; // injectable for deterministic tests
}): number {
  let score = 0;

  // Publisher-clear (0-30) — the lead-validity gate, the heaviest free signal
  score += a.publishing_status === "verified_none" ? 30 : a.publishing_status === "unknown" ? 14 : 0;

  // Momentum (0-25) — listener growth since last scan; 0 on cold start
  if (a.listener_delta && a.listener_delta > 0 && a.monthly_listeners) {
    const pct = a.listener_delta / a.monthly_listeners;
    score += Math.min(25, Math.round(pct * 200)); // ~+0.5% growth ≈ +1pt, capped
  }

  // Genre sync-fit (0-20)
  const genreMatches = a.genres.filter((g) =>
    SYNC_FRIENDLY_GENRES.some((sg) => g.toLowerCase().includes(sg))
  ).length;
  score += Math.min(genreMatches * 5, 20);

  // Release recency (0-15)
  if (a.last_release_date) {
    const days = ((a.nowMs ?? Date.now()) - new Date(a.last_release_date).getTime()) / 86_400_000;
    if (days >= 0 && days <= 90) score += 15;
    else if (days <= 180) score += 8;
    else if (days <= 365) score += 4;
  }

  // Contact reachability (0-5)
  if (a.has_contact) score += 5;

  return Math.min(score, 100);
}

export function getScoreLabel(score: number): { label: string; color: string; bg: string } {
  if (score >= 80) return { label: "Hot Lead", color: "text-red-400", bg: "bg-red-400/10" };
  if (score >= 60) return { label: "Strong", color: "text-orange-400", bg: "bg-orange-400/10" };
  if (score >= 40) return { label: "Warm", color: "text-yellow-400", bg: "bg-yellow-400/10" };
  if (score >= 20) return { label: "Cool", color: "text-blue-400", bg: "bg-blue-400/10" };
  return { label: "Cold", color: "text-gray-400", bg: "bg-gray-400/10" };
}
