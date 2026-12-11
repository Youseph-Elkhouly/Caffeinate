import { cafeById } from "@/lib/cafe-lookup";

// Street View fallback image for a cafe, proxied so the API key stays on the server.
export async function GET(request: Request) {
  const key = process.env.GOOGLE_MAPS_API_KEY;
  const cafe = key ? await cafeById(new URL(request.url).searchParams.get("id")) : null;
  if (!key || !cafe) return new Response(null, { status: 404 });
  const { lat, lng } = cafe;

  const res = await fetch(
    `https://maps.googleapis.com/maps/api/streetview?size=640x400&location=${lat},${lng}&source=outdoor&return_error_code=true&key=${key}`,
  );
  if (!res.ok) return new Response(null, { status: 404 });
  return new Response(res.body, {
    headers: { "Content-Type": res.headers.get("Content-Type") ?? "image/jpeg", "Cache-Control": "no-store" },
  });
}
