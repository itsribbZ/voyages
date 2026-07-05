import dns from "dns";
import { llmClassifyContacts } from "./extract-contacts.ts";
import { cacheKey, getCached, setCached } from "./finder-cache.ts";

/**
 * Smart Contact Finder — Voyager A&R Pipeline
 *
 * Scans like a human expert: checks every artist-owned property, falls back
 * to search-engine discovery, and never silently fails on a blocked source.
 *
 * Trust chain:
 *   MusicBrainz (matched by Spotify URL) → verified social links
 *   → Instagram bio → Artist website → Linktree/Bio links → Web search
 *
 * Pipeline:
 *   Phase 0:   MusicBrainz lookup by Spotify URL → Instagram, website, socials,
 *              Bandcamp, SoundCloud, YouTube
 *   Phase 1:   DDG search fallback for Instagram (if MB didn't have it)
 *   Phase 2:   Multi-strategy Instagram scrape (embedded JSON → meta → DDG cache)
 *   Phase 2.5: Scan YouTube, Bandcamp, SoundCloud, TikTok, Twitter/X for emails
 *   Phase 3:   Crawl artist website contact/booking/about/sync/licensing pages
 *   Phase 4:   Follow Linktree / link-in-bio for contact links
 *   Phase 4.5: Domain email pattern guessing (MX-verified)
 *   Phase 4.7: Web search email sweep (DDG: "artist booking email", etc.)
 *   Phase 5:   Compile, dedupe, classify, score confidence
 */

// ── Public types ────────────────────────────────────────────

export interface ContactCandidate {
  email: string;
  name: string | null;
  role: "management" | "booking" | "general" | "press";
  source: string;
  confidence: "high" | "medium" | "low";
  relevance: number; // 0-100 percentage — best contact to reach artist/management
}

export interface ContactFinderResult {
  artist_name: string;
  candidates: ContactCandidate[];
  instagram: string | null;
  website: string | null;
  socials: Record<string, string>;
  debug: string[];
}

// ── Internal types ──────────────────────────────────────────

interface FoundEmail {
  email: string;
  role: "management" | "booking" | "general" | "press";
  sourceLabel: string;
  verified: boolean;
  name?: string | null;
}

// ── Constants ───────────────────────────────────────────────

const UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

const MOBILE_UA =
  "Mozilla/5.0 (iPhone; CPU iPhone OS 17_4 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.4 Mobile/15E148 Safari/604.1";

const MB_UA = "Voyager/1.0 (you@example.com)";

const HEADERS: Record<string, string> = {
  "User-Agent": UA,
  Accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
  "Accept-Language": "en-US,en;q=0.9",
};

const IG_IGNORE = new Set([
  "p", "reel", "reels", "explore", "accounts", "about", "developer",
  "legal", "privacy", "terms", "help", "api", "static", "images",
  "stories", "direct", "tags", "locations", "tv",
  // Generic handles DDG returns for obscure artist searches
  "popular", "music", "artist", "official", "band", "singer",
  "instagram", "home", "trending",
]);

const JUNK_EMAIL_PATTERNS = [
  "noreply", "no-reply", "no_reply", "donotreply",
  "mailer-daemon", "postmaster",
  "@sentry", "@cloudflare", "@w3.org", "@schema.org",
  "@spotify.com", "@instagram.com", "@facebook.com", "@twitter.com",
  "@google.com", "@apple.com", "@youtube.com", "@tiktok.com",
  "@example.com", "@test.com", "@domain.com",
  // Website builder / platform emails (not artist contacts)
  "@readymag.com", "@squarespace.com", "@wix.com", "@wordpress.com",
  "@weebly.com", "@webflow.com", "@shopify.com", "@ghost.io",
  "@substack.com", "@mailchimp.com", "@hubspot.com", "@godaddy.com",
  "@carrd.co",
  // Major label generic addresses (not real artist contacts)
  "info@umusic.com", "privacypolicy@wmg.com", "info@wmg.com",
  "privacy@sonymusic.com", "info@sonymusic.com",
  // Search engine artefacts
  "@duckduckgo.com", "error-lite@",
  // Disposable / temporary email services
  "@mailinator.com", "@guerrillamail.com", "@tempmail.com", "@throwaway.email",
  "@yopmail.com", "@10minutemail.com", "@trashmail.com", "@sharklasers.com",
  "@guerrillamailblock.com", "@grr.la", "@dispostable.com", "@maildrop.cc",
  "@fakeinbox.com", "@temp-mail.org", "@getnada.com", "@burnermail.io",
  // Platform infrastructure (error tracking, analytics, CDN)
  "sentry.io", "bandcamp.com",
  // Music distributors / streaming platforms — never the artist's real contact
  "@audiomack.com", "@distrokid.com", "@tunecore.com", "@cdbaby.com",
  "@unitedmasters.com", "@dittomusic.com", "@ditto.fm", "@awal.com",
  "@songtrust.com", "@bandlab.com", "@amuse.io", "@symphonicdistribution.com",
  "@repostnetwork.com", "@soundcloud.com", "@audius.co",
];

const CONTACT_PATHS = [
  "/contact", "/booking", "/book", "/about",
  "/press", "/connect", "/business", "/management", "/info",
  "/sync", "/licensing", "/inquiries", "/team",
  "/music-supervision", "/partnerships", "/collaborate",
];

const MUSIC_EMAIL_PREFIXES = [
  "info", "contact", "booking", "management", "mgmt",
  "press", "sync", "licensing", "hello", "team",
];

// Linktree-style link-in-bio services (used across all phases)
const LINKTREE_DOMAINS = /linktr\.ee|beacons\.ai|linkfire\.com|solo\.to|lnk\.to|ffm\.to|smarturl\.it|bio\.link|campsite\.bio|hoo\.be|tap\.bio|stan\.store|snipfeed\.co|direct\.me|allmylinks\.com|shor\.by|msha\.ke/i;
const LINKTREE_URL_REGEX = /https?:\/\/(?:linktr\.ee|beacons\.ai|linkfire\.com|solo\.to|lnk\.to|ffm\.to|smarturl\.it|bio\.link|campsite\.bio|hoo\.be|tap\.bio|stan\.store|snipfeed\.co|direct\.me|allmylinks\.com|shor\.by|msha\.ke)\/[a-zA-Z0-9_.]+/i;

// ── Helpers: HTTP ───────────────────────────────────────────

async function safeFetch(url: string, headers?: Record<string, string>, timeoutMs = 8000, retries = 1): Promise<string | null> {
  for (let attempt = 0; attempt <= retries; attempt++) {
    try {
      const res = await fetch(url, {
        headers: headers || HEADERS,
        signal: AbortSignal.timeout(timeoutMs),
        redirect: "follow",
      });
      if (res.ok) return await res.text();
      if (res.status >= 400 && res.status < 500) return null; // Don't retry client errors
    } catch {
      // timeout / network error / blocked
    }
    if (attempt < retries) await new Promise((r) => setTimeout(r, 500));
  }
  return null;
}

async function fetchJson(url: string): Promise<Record<string, unknown> | null> {
  try {
    const res = await fetch(url, {
      headers: { "User-Agent": MB_UA, Accept: "application/json" },
      signal: AbortSignal.timeout(8000),
    });
    if (res.ok) return await res.json() as Record<string, unknown>;
  } catch {
    // timeout / network error
  }
  return null;
}

// ── Helpers: DNS / MX validation ─────────────────────────────

async function domainHasMX(domain: string): Promise<boolean> {
  try {
    const mx = await Promise.race([
      dns.promises.resolveMx(domain),
      new Promise<never>((_, rej) => setTimeout(() => rej(new Error("dns timeout")), 5000)),
    ]);
    return mx.length > 0;
  } catch {
    // Fallback: check A record per RFC 5321
    try {
      const a = await Promise.race([
        dns.promises.resolve4(domain),
        new Promise<never>((_, rej) => setTimeout(() => rej(new Error("dns timeout")), 3000)),
      ]);
      return a.length > 0;
    } catch {
      return false;
    }
  }
}

