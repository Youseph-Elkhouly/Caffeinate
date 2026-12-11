"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Map as MlMap, Marker, setWorkerUrl, type GeoJSONSource } from "maplibre-gl";
import "maplibre-gl/dist/maplibre-gl.css";
import { supabase } from "@/lib/supabase";
import { cafeStatus, STATUS_COLORS, type Status } from "@/lib/hours";
import { share, tapFeedback, watchLocation } from "@/lib/native";

// Copied into public/ by the predev and prebuild scripts; the bundler does not ship it next to the library.
setWorkerUrl("/maplibre-gl-worker.mjs");

type Cafe = {
  id: number;
  name: string;
  lat: number;
  lng: number;
  address: string | null;
  opening_hours: string | null;
  website: string | null;
  brand: string | null;
  internet_access: string | null;
  city: string | null;
  province: string | null;
};
type Score = { cafe_id: number; votes: number; votes_24h: number; laptop: number; business: number; quiet: number; date: number };
type Photo = { url: string; authors: { name: string; uri: string }[] };
type Review = { text: string; rating: number | null; when: string | null; author: string; authorUri: string | null; authorPhoto: string | null };
type FoundVideo = {
  id: string;
  url: string;
  author: string;
  title: string | null;
  thumb: string | null;
  preview: string | null;
  duration: string | null;
  date: string | null;
};
type VibeKey = "laptop" | "business" | "quiet" | "date";
type LatLng = { lat: number; lng: number };
type Located = { loc: LatLng; source: "precise" | "approx" | "default"; city?: string | null };

// Where the map opens for visitors outside Canada, or before we know where they are.
const VENUE = { lat: 43.6489, lng: -79.3953 };
const inCanada = ({ lat, lng }: LatLng) => lat > 41.6 && lat < 83.2 && lng > -141.1 && lng < -52.5;
const VIBES: { key: VibeKey; label: string }[] = [
  { key: "laptop", label: "Laptop-friendly" },
  { key: "quiet", label: "Quiet" },
  { key: "business", label: "Meetings" },
  { key: "date", label: "Date spot" },
];
// "Near you" lists every loaded cafe; rows are added in pages as you scroll so thousands don't render at once.
const NEAR_PAGE = 60;
// The feed opens with this many different cafes before any cafe repeats.
const FEED_DISTINCT_CAFES = 10;
const FEED_CANDIDATES = 40;
const FEED_BATCH = 8;
const WALK_M_PER_MIN = 80;

function distanceKm(a: LatLng, b: LatLng) {
  const r = Math.PI / 180;
  const x = (b.lng - a.lng) * r * Math.cos(((a.lat + b.lat) / 2) * r);
  const y = (b.lat - a.lat) * r;
  return Math.sqrt(x * x + y * y) * 6371;
}

function walk(km: number) {
  const m = Math.round(km * 1000);
  if (km > 3) return `${km.toFixed(1)} km away`;
  const mins = Math.max(1, Math.round(m / WALK_M_PER_MIN));
  return `${m < 1000 ? `${m} m` : `${km.toFixed(1)} km`} · ${mins} min walk`;
}

const CAFE_FIELDS = "id,name,lat,lng,address,opening_hours,website,brand,internet_access,city,province";
// Canada has tens of thousands of cafes, so the app loads the area around a point (about 40 km each way)
// and adds more areas as the map moves.
const AREA_KM = 40;
async function loadCafesAround({ lat, lng }: LatLng) {
  const dLat = AREA_KM / 111;
  const dLng = AREA_KM / (111 * Math.cos((lat * Math.PI) / 180));
  const all: Cafe[] = [];
  for (let from = 0; ; from += 1000) {
    const { data, error } = await supabase
      .from("cafes")
      .select(CAFE_FIELDS)
      .gte("lat", lat - dLat)
      .lte("lat", lat + dLat)
      .gte("lng", lng - dLng)
      .lte("lng", lng + dLng)
      .order("id")
      .range(from, from + 999);
    if (error) throw error;
    all.push(...(data as Cafe[]));
    if (data.length < 1000) break;
  }
  return all;
}

// TikToks about a cafe, found by the server through Google's video results.
// Names that repeat nearby are chains, even when OpenStreetMap has no brand tag for them.
const chainNames = new Set<string>();
function noteChains(cafes: Cafe[]) {
  const counts = new Map<string, number>();
  for (const c of cafes) counts.set(c.name, (counts.get(c.name) ?? 0) + 1);
  for (const [name, n] of counts) if (n >= 3) chainNames.add(name);
}

async function fetchVideos(cafe: Cafe): Promise<{ videos: FoundVideo[]; reason?: string }> {
  const isChain = !!cafe.brand || chainNames.has(cafe.name);
  // A chain's videos must name this location's street; with no address on file there is nothing to match.
  if (isChain && !cafe.address) return { videos: [] };
  const street = isChain ? cafe.address!.replace(/^[\d\s-]+/, "") : "";
  const params = new URLSearchParams({ id: String(cafe.id), name: cafe.name, street, city: cafe.city ?? "" });
  const res = await fetch(`/api/tiktok/search?${params}`);
  return res.json();
}

const normalize = (s: string) =>
  s.toLowerCase().normalize("NFKD").replace(/[\u0300-\u036f]/g, "").replace(/[^a-z0-9 ]/g, " ");

const isDesktop = () => window.matchMedia("(min-width: 768px)").matches;
const mapPadding = () =>
  isDesktop() ? { top: 40, bottom: 40, left: 40, right: 40 } : { top: 90, bottom: window.innerHeight * 0.52, left: 20, right: 20 };

