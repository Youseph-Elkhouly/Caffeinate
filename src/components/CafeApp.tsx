"use client";

import { Fragment, useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { Map as MlMap, Marker, setWorkerUrl, type ExpressionSpecification, type FillLayerSpecification, type GeoJSONSource, type SymbolLayerSpecification } from "maplibre-gl";
import "maplibre-gl/dist/maplibre-gl.css";
import { supabase } from "@/lib/supabase";
import type { LiveStatus } from "@/app/api/open-now/route";
import { cafeStatus, cafeTimeZone, STATUS_COLORS, type Status } from "@/lib/hours";
import { isNativeApp, openInApp, openLink, share, tapFeedback, watchLocation } from "@/lib/native";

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
  // "coffee" for cafes and coffee shops; otherwise the kind of place that also serves coffee (see KIND_LABELS).
  category: string;
};
// How a place that isn't a coffee shop first is labelled in the list.
const KIND_LABELS: Record<string, string> = {
  bakery: "Bakery",
  brunch: "Brunch",
  juice: "Juice bar",
  dessert: "Dessert",
  bubble_tea: "Bubble tea",
  donut: "Donuts",
  bagel: "Bagels",
  tea: "Tea room",
};
type Score = {
  cafe_id: number;
  votes: number;
  votes_24h: number;
  laptop: number;
  business: number;
  quiet: number;
  date: number;
};
type Photo = { url: string; authors: { name: string; uri: string }[] };
type Review = {
  text: string;
  rating: number | null;
  when: string | null;
  author: string;
  authorUri: string | null;
  authorPhoto: string | null;
};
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
type Located = {
  loc: LatLng;
  source: "precise" | "approx" | "default";
  city?: string | null;
  // Two-letter country code from IP location, when known.
  country?: string | null;
  // Set when the visitor is outside Canada, where Caffeinate isn't yet: the map shows Toronto instead.
  outside?: boolean;
};
const countryName = (code: string | null | undefined) => {
  try {
    return code ? new Intl.DisplayNames(["en"], { type: "region" }).of(code) : null;
  } catch {
    return null;
  }
};

// Close in, the map tilts so the city's buildings stand up in 3D.
const TILT = { pitch: 52, bearing: -17 };

// Where the map opens for visitors outside Canada, or when we can't tell where they are: % Arabica in Union
// Station, our pick for a first coffee in Toronto, which leads their list.
const VENUE = { lat: 43.6455, lng: -79.3799 };
const VENUE_CAFE_ID = 111072183535;
// 3D buildings fade in over the first part of street level.
const BUILDINGS_FADE: ExpressionSpecification = ["interpolate", ["linear"], ["zoom"], 15, 0, 15.7, 1];
// The tiles bundle many buildings into one feature (one MultiPolygon can hold hundreds of houses), so the building
// a cafe is in is the one outline in the bundle that contains the cafe.
function outlineAt(geometry: GeoJSON.Geometry, [x, y]: [number, number] | number[]) {
  const polygons =
    geometry.type === "Polygon" ? [geometry.coordinates] : geometry.type === "MultiPolygon" ? geometry.coordinates : [];
  return polygons.find(([ring]) => {
    let inside = false;
    for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
      const [xi, yi] = ring[i];
      const [xj, yj] = ring[j];
      if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
    }
    return inside;
  });
}

// Cup pins: open cafes draw on top, so where cafes crowd together the open ones still show.
const CUP_LAYOUT: SymbolLayerSpecification["layout"] = {
  "icon-image": ["concat", "cup-", ["get", "status"]],
  "icon-allow-overlap": true,
  "icon-ignore-placement": true,
  "symbol-sort-key": ["match", ["get", "status"], "open", 3, "closing", 2, "closed", 1, 0],
};

// A small coffee cup in a status colour, with a white outline so it reads on any part of the map. Drawn at 2x.
function cupIcon(colour: string) {
  const size = 30;
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = size;
  const ctx = canvas.getContext("2d")!;
  const cup = () => {
    ctx.beginPath();
    ctx.moveTo(6, 9);
    ctx.lineTo(21, 9);
    ctx.lineTo(21, 17);
    ctx.quadraticCurveTo(21, 25, 13.5, 25);
    ctx.quadraticCurveTo(6, 25, 6, 17);
    ctx.closePath();
  };
  const handle = () => {
    ctx.beginPath();
    ctx.arc(22, 15, 3.6, -Math.PI / 2, Math.PI / 2);
  };
  ctx.lineJoin = "round";
  ctx.strokeStyle = "#ffffff";
  ctx.lineWidth = 5;
  cup();
  ctx.stroke();
  handle();
  ctx.stroke();
  ctx.fillStyle = colour;
  ctx.strokeStyle = colour;
  ctx.lineWidth = 2.4;
  cup();
  ctx.fill();
  handle();
  ctx.stroke();
  return ctx.getImageData(0, 0, size, size);
}

// A six-armed snowflake for the map's cold zones, drawn once at 2x.
function snowflakeIcon() {
  const size = 40;
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = size;
  const ctx = canvas.getContext("2d")!;
  ctx.translate(size / 2, size / 2);
  ctx.lineCap = "round";
  for (const [colour, width] of [
    ["rgba(91,127,176,0.55)", 5],
    ["#ffffff", 2.5],
  ] as const) {
    ctx.strokeStyle = colour;
    ctx.lineWidth = width;
    for (let arm = 0; arm < 6; arm++) {
      ctx.save();
      ctx.rotate((arm * Math.PI) / 3);
      ctx.beginPath();
      ctx.moveTo(0, 0);
      ctx.lineTo(0, -15);
      ctx.moveTo(0, -9);
      ctx.lineTo(-4, -13);
      ctx.moveTo(0, -9);
      ctx.lineTo(4, -13);
      ctx.stroke();
      ctx.restore();
    }
  }
  return ctx.getImageData(0, 0, size, size);
}