// ── Helpers: Email extraction ───────────────────────────────

export function extractEmails(text: string): string[] {
  // Decode JSON unicode escapes (>, @, …) FIRST so encoded characters become real
  // boundaries/chars — fixes the measured "u003esupport@…" leak — then HTML entities.
  const decoded = text
    .replace(/\\u([0-9a-fA-F]{4})/g, (_, h: string) => String.fromCharCode(parseInt(h, 16)))
    .replace(/&#x([0-9a-fA-F]+);/g, (_, hex: string) => String.fromCharCode(parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_, dec: string) => String.fromCharCode(parseInt(dec, 10)))
    .replace(/&commat;/gi, "@")
    .replace(/&period;/gi, ".");

  const raw = decoded.match(/[\w.+-]+@[\w.-]+\.\w{2,}/g) || [];

  // Detect obfuscated emails: "name [at] domain [dot] com" and variants
  const obfuscated: string[] = [];
  const obfPatterns = [
    /[\w.+-]+\s*\[at\]\s*[\w.-]+\s*\[dot\]\s*\w{2,}/gi,
    /[\w.+-]+\s*\(at\)\s*[\w.-]+\s*\(dot\)\s*\w{2,}/gi,
    /[\w.+-]+\s*\{at\}\s*[\w.-]+\s*\{dot\}\s*\w{2,}/gi,
    /[\w.+-]+\s+at\s+[\w.-]+\s+dot\s+(com|net|org|io|co|me|info|us|uk|de|fr|ca|au|music|band|email)\b/gi,
  ];
  for (const pat of obfPatterns) {
    for (const m of decoded.matchAll(pat)) {
      const normalized = m[0]
        .replace(/\s*[\[({]\s*at\s*[\])}]\s*/gi, "@")
        .replace(/\s*[\[({]\s*dot\s*[\])}]\s*/gi, ".")
        .replace(/\s+at\s+/gi, "@")
        .replace(/\s+dot\s+/gi, ".");
      if (/^[\w.+-]+@[\w.-]+\.\w{2,}$/.test(normalized)) {
        obfuscated.push(normalized);
      }
    }
  }

  return [...new Set([...raw, ...obfuscated])].filter((e) => {
    const lower = e.toLowerCase();
    if (lower.length > 60) return false;
    if (/\.(png|jpg|svg|gif|webp|css|js|woff)$/i.test(lower)) return false;
    // Filter CSS font declarations (e.g., wght@300..900, ital@0..1)
    if (/^(wght|ital|wdth|opsz|slnt)@/i.test(lower)) return false;
    // Filter hex strings that aren't real emails (e.g., Sentry DSN keys)
    if (/^[0-9a-f]{16,}@/i.test(lower)) return false;
    // Filter version strings / numeric "domains" (e.g. lodash@4.17.21 from JS bundles) — no real TLD
    if (/@[\d.]+$/.test(lower)) return false;
    return !JUNK_EMAIL_PATTERNS.some((p) => lower.includes(p));
  });
}

function classifyEmail(email: string, context: string): FoundEmail["role"] {
  const ctx = context.toLowerCase();
  const addr = email.toLowerCase();
  if (/\bmanag/i.test(ctx) || /\bmgmt\b/i.test(ctx)) return "management";
  if (/\bbook(?:ing)?\b/i.test(ctx) || /\bagent\b/i.test(ctx)) return "booking";
  if (/\bpress\b/i.test(ctx) || /\bmedia\b/i.test(ctx) || /\bpublic/i.test(ctx)) return "press";
  if (/mgmt|manage|mgt/i.test(addr)) return "management";
  if (/book/i.test(addr)) return "booking";
  if (/press|media|pr@/i.test(addr)) return "press";
  return "general";
}

// ── Helpers: URL / IG extraction ────────────────────────────

function extractInstagramHandle(text: string): string | null {
  for (const m of text.matchAll(/instagram\.com\/([a-zA-Z0-9_.]{1,30})/gi)) {
    const h = m[1].replace(/\/$/, "");
    if (!IG_IGNORE.has(h.toLowerCase())) return h;
  }
  return null;
}

function extractUrls(text: string): string[] {
  const matches = text.match(/https?:\/\/[^\s"'<>){}\]]+/gi) || [];
  return [...new Set(matches.map((u) => u.replace(/[.,;)]+$/, "")))];
}

function extractBioLink(bio: string): string | null {
  const linkInBio = bio.match(LINKTREE_URL_REGEX);
  if (linkInBio) return linkInBio[0].replace(/[.,;)]+$/, "");
  const urls = extractUrls(bio);
  for (const url of urls) {
    const lower = url.toLowerCase();
    if (
      !lower.includes("instagram.") && !lower.includes("twitter.") &&
      !lower.includes("facebook.") && !lower.includes("spotify.") &&
      !lower.includes("youtube.") && !lower.includes("tiktok.") &&
      !lower.includes("soundcloud.") && !lower.includes("apple.") &&
      !lower.includes("wikipedia.")
    ) return url;
  }
  return null;
}

function baseDomain(url: string): string {
  try { return new URL(url).origin; } catch { return url; }
}

// Helper: decode common JSON Unicode escapes found in embedded profile data
function decodeJsonText(text: string): string {
  return text
    .replace(/\\n/g, "\n").replace(/\\t/g, "\t")
    .replace(/\\u0040/g, "@").replace(/\\u0026/g, "&")
    .replace(/\\\//g, "/").replace(/\\"/g, '"');
}

// Helper: decode HTML entities in meta tag content
function decodeHtmlEntities(text: string): string {
  return text
    .replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&#x27;/g, "'")
    .replace(/\\n/g, "\n").replace(/\\u0040/g, "@");
}

// ── Phase 0: MusicBrainz ───────────────────────────────────

interface MBResult {
  instagram: string | null;
  website: string | null;
  socials: Record<string, string>;
}

async function lookupMusicBrainz(
  spotifyUrl: string,
  debug: string[]
): Promise<MBResult> {
  const result: MBResult = { instagram: null, website: null, socials: {} };

  // Step 1: Find MBID via Spotify URL
  const urlData = await fetchJson(
    `https://musicbrainz.org/ws/2/url?resource=${encodeURIComponent(spotifyUrl)}&inc=artist-rels&fmt=json`
  );

  if (!urlData) {
    debug.push("Phase 0 [MB]: lookup failed");
    return result;
  }

  const relations = urlData.relations as Array<{
    type: string;
    artist?: { id: string; name: string };
  }> | undefined;

  if (!relations?.length) {
    debug.push("Phase 0 [MB]: artist not linked in MusicBrainz");
    return result;
  }

  const mbid = relations[0]?.artist?.id;
  const mbName = relations[0]?.artist?.name;
  if (!mbid) {
    debug.push("Phase 0 [MB]: no MBID found");
    return result;
  }

  debug.push(`Phase 0 [MB]: matched "${mbName}" (${mbid})`);

  // Rate limit: MusicBrainz requires 1 req/sec
  await new Promise((r) => setTimeout(r, 1100));

  // Step 2: Get URL relations
  const artistData = await fetchJson(
    `https://musicbrainz.org/ws/2/artist/${mbid}?inc=url-rels&fmt=json`
  );

  if (!artistData) {
    debug.push("Phase 0 [MB]: failed to fetch artist details");
    return result;
  }

  const urlRels = artistData.relations as Array<{
    type: string;
    url: { resource: string };
  }> | undefined;

  if (!urlRels) return result;

  for (const rel of urlRels) {
    const url = rel.url?.resource;
    if (!url) continue;

    switch (rel.type) {
      case "social network":
        if (url.includes("instagram.com")) {
          const handle = extractInstagramHandle(url);
          if (handle) {
            result.instagram = handle;
            result.socials.instagram = `https://www.instagram.com/${handle}`;
            debug.push(`Phase 0 [MB]: Instagram @${handle} (VERIFIED)`);
          }
        } else if (url.includes("twitter.com") || url.includes("x.com")) {
          result.socials.twitter = url;
        } else if (url.includes("facebook.com")) {
          result.socials.facebook = url;
        } else if (url.includes("tiktok.com")) {
          result.socials.tiktok = url;
        }
        break;
      case "official homepage":
        result.website = url;
        result.socials.website = url;
        debug.push(`Phase 0 [MB]: website ${url} (VERIFIED)`);
        break;
    }

    // Capture additional platform URLs regardless of relation type
    if (url.includes("bandcamp.com") && !result.socials.bandcamp) {
      result.socials.bandcamp = url;
      debug.push(`Phase 0 [MB]: Bandcamp ${url} (VERIFIED)`);
    }
    if (url.includes("soundcloud.com") && !result.socials.soundcloud) {
      result.socials.soundcloud = url;
      debug.push(`Phase 0 [MB]: SoundCloud ${url} (VERIFIED)`);
    }
    if (url.includes("youtube.com") && !result.socials.youtube) {
      result.socials.youtube = url;
      debug.push(`Phase 0 [MB]: YouTube ${url} (VERIFIED)`);
    }
  }

  return result;
}

// ── Phase 1: DDG search fallback for Instagram ──────────────

async function searchInstagramDDG(
  artistName: string,
  debug: string[]
): Promise<string | null> {
  const query = encodeURIComponent(`${artistName} musician instagram`);
  const html = await safeFetch(
    `https://html.duckduckgo.com/html/?q=${query}`,
    { "User-Agent": MB_UA },
    8000
  );

  if (!html) {
    debug.push("Phase 1 [DDG]: fetch failed");
    return null;
  }

  const handle = extractInstagramHandle(html);
  if (handle) {
    debug.push(`Phase 1 [DDG]: found @${handle} (unverified)`);
    return handle;
  }

  debug.push("Phase 1 [DDG]: no Instagram found");
  return null;
}

// ── Phase 2: Multi-strategy Instagram scrape ─────────────────

interface InstagramData {
  emails: string[];
  bioLink: string | null;
  linktree: string | null;
  rawBio: string | null;
}

/**
 * DDG cache fallback — when Instagram blocks direct access, search engines
 * still have the profile indexed with bio text in their snippets.
 */
async function scrapeInstagramViaDDG(
  handle: string,
  debug: string[],
  seed: InstagramData
): Promise<InstagramData> {
  const result: InstagramData = {
    emails: [...seed.emails],
    bioLink: seed.bioLink,
    linktree: seed.linktree,
    rawBio: seed.rawBio,
  };

  const html = await safeFetch(
    `https://html.duckduckgo.com/html/?q=${encodeURIComponent(`site:instagram.com "${handle}"`)}`,
    { "User-Agent": MB_UA },
    8000
  );

  if (!html) {
    debug.push(`Phase 2 [IG @${handle} via DDG]: search failed`);
    return result;
  }

  // Extract snippets from DDG search results
  for (const m of html.matchAll(/<a[^>]*class="result__snippet"[^>]*>([\s\S]*?)<\/a>/gi)) {
    const snippet = m[1]
      .replace(/<[^>]+>/g, " ")
      .replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">")
      .replace(/&quot;/g, '"').replace(/&#39;/g, "'");

    const decoded = decodeHtmlEntities(snippet);
    const found = extractEmails(decoded);
    for (const e of found) {
      if (!result.emails.includes(e)) result.emails.push(e);
    }
    if (!result.rawBio && decoded.length > 30) {
      result.rawBio = decoded;
    }
    if (!result.bioLink) {
      const link = extractBioLink(decoded);
      if (link) {
        if (LINKTREE_DOMAINS.test(link)) {
          if (!result.linktree) result.linktree = link;
        } else {
          result.bioLink = link;
        }
      }
    }
  }

  // Full page email scan (catches emails in result titles/URLs too)
  for (const e of extractEmails(html)) {
    if (!result.emails.includes(e)) result.emails.push(e);
  }

  debug.push(`Phase 2 [IG @${handle} via DDG]: ${result.emails.length} email(s) from search cache`);
  return result;
}

// Instagram's web_profile_info JSON endpoint needs a csrftoken cookie + XHR headers — a bare
// call returns 400 "SecFetch Policy violation". Prime the cookie once from the homepage and
// reuse it across the batch. Verified working from a residential IP (2026-06-23).
let igSessionCache: { cookie: string; csrf: string } | null = null;
async function getIgSession(): Promise<{ cookie: string; csrf: string } | null> {
  if (igSessionCache) return igSessionCache;
  try {
    const home = await fetch("https://www.instagram.com/", {
      headers: { "User-Agent": UA, Accept: "text/html", "Accept-Language": "en-US,en;q=0.9" },
      signal: AbortSignal.timeout(8000),
    });
    const cookies = (home.headers.getSetCookie?.() || []).join("; ");
    const csrf = (cookies.match(/csrftoken=([^;]+)/) || [])[1] || "";
    if (cookies && csrf) {
      igSessionCache = { cookie: cookies, csrf };
      return igSessionCache;
    }
  } catch {
    /* homepage unreachable */
  }
  return null;
}

async function scrapeInstagram(
  handle: string,
  debug: string[]
): Promise<InstagramData> {
  const result: InstagramData = { emails: [], bioLink: null, linktree: null, rawBio: null };

  // ── Strategy 0: Instagram's own logged-out JSON endpoint (web_profile_info) ──
  // The 2026 unlock: the HTML profile page is login-walled, but this JSON API still returns
  // the full biography + external_url for ~all public accounts when called from a RESIDENTIAL
  // IP with the public web app-id. business_email/public_email populate only for opted-in pro
  // accounts. The bio + external_url feed the website crawl that yields the real manager wins.
  try {
    const sess = await getIgSession();
    const r = sess
      ? await fetch(
          `https://www.instagram.com/api/v1/users/web_profile_info/?username=${encodeURIComponent(handle)}`,
          {
            headers: {
              "User-Agent": UA,
              "x-ig-app-id": "936619743392459",
              "x-csrftoken": sess.csrf,
              "x-requested-with": "XMLHttpRequest",
              "x-ig-www-claim": "0",
              Cookie: sess.cookie,
              Referer: `https://www.instagram.com/${handle}/`,
              Accept: "*/*",
              "Accept-Language": "en-US,en;q=0.9",
            },
            signal: AbortSignal.timeout(8000),
          },
        )
      : null;
    if (r && r.ok) {
      const j = (await r.json()) as { data?: { user?: Record<string, unknown> } };
      const user = j?.data?.user;
      if (user) {
        const bio = typeof user.biography === "string" ? user.biography : "";
        if (bio) {
          result.rawBio = bio;
          result.emails.push(...extractEmails(bio));
          const link = extractBioLink(bio);
          if (link) {
            if (LINKTREE_DOMAINS.test(link)) result.linktree = link;
            else result.bioLink = link;
          }
        }
        const ext = typeof user.external_url === "string" ? user.external_url : null;
        if (ext && !result.bioLink && !result.linktree) {
          if (LINKTREE_DOMAINS.test(ext)) result.linktree = ext;
          else result.bioLink = ext;
        }
        for (const f of ["business_email", "public_email"] as const) {
          const v = user[f];
          if (typeof v === "string" && v.includes("@")) result.emails.push(...extractEmails(v));
        }
        result.emails = [...new Set(result.emails)];
        debug.push(`Phase 2 [IG @${handle}]: web_profile_info JSON — bio ${bio.length}c, ${result.emails.length} email(s), link=${result.bioLink || result.linktree || "none"}`);
        return result;
      }
    } else {
      debug.push(`Phase 2 [IG @${handle}]: web_profile_info ${r ? "HTTP " + r.status : "no session"} — falling back to HTML`);
    }
  } catch {
    debug.push(`Phase 2 [IG @${handle}]: web_profile_info fetch failed — falling back to HTML`);
  }

  // ── Strategy 1: Desktop browser UA ──
  let html = await safeFetch(`https://www.instagram.com/${handle}/`);

  // ── Strategy 2: Mobile UA (IG sometimes returns different/lighter page) ──
  if (!html) {
    html = await safeFetch(`https://www.instagram.com/${handle}/`, {
      "User-Agent": MOBILE_UA,
      Accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
      "Accept-Language": "en-US,en;q=0.9",
    });
  }

  if (!html) {
    debug.push(`Phase 2 [IG @${handle}]: fetch failed (desktop+mobile) — DDG cache fallback`);
    return scrapeInstagramViaDDG(handle, debug, result);
  }

  const loginWall = html.includes("loginForm") || html.includes("Log in to Instagram");
  if (loginWall) {
    debug.push(`Phase 2 [IG @${handle}]: login wall — multi-strategy extraction`);
  }

  // ── Extract from embedded JSON (gets FULL bio, not truncated) ──
  let bioFromJson: string | null = null;
  let externalUrlFromJson: string | null = null;

  // Try window._sharedData (legacy but sometimes still present)
  const sharedMatch = html.match(/window\._sharedData\s*=\s*(\{[\s\S]*?\});\s*<\/script>/);
  if (sharedMatch) {
    try {
      const sd = JSON.parse(sharedMatch[1]);
      const user = sd?.entry_data?.ProfilePage?.[0]?.graphql?.user
        ?? sd?.entry_data?.ProfilePage?.[0]?.user;
      if (user?.biography) bioFromJson = user.biography;
      if (user?.external_url) externalUrlFromJson = user.external_url;
    } catch { /* malformed JSON */ }
  }

  // Try window.__additionalDataLoaded
  if (!bioFromJson) {
    const addMatch = html.match(/window\.__additionalDataLoaded\s*\([^,]*,\s*(\{[\s\S]*?\})\s*\)/);
    if (addMatch) {
      try {
        const ad = JSON.parse(addMatch[1]);
        const user = ad?.graphql?.user ?? ad?.user;
        if (user?.biography) bioFromJson = user.biography;
        if (user?.external_url) externalUrlFromJson = user.external_url;
      } catch { /* malformed JSON */ }
    }
  }

  // Try generic "biography" field in any embedded script/JSON
  if (!bioFromJson) {
    const bioMatch = html.match(/"biography"\s*:\s*"((?:[^"\\]|\\.)*)"/);
    if (bioMatch) {
      bioFromJson = decodeJsonText(bioMatch[1]);
    }
  }

  // Try generic "external_url" field
  if (!externalUrlFromJson) {
    const extMatch = html.match(/"external_url"\s*:\s*"(https?:\/\/(?:[^"\\]|\\.)*)"/i);
    if (extMatch) {
      externalUrlFromJson = decodeJsonText(extMatch[1]);
    }
  }

  // Business/public email from profile JSON (IG business profiles have "Email" button)
  for (const field of ["business_email", "public_email"]) {
    const m = html.match(new RegExp(`"${field}"\\s*:\\s*"([^"]+@[^"]+)"`, "i"));
    if (m) {
      const email = m[1].replace(/\\u0040/g, "@");
      if (!result.emails.includes(email)) {
        result.emails.push(email);
        debug.push(`Phase 2 [IG @${handle}]: ${field} from profile JSON: ${email}`);
      }
    }
  }

  // ── Meta tags (fallback — often truncated behind login wall) ──
  const ogMatch =
    html.match(/<meta\s+(?:property|name)="og:description"\s+content="([^"]*)"/i) ||
    html.match(/<meta\s+content="([^"]*)"\s+(?:property|name)="og:description"/i);
  const descMatch =
    html.match(/<meta\s+(?:property|name)="description"\s+content="([^"]*)"/i) ||
    html.match(/<meta\s+content="([^"]*)"\s+(?:property|name)="description"/i);
  const metaBio = ogMatch?.[1] || descMatch?.[1] || "";

  // Prefer JSON bio (full text) over meta tag bio (often truncated)
  const rawBio = bioFromJson || metaBio;

  if (rawBio) {
    const decoded = decodeHtmlEntities(rawBio);
    result.rawBio = decoded;
    const bioEmails = extractEmails(decoded);
    result.emails.push(...bioEmails);
    debug.push(
      `Phase 2 [IG @${handle}]: bio via ${bioFromJson ? "embedded JSON (full text)" : "meta tag (may be truncated)"}, ${bioEmails.length} email(s)`
    );

    const link = extractBioLink(decoded);
    if (link) {
      if (LINKTREE_DOMAINS.test(link)) {
        result.linktree = link;
        debug.push(`Phase 2 [IG @${handle}]: Linktree ${link}`);
      } else {
        result.bioLink = link;
        debug.push(`Phase 2 [IG @${handle}]: bio link ${link}`);
      }
    }
  } else {
    debug.push(`Phase 2 [IG @${handle}]: no bio in JSON or meta tags`);
  }

  // Use JSON external_url if no link found yet
  if (externalUrlFromJson && !result.bioLink && !result.linktree) {
    if (LINKTREE_DOMAINS.test(externalUrlFromJson)) {
      result.linktree = externalUrlFromJson;
      debug.push(`Phase 2 [IG @${handle}]: Linktree from JSON: ${externalUrlFromJson}`);
    } else {
      result.bioLink = externalUrlFromJson;
      debug.push(`Phase 2 [IG @${handle}]: external_url from JSON: ${externalUrlFromJson}`);
    }
  }

  // Full-page email scan
  const pageEmails = extractEmails(html);
  for (const e of pageEmails) {
    if (!result.emails.includes(e)) result.emails.push(e);
  }

  // Linktree from page HTML (if not already found)
  if (!result.linktree) {
    const ltMatch = html.match(LINKTREE_URL_REGEX);
    if (ltMatch) {
      result.linktree = ltMatch[0];
      debug.push(`Phase 2 [IG @${handle}]: Linktree in HTML: ${ltMatch[0]}`);
    }
  }

  // ── DDG fallback when login wall blocked everything ──
  if (loginWall && result.emails.length === 0 && !result.rawBio) {
    debug.push(`Phase 2 [IG @${handle}]: login wall blocked all data — DDG cache fallback`);
    const ddg = await scrapeInstagramViaDDG(handle, debug, {
      emails: [], bioLink: result.bioLink, linktree: result.linktree, rawBio: null,
    });
    for (const e of ddg.emails) {
      if (!result.emails.includes(e)) result.emails.push(e);
    }
    if (!result.rawBio && ddg.rawBio) result.rawBio = ddg.rawBio;
    if (!result.bioLink && ddg.bioLink) result.bioLink = ddg.bioLink;
    if (!result.linktree && ddg.linktree) result.linktree = ddg.linktree;
  }

  debug.push(`Phase 2 [IG @${handle}]: ${result.emails.length} total email(s)`);
  return result;
}