export default function CafeApp() {
  const mapEl = useRef<HTMLDivElement>(null);
  const map = useRef<MlMap | null>(null);
  const userMarker = useRef<Marker | null>(null);

  const [cafes, setCafes] = useState<Cafe[]>([]);
  const [scores, setScores] = useState<Map<number, Score>>(new Map());
  const [myVotes, setMyVotes] = useState<Map<number, string[]>>(new Map());
  const [userId, setUserId] = useState<string | null>(null);
  const [authError, setAuthError] = useState<string | null>(null);
  const [now, setNow] = useState(() => new Date());
  const [selectedId, setSelectedId] = useState<number | null>(null);
  const [located, setLocated] = useState<Located | null>(null);
  const [tab, setTab] = useState<"near" | "top">("near");
  const [query, setQuery] = useState("");
  const [vibe, setVibe] = useState<VibeKey | null>(null);
  const [openOnly, setOpenOnly] = useState(false);
  const [hideChains, setHideChains] = useState(false);
  const [feedOpen, setFeedOpen] = useState(false);
  const [sheetUp, setSheetUp] = useState(false);
  // Height in px while the phone sheet is being dragged by its handle; null when it rests at a snap point.
  const [dragH, setDragH] = useState<number | null>(null);
  const drag = useRef<{ y: number; h: number } | null>(null);
  const [flash, setFlash] = useState<number | null>(null);
  const [mapReady, setMapReady] = useState(false);

  const userLoc = located?.loc ?? null;
  const cafeById = useMemo(() => new Map(cafes.map((c) => [c.id, c])), [cafes]);
  const statusById = useMemo(() => {
    const m = new Map<number, { status: Status; label: string }>();
    for (const c of cafes) m.set(c.id, cafeStatus(c.opening_hours, now));
    return m;
  }, [cafes, now]);

  const refreshScores = useCallback(async () => {
    const { data } = await supabase.from("cafe_scores").select("*");
    if (data) setScores(new Map((data as Score[]).map((s) => [s.cafe_id, s])));
  }, []);

  // Adds cafes to the ones already loaded, replacing any with the same id.
  const addCafes = useCallback((more: Cafe[]) => {
    if (!more.length) return;
    setCafes((prev) => {
      const byId = new Map(prev.map((c) => [c.id, c]));
      for (const c of more) byId.set(c.id, c);
      const all = [...byId.values()];
      noteChains(all);
      return all;
    });
  }, []);

  // Loads the cafes around a point, unless an area already loaded covers it.
  const loadedAreas = useRef<LatLng[]>([]);
  const loadArea = useCallback(
    (at: LatLng) => {
      if (loadedAreas.current.some((a) => distanceKm(a, at) < AREA_KM / 2)) return;
      loadedAreas.current.push(at);
      loadCafesAround(at).then(addCafes).catch(console.error);
    },
    [addCafes],
  );

  // Data, anonymous auth and live updates.
  useEffect(() => {
    refreshScores();

    (async () => {
      let { data } = await supabase.auth.getSession();
      if (!data.session) {
        const res = await supabase.auth.signInAnonymously();
        if (res.error) {
          setAuthError("Voting is off until anonymous sign-ins are turned on in Supabase Auth.");
          return;
        }
        data = { session: res.data.session };
      }
      const uid = data.session!.user.id;
      setUserId(uid);
      const { data: mine } = await supabase.from("votes").select("cafe_id,tags").eq("user_id", uid);
      if (mine) setMyVotes(new Map(mine.map((v) => [v.cafe_id as number, v.tags as string[]])));
    })();

    let pending: ReturnType<typeof setTimeout> | undefined;
    const channel = supabase
      .channel("caffeinate-live")
      .on("postgres_changes", { event: "*", schema: "public", table: "votes" }, (payload) => {
        const row = (payload.new ?? {}) as { cafe_id?: number };
        if (row.cafe_id) {
          setFlash(row.cafe_id);
          setTimeout(() => setFlash(null), 1600);
        }
        clearTimeout(pending);
        pending = setTimeout(refreshScores, 250);
      })
      .subscribe();

    const tick = setInterval(() => setNow(new Date()), 60_000);
    return () => {
      clearInterval(tick);
      clearTimeout(pending);
      supabase.removeChannel(channel);
    };
  }, [refreshScores]);

  // Locate the visitor on load: IP location straight away (no prompt), then GPS when the browser allows it.
  useEffect(() => {
    let precise = false;
    const place = (next: Located) => {
      // Outside Canada? Show downtown Toronto so the list is never empty.
      if (next.source !== "default" && !inCanada(next.loc)) next = { loc: VENUE, source: "default" };
      setLocated((cur) => (cur?.source === "precise" && next.source !== "precise" ? cur : next));
    };
    fetch("/api/locate")
      .then((r) => r.json())
      .then((d) => !precise && d.loc && place({ loc: d.loc, source: "approx", city: d.city }))
      .catch(() => {});
    const fallback = setTimeout(() => setLocated((cur) => cur ?? { loc: VENUE, source: "default" }), 5000);
    const stopWatching = watchLocation((loc) => {
      precise = true;
      place({ loc, source: "precise" });
    });
    return () => {
      clearTimeout(fallback);
      stopWatching();
    };
  }, []);

  useEffect(() => {
    if (userLoc) loadArea(userLoc);
  }, [userLoc, loadArea]);

  const visible = useMemo(
    () =>
      cafes.filter((c) => {
        if (hideChains && c.brand) return false;
        if (openOnly) {
          const s = statusById.get(c.id)?.status;
          if (s !== "open" && s !== "closing") return false;
        }
        return true;
      }),
    [cafes, hideChains, openOnly, statusById],
  );

  const rankScore = useCallback(
    (id: number) => {
      const s = scores.get(id);
      if (!s) return 0;
      return vibe ? s[vibe] * 3 + s.votes : s.votes + s.votes_24h * 0.5;
    },
    [scores, vibe],
  );

  // The visitor's city: the most common city among the 50 cafes closest to them. The top 10 is for that city.
  const areaCity = useMemo(() => {
    if (!userLoc) return null;
    const counts = new Map<string, number>();
    for (const c of [...cafes].sort((a, b) => distanceKm(userLoc, a) - distanceKm(userLoc, b)).slice(0, 50))
      if (c.city) counts.set(c.city, (counts.get(c.city) ?? 0) + 1);
    return [...counts].sort((a, b) => b[1] - a[1])[0]?.[0] ?? null;
  }, [cafes, userLoc]);

  const leaderboard = useMemo(
    () =>
      visible
        .filter((c) => (areaCity ? c.city === areaCity : userLoc && distanceKm(userLoc, c) < AREA_KM))
        .filter((c) => (vibe ? (scores.get(c.id)?.[vibe] ?? 0) > 0 : (scores.get(c.id)?.votes ?? 0) > 0))
        .sort((a, b) => rankScore(b.id) - rankScore(a.id))
        .slice(0, 10),
    [visible, scores, vibe, rankScore, areaCity, userLoc],
  );
  const rankOf = useMemo(() => new Map(leaderboard.map((c, i) => [c.id, i + 1])), [leaderboard]);

  // Every cafe that passes the filters, closest first.
  const nearby = useMemo(() => {
    if (!userLoc) return [];
    return visible.map((c) => ({ c, d: distanceKm(userLoc, c) })).sort((a, b) => a.d - b.d);
  }, [userLoc, visible]);
  const [nearShown, setNearShown] = useState(NEAR_PAGE);
  const listEl = useRef<HTMLDivElement>(null);
  const moreEl = useRef<HTMLLIElement>(null);
  useEffect(() => {
    const el = moreEl.current;
    if (!el) return;
    const io = new IntersectionObserver(([e]) => e.isIntersecting && setNearShown((n) => n + NEAR_PAGE), {
      root: listEl.current,
      rootMargin: "400px",
    });
    io.observe(el);
    return () => io.disconnect();
  }, [nearShown, nearby.length, tab]);

  // Name search across Canada, closest first, run in the database a moment after typing stops.
  const [searchHits, setSearchHits] = useState<Cafe[] | null>(null);
  useEffect(() => {
    const q = query.trim();
    if (q.length < 2) {
      setSearchHits(null);
      return;
    }
    const from = userLoc ?? VENUE;
    const t = setTimeout(async () => {
      const { data } = await supabase.rpc("search_cafes", { q, at_lat: from.lat, at_lng: from.lng });
      const hits = (data ?? []) as Cafe[];
      addCafes(hits);
      setSearchHits(hits);
    }, 250);
    return () => clearTimeout(t);
  }, [query, userLoc, addCafes]);
  const searchResults = useMemo(() => {
    if (!searchHits) return null;
    const from = userLoc ?? VENUE;
    return searchHits.map((c) => ({ c, d: distanceKm(from, c) }));
  }, [searchHits, userLoc]);

  // Map setup.
  useEffect(() => {
    if (!mapEl.current || map.current) return;
    const m = new MlMap({
      container: mapEl.current,
      style: "https://tiles.openfreemap.org/styles/positron",
      center: [VENUE.lng, VENUE.lat],
      zoom: 13.5,
      attributionControl: { compact: true },
    });
    map.current = m;

    m.on("load", () => {
      m.addSource("cafes", { type: "geojson", data: { type: "FeatureCollection", features: [] } });
      m.addLayer({
        id: "cafe-dot",
        type: "circle",
        source: "cafes",
        filter: ["==", ["get", "votes"], 0],
        paint: {
          "circle-color": ["get", "color"],
          "circle-radius": ["interpolate", ["linear"], ["zoom"], 11, 2.5, 16, 6],
          "circle-stroke-color": "#ffffff",
          "circle-stroke-width": ["interpolate", ["linear"], ["zoom"], 11, 0.5, 16, 1.5],
        },
      });
      m.addLayer({
        id: "cafe-voted",
        type: "circle",
        source: "cafes",
        filter: [">", ["get", "votes"], 0],
        paint: {
          "circle-color": "#D7261E",
          "circle-radius": ["interpolate", ["linear"], ["zoom"], 11, 7, 16, 12],
          "circle-stroke-color": ["get", "color"],
          "circle-stroke-width": 2.5,
        },
      });
      m.addLayer({
        id: "cafe-voted-count",
        type: "symbol",
        source: "cafes",
        filter: [">", ["get", "votes"], 0],
        layout: {
          "text-field": ["to-string", ["get", "votes"]],
          "text-size": ["interpolate", ["linear"], ["zoom"], 11, 9, 16, 12],
          "text-font": ["Noto Sans Bold"],
          "text-allow-overlap": true,
        },
        paint: { "text-color": "#ffffff" },
      });
      m.addLayer({
        id: "cafe-names",
        type: "symbol",
        source: "cafes",
        minzoom: 16,
        layout: {
          "text-field": ["get", "name"],
          "text-size": 12,
          "text-font": ["Noto Sans Regular"],
          "text-offset": [0, 1.3],
          "text-anchor": "top",
          "text-optional": true,
        },
        paint: { "text-color": "#17140F", "text-halo-color": "#ffffff", "text-halo-width": 1.5 },
      });
      m.addLayer({
        id: "cafe-selected",
        type: "circle",
        source: "cafes",
        filter: ["==", ["get", "id"], -1],
        paint: {
          "circle-color": "rgba(0,0,0,0)",
          "circle-radius": 16,
          "circle-stroke-color": "#17140F",
          "circle-stroke-width": 2.5,
        },
      });

      for (const layer of ["cafe-dot", "cafe-voted"]) {
        m.on("click", layer, (e) => {
          const id = e.features?.[0]?.properties?.id;
          if (id) setSelectedId(Number(id));
        });
        m.on("mouseenter", layer, () => (m.getCanvas().style.cursor = "pointer"));
        m.on("mouseleave", layer, () => (m.getCanvas().style.cursor = ""));
      }
      setMapReady(true);
    });

    return () => {
      m.remove();
      map.current = null;
    };
  }, []);

  // Push cafe pins into the map whenever data, filters or the clock change.
  useEffect(() => {
    const src = map.current?.getSource("cafes") as GeoJSONSource | undefined;
    if (!mapReady || !src) return;
    src.setData({
      type: "FeatureCollection",
      features: visible.map((c) => ({
        type: "Feature",
        geometry: { type: "Point", coordinates: [c.lng, c.lat] },
        properties: {
          id: c.id,
          name: c.name,
          votes: scores.get(c.id)?.votes ?? 0,
          color: STATUS_COLORS[statusById.get(c.id)?.status ?? "unknown"],
        },
      })),
    });
  }, [mapReady, visible, scores, statusById]);

  // Panning to another city loads its cafes once the map is zoomed in far enough to show them.
  useEffect(() => {
    const m = map.current;
    if (!mapReady || !m) return;
    const onMove = () => {
      if (m.getZoom() < 10) return;
      const c = m.getCenter();
      loadArea({ lat: c.lat, lng: c.lng });
    };
    m.on("moveend", onMove);
    return () => {
      m.off("moveend", onMove);
    };
  }, [mapReady, loadArea]);

  useEffect(() => {
    if (mapReady) map.current?.setFilter("cafe-selected", ["==", ["get", "id"], selectedId ?? -1]);
  }, [mapReady, selectedId]);

  // Centre on the visitor once we know where they are, and keep their dot current.
  const centredOn = useRef<Located["source"] | null>(null);
  useEffect(() => {
    const m = map.current;
    if (!mapReady || !m || !located) return;
    if (!userMarker.current) {
      const el = document.createElement("div");
      el.className = "user-dot";
      userMarker.current = new Marker({ element: el });
    }
    userMarker.current.setLngLat([located.loc.lng, located.loc.lat]).addTo(m);
    if (centredOn.current !== located.source && !selectedId) {
      centredOn.current = located.source;
      // IP location is only good to a few kilometres, so show the area rather than one street.
      const zoom = located.source === "approx" ? 12.5 : 15.2;
      m.flyTo({ center: [located.loc.lng, located.loc.lat], zoom, padding: mapPadding(), speed: 1.1, essential: true });
    }
  }, [mapReady, located, selectedId]);

  const selectCafe = useCallback(
    (id: number) => {
      setSelectedId(id);
      setSheetUp(false);
      const c = cafeById.get(id);
      if (c) map.current?.flyTo({ center: [c.lng, c.lat], zoom: 16.2, padding: mapPadding(), speed: 1.2, essential: true });
    },
    [cafeById],
  );

  // Drag the phone sheet by its handle and it snaps the way it went; a tap (or a click) toggles it.
  const dragged = useRef(false);
  const sheetHandle = {
    onClick: () => {
      if (!dragged.current) setSheetUp((v) => !v);
      dragged.current = false;
    },
    onPointerDown: (e: React.PointerEvent<HTMLButtonElement>) => {
      e.currentTarget.setPointerCapture(e.pointerId);
      drag.current = { y: e.clientY, h: e.currentTarget.parentElement!.getBoundingClientRect().height };
    },
    onPointerMove: (e: React.PointerEvent) => {
      if (!drag.current) return;
      const h = drag.current.h + drag.current.y - e.clientY;
      setDragH(Math.min(Math.max(h, window.innerHeight * 0.25), window.innerHeight * 0.92));
    },
    onPointerUp: (e: React.PointerEvent) => {
      if (!drag.current) return;
      const moved = drag.current.y - e.clientY;
      drag.current = null;
      setDragH(null);
      dragged.current = Math.abs(moved) >= 30;
      if (dragged.current) setSheetUp(moved > 0);
    },
    onPointerCancel: () => {
      drag.current = null;
      setDragH(null);
    },
  };

  // A shared link (?cafe=<id>) opens that cafe once the map and cafes have loaded.
  const openedShared = useRef(false);
  useEffect(() => {
    if (openedShared.current || !mapReady || !cafes.length) return;
    openedShared.current = true;
    const id = Number(new URLSearchParams(window.location.search).get("cafe"));
    if (!id) return;
    if (cafeById.has(id)) selectCafe(id);
    else
      supabase
        .from("cafes")
        .select(CAFE_FIELDS)
        .eq("id", id)
        .maybeSingle()
        .then(({ data }) => {
          if (!data) return;
          addCafes([data as Cafe]);
          setSelectedId(id);
          map.current?.flyTo({ center: [data.lng, data.lat], zoom: 16.2, padding: mapPadding(), essential: true });
        });
  }, [mapReady, cafes, cafeById, selectCafe, addCafes]);

  const recentre = () => {
    if (userLoc) map.current?.flyTo({ center: [userLoc.lng, userLoc.lat], zoom: 15.2, padding: mapPadding(), essential: true });
  };

  const vote = useCallback(
    async (cafeId: number, tags: string[]) => {
      if (!userId) return;
      tapFeedback();
      const had = myVotes.has(cafeId);
      setMyVotes((prev) => new Map(prev).set(cafeId, tags));
      const { error } = had
        ? await supabase.from("votes").update({ tags }).eq("user_id", userId).eq("cafe_id", cafeId)
        : await supabase.from("votes").insert({ cafe_id: cafeId, tags });
      if (error) console.error(error);
      refreshScores();
    },
    [userId, myVotes, refreshScores],
  );

  const unvote = useCallback(
    async (cafeId: number) => {
      if (!userId) return;
      setMyVotes((prev) => {
        const next = new Map(prev);
        next.delete(cafeId);
        return next;
      });
      await supabase.from("votes").delete().eq("user_id", userId).eq("cafe_id", cafeId);
      refreshScores();
    },
    [userId, refreshScores],
  );

  const selected = selectedId ? cafeById.get(selectedId) : null;
  // Picked once when the feed opens, so live vote updates don't restart its searches.
  const [feedCafes, setFeedCafes] = useState<Cafe[]>([]);

  const placeLabel = !located
    ? "Finding you…"
    : located.source === "precise"
      ? "Your location"
      : located.source === "approx"
        ? `Around ${located.city ?? "you"}`
        : "Downtown Toronto";

  const [best, ...rest] = nearby.slice(0, nearShown);
  // Feed candidates: the nearest cafes, one per name (branches share the same TikToks), independents
  // before chains since a chain's videos rarely name one location. Rebuilt only when the set changes.
  const feedKey = useMemo(() => {
    if (!userLoc) return "";
    const seenNames = new Set<string>();
    return visible
      .map((c) => ({ c, d: distanceKm(userLoc, c), chain: !!c.brand || chainNames.has(c.name) }))
      .sort((a, b) => Number(a.chain) - Number(b.chain) || a.d - b.d)
      .filter(({ c }) => {
        const key = normalize(c.name).trim();
        if (seenNames.has(key)) return false;
        seenNames.add(key);
        return true;
      })
      .slice(0, FEED_CANDIDATES)
      .map(({ c }) => c.id)
      .join(",");
  }, [userLoc, visible]);
  const railCafes = useMemo(() => (feedKey ? feedKey.split(",").map((id) => cafeById.get(Number(id))!) : []), [feedKey, cafeById]);
  const openFeed = () => {
    setFeedCafes(railCafes);
    setFeedOpen(true);
  };

  return (
    <div className="relative h-dvh w-full overflow-hidden">
      {/* MapLibre's stylesheet sets position: relative on its container, so it gets a wrapper to position. */}
      <div className="absolute inset-0 md:left-[440px] xl:right-[400px]">
        <div ref={mapEl} className="h-full w-full" />
      </div>

      <button
        onClick={recentre}
        disabled={!userLoc}
        aria-label="Centre map on your location"
        className="absolute right-4 top-4 z-10 hidden h-11 w-11 place-items-center rounded-full bg-paper shadow-md ring-1 ring-line disabled:opacity-40 md:grid xl:right-[416px]"
      >
        <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" aria-hidden>
          <path d="M3 11l18-8-8 18-2-8-8-2z" strokeLinejoin="round" />
        </svg>
      </button>

      {/* Phones: logo, search and videos float over the map, like a maps app, so the sheet is all cafes. */}
      <div className="absolute inset-x-3 top-[max(0.75rem,env(safe-area-inset-top))] z-30 flex items-center gap-2 md:hidden">
        <div className="flex min-w-0 flex-1 items-center gap-2 rounded-full bg-paper py-1.5 pl-2 pr-3 shadow-[0_4px_20px_rgba(0,0,0,0.14)] ring-1 ring-line">
          <Logo className="h-8 w-8" />
          {/* 16px text, or iOS zooms the page in when the field gets focus. Opening the sheet keeps results
              above the keyboard. */}
          <input
            type="search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onFocus={() => {
              setSelectedId(null);
              setSheetUp(true);
            }}
            placeholder="Find the best coffee near you"
            aria-label="Search cafes by name"
            enterKeyHint="search"
            className="min-w-0 flex-1 bg-transparent py-1.5 text-base outline-none placeholder:text-ink-2"
          />
        </div>
        <button
          onClick={openFeed}
          aria-label="Watch TikToks near you"
          className="grid h-12 w-12 shrink-0 place-items-center rounded-full bg-ink text-white shadow-[0_4px_20px_rgba(0,0,0,0.2)]"
        >
          <svg width="18" height="18" viewBox="0 0 24 24" fill="currentColor" aria-hidden>
            <path d="M8 5v14l11-7z" />
          </svg>
        </button>
      </div>

      <aside
        className={`absolute inset-x-0 bottom-0 z-20 flex flex-col rounded-t-3xl bg-paper shadow-[0_-8px_30px_rgba(0,0,0,0.12)] transition-[height] duration-300 md:inset-y-0 md:left-0 md:right-auto md:h-full md:w-[440px] md:rounded-none md:border-r md:border-line md:shadow-none ${
          sheetUp ? "h-[88dvh]" : "h-[52dvh]"
        }`}
        style={dragH != null ? { height: dragH, transition: "none" } : undefined}
      >
        {/* Phones: the locate button rides just above the sheet, within thumb reach. */}
        <button
          onClick={recentre}
          disabled={!userLoc}
          aria-label="Centre map on your location"
          className="absolute -top-14 right-3 grid h-11 w-11 place-items-center rounded-full bg-paper shadow-md ring-1 ring-line disabled:opacity-40 md:hidden"
        >
          <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" aria-hidden>
          <path d="M3 11l18-8-8 18-2-8-8-2z" strokeLinejoin="round" />
        </svg>
        </button>
        <button
          {...sheetHandle}
          aria-label={sheetUp ? "Shrink panel" : "Expand panel"}
          className="mx-auto h-7 w-full shrink-0 touch-none md:hidden"
        >
          <span className="mx-auto block h-1 w-10 rounded-full bg-line" />
        </button>

        {selected ? (
          <CafeDetail
            key={selected.id}
            cafe={selected}
            status={statusById.get(selected.id)!}
            score={scores.get(selected.id)}
            rank={rankOf.get(selected.id)}
            rankArea={areaCity}
            myTags={myVotes.get(selected.id)}
            canVote={!!userId}
            authError={authError}
            distance={userLoc ? distanceKm(userLoc, selected) : null}
            onVote={(tags) => vote(selected.id, tags)}
            onUnvote={() => unvote(selected.id)}
            onClose={() => setSelectedId(null)}
          />
        ) : (
          <>
            <header className="shrink-0 px-5 md:pt-6">
              <div className="hidden items-center justify-between gap-3 md:flex">
                <p className="flex items-center gap-1.5 font-display text-[1.3rem] font-extrabold leading-none tracking-[-0.04em]">
                  <Logo className="h-7 w-7" />
                  caffeinate
                </p>
                <button onClick={openFeed} className="chip font-medium xl:hidden">
                  Watch videos
                </button>
              </div>
              <h1 className="sr-only md:not-sr-only md:mt-6 md:block md:font-display md:text-[2.15rem] md:font-bold md:leading-[1.02] md:tracking-[-0.035em]">
                Find the best coffee near you, <span className="text-red">for you.</span>
              </h1>
              <p className="flex flex-wrap items-center gap-x-1.5 text-sm text-ink-2 md:mt-2">
                <span className={`h-2 w-2 rounded-full ${located ? "bg-[#2563eb]" : "animate-pulse bg-line"}`} />
                {placeLabel}
                {located?.source === "approx" && <span className="text-ink-2/70">· approximate</span>}
                <span className="text-ink-2/70">· ranked by live votes</span>
              </p>

              <div className="relative mt-4 hidden md:block">
                <input
                  type="search"
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  onFocus={() => setSheetUp(true)}
                  placeholder="Search cafes by name"
                  aria-label="Search cafes by name"
                  enterKeyHint="search"
                  className="w-full rounded-xl border border-line bg-mist px-4 py-2.5 text-[15px] outline-none placeholder:text-ink-2 focus:border-ink focus:bg-paper"
                />
              </div>

              <div className={`-mx-5 mt-3 flex gap-1.5 overflow-x-auto px-5 pb-1 ${searchResults ? "hidden" : ""}`}>
                <button className="chip" aria-pressed={openOnly} onClick={() => setOpenOnly((v) => !v)}>
                  Open now
                </button>
                <button className="chip" aria-pressed={hideChains} onClick={() => setHideChains((v) => !v)}>
                  No chains
                </button>
                {VIBES.map((v) => (
                  <button
                    key={v.key}
                    className="chip"
                    aria-pressed={vibe === v.key}
                    onClick={() => setVibe((cur) => (cur === v.key ? null : v.key))}
                  >
                    {v.label}
                  </button>
                ))}
              </div>

              <div role="tablist" className={`mt-2 flex md:mt-4 gap-6 border-b border-line ${searchResults ? "hidden" : ""}`}>
                {(
                  [
                    ["near", "Near you"],
                    ["top", `${areaCity ?? "Local"} top 10`],
                  ] as const
                ).map(([key, label]) => (
                  <button
                    key={key}
                    role="tab"
                    aria-selected={tab === key}
                    onClick={() => setTab(key)}
                    className={`-mb-px border-b-2 pb-2.5 text-sm font-semibold transition ${
                      tab === key ? "border-ink text-ink" : "border-transparent text-ink-2 hover:text-ink"
                    }`}
                  >
                    {label}
                  </button>
                ))}
              </div>
            </header>

            {/* Scrolling the list on a phone opens the sheet, so there is room to read it. */}
            <div
              ref={listEl}
              onScroll={(e) => !sheetUp && e.currentTarget.scrollTop > 24 && setSheetUp(true)}
              className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-5 pb-[max(2rem,env(safe-area-inset-bottom))] pt-3 md:pt-4"
            >
              {searchResults ? (
                searchResults.length === 0 ? (
                  <Empty title={`No cafe called "${query.trim()}"`} body="Check the spelling, or search for part of the name." />
                ) : (
                  <ul className="divide-y divide-line">
                    {searchResults.map(({ c, d }) => (
                      <CafeRow
                        key={c.id}
                        cafe={c}
                        rank={rankOf.get(c.id)}
                        status={statusById.get(c.id)!}
                        votes={scores.get(c.id)?.votes ?? 0}
                        meta={[walk(d), c.address].filter(Boolean).join(" · ")}
                        flash={flash === c.id}
                        onClick={() => selectCafe(c.id)}
                      />
                    ))}
                  </ul>
                )
              ) : tab === "near" ? (
                !located || cafes.length === 0 ? (
                  <p className="text-sm text-ink-2">Finding cafes near you…</p>
                ) : nearby.length === 0 ? (
                  <Empty
                    title="No cafes match these filters"
                    body="Turn off a filter, or pan the map and tap any dot to see that cafe."
                  />
                ) : (
                  <>
                    {best && (
                      <button
                        onClick={() => selectCafe(best.c.id)}
                        className={`mb-4 block w-full rounded-2xl bg-mist p-3.5 text-left transition hover:bg-[#ecece6] active:bg-[#ecece6] md:mb-5 md:p-4 ${flash === best.c.id ? "flash" : ""}`}
                      >
                        <p className="text-xs font-semibold uppercase tracking-[0.12em] text-red">Closest to you</p>
                        <p className="mt-1 font-display text-[1.4rem] font-bold leading-[1.05] tracking-[-0.03em] md:mt-1.5 md:text-[1.65rem]">{best.c.name}</p>
                        <StatusLine status={statusById.get(best.c.id)!} />
                        <div className="mt-2 flex md:mt-3 items-end justify-between font-mono text-[13px] text-ink-2">
                          <span>{walk(best.d)}</span>
                          <Votes n={scores.get(best.c.id)?.votes ?? 0} />
                        </div>
                      </button>
                    )}
                    <p className="mb-1 font-mono text-xs text-ink-2">{nearby.length.toLocaleString()} cafes · closest first</p>
                    <ul className="divide-y divide-line">
                      {rest.map(({ c, d }) => (
                        <CafeRow
                          key={c.id}
                          cafe={c}
                          rank={rankOf.get(c.id)}
                          status={statusById.get(c.id)!}
                          votes={scores.get(c.id)?.votes ?? 0}
                          meta={walk(d)}
                          flash={flash === c.id}
                          onClick={() => selectCafe(c.id)}
                        />
                      ))}
                      {nearShown < nearby.length && (
                        <li ref={moreEl} className="py-4 text-center font-mono text-xs text-ink-2">
                          Loading more cafes…
                        </li>
                      )}
                    </ul>
                  </>
                )
              ) : leaderboard.length === 0 ? (
                <Empty
                  title="No votes yet"
                  body={
                    vibe
                      ? "Nobody has tagged a cafe with this yet. Open a cafe you know and tag it."
                      : "Open a cafe you love and vote for it. It will be first on this list."
                  }
                />
              ) : (
                <ol className="divide-y divide-line">
                  {leaderboard.map((c, i) => (
                    <CafeRow
                      key={c.id}
                      cafe={c}
                      rank={i + 1}
                      status={statusById.get(c.id)!}
                      votes={vibe ? scores.get(c.id)![vibe] : scores.get(c.id)!.votes}
                      meta={userLoc ? walk(distanceKm(userLoc, c)) : (c.address ?? "")}
                      hot={(scores.get(c.id)?.votes_24h ?? 0) > 0}
                      flash={flash === c.id}
                      onClick={() => selectCafe(c.id)}
                    />
                  ))}
                </ol>
              )}
              {authError && <p className="mt-4 text-xs text-red">{authError}</p>}
            </div>
          </>
        )}
      </aside>

      {/* On wide screens the feed is always there on the right, already playing. */}
      <aside className="absolute inset-y-0 right-0 z-10 hidden w-[400px] bg-black text-white xl:block" aria-label="TikToks near you">
        {railCafes.length > 0 ? (
          <VideoFeed
            autoPlayer
            cafes={railCafes}
            scores={scores}
            myVotes={myVotes}
            onVote={(id) => vote(id, myVotes.get(id) ?? [])}
            onGo={selectCafe}
          />
        ) : (
          <p className="grid h-full place-items-center text-sm text-white/60">Finding TikToks near you…</p>
        )}
      </aside>

      {feedOpen && (
        <Feed
          cafes={feedCafes}
          scores={scores}
          myVotes={myVotes}
          onVote={(id) => vote(id, myVotes.get(id) ?? [])}
          onGo={(id) => {
            setFeedOpen(false);
            selectCafe(id);
          }}
          onClose={() => setFeedOpen(false)}
        />
      )}
    </div>
  );
}

