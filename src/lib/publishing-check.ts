/**
 * Publishing verification (Phase 3) — the lead-validity gate. Determines whether an artist
 * already has a publishing/label deal (→ VOID them) from Spotify album copyright (P/C)-lines.
 *
 * CRITICAL CORRECTNESS RULE: "registered with a PRO" != "has a deal" — an unsigned writer still
 * holds their own publisher share. Only a KNOWN publisher/admin or a major label/license in the
 * copyright line disqualifies. Self-distributor (DistroKid etc.) = independent master = good lead.
 * Classification is DETERMINISTIC (allowlist), not an LLM guess. The authoritative PRO/Songview
 * share-ownership check has no API and bans bots → stays a MANUAL step on the high-tier shortlist.
 */
import type { PublishingStatus } from "@/types";
import { getArtistCopyrights } from "./spotify.ts";

// Known music PUBLISHERS / admins — presence = the artist's compositions are administered = has a deal.
const KNOWN_PUBLISHERS = [
  "sony music publishing", "universal music publishing", "umpg", "warner chappell", "kobalt",
  "concord", "bmg", "songtrust", "peermusic", "downtown music", "reservoir", "primary wave",
  "big machine", "pulse music", "hipgnosis", "round hill",
];
// Major RECORD labels — a major in the (P)-line means the master is signed: not an indie prospect.
const MAJOR_LABELS = [
  "sony music", "universal music", "warner music", "umg", "wmg", "atlantic", "capitol",
  "columbia", "interscope", "republic records", "rca records", "def jam", "island records",
  "geffen", "polydor", "parlophone", "epic records", "verve", "motown",
];
// Self-serve distributors — independent master, no publisher signal → strong "unsigned" lead.
const SELF_DISTRIBUTORS = [
  "distrokid", "cd baby", "cdbaby", "tunecore", "unitedmasters", "united masters", "ditto",
  "amuse", "awal", "symphonic", "stem", "repost", "onerpm", "one rpm", "soundrop", "routenote",
];
const MAJOR_PHRASES = /under exclusive licen[cs]e to|a (division|label|brand) of (sony|universal|warner|umg|wmg)|marketed by (sony|universal|warner)/i;

export interface PublishingVerdict {
  status: PublishingStatus;
  confidence: number;
  evidence: string;
}

/** Deterministic classification from album copyright lines. */
export function classifyPublishing(copyrights: string[]): PublishingVerdict {
  const text = copyrights.join(" | ").toLowerCase();
  if (!text.trim()) return { status: "unknown", confidence: 0, evidence: "no copyright data on Spotify" };

  for (const pub of KNOWN_PUBLISHERS) {
    if (text.includes(pub)) return { status: "has_deal", confidence: 0.9, evidence: `known publisher/admin in copyright: "${pub}"` };
  }
  for (const label of MAJOR_LABELS) {
    if (text.includes(label)) return { status: "has_deal", confidence: 0.85, evidence: `major label in copyright: "${label}"` };
  }
  if (MAJOR_PHRASES.test(text)) return { status: "has_deal", confidence: 0.75, evidence: "major-label license/division language in copyright" };

  for (const dist of SELF_DISTRIBUTORS) {
    if (text.includes(dist)) return { status: "verified_none", confidence: 0.7, evidence: `self-distributed via ${dist} — independent master` };
  }
  return { status: "unknown", confidence: 0.2, evidence: "copyright present but no clear publisher or self-distributor signal" };
}

/**
 * One-click AUTHORITATIVE verification link — the Songview / ASCAP ACE repertory search for an
 * artist. The auto-classification is a proxy (it reads master/distributor credits, not the
 * publishing share); for a high-value or `unknown` lead, open this to read who actually
 * administers their compositions. Songview has no API + bans bots, so this stays a human click —
 * but it's the closest thing to a guarantee, made one step.
 */
export function songviewSearchUrl(artistName: string): string {
  return `https://www.ascap.com/repertory#/ace/search/writer/${encodeURIComponent(artistName.trim())}`;
}

/** Check an artist's publishing status from Spotify album copyrights. Graceful on failure. */
export async function checkPublishing(
  spotifyId: string,
): Promise<PublishingVerdict & { latestRelease: string | null }> {
  try {
    const { copyrights, latestRelease } = await getArtistCopyrights(spotifyId);
    return { ...classifyPublishing(copyrights), latestRelease };
  } catch {
    return { status: "unknown", confidence: 0, evidence: "publishing check failed", latestRelease: null };
  }
}