// ── Phase 3: Website crawl ──────────────────────────────────

async function scrapeWebsite(
  websiteUrl: string,
  debug: string[]
): Promise<{ emails: { email: string; page: string; context: string }[] }> {
  const result: { emails: { email: string; page: string; context: string }[] } = { emails: [] };
  const seen = new Set<string>();
  const base = baseDomain(websiteUrl);

  const mainHtml = await safeFetch(websiteUrl);
  if (!mainHtml) {
    debug.push(`Phase 3 [Website]: could not fetch ${websiteUrl}`);
    return result;
  }

  // Helper: extract emails from a page
  function harvestEmails(html: string, pageUrl: string) {
    for (const email of extractEmails(html)) {
      if (!seen.has(email)) {
        seen.add(email);
        const idx = html.indexOf(email);
        const ctx = html.slice(Math.max(0, idx - 80), idx + email.length + 80);
        result.emails.push({ email, page: pageUrl, context: ctx });
      }
    }
    // mailto: links
    for (const m of html.match(/mailto:([^\s"'<>&?]+)/gi) || []) {
      const email = m.replace(/^mailto:/i, "");
      if (email.includes("@") && !seen.has(email)) {
        seen.add(email);
        result.emails.push({ email, page: pageUrl, context: "mailto link" });
      }
    }
  }

  harvestEmails(mainHtml, websiteUrl);

  // Build list of contact pages to try
  const contactLinks: string[] = CONTACT_PATHS.map((p) => `${base}${p}`);

  // Also find contact links in the HTML
  for (const m of mainHtml.matchAll(/<a[^>]+href="([^"]*)"[^>]*>[^<]*?(?:contact|book|press|management|mgmt)[^<]*/gi)) {
    let href = m[1];
    if (href.startsWith("/")) href = `${base}${href}`;
    if (href.startsWith("http") && !contactLinks.includes(href)) contactLinks.push(href);
  }

  // Crawl contact pages (max 5)
  const crawled = new Set<string>([websiteUrl]);
  let count = 0;
  for (const link of contactLinks) {
    if (count >= 5 || crawled.has(link)) continue;
    crawled.add(link);
    count++;
    const html = await safeFetch(link, undefined, 6000);
    if (html) harvestEmails(html, link);
  }

  debug.push(`Phase 3 [Website]: crawled ${crawled.size} page(s), ${result.emails.length} email(s)`);
  return result;
}

// ── Phase 4: Linktree ───────────────────────────────────────

async function scrapeLinktree(
  linktreeUrl: string,
  debug: string[]
): Promise<string[]> {
  const emails: string[] = [];
  const html = await safeFetch(linktreeUrl);
  if (!html) {
    debug.push(`Phase 4 [Linktree]: could not fetch ${linktreeUrl}`);
    return emails;
  }

  emails.push(...extractEmails(html));

  // Follow contact/booking links (max 3)
  const urls = extractUrls(html);
  let followed = 0;
  for (const url of urls) {
    if (followed >= 3) break;
    const lower = url.toLowerCase();
    if (
      lower.includes("contact") || lower.includes("booking") ||
      lower.includes("book") || lower.includes("press") ||
      lower.includes("management")
    ) {
      followed++;
      if (lower.startsWith("mailto:")) {
        const email = lower.replace("mailto:", "").split("?")[0];
        if (email.includes("@") && !emails.includes(email)) emails.push(email);
      } else {
        const page = await safeFetch(url, undefined, 6000);
        if (page) {
          for (const e of extractEmails(page)) {
            if (!emails.includes(e)) emails.push(e);
          }
        }
      }
    }
  }

  debug.push(`Phase 4 [Linktree]: ${emails.length} email(s)`);
  return emails;
}

// ── Phase 2.5: YouTube channel ───────────────────────────────

async function scrapeYouTubeChannel(
  ytUrl: string,
  debug: string[]
): Promise<string[]> {
  const emails: string[] = [];

  // Normalize to about page (works for @handles and /c/ and /channel/ URLs)
  const aboutUrl = ytUrl.replace(/\/$/, "") + "/about";
  const html = await safeFetch(aboutUrl, undefined, 8000, 0);
  if (!html) {
    debug.push(`Phase 2.5 [YouTube]: could not fetch ${aboutUrl}`);
    return emails;
  }

  // Extract from channel description embedded in ytInitialData JSON
  const descPatterns = [
    /"description"\s*:\s*\{\s*"simpleText"\s*:\s*"([^"]*(?:\\.[^"]*)*)"/,
    /"description"\s*:\s*"([^"]*(?:\\.[^"]*)*)"/,
  ];
  for (const pat of descPatterns) {
    const match = html.match(pat);
    if (match) {
      const desc = decodeJsonText(match[1]);
      emails.push(...extractEmails(desc));
      break;
    }
  }

  // Also scan og:description meta tag
  const ogMatch = html.match(/<meta\s+(?:property|name)="og:description"\s+content="([^"]*)"/i)
    || html.match(/<meta\s+content="([^"]*)"\s+(?:property|name)="og:description"/i);
  if (ogMatch) {
    const desc = ogMatch[1].replace(/&amp;/g, "&").replace(/&#39;/g, "'");
    emails.push(...extractEmails(desc));
  }

  // Scan visible page text for any emails
  emails.push(...extractEmails(html));

  const unique = [...new Set(emails)];
  debug.push(`Phase 2.5 [YouTube]: ${unique.length} email(s)`);
  return unique;
}

// ── Phase 2.5: Bandcamp ─────────────────────────────────────

async function scrapeBandcamp(
  artistName: string,
  bandcampUrl: string | null,
  debug: string[]
): Promise<string[]> {
  const url = bandcampUrl || `https://${artistName.toLowerCase().replace(/[^a-z0-9]/g, "")}.bandcamp.com`;
  const html = await safeFetch(url, undefined, 5000, 0);
  if (!html) {
    if (!bandcampUrl) {
      debug.push(`Phase 2.5 [Bandcamp]: no page at guessed URL`);
    } else {
      debug.push(`Phase 2.5 [Bandcamp]: could not fetch ${url}`);
    }
    return [];
  }

  const emails: string[] = [];

  // Extract from bio section (Bandcamp uses <p> with bio class or data-bio)
  const bioPatterns = [
    /<p[^>]*class="[^"]*bio[^"]*"[^>]*>([\s\S]*?)<\/p>/i,
    /<div[^>]*class="[^"]*bio[^"]*"[^>]*>([\s\S]*?)<\/div>/i,
    /<meta\s+(?:property|name)="og:description"\s+content="([^"]*)"/i,
  ];
  for (const pat of bioPatterns) {
    const match = html.match(pat);
    if (match) {
      const bio = match[1].replace(/&amp;/g, "&").replace(/&#39;/g, "'").replace(/<[^>]+>/g, " ");
      emails.push(...extractEmails(bio));
    }
  }

  // Full page scan for any emails
  emails.push(...extractEmails(html));

  const unique = [...new Set(emails)];
  debug.push(`Phase 2.5 [Bandcamp]: ${unique.length} email(s) from ${bandcampUrl ? "verified URL" : "guessed URL"}`);
  return unique;
}

// ── Phase 2.5: SoundCloud ───────────────────────────────────

async function scrapeSoundCloud(
  scUrl: string,
  debug: string[]
): Promise<string[]> {
  const html = await safeFetch(scUrl, undefined, 6000, 0);
  if (!html) {
    debug.push(`Phase 2.5 [SoundCloud]: could not fetch ${scUrl}`);
    return [];
  }

  const emails: string[] = [];

  // og:description often contains the bio text
  const ogMatch = html.match(/<meta\s+(?:property|name)="og:description"\s+content="([^"]*)"/i)
    || html.match(/<meta\s+content="([^"]*)"\s+(?:property|name)="og:description"/i);
  if (ogMatch) {
    const desc = ogMatch[1].replace(/&amp;/g, "&").replace(/&#39;/g, "'");
    emails.push(...extractEmails(desc));
  }

  // JSON-LD structured data often has description
  const jsonLdMatch = html.match(/<script[^>]*type="application\/ld\+json"[^>]*>([\s\S]*?)<\/script>/i);
  if (jsonLdMatch) {
    try {
      const ld = JSON.parse(jsonLdMatch[1]);
      if (ld.description) emails.push(...extractEmails(ld.description));
    } catch {
      // malformed JSON-LD
    }
  }

  // Full page scan
  emails.push(...extractEmails(html));

  const unique = [...new Set(emails)];
  debug.push(`Phase 2.5 [SoundCloud]: ${unique.length} email(s)`);
  return unique;
}

// ── Phase 2.5: TikTok ───────────────────────────────────────

async function scrapeTikTok(
  tiktokUrl: string,
  debug: string[]
): Promise<string[]> {
  const emails: string[] = [];

  // TikTok serves more data to mobile UAs
  const html = await safeFetch(tiktokUrl, {
    "User-Agent": MOBILE_UA,
    Accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
    "Accept-Language": "en-US,en;q=0.9",
  }, 8000, 1);

  if (!html) {
    debug.push(`Phase 2.5 [TikTok]: could not fetch ${tiktokUrl}`);
    return emails;
  }

  // TikTok embeds profile data in hydration scripts
  const statePatterns = [
    /<script[^>]*id="__UNIVERSAL_DATA_FOR_REHYDRATION__"[^>]*>([\s\S]*?)<\/script>/i,
    /<script[^>]*id="SIGI_STATE"[^>]*>([\s\S]*?)<\/script>/i,
  ];

  for (const pat of statePatterns) {
    const match = html.match(pat);
    if (match) {
      try {
        const data = JSON.parse(match[1]);
        // Navigate various TikTok JSON structures to find user bio (signature)
        let bio: string | undefined;

        // Structure 1: __DEFAULT_SCOPE__["webapp.user-detail"]
        const userDetail = data?.__DEFAULT_SCOPE__?.["webapp.user-detail"];
        if (userDetail?.userInfo?.user?.signature) {
          bio = userDetail.userInfo.user.signature;
        }

        // Structure 2: UserModule.users (keyed by username)
        if (!bio && data?.UserModule?.users) {
          const users = data.UserModule.users;
          const firstUser = Object.values(users)[0] as Record<string, unknown> | undefined;
          if (firstUser?.signature) bio = firstUser.signature as string;
        }

        if (bio) {
          const decoded = decodeJsonText(bio);
          emails.push(...extractEmails(decoded));
        }
      } catch { /* malformed JSON */ }
      break;
    }
  }

  // og:description meta tag
  const ogMatch = html.match(/<meta\s+(?:property|name)="og:description"\s+content="([^"]*)"/i)
    || html.match(/<meta\s+content="([^"]*)"\s+(?:property|name)="og:description"/i);
  if (ogMatch) {
    const desc = ogMatch[1].replace(/&amp;/g, "&").replace(/&#39;/g, "'");
    emails.push(...extractEmails(desc));
  }

  // description meta tag (TikTok sometimes uses this instead of og:)
  const descMatch = html.match(/<meta\s+(?:property|name)="description"\s+content="([^"]*)"/i)
    || html.match(/<meta\s+content="([^"]*)"\s+(?:property|name)="description"/i);
  if (descMatch) {
    const desc = descMatch[1].replace(/&amp;/g, "&").replace(/&#39;/g, "'");
    emails.push(...extractEmails(desc));
  }

  // Generic JSON bio field (signature is TikTok's term for bio)
  const sigMatch = html.match(/"signature"\s*:\s*"((?:[^"\\]|\\.)*)"/);
  if (sigMatch) {
    const decoded = decodeJsonText(sigMatch[1]);
    emails.push(...extractEmails(decoded));
  }

  // Full page scan
  emails.push(...extractEmails(html));

  const unique = [...new Set(emails)];
  debug.push(`Phase 2.5 [TikTok]: ${unique.length} email(s)`);
  return unique;
}

