import { cafeStatus, cafeTimeZone, type Status } from "@/lib/hours";
import { supabase } from "@/lib/supabase";

// The cafes around a point, for the home-screen widget: each with whether it's open right now and its votes.
// The widget sends a coarse point (two decimals, about a kilometre), so the precise location never leaves the
// phone and the same answer serves everyone nearby; the widget sorts by exact distance itself. Without a point
// (location denied) it gets Toronto's top-voted cafes instead.
const NEAR_KM = 2.5;
const MAX = 30;
const CACHE = { "Cache-Control": "public, s-maxage=600, stale-while-revalidate=3600" };

type Row = { id: number; name: string; lat: number; lng: number; opening_hours: string | null; province: string | null; city: string | null };
export type WidgetCafe = { id: number; name: string; lat: number; lng: number; status: Status; label: string; votes: number };

const CAFE_FIELDS = "id,name,lat,lng,opening_hours,province,city";

async function votesFor(ids: number[]) {
  if (!ids.length) return new Map<number, number>();
  const { data } = await supabase.from("cafe_scores").select("cafe_id,votes").in("cafe_id", ids);
  return new Map((data ?? []).map((s) => [s.cafe_id as number, s.votes as number]));
}

async function describe(rows: Row[]): Promise<WidgetCafe[]> {
  const votes = await votesFor(rows.map((r) => r.id));
  const now = new Date();
  return rows.map((r) => {
    const { status, label } = cafeStatus(r.opening_hours, now, cafeTimeZone(r.province, r.lng));
    return { id: r.id, name: r.name, lat: r.lat, lng: r.lng, status, label, votes: votes.get(r.id) ?? 0 };
  });
}

async function around(lat: number, lng: number) {
  const dLat = NEAR_KM / 111;
  const dLng = NEAR_KM / (111 * Math.cos((lat * Math.PI) / 180));
  const { data } = await supabase
    .from("cafes")
    .select(CAFE_FIELDS)
    .gte("lat", lat - dLat)
    .lte("lat", lat + dLat)
    .gte("lng", lng - dLng)
    .lte("lng", lng + dLng)
    .limit(400);
  const rows = ((data ?? []) as Row[])
    .map((r) => ({ r, d: (r.lat - lat) ** 2 + ((r.lng - lng) * Math.cos((lat * Math.PI) / 180)) ** 2 }))
    .sort((a, b) => a.d - b.d)
    .slice(0, MAX)
    .map(({ r }) => r);
  return { city: rows[0]?.city ?? null, cafes: await describe(rows) };
}

async function topVoted(city: string) {
  const { data: scores } = await supabase.from("cafe_scores").select("cafe_id,votes").gt("votes", 0).order("votes", { ascending: false }).limit(60);
  const ids = (scores ?? []).map((s) => s.cafe_id as number);
  const { data } = ids.length ? await supabase.from("cafes").select(CAFE_FIELDS).in("id", ids).eq("city", city) : { data: [] };
  const byVotes = new Map((scores ?? []).map((s) => [s.cafe_id as number, s.votes as number]));
  const rows = ((data ?? []) as Row[]).sort((a, b) => (byVotes.get(b.id) ?? 0) - (byVotes.get(a.id) ?? 0)).slice(0, MAX);
  return { city, cafes: await describe(rows) };
}

export async function GET(request: Request) {
  const params = new URL(request.url).searchParams;
  const lat = Number(params.get("lat"));
  const lng = Number(params.get("lng"));
  const located = params.has("lat") && Number.isFinite(lat) && Number.isFinite(lng) && Math.abs(lat) <= 90 && Math.abs(lng) <= 180;
  const result = located ? await around(Math.round(lat * 100) / 100, Math.round(lng * 100) / 100) : await topVoted("Toronto");
  return Response.json({ located, ...result }, { headers: CACHE });
}
