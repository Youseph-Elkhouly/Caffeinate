// Whether cafes with no hours on file are open right now, asked live from Google Places. Most cafes have no hours
// in OpenStreetMap or Overture, and Google's terms don't allow storing its hours, so the app asks for the handful
// on screen and nothing is kept. A daily cap per server instance keeps a traffic spike from running up the bill.
import { cafesByIds, type CafeRow } from "@/lib/cafe-lookup";

const MAX_PER_REQUEST = 20;
const DAILY_CAP = Number(process.env.OPEN_NOW_DAILY_CAP ?? 5000);
let day = "";
let usedToday = 0;

export type LiveStatus = "open" | "closed" | "closed-for-good" | "unknown";

async function ask(cafe: CafeRow, key: string): Promise<LiveStatus> {
  const res = await fetch("https://places.googleapis.com/v1/places:searchText", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "X-Goog-Api-Key": key,
      "X-Goog-FieldMask": "places.currentOpeningHours.openNow,places.businessStatus",
    },
    body: JSON.stringify({
      textQuery: `${cafe.name} ${cafe.city ?? ""}`.trim(),
      pageSize: 1,
      locationBias: { circle: { center: { latitude: cafe.lat, longitude: cafe.lng }, radius: 200 } },
    }),
    signal: AbortSignal.timeout(8000),
  });
  const place = (await res.json()).places?.[0];
  if (!place) return "unknown";
  if (place.businessStatus === "CLOSED_PERMANENTLY") return "closed-for-good";
  const open = place.currentOpeningHours?.openNow;
  return open === true ? "open" : open === false ? "closed" : "unknown";
}

export async function POST(request: Request) {
  const key = process.env.GOOGLE_MAPS_API_KEY;
  const body = (await request.json().catch(() => null)) as { ids?: unknown } | null;
  const ids = Array.isArray(body?.ids) ? body.ids : [];
  const cafes = key ? await cafesByIds(ids, MAX_PER_REQUEST) : [];
  if (!key || !cafes.length) return Response.json({ statuses: {} });

  const today = new Date().toISOString().slice(0, 10);
  if (today !== day) [day, usedToday] = [today, 0];
  const allowed = cafes.slice(0, Math.max(0, DAILY_CAP - usedToday));
  usedToday += allowed.length;

  const statuses: Record<number, LiveStatus> = {};
  await Promise.all(
    allowed.map(async (c) => {
      statuses[c.id] = await ask(c, key).catch(() => "unknown" as const);
    }),
  );
  return Response.json({ statuses }, { headers: { "Cache-Control": "no-store" } });
}