// ── Phase 2.5: Twitter / X ──────────────────────────────────

async function scrapeTwitter(
  twitterUrl: string,
  debug: string[]
): Promise<string[]> {
  const emails: string[] = [];

  // Twitter/X is aggressive about blocking — try direct fetch
  const html = await safeFetch(twitterUrl, undefined, 6000, 0);

  if (!html) {
    debug.push(`Phase 2.5 [Twitter/X]: could not fetch ${twitterUrl} (likely blocked)`);
    return emails;
  }

  // og:description often has the bio
  const ogMatch = html.match(/<meta\s+(?:property|name)="og:description"\s+content="([^"]*)"/i)
    || html.match(/<meta\s+content="([^"]*)"\s+(?:property|name)="og:description"/i);
  if (ogMatch) {
    const desc = ogMatch[1].replace(/&amp;/g, "&").replace(/&#39;/g, "'");
    emails.push(...extractEmails(desc));
  }

  // description meta tag
  const descMatch = html.match(/<meta\s+(?:property|name)="description"\s+content="([^"]*)"/i)
    || html.match(/<meta\s+content="([^"]*)"\s+(?:property|name)="description"/i);
  if (descMatch) {
    const desc = descMatch[1].replace(/&amp;/g, "&").replace(/&#39;/g, "'");
    emails.push(...extractEmails(desc));
  }

  // Embedded JSON bio (Twitter embeds user data in scripts)
  const bioMatch = html.match(/"description"\s*:\s*"((?:[^"\\]|\\.)*)"/);
  if (bioMatch) {
    const bio = decodeJsonText(bioMatch[1]);
    emails.push(...extractEmails(bio));
  }

  // Full page scan
  emails.push(...extractEmails(html));

  const unique = [...new Set(emails)];
  debug.push(`Phase 2.5 [Twitter/X]: ${unique.length} email(s)`);
  return unique;
}