// A little cup with a face; the steam drifts unless the visitor prefers reduced motion.
function Logo({ className = "h-9 w-9" }: { className?: string }) {
  return (
    <svg viewBox="0 0 48 48" className={`logo shrink-0 -translate-y-0.5 ${className}`} aria-hidden>
      <path className="logo-steam" d="M17 15c-2.2-3 2.2-4.2 0-7.5" fill="none" stroke="#D7261E" strokeWidth="2.6" strokeLinecap="round" />
      <path className="logo-steam logo-steam-late" d="M25 15c-2.2-3 2.2-4.2 0-7.5" fill="none" stroke="#D7261E" strokeWidth="2.6" strokeLinecap="round" />
      <path d="M35 23.5h2a5 5 0 0 1 0 10h-2" fill="none" stroke="currentColor" strokeWidth="3.4" />
      <path d="M8 19h27v13a10 10 0 0 1-10 10h-7A10 10 0 0 1 8 32z" fill="currentColor" />
      <circle cx="16.5" cy="28" r="1.7" fill="#fff" />
      <circle cx="26.5" cy="28" r="1.7" fill="#fff" />
      <path d="M19 32.2q2.5 2.6 5 0" fill="none" stroke="#fff" strokeWidth="1.8" strokeLinecap="round" />
      <circle cx="13.2" cy="31.6" r="1.6" fill="#D7261E" opacity=".85" />
      <circle cx="29.8" cy="31.6" r="1.6" fill="#D7261E" opacity=".85" />
    </svg>
  );
}

