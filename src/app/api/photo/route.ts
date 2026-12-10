// Live Google Places photos for a cafe. Images are never stored, per Google's terms.
type PlacePhoto = { name: string; authorAttributions?: { displayName: string; uri: string }[] };

export async function GET(request: Request) {
  const { searchParams } = new URL(request.url);
  const name = searchParams.get("name");
  const lat = Number(searchParams.get("lat"));
  const lng = Number(searchParams.get("lng"));
  const key = process.env.GOOGLE_MAPS_API_KEY;
  if (!name || !key || Number.isNaN(lat) || Number.isNaN(lng)) {
    return Response.json({ photos: [], mapsUri: null });
  }

  const search = await fetch("https://places.googleapis.com/v1/places:searchText", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "X-Goog-Api-Key": key,
      "X-Goog-FieldMask": "places.id,places.photos,places.googleMapsUri",
    },
    body: JSON.stringify({
      textQuery: `${name} Toronto`,
      pageSize: 1,
      locationBias: { circle: { center: { latitude: lat, longitude: lng }, radius: 250 } },
    }),
  });
  const place = (await search.json()).places?.[0];
  const photos: PlacePhoto[] = (place?.photos ?? []).slice(0, 3);

  const resolved = await Promise.all(
    photos.map(async (photo) => {
      const res = await fetch(
        `https://places.googleapis.com/v1/${photo.name}/media?maxWidthPx=900&skipHttpRedirect=true&key=${key}`,
      );
      const { photoUri } = await res.json();
      return {
        url: photoUri as string | undefined,
        authors: (photo.authorAttributions ?? []).map((a) => ({ name: a.displayName, uri: a.uri })),
      };
    }),
  );

  return Response.json(
    { photos: resolved.filter((p) => p.url), mapsUri: place?.googleMapsUri ?? null },
    { headers: { "Cache-Control": "no-store" } },
  );
}