// ── Phase 4.7: Web search email sweep ───────────────────────
// A human expert would Google "[artist] booking email" — this does that.

async function searchEmailsDDG(
  artistName: string,
  debug: string[]
): Promise<FoundEmail[]> {
  const found: FoundEmail[] = [];
  const seenEmails = new Set<string>();

  const queries = [
    `"${artistName}" booking email contact music`,
    `"${artistName}" management email`,
  ];

  for (const q of queries) {
    const html = await safeFetch(
      `https://html.duckduckgo.com/html/?q=${encodeURIComponent(q)}`,
      { "User-Agent": MB_UA },
      8000
    );

    if (!html) continue;

    // Extract emails directly from search result snippets
    for (const email of extractEmails(html)) {
      if (!seenEmails.has(email.toLowerCase())) {
        seenEmails.add(email.toLowerCase());
        found.push({
          email,
          role: classifyEmail(email, q),
          sourceLabel: `Web search ("${q.length > 50 ? q.substring(0, 47) + "..." : q}")`,
          verified: false,
        });
      }
    }

    // Extract top 3 non-social result URLs and follow them
    const urlMatches = [...html.matchAll(/href="[^"]*[?&]uddg=([^&"]+)/gi)];
    const resultUrls = urlMatches
      .map((m) => {
        try { return decodeURIComponent(m[1].replace(/&amp;/g, "&")); } catch { return null; }
      })
      .filter((url): url is string => {
        if (!url || !url.startsWith("http")) return false;
        const lower = url.toLowerCase();
        return !lower.includes("instagram.com") && !lower.includes("spotify.com") &&
          !lower.includes("tiktok.com") && !lower.includes("youtube.com") &&
          !lower.includes("facebook.com") && !lower.includes("twitter.com") &&
          !lower.includes("x.com") && !lower.includes("duckduckgo.com") &&
          !lower.includes("wikipedia.org") && !lower.includes("reddit.com");
      })
      .slice(0, 3);

    for (const url of resultUrls) {
      const page = await safeFetch(url, undefined, 5000, 0);
      if (page) {
        for (const email of extractEmails(page)) {
          if (!seenEmails.has(email.toLowerCase())) {
            seenEmails.add(email.toLowerCase());
            let hostname = "";
            try { hostname = new URL(url).hostname; } catch { hostname = url; }
            const context = page.slice(
              Math.max(0, page.indexOf(email) - 100),
              page.indexOf(email) + email.length + 100
            );
            found.push({
              email,
              role: classifyEmail(email, context),
              sourceLabel: `Web search result (${hostname})`,
              verified: false,
            });
          }
        }
      }
    }

    // Rate limit between DDG searches
    await new Promise((r) => setTimeout(r, 1000));
  }

  debug.push(`Phase 4.7 [Web search]: ${found.length} email(s) from ${queries.length} searches`);
  return found;
}

// ── Phase 5: Relevance scoring + compile ─────────────────────

function scoreRelevance(
  email: string,
  role: FoundEmail["role"],
  sourceLabel: string,
  verified: boolean,
  sourceCount: number
): number {
  let score = 0;

  // ── Role (0-40): how likely this person makes sync/publishing decisions
  const roleScores = { management: 40, booking: 25, press: 15, general: 10 };
  score += roleScores[role];

  // ── Confidence (0-30): how sure are we this email is real
  if (verified || sourceCount >= 3) score += 30;
  else if (sourceCount >= 2) score += 25;
  else if (verified) score += 20;
  else if (sourceLabel.includes("Pattern guess")) score += 3;
  else if (sourceLabel.includes("guessed URL")) score += 5;
  else score += 15; // single unverified source

  // ── Source quality (0-20): where we found it
  const src = sourceLabel.toLowerCase();
  if (src.includes("verified") && src.includes("website")) score += 20;
  else if (src.includes("verified via musicbrainz")) score += 17;
  else if (src.includes("instagram") && src.includes("verified")) score += 15;
  else if (src.includes("website")) score += 14;
  else if (src.includes("instagram")) score += 11;
  else if (src.includes("linktree") && src.includes("verified")) score += 12;
  else if (src.includes("youtube") || src.includes("bandcamp") || src.includes("soundcloud")) score += 10;
  else if (src.includes("tiktok")) score += 10;
  else if (src.includes("twitter")) score += 10;
  else if (src.includes("linktree")) score += 8;
  else if (src.includes("web search result")) score += 8;
  else if (src.includes("web search")) score += 7;
  else if (src.includes("pattern guess")) score += 3;
  else score += 6;

  // ── Email pattern (0-10): does it look like a real person/role address
  const addr = email.toLowerCase();
  const local = addr.split("@")[0];
  if (/mgmt|manage|booking|sync|licens/i.test(local)) score += 10;
  else if (/^[a-z]+\.[a-z]+@/i.test(addr)) score += 9; // firstname.lastname
  else if (/^[a-z]+@(?!gmail|yahoo|hotmail|outlook)/i.test(addr)) score += 7; // name@customdomain
  else if (/^(info|contact|hello|team)@/i.test(addr)) score += 5;
  else if (/@gmail\.com|@yahoo\.com|@hotmail\.com/i.test(addr)) score += 6; // personal email = real person
  else score += 3;

  return Math.min(100, score);
}

function compileResults(
  artistName: string,
  allEmails: FoundEmail[],
  instagram: string | null,
  website: string | null,
  socials: Record<string, string>,
  debug: string[]
): ContactFinderResult {
  // Cross-source counting: track how many distinct sources found each email
  const sourceCountMap = new Map<string, Set<string>>();
  for (const e of allEmails) {
    const key = e.email.toLowerCase();
    if (!sourceCountMap.has(key)) sourceCountMap.set(key, new Set());
    const category = e.sourceLabel.split(" ")[0];
    sourceCountMap.get(key)!.add(category);
  }

  const seen = new Set<string>();
  const unique: FoundEmail[] = [];
  for (const e of allEmails) {
    const key = e.email.toLowerCase();
    if (!seen.has(key)) { seen.add(key); unique.push(e); }
  }

  const candidates: ContactCandidate[] = unique.map((e) => {
    const key = e.email.toLowerCase();
    const sourceCount = sourceCountMap.get(key)?.size || 1;
    const isPatternGuess = e.sourceLabel.includes("Pattern guess");
    const isGuessedUrl = e.sourceLabel.includes("guessed URL");

    let confidence: "high" | "medium" | "low";
    if (e.verified || sourceCount >= 2) {
      confidence = "high";
    } else if (isPatternGuess || isGuessedUrl) {
      confidence = "low";
    } else {
      confidence = "medium";
    }

    const relevance = scoreRelevance(e.email, e.role, e.sourceLabel, e.verified, sourceCount);

    return {
      email: e.email,
      name: e.name ?? null,
      role: e.role,
      source: sourceCount >= 2
        ? `${e.sourceLabel} (+${sourceCount - 1} other source${sourceCount > 2 ? "s" : ""})`
        : e.sourceLabel,
      confidence,
      relevance,
    };
  });

  // Sort by relevance score descending — best contact first
  candidates.sort((a, b) => b.relevance - a.relevance);

  if (candidates.length > 0) {
    debug.push(`RESULT: ${candidates.length} contact(s) found — top: ${candidates[0].email} (${candidates[0].relevance}%)`);
  } else if (instagram) {
    debug.push(`RESULT: No email — Instagram: ${instagram}`);
  } else {
    debug.push("RESULT: No email or Instagram — MANUAL LOOKUP NEEDED");
  }

  return { artist_name: artistName, candidates, instagram, website, socials, debug };
}

// ── Main orchestrator ───────────────────────────────────────

export async function findContacts(
  artistName: string,
  opts?: {
    spotifyUrl?: string;
    website?: string;
    socials?: Record<string, string>;
  }
): Promise<ContactFinderResult> {
  // Cache: a found lead returns instantly + identically on re-run (kills run-to-run variance).
  // Only successes are ever cached (see finder-cache), so a not-yet-found lead always retries live.
  const ckey = cacheKey(artistName, opts?.spotifyUrl);
  const cached = getCached<ContactFinderResult>(ckey);
  if (cached) return cached;

  const debug: string[] = [];
  const allEmails: FoundEmail[] = [];
  const socials: Record<string, string> = { ...(opts?.socials || {}) };
  const mbVerifiedKeys = new Set<string>(); // Track which socials came from MusicBrainz
  let instagram: string | null = null;
  let website: string | null = opts?.website || null;
  let igVerified = false;

  // ── Phase 0: MusicBrainz ─────────────────────────────────
  if (opts?.spotifyUrl) {
    const mb = await lookupMusicBrainz(opts.spotifyUrl, debug);
    if (mb.instagram) {
      instagram = `https://www.instagram.com/${mb.instagram}`;
      socials.instagram = instagram;
      igVerified = true;
    }
    if (mb.website && !website) {
      website = mb.website;
    }
    Object.assign(socials, mb.socials);
    for (const key of Object.keys(mb.socials)) mbVerifiedKeys.add(key);
  }

  // ── Phase 1: DDG fallback for Instagram ───────────────────
  if (!instagram) {
    // Check pre-supplied socials
    const preIg = socials.instagram ? extractInstagramHandle(socials.instagram) : null;
    if (preIg) {
      instagram = `https://www.instagram.com/${preIg}`;
      igVerified = false; // from socials, not verified chain
      debug.push(`Pre-supplied Instagram: @${preIg}`);
    } else {
      const ddgHandle = await searchInstagramDDG(artistName, debug);
      if (ddgHandle) {
        instagram = `https://www.instagram.com/${ddgHandle}`;
        socials.instagram = instagram;
        igVerified = false;
      }
    }
  }

  // ── Phase 2: Multi-strategy Instagram scrape ─────────────
  let igData: InstagramData | null = null;
  const igHandle = instagram ? extractInstagramHandle(instagram) : null;

  if (igHandle) {
    igData = await scrapeInstagram(igHandle, debug);

    const label = igVerified
      ? `Instagram bio (@${igHandle}) — verified via MusicBrainz`
      : `Instagram bio (@${igHandle}) — via search`;

    for (const email of igData.emails) {
      allEmails.push({
        email,
        role: classifyEmail(email, igData.rawBio || ""),
        sourceLabel: label,
        verified: igVerified,
      });
    }

    if (igData.bioLink && !website) {
      website = igData.bioLink;
      debug.push(`Website from IG bio: ${website}`);
    }
  }

  // ── Phase 2.5: Additional social profiles (parallel) ────────
  type Phase25Result = { source: string; emails: string[]; verified: boolean; context: string };
  const phase25: Array<Promise<Phase25Result>> = [];

  const ytUrl = socials.youtube;
  if (ytUrl) {
    phase25.push(
      scrapeYouTubeChannel(ytUrl, debug).then((emails) => ({
        source: `YouTube channel — ${mbVerifiedKeys.has("youtube") ? "verified via MusicBrainz" : "social profile"}`,
        emails, verified: mbVerifiedKeys.has("youtube"), context: "youtube business inquiry",
      }))
    );
  }

  const bcUrl = socials.bandcamp || null;
  phase25.push(
    scrapeBandcamp(artistName, bcUrl, debug).then((emails) => ({
      source: bcUrl
        ? `Bandcamp (${bcUrl}) — ${mbVerifiedKeys.has("bandcamp") ? "verified via MusicBrainz" : "social profile"}`
        : `Bandcamp (guessed URL)`,
      emails, verified: mbVerifiedKeys.has("bandcamp"), context: "bandcamp contact",
    }))
  );

  const scUrl = socials.soundcloud;
  if (scUrl) {
    phase25.push(
      scrapeSoundCloud(scUrl, debug).then((emails) => ({
        source: `SoundCloud (${scUrl}) — ${mbVerifiedKeys.has("soundcloud") ? "verified via MusicBrainz" : "social profile"}`,
        emails, verified: mbVerifiedKeys.has("soundcloud"), context: "soundcloud contact",
      }))
    );
  }

  // TikTok (many modern artists put booking email in TikTok bio)
  const ttUrl = socials.tiktok;
  if (ttUrl) {
    phase25.push(
      scrapeTikTok(ttUrl, debug).then((emails) => ({
        source: `TikTok — ${mbVerifiedKeys.has("tiktok") ? "verified via MusicBrainz" : "social profile"}`,
        emails, verified: mbVerifiedKeys.has("tiktok"), context: "tiktok contact",
      }))
    );
  }

  // Twitter / X
  const twUrl = socials.twitter;
  if (twUrl) {
    phase25.push(
      scrapeTwitter(twUrl, debug).then((emails) => ({
        source: `Twitter/X — ${mbVerifiedKeys.has("twitter") ? "verified via MusicBrainz" : "social profile"}`,
        emails, verified: mbVerifiedKeys.has("twitter"), context: "twitter contact",
      }))
    );
  }

  const phase25Results = await Promise.allSettled(phase25);
  for (const result of phase25Results) {
    if (result.status === "fulfilled") {
      for (const email of result.value.emails) {
        allEmails.push({
          email,
          role: classifyEmail(email, result.value.context),
          sourceLabel: result.value.source,
          verified: result.value.verified,
        });
      }
    }
  }

  // ── Phase 3: Website crawl ────────────────────────────────
  if (website) {
    const siteData = await scrapeWebsite(website, debug);
    const siteVerified = igVerified || !!opts?.website;

    const siteLabel = siteVerified
      ? `Artist website (${baseDomain(website)}) — verified chain`
      : `Artist website (${baseDomain(website)})`;

    for (const { email, context } of siteData.emails) {
      allEmails.push({
        email,
        role: classifyEmail(email, context),
        sourceLabel: siteLabel,
        verified: siteVerified,
      });
    }
    socials.website = website;
  }

  // ── Phase 4: Linktree ─────────────────────────────────────
  if (igData?.linktree) {
    const ltEmails = await scrapeLinktree(igData.linktree, debug);
    const ltLabel = igVerified
      ? `Linktree — verified chain`
      : `Linktree`;

    for (const email of ltEmails) {
      allEmails.push({
        email,
        role: classifyEmail(email, "linktree"),
        sourceLabel: ltLabel,
        verified: igVerified,
      });
    }
  }

  // Keep hunting for a DECISION-MAKER (management/booking) even if we already have a
  // generic email — one stray general@/info@ must not short-circuit the phases most
  // likely to surface the person who signs the deal (audit finding #7). Pattern guesses
  // do NOT count as a real decision-maker, so they can't suppress the web-search sweep.
  const hasDecisionMaker = () =>
    allEmails.some(
      (e) =>
        (e.role === "management" || e.role === "booking") &&
        !e.sourceLabel.includes("Pattern guess"),
    );

  // ── Phase 4.5: Domain email pattern guessing (fallback) ────
  if (website && !hasDecisionMaker()) {
    let domain: string | null = null;
    try {
      domain = new URL(website).hostname.replace(/^www\./, "");
    } catch { /* invalid URL */ }

    if (domain) {
      const hasMx = await domainHasMX(domain);
      if (hasMx) {
        for (const prefix of MUSIC_EMAIL_PREFIXES) {
          allEmails.push({
            email: `${prefix}@${domain}`,
            role: classifyEmail(`${prefix}@${domain}`, prefix),
            sourceLabel: `Pattern guess (${prefix}@${domain}) — MX verified`,
            verified: false,
          });
        }
        debug.push(`Phase 4.5 [Pattern]: MX valid for ${domain} — ${MUSIC_EMAIL_PREFIXES.length} candidates generated`);
      } else {
        debug.push(`Phase 4.5 [Pattern]: ${domain} has no MX records — skipping`);
      }
    }
  }

  // ── Phase 4.7: Web search email sweep ─────────────────────
  // Like a human expert Googling "[artist] booking email" — catches anything
  // missed by direct scraping (blocked pages, unlisted contact pages, etc.)
  if (!hasDecisionMaker()) {
    const webEmails = await searchEmailsDDG(artistName, debug);
    allEmails.push(...webEmails);
  }

  // ── Phase 4.8: LLM re-classification (local Ollama) — upgrade roles + NAME the decision-maker ──
  // Runs over the IG bio (now recoverable via web_profile_info). Labels each found email's role
  // and pulls the manager's name when the bio states it. Graceful: no Ollama → roles stay as regex.
  if (allEmails.length > 0 && igData?.rawBio) {
    const uniqueEmails = [...new Set(allEmails.map((e) => e.email))];
    const llm = await llmClassifyContacts(igData.rawBio, uniqueEmails);
    if (llm && llm.length) {
      const byEmail = new Map(llm.map((c) => [c.email.toLowerCase(), c]));
      let upgraded = 0;
      for (const e of allEmails) {
        const c = byEmail.get(e.email.toLowerCase());
        if (c) {
          e.role = c.role;
          if (c.name) e.name = c.name;
          upgraded++;
        }
      }
      debug.push(`Phase 4.8 [LLM]: re-classified ${upgraded} contact(s) from bio via ${process.env.OLLAMA_MODEL || "llama3.2:3b"}`);
    }
  }

  // ── Phase 5: Compile ──────────────────────────────────────
  const result = compileResults(artistName, allEmails, instagram, website, socials, debug);
  if (result.candidates.length > 0) setCached(ckey, result); // cache successes only — never freeze an empty/blocked result
  return result;
}
