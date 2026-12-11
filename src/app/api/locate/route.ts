// Approximate location from Vercel's IP geolocation headers, so the map can centre on the visitor without a prompt.
export async function GET(request: Request) {
  const h = request.headers;
  const lat = Number(h.get("x-vercel-ip-latitude"));
  const lng = Number(h.get("x-vercel-ip-longitude"));
  const city = h.get("x-vercel-ip-city");
  const country = h.get("x-vercel-ip-country");
  if (!h.get("x-vercel-ip-latitude") || Number.isNaN(lat) || Number.isNaN(lng)) {
    return Response.json({ loc: null }, { headers: { "Cache-Control": "no-store" } });
  }
  return Response.json(
    { loc: { lat, lng }, city: city ? decodeURIComponent(city) : null, country: country || null },
    { headers: { "Cache-Control": "no-store" } },
  );
}