// One frame of the shimmer on the lake: a tile of short ripples that each drift a little and fade in and out,
// out of step with each other. Drawn at 2x; t is in seconds.
const RIPPLE_TILE = 160;
const RIPPLE_PERIOD_S = 7;
const RIPPLES = [
  { x: 14, y: 24, len: 34, phase: 0 },
  { x: 92, y: 46, len: 40, phase: 0.35 },
  { x: 48, y: 86, len: 30, phase: 0.6 },
  { x: 118, y: 118, len: 36, phase: 0.15 },
  { x: 30, y: 140, len: 26, phase: 0.8 },
  { x: 128, y: 72, len: 22, phase: 0.5 },
];
let rippleCanvas: HTMLCanvasElement | null = null;
function rippleFrame(t: number) {
  rippleCanvas ??= Object.assign(document.createElement("canvas"), { width: RIPPLE_TILE, height: RIPPLE_TILE });
  const ctx = rippleCanvas.getContext("2d", { willReadFrequently: true })!;
  ctx.clearRect(0, 0, RIPPLE_TILE, RIPPLE_TILE);
  ctx.lineWidth = 2.4;
  ctx.lineCap = "round";
  for (const r of RIPPLES) {
    const p = (t / RIPPLE_PERIOD_S + r.phase) % 1;
    ctx.strokeStyle = `rgba(255,255,255,${(Math.sin(Math.PI * p) * 0.75).toFixed(3)})`;
    const x0 = r.x + p * 12;
    // Drawn a tile to each side too, so a ripple drifting off one edge carries on from the other.
    for (const shift of [-RIPPLE_TILE, 0, RIPPLE_TILE]) {
      ctx.beginPath();
      for (let i = 0; i <= 12; i++) {
        const x = x0 + shift + (i / 12) * r.len;
        const y = r.y + Math.sin((i / 12) * Math.PI * 2) * 2.4;
        if (i === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      }
      ctx.stroke();
    }
  }
  return ctx.getImageData(0, 0, RIPPLE_TILE, RIPPLE_TILE);
}

// Places with no cafe this close are remote enough for the "too cold for cafes" snow.
const RURAL_KM = 75;
// A cafe on the zoomed-out map: [lng, lat, opening_hours, province].
type CafeDot = [number, number, string | null, string | null];
const nearestCafeKm = (dots: CafeDot[], at: LatLng) =>
  dots.reduce((best, [lng, lat]) => Math.min(best, distanceKm(at, { lat, lng })), Infinity);

// Falling snow for the "too cold" screen: fixed positions and speeds so every visit looks the same.
// Every third flake is a big, soft one close to the viewer; the rest are small and far.
const SNOW = Array.from(
  { length: 80 },
  (_, i) =>
    ({
      "--x": `${(i * 37 + (i % 3) * 11) % 100}%`,
      "--s": i % 3 === 0 ? `${8 + (i % 4) * 2}px` : `${2 + (i % 4)}px`,
      "--blur": i % 3 === 0 ? "1.5px" : "0px",
      "--o": i % 3 === 0 ? "0.75" : "0.95",
      "--d": i % 3 === 0 ? `${5 + (i % 4)}s` : `${9 + (i % 5) * 1.5}s`,
      "--delay": `${-((i * 0.61) % 12)}s`,
      "--sway": `${10 + (i % 5) * 6}px`,
    } as React.CSSProperties)
);

// A rough outline of Canada as [lng, lat]: the 49th parallel, the Great Lakes and St. Lawrence, around Maine,
// out to sea, the Arctic, and down the Alaska border and panhandle. It tells Buffalo, Seattle and Boston from
// Canada; cities facing each other across a river (Detroit and Windsor) can land on the same side.
// prettier-ignore
const CANADA: [number, number][] = [
  [-141, 69.7], [-141, 60.3], [-139, 60], [-137.5, 59], [-135, 59.6], [-133.4, 58.4], [-131, 56.4], [-130, 55.9],
  [-130.6, 54.7], [-133.5, 54.2], [-128.5, 50.5], [-125.5, 48.5], [-123.4, 48.25], [-123, 48.75], [-123.25, 49],
  [-95.15, 49], [-95.15, 49.38], [-94.6, 48.7], [-93, 48.6], [-89.6, 48], [-88.4, 48.3], [-84.8, 46.9],
  [-84.1, 46.5], [-83.5, 46.1], [-82.4, 45.2], [-82.4, 43], [-83.1, 42.3], [-82.5, 41.7], [-81.2, 42.2],
  [-79.8, 42.6], [-78.9, 42.9], [-79.1, 43.3], [-76.8, 43.6], [-76.2, 44.2], [-75.3, 44.85], [-74.7, 45],
  [-71.5, 45], [-71.1, 45.3], [-70.3, 45.9], [-69.2, 47.45], [-68.2, 47.35], [-67.8, 47.05], [-67.8, 45.7],
  [-67, 45.1], [-66.9, 44.6], [-60, 43], [-52, 46], [-52, 60], [-60, 70], [-60, 83.5], [-141, 83.5],
];
function inCanada({ lat, lng }: LatLng) {
  let inside = false;
  for (let i = 0, j = CANADA.length - 1; i < CANADA.length; j = i++) {
    const [xi, yi] = CANADA[i];
    const [xj, yj] = CANADA[j];
    if (yi > lat !== yj > lat && lng < ((xj - xi) * (lat - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}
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

const CAFE_FIELDS = "id,name,lat,lng,address,opening_hours,website,brand,internet_access,city,province,category";
// Canada has tens of thousands of cafes, so the app loads the area around a point (about 40 km each way)
// and adds more areas as the map moves.
const AREA_KM = 40;
// The cafes within a few kilometres come first, in one small request, so the list fills in before the wider area.
const NEAR_KM = 3;
async function loadCafesAround({ lat, lng }: LatLng, km = AREA_KM) {
  const dLat = km / 111;
  const dLng = km / (111 * Math.cos((lat * Math.PI) / 180));
  // Supabase returns at most 1,000 rows a request. The first page also counts the area, so the other pages
  // can all be fetched at once instead of one after another.
  const page = (from: number, count?: "exact") =>
    supabase
      .from("cafes")
      .select(CAFE_FIELDS, { count })
      .gte("lat", lat - dLat)
      .lte("lat", lat + dLat)
      .gte("lng", lng - dLng)
      .lte("lng", lng + dLng)
      .order("id")
      .range(from, from + 999);
  const first = await page(0, "exact");
  if (first.error) throw first.error;
  const froms = [];
  for (let from = 1000; from < (first.count ?? 0); from += 1000) froms.push(from);
  const rest = await Promise.all(froms.map((from) => page(from)));
  const failed = rest.find((r) => r.error);
  if (failed?.error) throw failed.error;
  return [first, ...rest].flatMap((r) => r.data as Cafe[]);
}

// The last area loaded is kept on the device, so the next visit shows cafes straight away while fresh ones load.
const AREA_CACHE = "caffeinate:area";
function cachedCafes(): Cafe[] {
  try {
    const cafes = JSON.parse(localStorage.getItem(AREA_CACHE) ?? "[]");
    return Array.isArray(cafes) ? cafes : [];
  } catch {
    return [];
  }
}
function cacheCafes(cafes: Cafe[]) {
  try {
    localStorage.setItem(AREA_CACHE, JSON.stringify(cafes));
  } catch {
    // Storage full or blocked: the next visit just loads from the network.
  }
}

// TikToks about a cafe, found by the server through Google's video results.
// Names that repeat nearby are chains, even when OpenStreetMap has no brand tag for them.
const chainNames = new Set<string>();
function noteChains(cafes: Cafe[]) {
  const counts = new Map<string, number>();
  for (const c of cafes) counts.set(c.name, (counts.get(c.name) ?? 0) + 1);
  for (const [name, n] of counts) if (n >= 3) chainNames.add(name);
}

// Each cafe's TikToks are fetched once per visit, so reopening the feed or a cafe is instant.
// The videos on file for many cafes come back in one quick request. null means nothing is on file, so the cafe
// needs a live search, which takes a second or two and costs a search credit.
const onFile = new Map<number, Promise<FoundVideo[] | null>>();
function videosOnFile(cafes: Cafe[]) {
  const todo = cafes.filter((c) => !onFile.has(c.id));
  if (todo.length) {
    const res = fetch("/api/tiktok/known", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        cafes: todo.map(({ id, name }) => ({ id, name })),
      }),
    })
      .then((r) => r.json() as Promise<{ videos: Record<string, FoundVideo[]> }>)
      .then((d) => d.videos)
      .catch(() => {
        for (const c of todo) onFile.delete(c.id);
        return {} as Record<string, FoundVideo[]>;
      });
    for (const c of todo)
      onFile.set(
        c.id,
        res.then((v) => v[c.id] ?? null)
      );
  }
  return Promise.all(cafes.map((c) => onFile.get(c.id)!));
}

const searched = new Map<number, Promise<{ videos: FoundVideo[]; reason?: string }>>();
async function fetchVideos(cafe: Cafe): Promise<{ videos: FoundVideo[]; reason?: string }> {
  const known = await onFile.get(cafe.id);
  if (known) return { videos: known };
  let search = searched.get(cafe.id);
  if (!search) {
    search = searchVideos(cafe);
    searched.set(cafe.id, search);
    // A failed search isn't kept, so the next look tries again.
    search.then(
      (d) => d.reason && searched.delete(cafe.id),
      () => searched.delete(cafe.id)
    );
  }
  return search;
}

async function searchVideos(cafe: Cafe): Promise<{ videos: FoundVideo[]; reason?: string }> {
  const isChain = !!cafe.brand || chainNames.has(cafe.name);
  // A chain's videos must name this location's street; with no address on file there is nothing to match.
  if (isChain && !cafe.address) return { videos: [] };
  const street = isChain ? cafe.address!.replace(/^[\d\s-]+/, "") : "";
  const res = await fetch(`/api/tiktok/search?${new URLSearchParams({ id: String(cafe.id), street })}`);
  return res.json();
}

const normalize = (s: string) =>
  s
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9 ]/g, " ");

const isDesktop = () => window.matchMedia("(min-width: 768px)").matches;
// Screens wide enough for the always-on TikTok rail (Tailwind's xl). Below that the rail isn't rendered at all:
// hidden, it would still load TikTok's player and use up TikTok's rate limit before anyone taps Play.
const WIDE = "(min-width: 1280px)";
const onWideChange = (cb: () => void) => {
  const m = window.matchMedia(WIDE);
  m.addEventListener("change", cb);
  return () => m.removeEventListener("change", cb);
};
const useWide = () =>
  useSyncExternalStore(
    onWideChange,
    () => window.matchMedia(WIDE).matches,
    () => false
  );
const mapPadding = () =>
  isDesktop()
    ? { top: 40, bottom: 40, left: 40, right: 40 }
    : { top: 90, bottom: window.innerHeight * 0.52, left: 20, right: 20 };

