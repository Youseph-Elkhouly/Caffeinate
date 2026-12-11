// Live Google Places photos, reviews and hours for a cafe. Nothing is stored, per Google's terms.
type PlacePhoto = { name: string; authorAttributions?: { displayName: string; uri: string }[] };
type PlaceReview = {
  rating?: number;
  text?: { text: string };
  relativePublishTimeDescription?: string;
  authorAttribution?: { displayName: string; uri: string; photoUri?: string };
};

export async function GET(request: Request) {
  const { searchParams } = new URL(request.url);
  const name = searchParams.get("name");
  const lat = Number(searchParams.get("lat"));
  const lng = Number(searchParams.get("lng"));
  const city = searchParams.get("city") || "";
  const key = process.env.GOOGLE_MAPS_API_KEY;
  if (!name || !key || Number.isNaN(lat) || Number.isNaN(lng)) {
    return Response.json({ photos: [], reviews: [], mapsUri: null });
  }

  const search = await fetch("https://places.googleapis.com/v1/places:searchText", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "X-Goog-Api-Key": key,
      "X-Goog-FieldMask":
        "places.id,places.photos,places.googleMapsUri,places.reviews,places.currentOpeningHours,places.businessStatus",
    },
    body: JSON.stringify({
      textQuery: `${name} ${city}`.trim(),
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
    {
      photos: resolved.filter((p) => p.url),
      reviews: ((place?.reviews ?? []) as PlaceReview[])
        .filter((r) => r.text?.text)
        .map((r) => ({
          text: r.text!.text,
          rating: r.rating ?? null,
          when: r.relativePublishTimeDescription ?? null,
          author: r.authorAttribution?.displayName ?? "Google user",
          authorUri: r.authorAttribution?.uri ?? null,
          authorPhoto: r.authorAttribution?.photoUri ?? null,
        })),
      mapsUri: place?.googleMapsUri ?? null,
      // Google's hours fill in for the many cafes OpenStreetMap has no hours for.
      hours: place?.currentOpeningHours
        ? {
            openNow: place.currentOpeningHours.openNow ?? null,
            week: (place.currentOpeningHours.weekdayDescriptions ?? []) as string[],
          }
        : null,
      closedForGood: place?.businessStatus === "CLOSED_PERMANENTLY",
    },
    { headers: { "Cache-Control": "no-store" } },
  );
}
