import { cafeById } from "@/lib/cafe-lookup";
import { fallbackTikToks, pinnedTikToks, searchTikToks, storedTikToks } from "@/lib/tiktok-search";

// Answers are kept at Vercel's edge for a month (until the next deploy), so a repeat look at a cafe comes back
// without reaching the server. Failed searches send no such header, so they are never kept.
const CDN_CACHE = { "Cache-Control": "public, s-maxage=2592000, stale-while-revalidate=2592000" };
// The backup's answers carry TikTok thumbnails that expire after a few days, so they're kept for a day.
const CDN_CACHE_BACKUP = { "Cache-Control": "public, s-maxage=86400, stale-while-revalidate=86400" };

// When Serper can't answer (out of credits, no key, or down), searches go to the backup on the home server on
// their own. Null when the backup isn't set up or fails too, so the caller reports Serper's problem instead.
async function backup(name: string, street: string | null, city: string | null) {
  try {
    return Response.json({ videos: await fallbackTikToks(name, street, city) }, { headers: CDN_CACHE_BACKUP });
  } catch (e) {
    if (!(e instanceof Error && e.message === "no-fallback")) console.error(e);
    return null;
  }
}

// Finds public TikToks about a cafe: hand-picked ones first, then the bulk scrape, then a live search by
// name and city (and street, for chains with many locations): Serper, or the backup whenever Serper can't answer.
// The cafe is looked up by id, so a search can only be about a real cafe: each costs a credit at most once a month.
export async function GET(request: Request) {
  const { searchParams } = new URL(request.url);
  const cafe = await cafeById(searchParams.get("id"));
  if (!cafe) return Response.json({ videos: [] }, { status: 400 });
  const id = String(cafe.id);
  const { name, city } = cafe;
  // The browser says whether to narrow a chain's search to its street. It's honoured only when it matches the
  // cafe's own address, so each cafe has just two possible searches.
  const ownStreet = cafe.address?.replace(/^[\d\s-]+/, "") || null;
  const street = searchParams.get("street")?.trim() === ownStreet ? ownStreet : null;
  const key = process.env.SERPER_API_KEY;
  const known = pinnedTikToks(name) ?? storedTikToks(id);
  if (known) return Response.json({ videos: known }, { headers: CDN_CACHE });
  if (!key) return (await backup(name, street, city)) ?? Response.json({ videos: [], reason: "no-key" });

  try {
    return Response.json({ videos: await searchTikToks(name, street, city, key) }, { headers: CDN_CACHE });
  } catch (e) {
    console.error(e);
    const reason = e instanceof Error && e.message === "out-of-credits" ? "out-of-credits" : "search-failed";
    return (await backup(name, street, city)) ?? Response.json({ videos: [], reason });
  }
}