export default function CafeApp() {
  const mapEl = useRef<HTMLDivElement>(null);
  const map = useRef<MlMap | null>(null);
  const userMarker = useRef<Marker | null>(null);
  // Every cafe's [lng, lat], for the zoomed-out dots, for spotting stretches of map with no cafes at all, and
  // for "the nearest cafe is N km away". Loaded once, independently of the map.
  const cafeDots = useRef<CafeDot[]>([]);
  const [dotsLoaded, setDotsLoaded] = useState(false);
  useEffect(() => {
    fetch("/api/cafe-dots")
      .then((r) => r.json())
      .then((dots: CafeDot[]) => {
        cafeDots.current = dots;
        setDotsLoaded(true);
      })
      .catch(() => {});
  }, []);

  const [cafes, setCafes] = useState<Cafe[]>(() => {
    const cached = cachedCafes();
    noteChains(cached);
    return cached;
  });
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
  // On by default: nobody wants to walk to a closed cafe.
  const [openOnly, setOpenOnly] = useState(true);
  const [hideChains, setHideChains] = useState(false);
  const [feedOpen, setFeedOpen] = useState(false);
  const wide = useWide();
  // A video picked on a cafe's page, playing in the rail in place of the feed until it's closed.
  const [railVideo, setRailVideo] = useState<{ video: FoundVideo; cafe: Cafe } | null>(null);
  const [sheetUp, setSheetUp] = useState(false);
  // Height in px while the phone sheet is being dragged by its handle; null when it rests at a snap point.
  const [dragH, setDragH] = useState<number | null>(null);
  const drag = useRef<{ y: number; h: number } | null>(null);
  const [flash, setFlash] = useState<number | null>(null);
  const [mapReady, setMapReady] = useState(false);

  const userLoc = located?.loc ?? null;
  const cafeById = useMemo(() => new Map(cafes.map((c) => [c.id, c])), [cafes]);
  // Most cafes have no hours on file. For the ones near the visitor, Google is asked live whether they're open
  // (see /api/open-now); its answer fills in "unknown", and is kept only for this visit.
  const [liveStatus, setLiveStatus] = useState<Map<number, LiveStatus>>(new Map());
  const statusById = useMemo(() => {
    const m = new Map<number, { status: Status; label: string }>();
    for (const c of cafes) {
      const fromHours = cafeStatus(c.opening_hours, now, cafeTimeZone(c.province, c.lng));
      const live = fromHours.status === "unknown" ? liveStatus.get(c.id) : undefined;
      m.set(
        c.id,
        live === "open"
          ? { status: "open", label: "Open now" }
          : live === "closed"
            ? { status: "closed", label: "Closed now" }
            : live === "closed-for-good"
              ? { status: "closed", label: "Permanently closed" }
              : fromHours,
      );
    }
    return m;
  }, [cafes, now, liveStatus]);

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
  // How many areas are still loading, so an empty list can tell "still looking" from "nothing here".
  const [areasLoading, setAreasLoading] = useState(0);
  const loadArea = useCallback(
    (at: LatLng) => {
      if (loadedAreas.current.some((a) => distanceKm(a, at) < AREA_KM / 2)) return;
      loadedAreas.current.push(at);
      setAreasLoading((n) => n + 1);
      // The first area is where the visitor is, so it's the one kept for their next visit.
      const first = loadedAreas.current.length === 1;
      loadCafesAround(at, NEAR_KM).then(addCafes).catch(console.error);
      loadCafesAround(at)
        .then((area) => {
          addCafes(area);
          if (first) cacheCafes(area);
        })
        .catch(console.error)
        .finally(() => setAreasLoading((n) => n - 1));
    },
    [addCafes]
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

  // How many people have Caffeinate open right now, through Supabase Realtime Presence: each open tab joins one
  // shared channel, and everyone sees the count change as people arrive and leave.
  const [hereNow, setHereNow] = useState<number | null>(null);
  // Everyone who has ever opened Caffeinate (each browser gets an anonymous account), refreshed every minute.
  const [userCount, setUserCount] = useState<number | null>(null);
  useEffect(() => {
    const load = () =>
      supabase.rpc("user_count").then(({ data }) => {
        if (typeof data === "number") setUserCount(data);
      });
    load();
    const t = setInterval(load, 60_000);
    return () => clearInterval(t);
  }, []);
  useEffect(() => {
    const presence = supabase.channel("caffeinate-presence", { config: { presence: { key: crypto.randomUUID() } } });
    presence
      .on("presence", { event: "sync" }, () => setHereNow(Object.keys(presence.presenceState()).length))
      .subscribe((status) => {
        if (status === "SUBSCRIBED") presence.track({ since: Date.now() });
      });
    return () => {
      supabase.removeChannel(presence);
    };
  }, []);

  // Locate the visitor on load: IP location straight away (no prompt), then GPS when the browser allows it.
  useEffect(() => {
    let precise = false;
    const place = (next: Located) => {
      // Outside Canada? Say it's coming soon, and show downtown Toronto so the list is never empty.
      if (next.source !== "default" && !inCanada(next.loc))
        next = {
          loc: VENUE,
          source: "default",
          country: next.country,
          outside: true,
        };
      setLocated((cur) => (cur?.source === "precise" && next.source !== "precise" ? cur : next));
    };
    // ?at=lat,lng pretends the visitor is there, for testing and demos.
    const at = new URLSearchParams(window.location.search).get("at")?.split(",").map(Number);
    if (at?.length === 2 && at.every(Number.isFinite)) {
      place({ loc: { lat: at[0], lng: at[1] }, source: "precise" });
      return;
    }
    fetch("/api/locate")
      .then((r) => r.json())
      .then(
        (d) =>
          !precise &&
          d.loc &&
          place({
            loc: d.loc,
            source: "approx",
            city: d.city,
            country: d.country,
          })
      )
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
        // Most cafes have no hours on file, so "Open now" hides the ones known to be closed and keeps the rest.
        if (openOnly && statusById.get(c.id)?.status === "closed") return false;
        return true;
      }),
    [cafes, hideChains, openOnly, statusById]
  );

  const rankScore = useCallback(
    (id: number) => {
      const s = scores.get(id);
      if (!s) return 0;
      return vibe ? s[vibe] * 3 + s.votes : s.votes + s.votes_24h * 0.5;
    },
    [scores, vibe]
  );

  // The visitor's city: the most common city among the 50 cafes closest to them (within reach). The top 10 is
  // for that city.
  const areaCity = useMemo(() => {
    if (!userLoc) return null;
    const counts = new Map<string, number>();
    const near = cafes.filter((c) => distanceKm(userLoc, c) < AREA_KM);
    for (const c of near.sort((a, b) => distanceKm(userLoc, a) - distanceKm(userLoc, b)).slice(0, 50))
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
    [visible, scores, vibe, rankScore, areaCity, userLoc]
  );
  const rankOf = useMemo(() => new Map(leaderboard.map((c, i) => [c.id, i + 1])), [leaderboard]);

  // Every cafe that passes the filters, closest first.
  // With "Open now" on, cafes known to be open come first (closest first), then the ones with no hours listed.
  const knownOpen = useCallback(
    (id: number) => ["open", "closing"].includes(statusById.get(id)?.status ?? ""),
    [statusById]
  );
  const nearby = useMemo(() => {
    if (!userLoc) return [];
    return visible
      .map((c) => ({ c, d: distanceKm(userLoc, c), open: knownOpen(c.id) }))
      .sort((a, b) => (openOnly ? Number(b.open) - Number(a.open) : 0) || a.d - b.d);
  }, [userLoc, visible, openOnly, knownOpen]);
  const openCount = useMemo(() => nearby.filter((n) => n.open).length, [nearby]);
  const [nearShown, setNearShown] = useState(NEAR_PAGE);

  // Ask about the nearest cafes with no hours: 20 at first, 20 more each time the list grows.
  const askedLive = useRef(new Set<number>());
  useEffect(() => {
    if (!userLoc) return;
    const allowance = 20 * Math.ceil(nearShown / NEAR_PAGE);
    const batch = cafes
      .filter((c) => !c.opening_hours && !askedLive.current.has(c.id) && distanceKm(userLoc, c) < 5)
      .sort((a, b) => distanceKm(userLoc, a) - distanceKm(userLoc, b))
      .slice(0, Math.max(0, allowance - askedLive.current.size));
    if (!batch.length) return;
    for (const c of batch) askedLive.current.add(c.id);
    fetch("/api/open-now", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ ids: batch.map((c) => c.id) }),
    })
      .then((r) => r.json())
      .then(({ statuses }: { statuses: Record<number, LiveStatus> }) =>
        setLiveStatus((prev) => {
          const next = new Map(prev);
          for (const [id, status] of Object.entries(statuses)) next.set(Number(id), status);
          return next;
        }),
      )
      .catch(() => {});
  }, [userLoc, cafes, nearShown]);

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
      const { data } = await supabase.rpc("search_cafes", {
        q,
        at_lat: from.lat,
        at_lng: from.lng,
      });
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
      ...TILT,
      attributionControl: { compact: true },
    });
    map.current = m;

    m.on("load", () => {
      const empty = { type: "FeatureCollection" as const, features: [] };

      // Cafes are small cups coloured by whether they're open: green open, amber closing soon, grey closed,
      // pale grey hours unknown.
      for (const status of ["open", "closing", "closed", "unknown"] as const)
        m.addImage(`cup-${status}`, cupIcon(STATUS_COLORS[status]), {
          pixelRatio: 2,
        });

      // The parts of Canada far from any cafe (the north, the bush) frost over, with drifting snowflakes and a
      // "Too cold for cafés" label, while zoomed out. Built by scripts/make-cold-zones.mjs.
      m.addImage("snowflake", snowflakeIcon(), { pixelRatio: 2 });
      m.addSource("cold-zones", {
        type: "geojson",
        data: "/cold-zones.geojson",
      });
      // A heatmap of the cold cells, so the frost is one soft field with feathered edges, not a staircase of
      // squares. The radius doubles with each zoom level to keep the cells overlapping.
      m.addLayer({
        id: "too-cold",
        type: "heatmap",
        source: "cold-zones",
        maxzoom: 8.5,
        filter: ["==", ["get", "kind"], "cold"],
        paint: {
          "heatmap-radius": ["interpolate", ["exponential", 2], ["zoom"], 2, 7, 8, 448],
          "heatmap-intensity": 0.5,
          "heatmap-color": [
            "interpolate",
            ["linear"],
            ["heatmap-density"],
            0,
            "rgba(223,234,250,0)",
            0.25,
            "rgba(223,234,250,0.55)",
            0.6,
            "rgba(230,239,252,0.85)",
            1,
            "rgba(240,246,253,0.92)",
          ],
          "heatmap-opacity": ["interpolate", ["linear"], ["zoom"], 6, 1, 8.5, 0],
        },
      });
      for (const id of ["too-cold-flakes-a", "too-cold-flakes-b"])
        m.addLayer({
          id,
          type: "symbol",
          source: "cold-zones",
          maxzoom: 7.5,
          filter: ["==", ["get", "kind"], "flake"],
          layout: {
            "icon-image": "snowflake",
            "icon-allow-overlap": true,
            "icon-size": ["interpolate", ["linear"], ["zoom"], 3, 0.55, 7, 1],
          },
          paint: { "icon-opacity": 0 },
        });
      m.addLayer({
        id: "too-cold-label",
        type: "symbol",
        source: "cold-zones",
        maxzoom: 7,
        filter: ["==", ["get", "kind"], "label"],
        layout: {
          "text-field": "Too cold for cafés",
          "text-font": ["Noto Sans Italic"],
          "text-size": ["interpolate", ["linear"], ["zoom"], 3, 12, 6, 17],
          "text-letter-spacing": 0.08,
        },
        paint: {
          "text-color": "#5b7fb0",
          "text-halo-color": "#ffffff",
          "text-halo-width": 1.5,
        },
      });
      // The map's animations (falling snow, the shimmer on the water) share one 15-frames-a-second clock, so the
      // map redraws once per tick whatever is running. Nothing ticks while the map is being dragged or zoomed, so
      // the gesture gets every frame, nor for anyone who has asked for less motion.
      const animations = new Map<string, (seconds: number) => void>();
      const clockStart = performance.now();
      let clock: ReturnType<typeof setInterval> | undefined;
      const setAnimation = (name: string, frame: ((seconds: number) => void) | null) => {
        if (frame && !window.matchMedia("(prefers-reduced-motion: reduce)").matches) animations.set(name, frame);
        else animations.delete(name);
        if (animations.size && !clock)
          clock = setInterval(() => {
            if (m.isMoving()) return;
            const seconds = (performance.now() - clockStart) / 1000;
            for (const frame of animations.values()) frame(seconds);
          }, 66);
        if (!animations.size && clock) {
          clearInterval(clock);
          clock = undefined;
        }
      };
      m.on("remove", () => clearInterval(clock));

      // Each flake layer drifts down and fades in then out; the two run half a cycle apart, so the snow never
      // visibly jumps back to the top. It only animates while the cold zones are in view.
      const animateFlakes = (seconds: number) => {
        const t = (seconds / 4) % 1;
        [t, (t + 0.5) % 1].forEach((phase, i) => {
          const id = i === 0 ? "too-cold-flakes-a" : "too-cold-flakes-b";
          m.setPaintProperty(id, "icon-translate", [Math.sin(phase * Math.PI * 2 + i) * 6, phase * 28 - 14]);
          m.setPaintProperty(id, "icon-opacity", Math.sin(phase * Math.PI) * 0.95);
        });
      };
      const syncFlakes = () => setAnimation("snow", m.getZoom() < 7.5 ? animateFlakes : null);
      m.on("moveend", syncFlakes);
      syncFlakes();

      // Lakes and the sea are a clean pale blue with a slow shimmer of ripples on top, which only animates while
      // water is on screen and the map is zoomed in far enough for the ripples to show.
      const styleLayers = m.getStyle().layers;
      const waterAt = styleLayers.findIndex((l) => l.id === "water");
      const water = styleLayers[waterAt] as FillLayerSpecification | undefined;
      if (water) {
        m.setPaintProperty("water", "fill-color", "#c6d4de");
        m.addImage("ripple", rippleFrame(0), { pixelRatio: 2 });
        m.addLayer(
          {
            id: "water-ripple",
            type: "fill",
            source: water.source,
            "source-layer": water["source-layer"],
            filter: water.filter,
            paint: {
              "fill-pattern": "ripple",
              "fill-opacity": ["interpolate", ["linear"], ["zoom"], 5, 0, 8, 1],
            },
          },
          styleLayers[waterAt + 1]?.id
        );
        const animateRipples = (seconds: number) => m.updateImage("ripple", rippleFrame(seconds));
        const syncRipples = () =>
          setAnimation(
            "water",
            m.getZoom() >= 7 && m.queryRenderedFeatures({ layers: ["water-ripple"] }).length > 0 ? animateRipples : null
          );
        // Water is only known to be on screen once the view's tiles have drawn.
        m.on("moveend", () => m.once("idle", syncRipples));
        m.once("idle", syncRipples);
      }

      // Caffeinate is Canada-only, so everywhere else is faded out behind a red border.
      m.addSource("outside-canada", { type: "geojson", data: empty });
      m.addLayer({
        id: "outside-canada",
        type: "fill",
        source: "outside-canada",
        paint: { "fill-color": "#e9e8e2", "fill-opacity": 0.82 },
      });
      m.addSource("canada", { type: "geojson", data: empty });
      m.addLayer({
        id: "canada-border",
        type: "line",
        source: "canada",
        paint: {
          "line-color": "#D7261E",
          "line-opacity": 0.75,
          "line-width": ["interpolate", ["linear"], ["zoom"], 3, 1, 10, 2.5],
        },
      });
      fetch("/canada.geojson")
        .then((r) => r.json())
        .then((canada: GeoJSON.FeatureCollection<GeoJSON.MultiPolygon>) => {
          (m.getSource("canada") as GeoJSONSource).setData(canada);
          // The world with a hole for each piece of Canada (mainland and islands).
          const holes = canada.features[0].geometry.coordinates.map((polygon) => polygon[0]);
          const world = [
            [-180, -85],
            [180, -85],
            [180, 85],
            [-180, 85],
            [-180, -85],
          ];
          (m.getSource("outside-canada") as GeoJSONSource).setData({
            type: "Feature",
            properties: {},
            geometry: { type: "Polygon", coordinates: [world, ...holes] },
          });
        })
        .catch(() => {});

      // Zoomed out, every cafe in Canada shows as a small dot; zoomed in, the detailed pins take over.
      m.addSource("cafe-overview", { type: "geojson", data: empty });
      // Cups sit under the map's place names, so town and city names stay readable over a crowd of cafes.
      const placeLabels = m
        .getStyle()
        .layers.find((l) => l.type === "symbol" && /place|label_(city|town|village)/.test(l.id))?.id;

      // Buildings stand up in 3D at street level (OpenStreetMap heights), under the cups and place names. Below
      // that the map stays flat: the tiles' houses are too small and rough to look like anything but noise in 3D.
      // They fade in at full height rather than growing out of the ground, and are fully opaque once in, since
      // anything less makes the map draw every building twice, every frame.
      m.setLight({ anchor: "viewport", color: "#FFFFFF", intensity: 0.38, position: [1.3, 200, 35] });
      m.addLayer(
        {
          id: "buildings-3d",
          type: "fill-extrusion",
          source: "openmaptiles",
          "source-layer": "building",
          minzoom: 15,
          paint: {
            "fill-extrusion-color": "#EEECE6",
            "fill-extrusion-height": ["coalesce", ["get", "render_height"], 6],
            "fill-extrusion-base": ["coalesce", ["get", "render_min_height"], 0],
            "fill-extrusion-opacity": BUILDINGS_FADE,
            "fill-extrusion-vertical-gradient": false,
          },
        },
        placeLabels,
      );
      // A warm red cap on the roof of each building a cafe is in, so you can see where a cafe is on the block. It's
      // a thin slab on top rather than a recoloured building: the tiles bundle many buildings into one feature, so
      // colouring a feature would light up a whole block, and a second building drawn on the first would flicker
      // where the walls meet.
      m.addSource("cafe-buildings", { type: "geojson", data: empty });
      m.addLayer(
        {
          id: "cafe-buildings",
          type: "fill-extrusion",
          source: "cafe-buildings",
          minzoom: 15,
          paint: {
            "fill-extrusion-color": "#E58F85",
            "fill-extrusion-base": ["coalesce", ["get", "render_height"], 6],
            "fill-extrusion-height": ["+", ["coalesce", ["get", "render_height"], 6], 1.2],
            "fill-extrusion-opacity": BUILDINGS_FADE,
          },
        },
        placeLabels,
      );
      m.addLayer(
        {
          id: "cafe-overview",
          type: "symbol",
          source: "cafe-overview",
          maxzoom: 9,
          layout: {
            ...CUP_LAYOUT,
            "icon-size": ["interpolate", ["linear"], ["zoom"], 3, 0.32, 9, 0.6],
          },
        },
        placeLabels
      );

      m.addSource("cafes", {
        type: "geojson",
        data: { type: "FeatureCollection", features: [] },
      });
      m.addLayer(
        {
          id: "cafe-dot",
          type: "symbol",
          source: "cafes",
          minzoom: 9,
          filter: ["==", ["get", "votes"], 0],
          layout: {
            ...CUP_LAYOUT,
            "icon-size": ["interpolate", ["linear"], ["zoom"], 9, 0.6, 16, 1.05],
          },
        },
        placeLabels
      );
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
        paint: {
          "text-color": "#17140F",
          "text-halo-color": "#ffffff",
          "text-halo-width": 1.5,
        },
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
          status: statusById.get(c.id)?.status ?? "unknown",
        },
      })),
    });
  }, [mapReady, visible, scores, statusById]);

  // Panning to another city loads its cafes once the map is zoomed in far enough to show them. Panning out of
  // Canada says Caffeinate is coming there; panning somewhere truly remote (the north, the bush), with no cafe
  // for RURAL_KM, says it's too cold for them.
  const [mapOutside, setMapOutside] = useState(false);
  const [tooCold, setTooCold] = useState(false);
  useEffect(() => {
    const m = map.current;
    if (!mapReady || !m) return;
    const onMove = () => {
      const c = m.getCenter();
      const outside = m.getZoom() >= 2.5 && !inCanada({ lat: c.lat, lng: c.lng });
      setMapOutside(outside);
      setTooCold(
        !outside &&
          m.getZoom() >= 5 &&
          cafeDots.current.length > 0 &&
          nearestCafeKm(cafeDots.current, { lat: c.lat, lng: c.lng }) > RURAL_KM
      );
      if (m.getZoom() < 10) return;
      loadArea({ lat: c.lat, lng: c.lng });
    };
    m.on("moveend", onMove);
    return () => {
      m.off("moveend", onMove);
    };
  }, [mapReady, loadArea]);

  // Street level: cap the building each visible cafe is in. Building outlines are looked up under each pin on the
  // flat building layer (the 3D one would return whatever tall building stands in front of it on a tilted map),
  // then narrowed to the one outline holding the pin. Pins between buildings (on a patio, say) get no cap.
  useEffect(() => {
    const m = map.current;
    if (!mapReady || !m) return;
    const capped = new Map<string | number, GeoJSON.Feature>();
    const highlight = () => {
      if (m.getZoom() < 15) return;
      const before = capped.size;
      for (const cafe of m.queryRenderedFeatures({ layers: ["cafe-dot", "cafe-voted"] }).slice(0, 600)) {
        const id = cafe.properties.id as number;
        if (capped.has(id)) continue;
        const [lng, lat] = (cafe.geometry as GeoJSON.Point).coordinates;
        const building = m.queryRenderedFeatures(m.project([lng, lat]), { layers: ["building"] })[0];
        const outline = building && outlineAt(building.geometry, [lng, lat]);
        // Copied into plain arrays and objects: the map drops data still tied to the tile it was read from.
        if (outline)
          capped.set(id, {
            type: "Feature",
            properties: { ...building.properties },
            geometry: { type: "Polygon", coordinates: outline.map((ring) => ring.map(([x, y]) => [x, y])) },
          });
      }
      if (capped.size !== before)
        (m.getSource("cafe-buildings") as GeoJSONSource).setData({
          type: "FeatureCollection",
          features: [...capped.values()],
        });
    };
    // After the map settles, and again once new cafe pins have been drawn.
    const onPins = (e: object) => {
      if ("sourceId" in e && e.sourceId === "cafes") m.once("idle", highlight);
    };
    m.on("idle", highlight);
    m.on("data", onPins);
    return () => {
      m.off("idle", highlight);
      m.off("data", onPins);
    };
  }, [mapReady]);

  // Once both the map and the dots are ready: draw the dots, and re-check the view for the "too cold" overlay.
  // Handing the map tens of thousands of dots stalls it for a moment, so the minute-by-minute refresh only does
  // it when some cafe has actually opened or closed.
  const dotStatuses = useRef("");
  useEffect(() => {
    const m = map.current;
    if (!mapReady || !dotsLoaded || !m) return;
    const statuses = cafeDots.current.map(([lng, , hours, province]) => cafeStatus(hours, now, cafeTimeZone(province, lng)).status);
    const signature = statuses.join();
    if (signature === dotStatuses.current) return;
    dotStatuses.current = signature;
    (m.getSource("cafe-overview") as GeoJSONSource).setData({
      type: "FeatureCollection",
      features: cafeDots.current.map(([lng, lat], i) => ({
        type: "Feature",
        properties: { status: statuses[i] },
        geometry: { type: "Point", coordinates: [lng, lat] },
      })),
    });
  }, [mapReady, dotsLoaded, now]);
  useEffect(() => {
    if (mapReady && dotsLoaded) map.current?.fire("moveend");
  }, [mapReady, dotsLoaded]);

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
    // The blue dot means "you are here", so it only shows when we actually know where that is.
    if (located.source === "default") userMarker.current.remove();
    else userMarker.current.setLngLat([located.loc.lng, located.loc.lat]).addTo(m);
    if (centredOn.current !== located.source && !selectedId) {
      centredOn.current = located.source;
      // IP location is only good to a few kilometres, so show the area rather than one street.
      const zoom = located.source === "approx" ? 12.5 : 15.2;
      m.flyTo({
        center: [located.loc.lng, located.loc.lat],
        zoom,
        ...(zoom >= 14 ? TILT : { pitch: 0 }),
        padding: mapPadding(),
        speed: 1.1,
        essential: true,
      });
    }
  }, [mapReady, located, selectedId]);

  const selectCafe = useCallback(
    (id: number) => {
      setSelectedId(id);
      // On a phone a cafe opens full height, so its name, vote and videos are in view without dragging.
      setSheetUp(true);
      const c = cafeById.get(id);
      if (c)
        map.current?.flyTo({
          center: [c.lng, c.lat],
          zoom: 16.2,
          ...TILT,
          padding: mapPadding(),
          speed: 1.2,
          essential: true,
        });
    },
    [cafeById]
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
      drag.current = {
        y: e.clientY,
        h: e.currentTarget.parentElement!.getBoundingClientRect().height,
      };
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
          map.current?.flyTo({
            center: [data.lng, data.lat],
            zoom: 16.2,
            ...TILT,
            padding: mapPadding(),
            essential: true,
          });
        });
  }, [mapReady, cafes, cafeById, selectCafe, addCafes]);

  const recentre = () => {
    if (userLoc)
      map.current?.flyTo({
        center: [userLoc.lng, userLoc.lat],
        zoom: 15.2,
        ...TILT,
        padding: mapPadding(),
        essential: true,
      });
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
    [userId, myVotes, refreshScores]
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
    [userId, refreshScores]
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
    : located.outside
    ? "Showing Toronto"
    : "Union Station, Toronto";

  // The headline card is the nearest cafe known to be open within a kilometre, so it's somewhere you can go
  // right now; failing that, the nearest cafe. Visitors we place at Union Station get our pick there instead.
  const shownNearby = nearby.slice(0, nearShown);
  const venuePick = located?.source === "default" ? shownNearby.find(({ c }) => c.id === VENUE_CAFE_ID) : undefined;
  const best =
    venuePick ??
    shownNearby.find(({ c, d }) => d < 1 && ["open", "closing"].includes(statusById.get(c.id)?.status ?? "")) ??
    shownNearby[0];
  const rest = shownNearby.filter((n) => n !== best);
  // Feed candidates: the nearest cafes, one per name (branches share the same TikToks), independents
  // before chains since a chain's videos rarely name one location. Rebuilt only when the set changes.
  // The location is rounded to about a kilometre, so GPS refining the visitor's position doesn't restart the feed.
  const feedLat = userLoc && Math.round(userLoc.lat * 100) / 100;
  const feedLng = userLoc && Math.round(userLoc.lng * 100) / 100;
  const feedKey = useMemo(() => {
    if (feedLat == null || feedLng == null) return "";
    const at = { lat: feedLat, lng: feedLng };
    const seenNames = new Set<string>();
    return visible
      .map((c) => ({
        c,
        d: distanceKm(at, c),
        chain: !!c.brand || chainNames.has(c.name),
      }))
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
  }, [feedLat, feedLng, visible]);
  // Rebuilt only when the candidates change, not whenever more cafes load, which would restart the feed.
  const [rail, setRail] = useState<{ key: string; cafes: Cafe[] }>({
    key: "",
    cafes: [],
  });
  if (rail.key !== feedKey)
    setRail({
      key: feedKey,
      cafes: feedKey ? feedKey.split(",").map((id) => cafeById.get(Number(id))!) : [],
    });
  const railCafes = rail.cafes;
  // Fetch the videos on file as soon as the candidates are known, so the feed opens straight onto them. Live
  // searches wait until the feed is open (or the rail shows it): each one costs a search credit, and most
  // visitors never open the feed.
  useEffect(() => {
    if (railCafes.length) videosOnFile(railCafes);
  }, [railCafes]);
  const openFeed = () => {
    setFeedCafes(railCafes);
    setFeedOpen(true);
  };

  return (
    <div className="relative h-dvh w-full overflow-hidden">
      {/* MapLibre's stylesheet sets position: relative on its container, so it gets a wrapper to position. */}
      <div className="absolute inset-0 md:left-[440px] xl:right-[400px]">
        <div ref={mapEl} className="h-full w-full" />
        {tooCold && (
          <>
            <div className="frost pointer-events-none absolute inset-0 overflow-hidden" aria-hidden>
              {SNOW.map((flake, i) => (
                <span key={i} className="snowflake" style={flake} />
              ))}
            </div>
            <div
              role="status"
              className="rise absolute left-1/2 top-[max(6rem,16%)] z-20 w-[min(88%,330px)] -translate-x-1/2 rounded-3xl bg-paper/95 p-5 text-center shadow-xl ring-1 ring-line backdrop-blur md:top-[16%]"
            >
              <Logo className="shiver mx-auto h-14 w-14" />
              <p className="mt-2 font-display text-xl font-bold leading-tight tracking-tight">
                Brrr. Too cold for cafés out here.
              </p>
              <p className="mt-1 text-sm text-ink-2">
                Nobody&rsquo;s pulling espresso this far out. Head somewhere warmer for a coffee.
              </p>
              {userLoc && (
                <button
                  onClick={recentre}
                  className="mt-3 rounded-full bg-red px-4 py-2 text-sm font-semibold text-white"
                >
                  Find coffee near me
                </button>
              )}
            </div>
          </>
        )}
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

      {mapOutside && (
        <p
          role="status"
          className="pointer-events-none absolute left-1/2 top-[calc(max(0.75rem,env(safe-area-inset-top))+4rem)] z-20 -translate-x-1/2 whitespace-nowrap rounded-full bg-ink px-4 py-2 text-sm font-semibold text-white shadow-lg md:left-[calc(50%+220px)] md:top-6 xl:left-[calc(50%+20px)]"
        >
          Coming soon here · Canada only for now
        </p>
      )}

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
        className={`absolute inset-x-0 bottom-0 z-20 flex flex-col rounded-t-3xl bg-paper shadow-[0_-8px_30px_rgba(0,0,0,0.12)] transition-[height] duration-500 ease-[cubic-bezier(0.32,0.72,0,1)] md:inset-y-0 md:left-0 md:right-auto md:h-full md:w-[440px] md:rounded-none md:border-r md:border-line md:shadow-none ${
          sheetUp ? "h-[88dvh]" : "h-[52dvh]"
        }`}
        style={dragH != null ? { height: dragH, transition: "none" } : undefined}
      >
        {/* Phones: the locate button rides just above the sheet, within thumb reach. */}
        <button
          onClick={recentre}
          disabled={!userLoc}
          aria-label="Centre map on your location"
          className={`absolute -top-14 right-3 h-11 w-11 place-items-center rounded-full bg-paper shadow-md ring-1 ring-line disabled:opacity-40 md:hidden ${
            sheetUp ? "hidden" : "grid"
          }`}
        >
          <svg
            width="18"
            height="18"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="2.2"
            aria-hidden
          >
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
            onClose={() => {
              setSelectedId(null);
              setSheetUp(false);
            }}
            onPlayInRail={wide ? (video) => setRailVideo({ video, cafe: selected }) : undefined}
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
                {userCount != null && (
                  <span className="ml-auto font-medium text-ink" title="Everyone who has opened Caffeinate">
                    {userCount.toLocaleString()} users
                  </span>
                )}
                {hereNow != null && (
                  <span
                    className={`inline-flex items-center gap-1.5 font-medium text-ink ${userCount == null ? "ml-auto" : ""}`}
                    title="People using Caffeinate right now"
                  >
                    <span className="relative flex h-2 w-2">
                      <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-[#1F8A4C] opacity-60" />
                      <span className="relative inline-flex h-2 w-2 rounded-full bg-[#1F8A4C]" />
                    </span>
                    {hereNow.toLocaleString()} here now
                  </span>
                )}
              </p>
              {located?.outside && (
                <div className="mt-3 rounded-2xl bg-mist p-3.5">
                  <p className="font-display text-lg font-bold tracking-tight">
                    Coming soon to {countryName(located.country) ?? "your country"}
                  </p>
                  <p className="mt-0.5 text-sm text-ink-2">
                    Caffeinate covers every cafe in Canada for now. Here&rsquo;s our favourite spot in Toronto while we expand.
                  </p>
                </div>
              )}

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

              <div
                role="tablist"
                className={`mt-2 flex md:mt-4 gap-6 border-b border-line ${searchResults ? "hidden" : ""}`}
              >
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
                  <Empty
                    title={`No cafe called "${query.trim()}"`}
                    body="Check the spelling, or search for part of the name."
                  />
                ) : (
                  <ul className="divide-y divide-line">
                    {searchResults.map(({ c, d }) => (
                      <CafeRow
                        key={c.id}
                        cafe={c}
                        rank={rankOf.get(c.id)}
                        status={statusById.get(c.id)!}
                        votes={scores.get(c.id)?.votes ?? 0}
                        meta={[c.city !== areaCity && c.city, walk(d), c.address].filter(Boolean).join(" · ")}
                        flash={flash === c.id}
                        onClick={() => selectCafe(c.id)}
                      />
                    ))}
                  </ul>
                )
              ) : tab === "near" ? (
                !located || (areasLoading > 0 && nearby.length === 0) ? (
                  <p className="text-sm text-ink-2">Finding cafes near you…</p>
                ) : !cafes.some((c) => userLoc && distanceKm(userLoc, c) < AREA_KM) ? (
                  (() => {
                    const nearest = userLoc ? nearestCafeKm(cafeDots.current, userLoc) : Infinity;
                    const far = Number.isFinite(nearest) ? `The nearest café is ${Math.round(nearest)} km away. ` : "";
                    return nearest > RURAL_KM ? (
                      <Empty
                        title="Brrr. Too cold for cafés out here."
                        body={`${far}Zoom out on the map to see where the coffee is.`}
                      />
                    ) : (
                      <Empty
                        title={`No cafés within ${AREA_KM} km`}
                        body={`${far}Zoom out on the map to see where the coffee is.`}
                      />
                    );
                  })()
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
                        className={`mb-4 block w-full rounded-2xl bg-mist p-3.5 text-left transition hover:bg-[#ecece6] active:bg-[#ecece6] md:mb-5 md:p-4 ${
                          flash === best.c.id ? "flash" : ""
                        }`}
                      >
                        <p className="text-xs font-semibold uppercase tracking-[0.12em] text-red">
                          {best === venuePick
                            ? "Our pick · Union Station"
                            : ["open", "closing"].includes(statusById.get(best.c.id)?.status ?? "")
                            ? located?.source === "default"
                              ? "Open now downtown"
                              : "Open now near you"
                            : located?.source === "default"
                            ? "Closest to downtown"
                            : "Closest to you"}
                        </p>
                        <p className="mt-1 font-display text-[1.4rem] font-bold leading-[1.05] tracking-[-0.03em] md:mt-1.5 md:text-[1.65rem]">
                          {best.c.name}
                        </p>
                        <StatusLine status={statusById.get(best.c.id)!} />
                        <div className="mt-2 flex md:mt-3 items-end justify-between font-mono text-[13px] text-ink-2">
                          <span>{walk(best.d)}</span>
                          <Votes n={scores.get(best.c.id)?.votes ?? 0} />
                        </div>
                      </button>
                    )}
                    <p className="mb-1 font-mono text-xs text-ink-2">
                      {openOnly
                        ? `${openCount.toLocaleString()} open now · closest first`
                        : `${nearby.length.toLocaleString()} cafes · closest first`}
                    </p>
                    <ul className="divide-y divide-line">
                      {rest.map(({ c, d, open }, i) => (
                        <Fragment key={c.id}>
                          {openOnly && !open && (i === 0 || rest[i - 1].open) && (
                            <li className="pb-1 pt-5 font-mono text-xs text-ink-2">
                              Hours not listed · might be open · {(nearby.length - openCount).toLocaleString()} cafes
                            </li>
                          )}
                          <CafeRow
                            cafe={c}
                            rank={rankOf.get(c.id)}
                            status={statusById.get(c.id)!}
                            votes={scores.get(c.id)?.votes ?? 0}
                            meta={[KIND_LABELS[c.category], walk(d)].filter(Boolean).join(" · ")}
                            flash={flash === c.id}
                            onClick={() => selectCafe(c.id)}
                          />
                        </Fragment>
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
                      meta={userLoc ? walk(distanceKm(userLoc, c)) : c.address ?? ""}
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
      <aside
        className="absolute inset-y-0 right-0 z-10 hidden w-[400px] bg-black text-white xl:block"
        aria-label="TikToks near you"
      >
        {wide && railVideo && (
          <PlayerPanel
            video={railVideo.video}
            label={railVideo.cafe.name}
            onClose={() => setRailVideo(null)}
            className="absolute inset-0 z-10 bg-black p-4"
          />
        )}
        {!wide ? null : railCafes.length > 0 ? (
          <div className={railVideo ? "hidden" : "h-full"}>
            <VideoFeed
              autoPlayer
              cafes={railCafes}
              scores={scores}
              myVotes={myVotes}
              onVote={(id) => vote(id, myVotes.get(id) ?? [])}
              onGo={selectCafe}
            />
          </div>
        ) : (
          !railVideo && <p className="grid h-full place-items-center text-sm text-white/60">Finding TikToks near you…</p>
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
      <path
        className="logo-steam"
        d="M17 15c-2.2-3 2.2-4.2 0-7.5"
        fill="none"
        stroke="#D7261E"
        strokeWidth="2.6"
        strokeLinecap="round"
      />
      <path
        className="logo-steam logo-steam-late"
        d="M25 15c-2.2-3 2.2-4.2 0-7.5"
        fill="none"
        stroke="#D7261E"
        strokeWidth="2.6"
        strokeLinecap="round"
      />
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
        className={`flex w-full items-center gap-3 rounded-lg py-3 text-left transition hover:bg-mist active:bg-mist ${
          props.flash ? "flash" : ""
        }`}
      >
        <span className="w-9 shrink-0">
          {props.rank ? (
            <span className={`route ${props.rank > 3 ? "route-quiet" : ""}`}>{props.rank}</span>
          ) : (
            <span
              className="mx-auto block h-2.5 w-2.5 rounded-full"
              style={{ background: STATUS_COLORS[props.status.status] }}
            />
          )}
        </span>
        <span className="min-w-0 flex-1">
          <span className="block truncate font-semibold">{props.cafe.name}</span>
          <span className="block truncate font-mono text-xs text-ink-2">
            {props.meta}
            {(props.rank || props.status.status !== "unknown") && ` · ${props.status.label}`}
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
  // On wide screens a picked video plays in the rail on the right instead of over the page.
  onPlayInRail?: (video: FoundVideo) => void;
}) {
  const { cafe, status, score, myTags } = props;
  const [photos, setPhotos] = useState<Photo[] | null>(null);
  const [mapsUri, setMapsUri] = useState<string | null>(null);
  const [googleHours, setGoogleHours] = useState<{
    openNow: boolean | null;
    week: string[];
  } | null>(null);
  const [closedForGood, setClosedForGood] = useState(false);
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
    fetch(`/api/place?id=${cafe.id}`)
      .then((r) => r.json())
      .then((d) => {
        setPhotos(d.photos ?? []);
        setReviews(d.reviews ?? []);
        setMapsUri(d.mapsUri);
        setGoogleHours(d.hours ?? null);
        setClosedForGood(!!d.closedForGood);
      })
      .catch(() => setPhotos([]));
  }, [cafe]);

  const toggleTag = (t: string) => {
    const next = tags.includes(t) ? tags.filter((x) => x !== t) : [...tags, t];
    setTags(next);
    if (voted) props.onVote(next);
  };

  const directions = mapsUri ?? `https://www.google.com/maps/dir/?api=1&destination=${cafe.lat},${cafe.lng}`;

  return (
    <div className="rise min-h-0 flex-1 overflow-y-auto overscroll-contain pb-[max(2rem,env(safe-area-inset-bottom))]">
      <div className="flex items-center justify-between px-5 pb-3 md:pt-5">
        <button
          onClick={props.onClose}
          aria-label="Back to cafes"
          className="grid h-9 w-9 place-items-center rounded-full bg-mist transition active:scale-95 md:hover:bg-line"
        >
          <svg
            width="18"
            height="18"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="2.2"
            aria-hidden
          >
            <path d="M15 5l-7 7 7 7" strokeLinecap="round" strokeLinejoin="round" />
          </svg>
        </button>
        {props.rank && (
          <span className="route">
            #{props.rank}
            {props.rankArea ? ` in ${props.rankArea}` : " near you"}
          </span>
        )}
      </div>

      {/* Photos sit in a short strip, so the name, vote and videos stay in view on a phone. */}
      <div className="flex snap-x scroll-px-5 gap-2 overflow-x-auto px-5 [scrollbar-width:none]">
        {photos === null ? (
          [0, 1].map((i) => <div key={i} className="h-28 w-44 shrink-0 animate-pulse rounded-xl bg-line/60" />)
        ) : photos.length > 0 ? (
          photos.map((p, i) => (
            <div key={p.url} className="relative h-28 w-44 shrink-0 snap-start overflow-hidden rounded-xl bg-mist">
              <img src={p.url} alt={i === 0 ? cafe.name : ""} className="h-full w-full object-cover" />
              <span className="absolute bottom-1.5 left-1.5 max-w-[calc(100%-0.75rem)] truncate rounded bg-black/55 px-1.5 py-0.5 text-[10px] text-white/85">
                Google Maps
                {p.authors[0] && (
                  <>
                    {" · "}
                    <a href={p.authors[0].uri} target="_blank" rel="noreferrer" className="underline">
                      {p.authors[0].name}
                    </a>
                  </>
                )}
              </span>
            </div>
          ))
        ) : streetOk ? (
          <div className="relative h-28 w-44 shrink-0 overflow-hidden rounded-xl bg-mist">
            <img
              src={`/api/streetview?id=${cafe.id}`}
              alt={`Street view of ${cafe.name}`}
              className="h-full w-full object-cover"
              onError={() => setStreetOk(false)}
            />
            <span className="absolute bottom-1.5 left-1.5 rounded bg-black/55 px-1.5 py-0.5 text-[10px] text-white/85">
              Google Street View
            </span>
          </div>
        ) : null}
      </div>

      <div className="space-y-6 px-5 pt-4">
        <div>
          <h2 className="font-display text-[1.7rem] font-bold leading-[1.05] tracking-[-0.03em] md:text-[1.9rem]">
            {cafe.name}
          </h2>
          {/* OpenStreetMap has hours for only some cafes and they go stale, so Google's live hours win when
              Google has them. */}
          {closedForGood ? (
            <StatusLine
              status={{
                status: "closed",
                label: "Permanently closed, according to Google",
              }}
            />
          ) : googleHours?.openNow != null ? (
            <StatusLine
              status={
                googleHours.openNow ? { status: "open", label: "Open now" } : { status: "closed", label: "Closed now" }
              }
            />
          ) : (
            <StatusLine status={status} />
          )}
          {googleHours && googleHours.week.length > 0 && (
            <details className="mt-1 text-sm text-ink-2">
              <summary className="flex cursor-pointer select-none list-none items-center gap-1 [&::-webkit-details-marker]:hidden">
                See hours
                <svg
                  width="12"
                  height="12"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="2.4"
                  aria-hidden
                  className="transition [details[open]_&]:rotate-180"
                >
                  <path d="M6 9l6 6 6-6" strokeLinecap="round" strokeLinejoin="round" />
                </svg>
              </summary>
              <ul className="mt-1.5 space-y-0.5 font-mono text-xs">
                {googleHours.week.map((d) => (
                  <li key={d}>{d}</li>
                ))}
              </ul>
            </details>
          )}
          <p className="mt-1 font-mono text-xs text-ink-2">
            {[
              props.distance != null && walk(props.distance),
              cafe.address,
              cafe.internet_access && cafe.internet_access !== "no" && "Wi-Fi",
            ]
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
                share(
                  cafe.name,
                  `${cafe.name} on Caffeinate: cafes ranked by live votes`,
                  `https://caffeinate.live/?cafe=${cafe.id}`
                )
              }
              className="chip font-medium"
            >
              Share
            </button>
          </div>
        </div>

        {/* Videos come right after the name: their preview clips start playing as soon as they load. */}
        <div>
          <p className="mb-2 text-sm font-semibold">On TikTok</p>
          {found === null && (
            <div className="-mx-5 flex gap-3 overflow-hidden px-5">
              {[0, 1, 2].map((i) => (
                <div
                  key={i}
                  className="aspect-[9/16] w-[140px] shrink-0 animate-pulse rounded-xl bg-line/60 md:w-[168px]"
                />
              ))}
            </div>
          )}
          {found?.length === 0 && (
            <p className="text-xs text-ink-2">
              {searchOff
                ? "TikTok search isn't available right now. Try again later."
                : "Nobody has posted about this cafe on TikTok yet."}
            </p>
          )}
          {playing && <PlayerModal video={playing} onClose={() => setPlaying(null)} />}
          {found && found.length > 0 && (
            <div className="-mx-5 flex snap-x scroll-px-5 gap-3 overflow-x-auto px-5 pb-1 [scrollbar-width:none]">
              {found.map((v) => (
                <VideoCard key={v.id} video={v} onPlay={() => (props.onPlayInRail ? props.onPlayInRail(v) : setPlaying(v))} />
              ))}
            </div>
          )}
        </div>

        {/* On a phone the vote bar stays pinned to the bottom of the sheet until you scroll to it. */}
        <div className="sticky bottom-[max(0.75rem,env(safe-area-inset-bottom))] z-10 flex items-center gap-3 rounded-2xl bg-paper/85 p-2 shadow-[0_8px_30px_rgba(0,0,0,0.16)] ring-1 ring-line backdrop-blur-md md:static md:bg-mist md:p-3 md:shadow-none md:ring-0 md:backdrop-blur-none">
          <button
            disabled={!props.canVote}
            onClick={() => (voted ? props.onUnvote() : props.onVote(tags))}
            className={`flex-1 rounded-xl py-3 font-semibold transition md:py-3.5 active:scale-[0.98] disabled:opacity-50 ${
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
          {!voted && (
            <p className="mt-2 text-xs text-ink-2">Pick what fits, then vote. Your tags are saved with your vote.</p>
          )}
        </div>

        {reviews.length > 0 && (
          <div>
            <p className="mb-2 text-sm font-semibold">Reviews on Google</p>
            <ul className="space-y-3">
              {reviews.map((r, i) => (
                <li key={i} className="rounded-xl bg-mist p-3">
                  <div className="flex items-center gap-2 text-xs">
                    {r.authorPhoto && (
                      <img src={r.authorPhoto} alt="" className="h-5 w-5 rounded-full" referrerPolicy="no-referrer" />
                    )}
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

// TikTok throttles a device that loads its player in quick succession: the player either reports error
// 2005/2009 (and shows a "Watch on TikTok" screen whose button opens the TikTok app) or its page comes back 403
// and never reports anything. Both usually clear within a minute, so the player quietly tries again a couple of
// times, waiting longer each time, before giving up. A deleted or private video (1001) is reported straight away.
const RETRY_DELAYS_MS = [2000, 5000];

// One TikTok player at a time: two loading together is what trips TikTok's throttle, and then neither plays.
// A player someone opened (a cafe's video, the phone feed) claims the slot, and the desktop rail's autoplaying
// player steps aside until it's closed.
let playerClaims = 0;
const claimListeners = new Set<() => void>();
const onClaimsChange = (listener: () => void) => {
  claimListeners.add(listener);
  return () => {
    claimListeners.delete(listener);
  };
};
const useOtherPlayerOpen = () => useSyncExternalStore(onClaimsChange, () => playerClaims > 0, () => false);
function useClaimPlayer(claim: boolean) {
  useEffect(() => {
    if (!claim) return;
    playerClaims++;
    claimListeners.forEach((l) => l());
    return () => {
      playerClaims--;
      claimListeners.forEach((l) => l());
    };
  }, [claim]);
}
const READY_TIMEOUT_MS = 8000;

// In the app the player is also sandboxed, so nothing inside it can send people out to the TikTok app.
function TikTokPlayer({
  video,
  muted,
  className,
  onFail,
  claim = true,
}: {
  video: FoundVideo;
  muted: boolean;
  className?: string;
  onFail: (gone: boolean) => void;
  // False for the desktop rail's autoplaying player, which gives way to any other.
  claim?: boolean;
}) {
  useClaimPlayer(claim);
  const frame = useRef<HTMLIFrameElement>(null);
  const [attempt, setAttempt] = useState(0);
  const [waiting, setWaiting] = useState(false);
  useEffect(() => {
    let ready = false;
    let retryTimer: ReturnType<typeof setTimeout> | undefined;
    const retry = () => {
      clearTimeout(readyTimer);
      if (retryTimer) return;
      if (attempt >= RETRY_DELAYS_MS.length) return onFail(false);
      setWaiting(true);
      retryTimer = setTimeout(() => {
        setWaiting(false);
        setAttempt(attempt + 1);
      }, RETRY_DELAYS_MS[attempt]);
    };
    const readyTimer = setTimeout(() => !ready && retry(), READY_TIMEOUT_MS);
    const onMessage = (e: MessageEvent) => {
      if (e.source !== frame.current?.contentWindow) return;
      let msg = e.data;
      if (typeof msg === "string") {
        try {
          msg = JSON.parse(msg);
        } catch {
          return;
        }
      }
      if (!msg?.["x-tiktok-player"]) return;
      if (msg.type === "onPlayerReady") ready = true;
      if (msg.type !== "onPlayerError") return;
      const code = msg.value?.errorCode;
      // 3002 is only a blocked autoplay; the player's own play button still works.
      if (code === 3002) return;
      if (code === 1001) {
        clearTimeout(readyTimer);
        onFail(true);
      } else retry();
    };
    window.addEventListener("message", onMessage);
    return () => {
      window.removeEventListener("message", onMessage);
      clearTimeout(readyTimer);
      clearTimeout(retryTimer);
    };
  }, [attempt, onFail]);
  if (waiting)
    return (
      <div className={`relative overflow-hidden ${className ?? ""}`}>
        <VideoPreview video={video} playing />
        <p className="absolute left-1/2 top-1/2 -translate-x-1/2 -translate-y-1/2 rounded-full bg-black/60 px-4 py-2 text-sm font-semibold text-white">
          Loading video…
        </p>
      </div>
    );
  return (
    <iframe
      key={attempt}
      ref={frame}
      src={tiktokPlayerUrl(video.id, muted)}
      className={className}
      allow="autoplay; encrypted-media; fullscreen; picture-in-picture; clipboard-write"
      sandbox={isNativeApp() ? "allow-scripts allow-same-origin allow-presentation" : undefined}
      title={video.title ?? `TikTok by @${video.author}`}
    />
  );
}

// A video someone picked, with Close and "Open in TikTok". Shown in the desktop rail, or full screen on phones.
function PlayerPanel({
  video,
  label,
  onClose,
  className,
}: {
  video: FoundVideo;
  label?: string;
  onClose: () => void;
  className?: string;
}) {
  const [failed, setFailed] = useState<"gone" | "error" | null>(null);
  const fail = useCallback((gone: boolean) => setFailed(gone ? "gone" : "error"), []);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);
  return (
    <div className={`flex flex-col ${className ?? ""}`} onClick={(e) => e.stopPropagation()}>
      <div className="mb-3 flex items-center justify-between gap-3 text-white">
        <button onClick={onClose} className="shrink-0 rounded-full bg-white px-4 py-2 text-sm font-semibold text-ink">
          ✕ Close
        </button>
        {label && <p className="min-w-0 truncate font-display text-lg font-bold tracking-tight">{label}</p>}
        <a
          href={video.url}
          target="_blank"
          rel="noreferrer"
          onClick={openInApp}
          className="shrink-0 text-sm font-semibold underline"
        >
          Open in TikTok ↗
        </a>
      </div>
      {failed ? (
        <div className="relative min-h-0 w-full flex-1 overflow-hidden rounded-2xl bg-black">
          <VideoPreview video={video} playing />
          <PlayerFailed video={video} gone={failed === "gone"} onRetry={() => setFailed(null)} />
        </div>
      ) : (
        <TikTokPlayer
          key={video.id}
          video={video}
          muted={false}
          onFail={fail}
          className="min-h-0 w-full flex-1 rounded-2xl bg-black"
        />
      )}
    </div>
  );
}

function PlayerModal({ video, onClose }: { video: FoundVideo; onClose: () => void }) {
  return (
    <div className="fixed inset-0 z-[60] flex flex-col items-center justify-center bg-black/90 p-4" onClick={onClose}>
      <PlayerPanel video={video} onClose={onClose} className="h-full max-h-[760px] w-full max-w-[400px]" />
    </div>
  );
}

function VideoCard({ video, onPlay }: { video: FoundVideo; onPlay: () => void }) {
  return (
    <button onClick={onPlay} className="group block w-[140px] shrink-0 snap-start text-left md:w-[168px]">
      <div className="relative aspect-[9/16] overflow-hidden rounded-xl bg-ink">
        {video.thumb && (
          <img
            src={video.thumb}
            alt=""
            className="absolute inset-0 h-full w-full object-cover"
            referrerPolicy="no-referrer"
          />
        )}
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
        <span className="absolute right-2 top-2 grid h-8 w-8 place-items-center rounded-full bg-black/40 text-white backdrop-blur-sm transition group-hover:scale-110 group-hover:bg-red">
          <svg width="13" height="13" viewBox="0 0 24 24" fill="currentColor" aria-hidden>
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

// Google's preview clip, or the thumbnail or caption when there's no clip. It plays without TikTok's player.
function VideoPreview({ video, playing }: { video: FoundVideo; playing: boolean }) {
  if (video.preview)
    return (
      <video
        src={video.preview}
        poster={video.thumb ?? undefined}
        className="h-full w-full object-cover"
        autoPlay={playing}
        muted
        loop
        playsInline
      />
    );
  if (video.thumb)
    return <img src={video.thumb} alt="" className="h-full w-full object-cover" referrerPolicy="no-referrer" />;
  return (
    <div className="grid h-full w-full place-items-center px-8 text-center">
      <p className="font-display text-2xl font-bold leading-tight tracking-tight">
        {video.title ?? `@${video.author}`}
      </p>
    </div>
  );
}

// Shown over the preview clip when TikTok's player still won't load after its retries, or the video is gone.
// "Watch on TikTok" opens the video's page, which plays even when the player won't; in the app it opens in an
// in-app sheet.
function PlayerFailed({ video, gone, onRetry }: { video: FoundVideo; gone: boolean; onRetry: () => void }) {
  return (
    <div className="absolute inset-0 grid place-items-center bg-black/40 p-6">
      <div className="flex flex-col items-center gap-3 text-center">
        <p className="max-w-[16rem] text-sm font-semibold text-white [text-shadow:0_1px_4px_rgba(0,0,0,0.6)]">
          {gone ? "This video is no longer on TikTok." : "TikTok didn't load this video."}
        </p>
        {!gone && (
          <div className="flex gap-2">
            <button
              onClick={onRetry}
              className="rounded-full bg-white px-5 py-3 font-semibold text-ink shadow-lg active:scale-[0.98]"
            >
              Try again
            </button>
            <button
              onClick={() => openLink(video.url)}
              className="rounded-full bg-black/60 px-5 py-3 font-semibold text-white ring-1 ring-white/40 active:scale-[0.98]"
            >
              Watch on TikTok
            </button>
          </div>
        )}
      </div>
    </div>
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
      <button
        onClick={props.onClose}
        className="absolute left-4 top-[max(1rem,env(safe-area-inset-top))] z-20 rounded-full bg-white px-4 py-2 text-sm font-semibold text-ink"
      >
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
  // Videos TikTok's player still wouldn't play after its retries. After one, the rail stops loading the player
  // on its own; tapping a video still tries it.
  const [failed, setFailed] = useState<Set<string>>(new Set());
  const fail = useCallback((id: string, gone: boolean) => {
    // Deleted or private videos drop out of the feed; the next one slides into place.
    if (gone) setItems((cur) => cur && cur.filter((x) => x.video.id !== id));
    else setFailed((cur) => new Set(cur).add(id));
  }, []);
  const retry = (id: string) => {
    setFailed((cur) => {
      const next = new Set(cur);
      next.delete(id);
      return next;
    });
    setPlaying(id);
  };
  // The rail loads TikTok's player only once a video has stayed on screen for a moment, so scrolling past
  // videos doesn't load a player for each one (TikTok throttles players loaded in quick succession).
  const [settled, setSettled] = useState(0);
  useEffect(() => {
    const t = setTimeout(() => setSettled(active), 700);
    return () => clearTimeout(t);
  }, [active]);
  // The rail shows the preview clip instead of TikTok's player while someone has another video open.
  const otherPlayerOpen = useOtherPlayerOpen();
  const railPlays = !!props.autoPlayer && !otherPlayerOpen;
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
      { root, threshold: 0.6 }
    );
    root.querySelectorAll("section").forEach((el) => io.observe(el));
    return () => io.disconnect();
  }, [items]);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      // Round-robin: every cafe's first video, then everyone's second, and so on, so each cafe appears once
      // before any repeats. A cafe's first video goes in as soon as its search returns, so the feed never waits
      // on the slowest search; the rest follow once searching is done. The same video can match two cafes, so
      // each cafe takes its next video nobody has shown yet.
      type Item = { video: FoundVideo; cafe: Cafe };
      const out: Item[] = [];
      const rests: Item[][] = [];
      const seen = new Set<string>();
      let shown = false;
      const add = (list: Item[]) => {
        const k = list.findIndex((x) => !seen.has(x.video.id));
        if (k < 0) return;
        seen.add(list[k].video.id);
        out.push(list[k]);
        rests.push(list.slice(k + 1));
      };
      const show = () => {
        if (cancelled || !out.length) return;
        setItems([...out]);
        // A new set of cafes starts the feed again from the top; later additions only extend it.
        if (!shown) {
          shown = true;
          setActive(0);
          scroller.current?.scrollTo(0, 0);
        }
      };

      // Videos on file first, from one request, then live searches nearest-first in batches for cafes with
      // nothing on file, until enough different cafes have videos.
      const known = await videosOnFile(cafes);
      if (cancelled) return;
      known.forEach((videos, i) => add((videos ?? []).map((video) => ({ video, cafe: cafes[i] }))));
      show();
      const unknown = cafes.filter((_, i) => !known[i]);
      for (let i = 0; i < unknown.length && out.length < FEED_DISTINCT_CAFES; i += FEED_BATCH) {
        await Promise.all(
          unknown.slice(i, i + FEED_BATCH).map((cafe) =>
            fetchVideos(cafe)
              .then((d) => {
                add(d.videos.map((video) => ({ video, cafe })));
                show();
              })
              .catch(() => {})
          )
        );
        if (cancelled) return;
      }

      const next = rests.map(() => 0);
      for (let progressed = true; progressed; ) {
        progressed = false;
        rests.forEach((l, k) => {
          while (next[k] < l.length && seen.has(l[next[k]].video.id)) next[k]++;
          if (next[k] >= l.length) return;
          seen.add(l[next[k]].video.id);
          out.push(l[next[k]++]);
          progressed = true;
        });
      }
      show();
      if (!out.length) setItems([]);
    })();
    return () => {
      cancelled = true;
    };
  }, [cafes]);

  if (items === null || items.length === 0) {
    return (
      <div className="grid h-full place-items-center p-8 text-center">
        <div>
          <p className="font-display text-2xl font-bold tracking-tight">
            {items === null ? "Finding TikToks near you…" : "No TikToks nearby yet"}
          </p>
          {items !== null && (
            <p className="mt-2 text-sm text-white/70">
              Nobody has posted about the cafes around you. Try another part of the map.
            </p>
          )}
        </div>
      </div>
    );
  }

  return (
    <div ref={scroller} className="h-full snap-y snap-mandatory overflow-y-scroll overscroll-contain">
      {items.map(({ video, cafe }, index) => {
        const voted = props.myVotes.has(cafe.id);
        return (
          <section
            key={video.id}
            data-index={index}
            className="relative flex h-full snap-start snap-always items-center justify-center overflow-hidden"
          >
            {video.thumb && (
              <img
                src={video.thumb}
                alt=""
                className="absolute inset-0 h-full w-full scale-110 object-cover opacity-40 blur-2xl"
                referrerPolicy="no-referrer"
              />
            )}
            <div className="relative h-full w-full max-w-[min(100%,56.25dvh)] pt-24">
              {index === active &&
              !failed.has(video.id) &&
              ((railPlays && failed.size === 0 && settled === index) || (playing === video.id && (!props.autoPlayer || railPlays))) ? (
                <TikTokPlayer
                  video={video}
                  muted={!!props.autoPlayer}
                  onFail={(gone) => fail(video.id, gone)}
                  claim={!props.autoPlayer}
                  className="h-full w-full"
                />
              ) : (
                <>
                  <VideoPreview video={video} playing={index === active} />
                  {failed.has(video.id) ? (
                    <PlayerFailed video={video} gone={false} onRetry={() => retry(video.id)} />
                  ) : (
                    <button
                      onClick={() => setPlaying(video.id)}
                      aria-label={`Play this TikTok by @${video.author}`}
                      className="absolute left-1/2 top-1/2 grid h-16 w-16 -translate-x-1/2 -translate-y-1/2 place-items-center rounded-full bg-white/90 text-ink shadow-lg"
                    >
                      <svg width="24" height="24" viewBox="0 0 24 24" fill="currentColor" aria-hidden>
                        <path d="M8 5v14l11-7z" />
                      </svg>
                    </button>
                  )}
                  <a
                    href={video.url}
                    target="_blank"
                    rel="noreferrer"
                    onClick={openInApp}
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
              className={`absolute inset-x-0 top-0 flex items-start justify-between gap-3 bg-gradient-to-b from-black/80 to-transparent px-4 pb-6 ${
                props.headerTop ?? "pt-4"
              }`}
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
                className={`shrink-0 rounded-full px-3 py-2 font-mono text-xs font-bold ${
                  voted ? "bg-white text-red" : "bg-red text-white"
                }`}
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