function StatusLine({ status }: { status: { status: Status; label: string } }) {
  return (
    <p className="mt-1.5 flex items-center gap-1.5 text-sm text-ink-2">
      <span className="h-2 w-2 shrink-0 rounded-full" style={{ background: STATUS_COLORS[status.status] }} />
      {status.label}
    </p>
  );
}

function Votes({ n }: { n: number }) {
  return (
    <span className="font-mono text-[13px]">
      <span className={`font-bold ${n > 0 ? "text-red" : "text-ink-2"}`}>{n}</span> {n === 1 ? "vote" : "votes"}
    </span>
  );
}

function Empty({ title, body }: { title: string; body: string }) {
  return (
    <div className="py-6">
      <p className="font-display text-lg font-bold tracking-tight">{title}</p>
      <p className="mt-1 text-sm text-ink-2">{body}</p>
    </div>
  );
}

function CafeRow(props: {
  cafe: Cafe;
  rank?: number;
  status: { status: Status; label: string };
  votes: number;
  meta: string;
  hot?: boolean;
  flash: boolean;
  onClick: () => void;
}) {
  return (
    <li>
      <button
        onClick={props.onClick}
        className={`flex w-full items-center gap-3 rounded-lg py-3 text-left transition hover:bg-mist active:bg-mist ${props.flash ? "flash" : ""}`}
      >
        <span className="w-9 shrink-0">
          {props.rank ? (
            <span className={`route ${props.rank > 3 ? "route-quiet" : ""}`}>{props.rank}</span>
          ) : (
            <span className="mx-auto block h-2.5 w-2.5 rounded-full" style={{ background: STATUS_COLORS[props.status.status] }} />
          )}
        </span>
        <span className="min-w-0 flex-1">
          <span className="block truncate font-semibold">{props.cafe.name}</span>
          <span className="block truncate font-mono text-xs text-ink-2">
            {props.meta}
            {props.rank && ` · ${props.status.label}`}
          </span>
        </span>
        <span className="shrink-0 text-right font-mono text-sm">
          {props.votes > 0 && <span className="font-bold text-red">{props.votes}</span>}
          {props.hot && <span className="block text-[10px] uppercase tracking-wider text-ink-2">today</span>}
        </span>
      </button>
    </li>
  );
}

