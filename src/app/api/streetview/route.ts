// Street View fallback image, proxied so the API key stays on the server.
export async function GET(request: Request) {
  const { searchParams } = new URL(request.url);
  const lat = searchParams.get("lat");
  const lng = searchParams.get("lng");
  const key = process.env.GOOGLE_MAPS_API_KEY;
  if (!lat || !lng || !key) return new Response(null, { status: 404 });

  const res = await fetch(
    `https://maps.googleapis.com/maps/api/streetview?size=640x400&location=${lat},${lng}&source=outdoor&return_error_code=true&key=${key}`,
  );
  if (!res.ok) return new Response(null, { status: 404 });
  return new Response(res.body, {
    headers: { "Content-Type": res.headers.get("Content-Type") ?? "image/jpeg", "Cache-Control": "no-store" },
  });
}
