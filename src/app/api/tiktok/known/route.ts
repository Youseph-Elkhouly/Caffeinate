import { pinnedTikToks, storedTikToks, type FoundVideo } from "@/lib/tiktok-search";

// The TikToks already on file (hand-picked or from the bulk scrape) for many cafes at once, so the feed can
// start from one quick request. Cafes left out of the answer have nothing on file and need a live search.
export async function POST(request: Request) {
  const body = (await request.json().catch(() => null)) as { cafes?: { id: number; name: string }[] } | null;
  const videos: Record<string, FoundVideo[]> = {};
  for (const { id, name } of (body?.cafes ?? []).slice(0, 100)) {
    const known = (name && pinnedTikToks(name)) || storedTikToks(String(id));
    if (known) videos[id] = known;
  }
  return Response.json({ videos });
}