function CafeDetail(props: {
  cafe: Cafe;
  status: { status: Status; label: string };
  score?: Score;
  rank?: number;
  rankArea: string | null;
  myTags?: string[];
  canVote: boolean;
  authError: string | null;
  distance: number | null;
  onVote: (tags: string[]) => void;
  onUnvote: () => void;
  onClose: () => void;
}) {
  const { cafe, status, score, myTags } = props;
  const [photos, setPhotos] = useState<Photo[] | null>(null);
  const [mapsUri, setMapsUri] = useState<string | null>(null);
  const [photoIdx, setPhotoIdx] = useState(0);
  const [streetOk, setStreetOk] = useState(true);
  const [tags, setTags] = useState<string[]>(myTags ?? []);
  const [reviews, setReviews] = useState<Review[]>([]);
  const [found, setFound] = useState<FoundVideo[] | null>(null);
  const [playing, setPlaying] = useState<FoundVideo | null>(null);
  const [searchOff, setSearchOff] = useState(false);
  const voted = !!myTags;

  useEffect(() => {
    fetchVideos(cafe)
      .then((d) => {
        setSearchOff(!!d.reason);
        setFound(d.videos);
      })
      .catch(() => setFound([]));
  }, [cafe]);

  useEffect(() => {
    fetch(`/api/place?name=${encodeURIComponent(cafe.name)}&lat=${cafe.lat}&lng=${cafe.lng}`)
      .then((r) => r.json())
      .then((d) => {
        setPhotos(d.photos ?? []);
        setReviews(d.reviews ?? []);
        setMapsUri(d.mapsUri);
      })
      .catch(() => setPhotos([]));
  }, [cafe]);

  const toggleTag = (t: string) => {
    const next = tags.includes(t) ? tags.filter((x) => x !== t) : [...tags, t];
    setTags(next);
    if (voted) props.onVote(next);
  };

  const photo = photos?.[photoIdx];
  const directions = mapsUri ?? `https://www.google.com/maps/dir/?api=1&destination=${cafe.lat},${cafe.lng}`;

  return (
    <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain pb-[max(2rem,env(safe-area-inset-bottom))]">
      <div className="flex items-center justify-between px-5 pb-3 md:pt-5">
        <button onClick={props.onClose} className="chip font-medium">
          ← Back
        </button>
        {props.rank && <span className="route">#{props.rank}{props.rankArea ? ` in ${props.rankArea}` : " near you"}</span>}
      </div>

      <div className="relative mx-5 aspect-[2/1] overflow-hidden md:aspect-[16/10] rounded-2xl bg-mist">
        {photos === null ? (
          <div className="h-full w-full animate-pulse bg-line/60" />
        ) : photo ? (
          <button className="h-full w-full" onClick={() => setPhotoIdx((i) => (i + 1) % photos.length)} aria-label="Next photo">
            <img src={photo.url} alt={cafe.name} className="h-full w-full object-cover" />
          </button>
        ) : streetOk ? (
          <img
            src={`/api/streetview?lat=${cafe.lat}&lng=${cafe.lng}`}
            alt={`Street view of ${cafe.name}`}
            className="h-full w-full object-cover"
            onError={() => setStreetOk(false)}
          />
        ) : (
          <div className="grid h-full place-items-center text-sm text-ink-2">No photos yet</div>
        )}
        {photos && photos.length > 1 && (
          <span className="absolute right-2 top-2 rounded-full bg-black/55 px-2 py-0.5 font-mono text-[11px] text-white">
            {photoIdx + 1}/{photos.length}
          </span>
        )}
        {photos && (photo || streetOk) && (
          <span className="absolute bottom-2 left-2 rounded bg-black/55 px-1.5 py-0.5 text-[10px] text-white/85">
            {photo ? (
              <>
                Google Maps
                {photo.authors[0] && (
                  <>
                    {" · "}
                    <a href={photo.authors[0].uri} target="_blank" rel="noreferrer" className="underline">
                      {photo.authors[0].name}
                    </a>
                  </>
                )}
              </>
            ) : (
              "Google Street View"
            )}
          </span>
        )}
      </div>

      <div className="space-y-6 px-5 pt-4">
        <div>
          <h2 className="font-display text-[1.9rem] font-bold leading-[1.05] tracking-[-0.03em]">{cafe.name}</h2>
          <StatusLine status={status} />
          <p className="mt-1 font-mono text-xs text-ink-2">
            {[props.distance != null && walk(props.distance), cafe.address, cafe.internet_access && cafe.internet_access !== "no" && "Wi-Fi"]
              .filter(Boolean)
              .join(" · ")}
          </p>
          <div className="mt-3 flex gap-2">
            <a href={directions} target="_blank" rel="noreferrer" className="chip font-medium">
              Directions
            </a>
            {cafe.website && (
              <a href={cafe.website} target="_blank" rel="noreferrer" className="chip font-medium">
                Website
              </a>
            )}
            <button
              onClick={() =>
                share(cafe.name, `${cafe.name} on Caffeinate: cafes ranked by live votes`, `https://caffeinate.live/?cafe=${cafe.id}`)
              }
              className="chip font-medium"
            >
              Share
            </button>
          </div>
        </div>

        {/* On a phone the vote bar stays pinned to the bottom of the sheet until you scroll to it. */}
        <div className="sticky bottom-[max(0.75rem,env(safe-area-inset-bottom))] z-10 flex items-center gap-4 rounded-2xl bg-mist p-3 shadow-[0_6px_24px_rgba(0,0,0,0.14)] ring-1 ring-line md:static md:shadow-none md:ring-0">
          <button
            disabled={!props.canVote}
            onClick={() => (voted ? props.onUnvote() : props.onVote(tags))}
            className={`flex-1 rounded-xl py-3.5 font-semibold transition active:scale-[0.98] disabled:opacity-50 ${
              voted ? "bg-paper text-ink ring-1 ring-line" : "bg-red text-white hover:brightness-110"
            }`}
          >
            {voted ? "You voted · Undo" : "Vote for this cafe"}
          </button>
          <div className="pr-2 text-center">
            <div className="font-mono text-2xl font-bold text-red">{score?.votes ?? 0}</div>
            <div className="text-[11px] text-ink-2">{score?.votes === 1 ? "vote" : "votes"}</div>
          </div>
        </div>
        {props.authError && <p className="-mt-4 text-xs text-red">{props.authError}</p>}

        <div>
          <p className="mb-2 text-sm font-semibold">Good for</p>
          <div className="flex flex-wrap gap-1.5">
            {VIBES.map((v) => (
              <button key={v.key} className="chip" aria-pressed={tags.includes(v.key)} onClick={() => toggleTag(v.key)}>
                {v.label}
                {score && score[v.key] > 0 && <span className="ml-1.5 font-mono opacity-60">{score[v.key]}</span>}
              </button>
            ))}
          </div>
          {!voted && <p className="mt-2 text-xs text-ink-2">Pick what fits, then vote. Your tags are saved with your vote.</p>}
        </div>

        <div>
          <p className="mb-2 text-sm font-semibold">On TikTok</p>
          {found === null && <p className="text-xs text-ink-2">Searching TikTok for this cafe…</p>}
          {found?.length === 0 && (
            <p className="text-xs text-ink-2">
              {searchOff ? "TikTok search isn't available right now. Try again later." : "Nobody has posted about this cafe on TikTok yet."}
            </p>
          )}
          {playing && <PlayerModal video={playing} onClose={() => setPlaying(null)} />}
          {found && found.length > 0 && (
            <div className="-mx-5 flex snap-x gap-3 overflow-x-auto px-5 pb-1">
              {found.map((v) => (
                <VideoCard key={v.id} video={v} onPlay={() => setPlaying(v)} />
              ))}
            </div>
          )}
        </div>

        {reviews.length > 0 && (
          <div>
            <p className="mb-2 text-sm font-semibold">Reviews on Google</p>
            <ul className="space-y-3">
              {reviews.map((r, i) => (
                <li key={i} className="rounded-xl bg-mist p-3">
                  <div className="flex items-center gap-2 text-xs">
                    {r.authorPhoto && <img src={r.authorPhoto} alt="" className="h-5 w-5 rounded-full" referrerPolicy="no-referrer" />}
                    {r.authorUri ? (
                      <a href={r.authorUri} target="_blank" rel="noreferrer" className="font-semibold hover:underline">
                        {r.author}
                      </a>
                    ) : (
                      <span className="font-semibold">{r.author}</span>
                    )}
                    {r.rating != null && <span className="font-mono text-ink-2">{r.rating}/5</span>}
                    {r.when && <span className="ml-auto text-ink-2">{r.when}</span>}
                  </div>
                  <p className="mt-1.5 line-clamp-5 text-sm leading-snug">{r.text}</p>
                </li>
              ))}
            </ul>
          </div>
        )}
      </div>
    </div>
  );
}

// TikTok's player only plays on other sites with the parameters its own embed script adds (the referring
// page and embed_from); without them it shows a "Watch on TikTok" screen instead of the video.
function tiktokPlayerUrl(id: string, muted: boolean) {
  const params = new URLSearchParams({
    lang: "en-US",
    referrer: `${window.location.origin}/`,
    embed_from: "embed_video",
    autoplay: "1",
    muted: muted ? "1" : "0",
    music_info: "1",
    description: "1",
    rel: "0",
  });
  return `https://www.tiktok.com/player/v1/${id}?${params}`;
}

function TikTokPlayer({ video, muted, className }: { video: FoundVideo; muted: boolean; className?: string }) {
  return (
    <iframe
      src={tiktokPlayerUrl(video.id, muted)}
      className={className}
      allow="autoplay; encrypted-media; fullscreen; picture-in-picture; clipboard-write"
      title={video.title ?? `TikTok by @${video.author}`}
    />
  );
}

function PlayerModal({ video, onClose }: { video: FoundVideo; onClose: () => void }) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);
  return (
    <div className="fixed inset-0 z-[60] flex flex-col items-center justify-center bg-black/90 p-4" onClick={onClose}>
      <div className="flex h-full max-h-[760px] w-full max-w-[400px] flex-col" onClick={(e) => e.stopPropagation()}>
        <div className="mb-3 flex items-center justify-between text-white">
          <button onClick={onClose} className="rounded-full bg-white px-4 py-2 text-sm font-semibold text-ink">
            ✕ Close
          </button>
          <a href={video.url} target="_blank" rel="noreferrer" className="text-sm font-semibold underline">
            Open in TikTok ↗
          </a>
        </div>
        <TikTokPlayer video={video} muted={false} className="min-h-0 w-full flex-1 rounded-2xl bg-black" />
      </div>
    </div>
  );
}

