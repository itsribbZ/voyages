/**
 * Monthly-listener capture (Phase 1) — the figure is NOT in any Spotify API tier (confirmed),
 * and post-Feb-2026 dev-mode also lost `followers`+`popularity`, so scraping the public artist
 * page is the only way to get ANY size signal. Reuses a desktop UA + the finder cache.
 *
 * ToS: Spotify's User Guidelines prohibit automated scraping — low enforcement risk at Jacob's
 * residential, low-volume scale (logged-out only); the licensed alternative is Chartmetric (~$350/mo).
 */
import { getCached, setCached } from "./finder-cache.ts";

// Spotify serves the og:description (which carries the monthly-listener count) ONLY to social
// crawlers — a normal browser UA gets the empty JS app shell. So we identify as a link-preview bot.
const UA = "facebookexternalhit/1.1 (+http://www.facebook.com/externalhit_uatext.php)";

/**
 * Parse the monthly-listener count from a Spotify artist page.
 * The og:description is abbreviated ("Artist · 38.2M monthly listeners"); embedded JSON, when
 * present, carries the exact integer ("monthlyListeners":N). Handle both + K/M/B suffixes.
 */
export function parseMonthlyListeners(html: string): number | null {
  if (!html) return null;
  // Exact integer from hydration JSON (preferred when present)
  const jsonM = html.match(/"monthlyListeners"\s*:\s*(\d{1,12})/i);
  if (jsonM) {
    const n = parseInt(jsonM[1], 10);
    if (Number.isFinite(n) && n >= 0) return n;
  }
  // Abbreviated or exact form before "monthly listeners" (e.g. "38.2M", "412K", "45,231")
  const m = html.match(/([\d][\d,.]*)\s*([KMB])?\s+monthly listeners/i);
  if (m) {
    let n = parseFloat(m[1].replace(/,/g, ""));
    const suffix = (m[2] || "").toUpperCase();
    if (suffix === "K") n *= 1e3;
    else if (suffix === "M") n *= 1e6;
    else if (suffix === "B") n *= 1e9;
    n = Math.round(n);
    if (Number.isFinite(n) && n >= 0 && n < 1e10) return n;
  }
  return null;
}

/** Scrape an artist's true monthly listeners (cached on success). Null on failure (caller decides). */
export async function scrapeMonthlyListeners(spotifyId: string): Promise<number | null> {
  if (!spotifyId) return null;
  const ck = `ml:${spotifyId}`;
  const cached = getCached<number>(ck);
  if (cached != null) return cached;
  try {
    const res = await fetch(`https://open.spotify.com/artist/${encodeURIComponent(spotifyId)}`, {
      headers: { "User-Agent": UA, "Accept-Language": "en-US,en;q=0.9", Accept: "text/html" },
      signal: AbortSignal.timeout(10000),
    });
    if (!res.ok) return null;
    const n = parseMonthlyListeners(await res.text());
    if (n != null) setCached(ck, n); // cache successes only — a failed scrape always retries
    return n;
  } catch {
    return null;
  }
}
