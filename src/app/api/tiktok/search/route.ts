import { pinnedTikToks, searchTikToks, storedTikToks } from "@/lib/tiktok-search";

// Finds public TikToks about a cafe: hand-picked ones first, then the bulk scrape, then a live search by
// name and city (and street, for chains with many locations).
export async function GET(request: Request) {
  const { searchParams } = new URL(request.url);
  const id = searchParams.get("id")?.trim();
  const name = searchParams.get("name")?.trim();
  const street = searchParams.get("street")?.trim() || null;
  const city = searchParams.get("city")?.trim() || null;
  const key = process.env.SERPER_API_KEY;
  if (!name) return Response.json({ videos: [] }, { status: 400 });
  const known = pinnedTikToks(name) ?? (id ? storedTikToks(id) : null);
  if (known) return Response.json({ videos: known });
  if (!key) return Response.json({ videos: [], reason: "no-key" });

  try {
    return Response.json({ videos: await searchTikToks(name, street, city, key) });
  } catch (e) {
    console.error(e);
    const reason = e instanceof Error && e.message === "out-of-credits" ? "out-of-credits" : "search-failed";
    return Response.json({ videos: [], reason });
  }
}