function VideoCard({ video, onPlay }: { video: FoundVideo; onPlay: () => void }) {
  return (
    <button onClick={onPlay} className="group block w-[168px] shrink-0 snap-start text-left">
      <div className="relative aspect-[9/16] overflow-hidden rounded-xl bg-ink">
        {video.thumb && <img src={video.thumb} alt="" className="absolute inset-0 h-full w-full object-cover" referrerPolicy="no-referrer" />}
        {video.preview && (
          <video
            src={video.preview}
            poster={video.thumb ?? undefined}
            className="absolute inset-0 h-full w-full object-cover"
            autoPlay
            muted
            loop
            playsInline
            preload="metadata"
          />
        )}
        <span className="absolute inset-x-0 bottom-0 h-1/3 bg-gradient-to-t from-black/70 to-transparent" />
        <span className="absolute left-1/2 top-1/2 grid h-12 w-12 -translate-x-1/2 -translate-y-1/2 place-items-center rounded-full bg-black/45 text-white transition group-hover:scale-110 group-hover:bg-red">
          <svg width="18" height="18" viewBox="0 0 24 24" fill="currentColor" aria-hidden>
            <path d="M8 5v14l11-7z" />
          </svg>
        </span>
        <span className="absolute bottom-2 left-2 right-2 flex items-center justify-between text-[11px] font-semibold text-white">
          <span className="truncate">@{video.author}</span>
          {video.duration && <span className="font-mono">{video.duration}</span>}
        </span>
      </div>
      {video.title && <p className="mt-1.5 line-clamp-2 text-xs leading-snug text-ink-2">{video.title}</p>}
    </button>
  );
}

