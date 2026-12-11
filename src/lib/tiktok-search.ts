import { cacheLife } from "next/cache";
import { findTikToks, type FoundVideo } from "./tiktok-core";
import scraped from "@/data/tiktoks.json";

export { pinnedTikToks, type FoundVideo } from "./tiktok-core";

// Every cafe's TikToks, found ahead of time by scripts/scrape-tiktoks.mjs and keyed by cafe id. A cafe listed
// with no videos was searched and has none, so it needs no live search either.
const stored = scraped as Record<string, FoundVideo[]>;
export function storedTikToks(cafeId: string): FoundVideo[] | null {
  return Object.hasOwn(stored, cafeId) ? stored[cafeId] : null;
}

// Live search for cafes the scrape hasn't covered (added since it ran). Cached for a day per cafe; failures
// throw so they are never cached.
export async function searchTikToks(name: string, street: string | null, city: string | null, key: string): Promise<FoundVideo[]> {
  "use cache";
  cacheLife("days");
  return findTikToks(name, street, key, false, city);
}
