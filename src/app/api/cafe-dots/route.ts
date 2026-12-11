import { cacheLife } from "next/cache";

// Every cafe in Canada as [lng, lat, opening_hours, province], so the zoomed-out map can show where cafes are,
// coloured by whether they're open, without loading each one's details. Cached for an hour per cafe count, so
// importing cafes shows up straight away; the detailed cafes load by area once you zoom in.
type Dot = [number, number, string | null, string | null];
// `count` is only part of the cache key: a new count means cafes were imported, so the cached list is stale.
// eslint-disable-next-line @typescript-eslint/no-unused-vars
async function allCafeDots(count: number): Promise<Dot[]> {
  "use cache";
  cacheLife("hours");
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY!;
  const dots: Dot[] = [];
  for (let from = 0; ; from += 1000) {
    const res = await fetch(`${url}/rest/v1/cafes?select=lat,lng,opening_hours,province&order=id&offset=${from}&limit=1000`, {
      headers: { apikey: key },
    });
    if (!res.ok) throw new Error(`Supabase ${res.status}`);
    const page = (await res.json()) as { lat: number; lng: number; opening_hours: string | null; province: string | null }[];
    for (const c of page)
      dots.push([Math.round(c.lng * 1e4) / 1e4, Math.round(c.lat * 1e4) / 1e4, c.opening_hours, c.province]);
    if (page.length < 1000) return dots;
  }
}

// The number of cafes, from the count Supabase reports for an empty page.
async function cafeCount() {
  const res = await fetch(`${process.env.NEXT_PUBLIC_SUPABASE_URL}/rest/v1/cafes?select=id&limit=0`, {
    headers: { apikey: process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY!, Prefer: "count=exact" },
    cache: "no-store",
  });
  return Number(res.headers.get("content-range")?.split("/")[1] ?? 0);
}

export async function GET() {
  return Response.json(await allCafeDots(await cafeCount()));
}