// Full-screen swipe feed, for screens too narrow to keep the feed beside the map.
function Feed(props: {
  cafes: Cafe[];
  scores: Map<number, Score>;
  myVotes: Map<number, string[]>;
  onVote: (cafeId: number) => void;
  onGo: (cafeId: number) => void;
  onClose: () => void;
}) {
  return (
    <div className="fixed inset-0 z-50 bg-black text-white">
      <button onClick={props.onClose} className="absolute left-4 top-[max(1rem,env(safe-area-inset-top))] z-20 rounded-full bg-white px-4 py-2 text-sm font-semibold text-ink">
        ← Map
      </button>
      <VideoFeed {...props} headerTop="pt-[calc(4rem+env(safe-area-inset-top))]" />
    </div>
  );
}

// Vertical swipe feed of TikToks from the given cafes, nearest first.
function VideoFeed(props: {
  cafes: Cafe[];
  scores: Map<number, Score>;
  myVotes: Map<number, string[]>;
  onVote: (cafeId: number) => void;
  onGo: (cafeId: number) => void;
  headerTop?: string;
  // The desktop rail plays TikTok's player on its own. Phones show Google's preview clip and load TikTok's
  // player only on a tap: TikTok rate-limits its player per connection and then shows an "open the app"
  // screen instead of the video.
  autoPlayer?: boolean;
}) {
  const [items, setItems] = useState<{ video: FoundVideo; cafe: Cafe }[] | null>(null);
  const [active, setActive] = useState(0);
  const [playing, setPlaying] = useState<string | null>(null);
  const scroller = useRef<HTMLDivElement>(null);
  const { cafes } = props;

  // Only the video on screen gets TikTok's player; loading one per video trips TikTok's rate limit.
  useEffect(() => {
    const root = scroller.current;
    if (!root) return;
    const io = new IntersectionObserver(
      (entries) => {
        for (const e of entries)
          if (e.isIntersecting) {
            setActive(Number((e.target as HTMLElement).dataset.index));
            setPlaying(null);
          }
      },
      { root, threshold: 0.6 },
    );
    root.querySelectorAll("section").forEach((el) => io.observe(el));
    return () => io.disconnect();
  }, [items]);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      // Search nearest-first in batches until enough different cafes have videos.
      const lists: { video: FoundVideo; cafe: Cafe }[][] = [];
      for (let i = 0; i < cafes.length && lists.filter((l) => l.length).length < FEED_DISTINCT_CAFES; i += FEED_BATCH) {
        const batch = await Promise.all(
          cafes.slice(i, i + FEED_BATCH).map((cafe) =>
            fetchVideos(cafe)
              .then((d) => d.videos.map((video) => ({ video, cafe })))
              .catch(() => []),
          ),
        );
        if (cancelled) return;
        lists.push(...batch.filter((l) => l.length));
      }

      // Round-robin: one video per cafe per round, so every cafe appears once before any repeats.
      // The same video can match two cafes, so each cafe takes its next video nobody has shown yet.
      const out: { video: FoundVideo; cafe: Cafe }[] = [];
      const seen = new Set<string>();
      const next = lists.map(() => 0);
      for (let progressed = true; progressed; ) {
        progressed = false;
        lists.forEach((l, k) => {
          while (next[k] < l.length && seen.has(l[next[k]].video.id)) next[k]++;
          if (next[k] >= l.length) return;
          seen.add(l[next[k]].video.id);
          out.push(l[next[k]++]);
          progressed = true;
        });
      }
      setItems(out);
      setActive(0);
      scroller.current?.scrollTo(0, 0);
    })();
    return () => {
      cancelled = true;
    };
  }, [cafes]);

  if (items === null || items.length === 0) {
    return (
      <div className="grid h-full place-items-center p-8 text-center">
        <div>
          <p className="font-display text-2xl font-bold tracking-tight">{items === null ? "Finding TikToks near you…" : "No TikToks nearby yet"}</p>
          {items !== null && <p className="mt-2 text-sm text-white/70">Nobody has posted about the cafes around you. Try another part of the map.</p>}
        </div>
      </div>
    );
  }

  return (
    <div ref={scroller} className="h-full snap-y snap-mandatory overflow-y-scroll overscroll-contain">
      {items.map(({ video, cafe }, index) => {
        const voted = props.myVotes.has(cafe.id);
        return (
          <section key={video.id} data-index={index} className="relative flex h-full snap-start snap-always items-center justify-center overflow-hidden">
            {video.thumb && (
              <img src={video.thumb} alt="" className="absolute inset-0 h-full w-full scale-110 object-cover opacity-40 blur-2xl" referrerPolicy="no-referrer" />
            )}
            <div className="relative h-full w-full max-w-[min(100%,56.25dvh)] pt-24">
              {index === active && (props.autoPlayer || playing === video.id) ? (
                <TikTokPlayer video={video} muted={!!props.autoPlayer} className="h-full w-full" />
              ) : (
                <>
                  {video.preview ? (
                    <video
                      src={video.preview}
                      poster={video.thumb ?? undefined}
                      className="h-full w-full object-cover"
                      autoPlay={index === active}
                      muted
                      loop
                      playsInline
                    />
                  ) : video.thumb ? (
                    <img src={video.thumb} alt="" className="h-full w-full object-cover" referrerPolicy="no-referrer" />
                  ) : (
                    <div className="grid h-full w-full place-items-center px-8 text-center">
                      <p className="font-display text-2xl font-bold leading-tight tracking-tight">{video.title ?? `@${video.author}`}</p>
                    </div>
                  )}
                  <button
                    onClick={() => setPlaying(video.id)}
                    aria-label={`Play this TikTok by @${video.author}`}
                    className="absolute left-1/2 top-1/2 grid h-16 w-16 -translate-x-1/2 -translate-y-1/2 place-items-center rounded-full bg-white/90 text-ink shadow-lg"
                  >
                    <svg width="24" height="24" viewBox="0 0 24 24" fill="currentColor" aria-hidden>
                      <path d="M8 5v14l11-7z" />
                    </svg>
                  </button>
                  <a
                    href={video.url}
                    target="_blank"
                    rel="noreferrer"
                    className="absolute bottom-[max(1.25rem,env(safe-area-inset-bottom))] right-4 rounded-full bg-black/60 px-4 py-2 text-sm font-semibold text-white"
                  >
                    Open in TikTok ↗
                  </a>
                  {video.title && (
                    <p className="absolute bottom-[max(1.25rem,env(safe-area-inset-bottom))] left-4 right-44 line-clamp-2 text-sm text-white/90 [text-shadow:0_1px_4px_rgba(0,0,0,0.6)]">
                      {video.title}
                    </p>
                  )}
                </>
              )}
            </div>
            {/* Cafe details sit above the player so they never cover TikTok's own controls. */}
            <div
              className={`absolute inset-x-0 top-0 flex items-start justify-between gap-3 bg-gradient-to-b from-black/80 to-transparent px-4 pb-6 ${props.headerTop ?? "pt-4"}`}
            >
              <button onClick={() => props.onGo(cafe.id)} className="min-w-0 text-left hover:underline">
                <p className="truncate font-display text-xl font-bold tracking-tight">{cafe.name}</p>
                <p className="truncate text-xs text-white/75">
                  @{video.author}
                  {video.date && ` · ${video.date}`}
                </p>
              </button>
              <button
                onClick={() => !voted && props.onVote(cafe.id)}
                aria-label={voted ? "You voted for this cafe" : "Vote for this cafe"}
                className={`shrink-0 rounded-full px-3 py-2 font-mono text-xs font-bold ${voted ? "bg-white text-red" : "bg-red text-white"}`}
              >
                {voted ? "Voted" : "Vote"} · {props.scores.get(cafe.id)?.votes ?? 0}
              </button>
            </div>
          </section>
        );
      })}
    </div>
  );
}
