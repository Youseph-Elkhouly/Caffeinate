import { cacheLife } from "next/cache";
import { fallbackQuery, findTikToks, fromFallback, type FallbackVideo, type FoundVideo } from "./tiktok-core";
import scraped from "@/data/tiktoks.json";

export { pinnedTikToks, type FoundVideo } from "./tiktok-core";

// Every cafe's TikToks, found ahead of time by scripts/scrape-tiktoks.mjs and keyed by cafe id. A cafe listed
// with no videos was searched and has none, so it needs no live search either.
const stored = scraped as Record<string, FoundVideo[]>;
export function storedTikToks(cafeId: string): FoundVideo[] | null {
  return Object.hasOwn(stored, cafeId) ? stored[cafeId] : null;
}

// Live search for cafes the scrape hasn't covered (chains, and cafes added since it ran). Kept in the platform's
// shared cache, so each cafe is searched once for everyone rather than once per server instance: a search takes
// seconds and costs a Serper credit. The answer is reused for a month, then refreshed the next time someone looks
// (at most one credit per cafe a month), and dropped after a year unused. Failures throw so they are never cached.
export async function searchTikToks(name: string, street: string | null, city: string | null, key: string): Promise<FoundVideo[]> {
  "use cache: remote";
  cacheLife("max");
  return findTikToks(name, street, key, false, city);
}

// The backup search on the home server (services/tiktok-fallback), for once Serper's credits run out. Also kept in
// the shared cache, but refreshed daily: its thumbnails are TikTok links that expire after a few days.
// Throws when the backup isn't set up or doesn't answer, so a failure is never cached.
export async function fallbackTikToks(name: string, street: string | null, city: string | null): Promise<FoundVideo[]> {
  "use cache: remote";
  cacheLife("days");
  const url = process.env.TIKTOK_FALLBACK_URL;
  const secret = process.env.TIKTOK_FALLBACK_SECRET;
  if (!url || !secret) throw new Error("no-fallback");
  const { q, tags } = fallbackQuery(name, street, city);
  const params = new URLSearchParams({ q });
  for (const t of tags) params.append("tag", t);
  // The service handles one search at a time and spaces out its calls to TikTok, so a queue can take a while.
  const res = await fetch(`${url.replace(/\/$/, "")}/search?${params}`, {
    headers: { Authorization: `Bearer ${secret}` },
    signal: AbortSignal.timeout(60_000),
  });
  if (!res.ok) throw new Error(`Fallback ${res.status}: ${await res.text()}`);
  const { videos } = (await res.json()) as { videos: FallbackVideo[] };
  return fromFallback(videos, name, street, city);
}
