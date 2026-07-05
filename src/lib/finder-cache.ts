/**
 * Contact-finder result cache — the #1 variance-killer (verdict 2026-06-23).
 *
 * The finder scrapes live sites that block intermittently, so the SAME lead yields different
 * results run-to-run. Caching SUCCESSFUL results makes found leads deterministic (identical +
 * instant on re-run) and protects the ~200 req/hr IG limit. We deliberately cache ONLY
 * successes — never an empty/blocked result — so a soft-fail is never frozen as "no contact"
 * (a not-yet-found lead always retries live until it succeeds).
 *
 * Local JSON file (Jacob runs from his residential box). Writes are best-effort; if the FS is
 * read-only (e.g. a serverless deploy) it degrades to no-cache, never throws.
 */
import { readFileSync, writeFileSync, existsSync, mkdirSync } from "node:fs";
import { dirname } from "node:path";

const CACHE_PATH = process.env.CONTACT_CACHE_PATH || ".cache/contacts.json";
const TTL_MS = (Number(process.env.CONTACT_CACHE_TTL_DAYS) || 45) * 86_400_000;

interface CacheEntry { ts: number; result: unknown }
let mem: Record<string, CacheEntry> | null = null;

function load(): Record<string, CacheEntry> {
  if (mem) return mem;
  try {
    mem = existsSync(CACHE_PATH) ? (JSON.parse(readFileSync(CACHE_PATH, "utf8")) as Record<string, CacheEntry>) : {};
  } catch {
    mem = {};
  }
  return mem;
}

function persist(): void {
  try {
    mkdirSync(dirname(CACHE_PATH), { recursive: true });
    writeFileSync(CACHE_PATH, JSON.stringify(mem));
  } catch {
    /* read-only FS → no-cache, never throw */
  }
}

/** Stable key for a lead. Spotify URL preferred (canonical); else normalized name. */
export function cacheKey(artistName: string, spotifyUrl?: string): string {
  return (spotifyUrl || artistName || "").toLowerCase().trim();
}

/** Pure TTL check — extracted so it's unit-testable without faking the clock. */
export function isExpired(ts: number, nowMs: number, ttlMs: number = TTL_MS): boolean {
  return nowMs - ts > ttlMs;
}

export function getCached<T>(key: string, nowMs: number = Date.now()): T | null {
  if (!key) return null;
  const e = load()[key];
  if (!e) return null;
  if (isExpired(e.ts, nowMs)) return null;
  return e.result as T;
}

export function setCached(key: string, result: unknown, nowMs: number = Date.now()): void {
  if (!key) return;
  load()[key] = { ts: nowMs, result };
  persist();
}

/**
 * Soft-fail detection — distinguishes a transient anti-bot block (RETRY, don't cache)
 * from a genuine empty result. Anti-bot increasingly returns 200-OK with degraded/empty
 * content rather than a 4xx, so we inspect the body, not just the status.
 */
export function isSoftFail(status: number, body: string): boolean {
  if ([401, 403, 408, 425, 429, 503].includes(status) || status >= 500) return true;
  const b = (body || "").toLowerCase();
  if (status === 200 && !b.trim()) return true; // empty 200 = degraded/blocked
  return /captcha|cloudflare|attention required|access denied|are you a robot|unusual traffic|rate.?limit|please wait a moment|bot detection|temporarily blocked|sec-?fetch policy/i.test(b);
}
