"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Map as MlMap, Marker, type GeoJSONSource } from "maplibre-gl";
import "maplibre-gl/dist/maplibre-gl.css";
import { supabase } from "@/lib/supabase";
import { cafeStatus, STATUS_COLORS, type Status } from "@/lib/hours";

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
};
type Score = { cafe_id: number; votes: number; votes_24h: number; laptop: number; business: number; quiet: number; date: number };
type Video = { id: number; cafe_id: number; tiktok_id: string };
type Photo = { url: string; authors: { name: string; uri: string }[] };
type VibeKey = "laptop" | "business" | "quiet" | "date";

const VENUE = { lat: 43.6489, lng: -79.3953 };
const CN_TOWER: [number, number] = [-79.3871, 43.6426];
const VIBES: { key: VibeKey; label: string }[] = [
  { key: "laptop", label: "💻 Laptop-friendly" },
  { key: "business", label: "💼 Business" },
  { key: "quiet", label: "🤫 Quiet" },
  { key: "date", label: "❤️ Date spot" },
];
const NEARBY_KM = 1.5;

function distanceKm(a: { lat: number; lng: number }, b: { lat: number; lng: number }) {
  const r = Math.PI / 180;
  const x = (b.lng - a.lng) * r * Math.cos(((a.lat + b.lat) / 2) * r);
  const y = (b.lat - a.lat) * r;
  return Math.sqrt(x * x + y * y) * 6371;
}

function ring(lng: number, lat: number, radiusM: number) {
  const coords: [number, number][] = [];
  for (let i = 0; i <= 32; i++) {
    const a = (i / 32) * Math.PI * 2;
    coords.push([
      lng + (radiusM / (111320 * Math.cos((lat * Math.PI) / 180))) * Math.cos(a),
      lat + (radiusM / 110540) * Math.sin(a),
    ]);
  }
  return [coords];
}

// A stylised CN Tower: red shaft, blue main pod, small sky pod.
const CN_TOWER_GEOJSON: GeoJSON.FeatureCollection = {
  type: "FeatureCollection",
  features: [
    { radius: 11, base: 0, height: 553, color: "#E0312B" },
    { radius: 30, base: 335, height: 352, color: "#3A6BFF" },
    { radius: 22, base: 352, height: 362, color: "#F5EDE3" },
    { radius: 15, base: 440, height: 450, color: "#3A6BFF" },
  ].map((p) => ({
    type: "Feature",
    properties: p,
    geometry: { type: "Polygon", coordinates: ring(CN_TOWER[0], CN_TOWER[1], p.radius) },
  })),
};

async function loadCafes() {
  const all: Cafe[] = [];
  for (let from = 0; ; from += 1000) {
    const { data, error } = await supabase
      .from("cafes")
      .select("id,name,lat,lng,address,opening_hours,website,brand,internet_access")
      .range(from, from + 999);
    if (error) throw error;
    all.push(...(data as Cafe[]));
    if (data.length < 1000) break;
  }
  return all;
}

function tiktokIdFromUrl(url: string) {
  return url.match(/video\/(\d{8,})/)?.[1] ?? (/^\d{8,}$/.test(url.trim()) ? url.trim() : null);
}

export default function CafeApp() {
  const mapEl = useRef<HTMLDivElement>(null);
  const map = useRef<MlMap | null>(null);
  const userMarker = useRef<Marker | null>(null);
  const orbiting = useRef(true);

  const [cafes, setCafes] = useState<Cafe[]>([]);
  const [scores, setScores] = useState<Map<number, Score>>(new Map());
  const [myVotes, setMyVotes] = useState<Map<number, string[]>>(new Map());
  const [videos, setVideos] = useState<Video[]>([]);
  const [userId, setUserId] = useState<string | null>(null);
  const [authError, setAuthError] = useState<string | null>(null);
  const [now, setNow] = useState(() => new Date());
  const [selectedId, setSelectedId] = useState<number | null>(null);
  const [userLoc, setUserLoc] = useState<{ lat: number; lng: number } | null>(null);
  const [vibe, setVibe] = useState<VibeKey | null>(null);
  const [openOnly, setOpenOnly] = useState(false);
  const [hideChains, setHideChains] = useState(false);
  const [locating, setLocating] = useState(false);
  const [feedOpen, setFeedOpen] = useState(false);
  const [boardOpen, setBoardOpen] = useState(true);
  const [flash, setFlash] = useState<number | null>(null);
  const [mapReady, setMapReady] = useState(false);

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

  // Data, anonymous auth and live updates.
  useEffect(() => {
    loadCafes().then(setCafes).catch(console.error);
    refreshScores();
    supabase
      .from("cafe_videos")
      .select("id,cafe_id,tiktok_id")
      .order("created_at", { ascending: false })
      .then(({ data }) => data && setVideos(data as Video[]));

    (async () => {
      let { data } = await supabase.auth.getSession();
      if (!data.session) {
        const res = await supabase.auth.signInAnonymously();
        if (res.error) {
          setAuthError("Voting is offline: turn on anonymous sign-ins in Supabase Auth.");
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
      .on("postgres_changes", { event: "INSERT", schema: "public", table: "cafe_videos" }, (payload) => {
        const v = payload.new as Video;
        setVideos((prev) => (prev.some((p) => p.id === v.id) ? prev : [v, ...prev]));
      })
      .subscribe();

    const tick = setInterval(() => setNow(new Date()), 60_000);
    return () => {
      clearInterval(tick);
      clearTimeout(pending);
      supabase.removeChannel(channel);
    };
  }, [refreshScores]);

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

  const leaderboard = useMemo(
    () =>
      visible
        .filter((c) => (vibe ? (scores.get(c.id)?.[vibe] ?? 0) > 0 : (scores.get(c.id)?.votes ?? 0) > 0))
        .sort((a, b) => rankScore(b.id) - rankScore(a.id))
        .slice(0, 10),
    [visible, scores, vibe, rankScore],
  );

  const nearby = useMemo(() => {
    if (!userLoc) return [];
    return visible
      .map((c) => ({ c, d: distanceKm(userLoc, c) }))
      .filter((x) => x.d <= NEARBY_KM)
      .sort((a, b) => {
        const score = (x: { c: Cafe; d: number }) => {
          const st = statusById.get(x.c.id)?.status;
          return rankScore(x.c.id) * 2 + (st === "open" ? 1.5 : st === "closing" ? 0.5 : st === "closed" ? -2 : 0) - x.d * 2;
        };
        return score(b) - score(a);
      })
      .slice(0, 8);
  }, [userLoc, visible, statusById, rankScore]);

  // Map setup.
  useEffect(() => {
    if (!mapEl.current || map.current) return;
    const m = new MlMap({
      container: mapEl.current,
      style: "https://tiles.openfreemap.org/styles/dark",
      center: CN_TOWER,
      zoom: 14.6,
      pitch: 62,
      bearing: -25,
      maxPitch: 75,
      attributionControl: { compact: true },
    });
    map.current = m;

    m.on("load", () => {
      if (m.getSource("openmaptiles")) {
        m.addLayer({
          id: "buildings-3d",
          type: "fill-extrusion",
          source: "openmaptiles",
          "source-layer": "building",
          minzoom: 13,
          paint: {
            "fill-extrusion-color": ["interpolate", ["linear"], ["coalesce", ["get", "render_height"], 0], 0, "#1b1d30", 120, "#2a2f55", 300, "#3b4280"],
            "fill-extrusion-height": ["coalesce", ["get", "render_height"], 0],
            "fill-extrusion-base": ["coalesce", ["get", "render_min_height"], 0],
            "fill-extrusion-opacity": 0.85,
          },
        });
      }
      m.addSource("cn-tower", { type: "geojson", data: CN_TOWER_GEOJSON });
      m.addLayer({
        id: "cn-tower",
        type: "fill-extrusion",
        source: "cn-tower",
        paint: {
          "fill-extrusion-color": ["get", "color"],
          "fill-extrusion-height": ["get", "height"],
          "fill-extrusion-base": ["get", "base"],
          "fill-extrusion-opacity": 0.95,
        },
      });

      m.addSource("cafes", { type: "geojson", data: { type: "FeatureCollection", features: [] } });
      m.addLayer({
        id: "cafe-glow",
        type: "circle",
        source: "cafes",
        paint: {
          "circle-color": ["get", "color"],
          "circle-radius": ["interpolate", ["linear"], ["zoom"], 11, ["+", 4, ["*", 1.2, ["get", "votes"]]], 16, ["+", 14, ["*", 2, ["get", "votes"]]]],
          "circle-blur": 1,
          "circle-opacity": 0.45,
        },
      });
      m.addLayer({
        id: "cafe-dot",
        type: "circle",
        source: "cafes",
        paint: {
          "circle-color": ["get", "color"],
          "circle-radius": ["interpolate", ["linear"], ["zoom"], 11, 2, 16, ["+", 5, ["min", ["get", "votes"], 12]]],
          "circle-stroke-color": "#0E0F1A",
          "circle-stroke-width": 1,
        },
      });
      m.addLayer({
        id: "cafe-labels",
        type: "symbol",
        source: "cafes",
        filter: [">", ["get", "votes"], 0],
        layout: {
          "text-field": ["concat", "☕ ", ["get", "name"], " · ", ["to-string", ["get", "votes"]]],
          "text-size": 13,
          "text-offset": [0, -1.6],
          "text-font": ["Noto Sans Bold"],
          "text-allow-overlap": false,
        },
        paint: { "text-color": "#F5EDE3", "text-halo-color": "#0E0F1A", "text-halo-width": 1.5 },
      });

      m.on("click", "cafe-dot", (e) => {
        const id = e.features?.[0]?.properties?.id;
        if (id) setSelectedId(Number(id));
      });
      m.on("mouseenter", "cafe-dot", () => (m.getCanvas().style.cursor = "pointer"));
      m.on("mouseleave", "cafe-dot", () => (m.getCanvas().style.cursor = ""));
      setMapReady(true);
    });

    // Slow orbit around the CN Tower until the user touches the map.
    const stop = () => (orbiting.current = false);
    m.on("mousedown", stop);
    m.on("touchstart", stop);
    m.on("wheel", stop);
    let frame = 0;
    const spin = () => {
      if (orbiting.current && m.isStyleLoaded()) m.setBearing(m.getBearing() + 0.06);
      frame = requestAnimationFrame(spin);
    };
    frame = requestAnimationFrame(spin);

    return () => {
      cancelAnimationFrame(frame);
      m.remove();
      map.current = null;
    };
  }, []);

  // Push cafe pins into the map whenever data, filters or the clock change.
  useEffect(() => {
    const src = map.current?.getSource("cafes") as GeoJSONSource | undefined;
    if (!mapReady || !src) return;
    {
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
    }
  }, [mapReady, visible, scores, statusById]);

  const flyTo = useCallback((c: { lat: number; lng: number }, zoom = 16.5) => {
    orbiting.current = false;
    map.current?.flyTo({ center: [c.lng, c.lat], zoom, pitch: 55, speed: 1.2, essential: true });
  }, []);

  const selectCafe = useCallback(
    (id: number) => {
      setSelectedId(id);
      const c = cafeById.get(id);
      if (c) flyTo(c);
    },
    [cafeById, flyTo],
  );

  const caffeinate = useCallback(() => {
    setLocating(true);
    const done = (loc: { lat: number; lng: number }) => {
      setLocating(false);
      setUserLoc(loc);
      setSelectedId(null);
      orbiting.current = false;
      map.current?.flyTo({ center: [loc.lng, loc.lat], zoom: 15.6, pitch: 58, bearing: -20, speed: 0.9, essential: true });
      if (map.current) {
        userMarker.current?.remove();
        const el = document.createElement("div");
        el.className = "h-4 w-4 rounded-full bg-sky-400 ring-4 ring-sky-400/30 shadow-[0_0_20px_#38bdf8]";
        userMarker.current = new Marker({ element: el }).setLngLat([loc.lng, loc.lat]).addTo(map.current);
      }
    };
    if (!navigator.geolocation) return done(VENUE);
    navigator.geolocation.getCurrentPosition(
      (p) => {
        const loc = { lat: p.coords.latitude, lng: p.coords.longitude };
        // Outside Toronto? Drop them at the Builder Day venue so the demo still works.
        done(distanceKm(loc, VENUE) > 40 ? VENUE : loc);
      },
      () => done(VENUE),
      { enableHighAccuracy: true, timeout: 7000, maximumAge: 60_000 },
    );
  }, []);

  useEffect(() => {
    if (new URLSearchParams(window.location.search).get("caffeinate") === "1") caffeinate();
  }, [caffeinate]);

  const vote = useCallback(
    async (cafeId: number, tags: string[]) => {
      if (!userId) return;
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
  const feedVideos = useMemo(() => {
    const near = new Set(nearby.map((n) => n.c.id));
    return [...videos].sort(
      (a, b) => Number(near.has(b.cafe_id)) - Number(near.has(a.cafe_id)) || rankScore(b.cafe_id) - rankScore(a.cafe_id),
    );
  }, [videos, nearby, rankScore]);

  return (
    <div className="relative h-dvh w-full">
      <div ref={mapEl} className="absolute inset-0" />

      {/* Header */}
      <header className="pointer-events-none absolute inset-x-0 top-0 flex items-start justify-between gap-3 p-4">
        <div className="panel pointer-events-auto flex items-center gap-3 rounded-2xl px-4 py-3">
          <img src="/icon.svg" alt="" className="h-10 w-10 rounded-xl" />
          <div>
            <h1 className="font-display text-2xl leading-none text-oat">Caffeinate</h1>
            <p className="mt-1 text-xs text-latte">Toronto&apos;s cafes, ranked live by real votes, not fake stars</p>
          </div>
        </div>
        <div className="pointer-events-auto flex flex-col items-end gap-2">
          <button onClick={() => setBoardOpen((v) => !v)} className="panel rounded-full px-4 py-2 text-sm md:hidden">
            🏆 {boardOpen ? "Hide" : "Leaderboard"}
          </button>
          <button
            onClick={() => setFeedOpen(true)}
            className="panel rounded-full px-4 py-2 text-sm font-medium hover:border-crema"
          >
            📱 Swipe the vibe {videos.length > 0 && <span className="text-latte">({videos.length})</span>}
          </button>
        </div>
      </header>

      {/* Filters */}
      <div className="absolute inset-x-0 top-[88px] flex gap-2 overflow-x-auto px-4 pb-2 md:top-24">
        {VIBES.map((v) => (
          <button
            key={v.key}
            onClick={() => setVibe((cur) => (cur === v.key ? null : v.key))}
            className={`panel shrink-0 rounded-full px-3 py-1.5 text-xs ${vibe === v.key ? "!border-crema text-crema" : "text-oat"}`}
          >
            {v.label}
          </button>
        ))}
        <button
          onClick={() => setOpenOnly((v) => !v)}
          className={`panel shrink-0 rounded-full px-3 py-1.5 text-xs ${openOnly ? "!border-[#3DDC84] text-[#3DDC84]" : ""}`}
        >
          🟢 Open now
        </button>
        <button
          onClick={() => setHideChains((v) => !v)}
          className={`panel shrink-0 rounded-full px-3 py-1.5 text-xs ${hideChains ? "!border-crema text-crema" : ""}`}
        >
          🚫 Hide chains
        </button>
      </div>

      {/* Leaderboard */}
      {boardOpen && (
        <aside className="panel absolute left-4 top-36 hidden max-h-[calc(100dvh-280px)] w-72 overflow-y-auto rounded-2xl p-4 md:block max-md:!block max-md:left-4 max-md:right-4 max-md:w-auto max-md:max-h-[30dvh]">
          <h2 className="font-display text-lg text-oat">
            🏆 {vibe ? VIBES.find((v) => v.key === vibe)!.label : "Live leaderboard"}
          </h2>
          <p className="mb-3 text-[11px] text-latte">Updates the second anyone votes</p>
          {leaderboard.length === 0 && (
            <p className="text-sm text-oat/70">No votes yet. Hit ☕ Caffeinate and crown Toronto&apos;s first cafe.</p>
          )}
          <ol className="space-y-1.5">
            {leaderboard.map((c, i) => {
              const s = scores.get(c.id)!;
              const st = statusById.get(c.id)!;
              return (
                <li key={c.id}>
                  <button
                    onClick={() => selectCafe(c.id)}
                    className={`flex w-full items-center gap-2 rounded-xl px-2 py-1.5 text-left transition hover:bg-white/5 ${flash === c.id ? "bg-crema/25" : ""}`}
                  >
                    <span className="w-6 text-center font-display text-latte">{["🥇", "🥈", "🥉"][i] ?? i + 1}</span>
                    <span className="h-2 w-2 shrink-0 rounded-full" style={{ background: STATUS_COLORS[st.status] }} />
                    <span className="min-w-0 flex-1 truncate text-sm">{c.name}</span>
                    {s.votes_24h > 0 && <span className="text-xs">🔥</span>}
                    <span className="text-sm font-semibold text-crema">{vibe ? s[vibe] : s.votes}</span>
                  </button>
                </li>
              );
            })}
          </ol>
        </aside>
      )}

      {/* Right panel: selected cafe or nearby list */}
      {(selected || nearby.length > 0) && (
        <aside className="panel absolute bottom-36 right-4 max-h-[calc(100dvh-300px)] w-[22rem] max-w-[calc(100vw-2rem)] overflow-y-auto rounded-2xl md:bottom-auto md:top-36 md:max-h-[calc(100dvh-180px)]">
          {selected ? (
            <CafeCard
              key={selected.id}
              cafe={selected}
              status={statusById.get(selected.id)!}
              score={scores.get(selected.id)}
              myTags={myVotes.get(selected.id)}
              canVote={!!userId}
              videos={videos.filter((v) => v.cafe_id === selected.id)}
              distance={userLoc ? distanceKm(userLoc, selected) : null}
              onVote={(tags) => vote(selected.id, tags)}
              onUnvote={() => unvote(selected.id)}
              onClose={() => setSelectedId(null)}
            />
          ) : (
            <div className="p-4">
              <h2 className="font-display text-lg">☕ Best near you</h2>
              <p className="mb-3 text-[11px] text-latte">Ranked by votes, open status and distance</p>
              <ul className="space-y-1.5">
                {nearby.map(({ c, d }) => {
                  const st = statusById.get(c.id)!;
                  const s = scores.get(c.id);
                  return (
                    <li key={c.id}>
                      <button onClick={() => selectCafe(c.id)} className="w-full rounded-xl px-3 py-2 text-left hover:bg-white/5">
                        <div className="flex items-center gap-2">
                          <span className="h-2.5 w-2.5 rounded-full" style={{ background: STATUS_COLORS[st.status] }} />
                          <span className="flex-1 truncate font-medium">{c.name}</span>
                          <span className="text-sm text-crema">{s?.votes ?? 0} ☕</span>
                        </div>
                        <p className="ml-4.5 text-xs text-oat/60">
                          {Math.round(d * 1000)} m · {st.label}
                        </p>
                      </button>
                    </li>
                  );
                })}
              </ul>
            </div>
          )}
        </aside>
      )}

      {/* The big button */}
      <div className="absolute inset-x-0 bottom-8 flex flex-col items-center gap-2">
        <button
          onClick={caffeinate}
          disabled={locating}
          className="caffeinate-btn rounded-full px-10 py-5 font-display text-2xl font-semibold text-white transition active:scale-95 disabled:opacity-70"
        >
          {locating ? "Finding coffee…" : "☕ Caffeinate"}
        </button>
        <div className="panel flex items-center gap-3 rounded-full px-3 py-1 text-[11px] text-oat/80">
          {(["open", "closing", "closed", "unknown"] as Status[]).map((s) => (
            <span key={s} className="flex items-center gap-1">
              <span className="h-2 w-2 rounded-full" style={{ background: STATUS_COLORS[s] }} />
              {{ open: "Open", closing: "Closing soon", closed: "Closed", unknown: "Unknown" }[s]}
            </span>
          ))}
        </div>
        {authError && <p className="text-xs text-red-300">{authError}</p>}
      </div>

      {feedOpen && (
        <Feed
          videos={feedVideos}
          cafeById={cafeById}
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

function CafeCard(props: {
  cafe: Cafe;
  status: { status: Status; label: string };
  score?: Score;
  myTags?: string[];
  canVote: boolean;
  videos: Video[];
  distance: number | null;
  onVote: (tags: string[]) => void;
  onUnvote: () => void;
  onClose: () => void;
}) {
  const { cafe, status, score, myTags } = props;
  const [photos, setPhotos] = useState<Photo[] | null>(null);
  const [mapsUri, setMapsUri] = useState<string | null>(null);
  const [photoIdx, setPhotoIdx] = useState(0);
  const [tags, setTags] = useState<string[]>(myTags ?? []);
  const [link, setLink] = useState("");
  const [adding, setAdding] = useState(false);
  const [linkError, setLinkError] = useState<string | null>(null);
  const voted = !!myTags;

  useEffect(() => {
    fetch(`/api/photo?name=${encodeURIComponent(cafe.name)}&lat=${cafe.lat}&lng=${cafe.lng}`)
      .then((r) => r.json())
      .then((d) => {
        setPhotos(d.photos ?? []);
        setMapsUri(d.mapsUri);
      })
      .catch(() => setPhotos([]));
  }, [cafe]);

  const toggleTag = (t: string) => {
    const next = tags.includes(t) ? tags.filter((x) => x !== t) : [...tags, t];
    setTags(next);
    if (voted) props.onVote(next);
  };

  const addVideo = async () => {
    setLinkError(null);
    setAdding(true);
    let id = tiktokIdFromUrl(link);
    if (!id) {
      const res = await fetch(`/api/tiktok?url=${encodeURIComponent(link.trim())}`).catch(() => null);
      id = res?.ok ? (await res.json()).id : null;
    }
    if (!id) {
      setLinkError("Paste a public TikTok video link");
    } else {
      const { error } = await supabase.from("cafe_videos").insert({ cafe_id: cafe.id, tiktok_id: id });
      if (error && !error.message.includes("duplicate")) setLinkError(error.message);
      else setLink("");
    }
    setAdding(false);
  };

  const photo = photos?.[photoIdx];
  return (
    <div>
      <div className="relative h-48 w-full overflow-hidden rounded-t-2xl bg-black/40">
        {photos === null ? (
          <div className="grid h-full place-items-center text-sm text-latte">Pulling photos…</div>
        ) : photo ? (
          <img src={photo.url} alt={cafe.name} className="h-full w-full object-cover" onClick={() => setPhotoIdx((i) => (i + 1) % photos.length)} />
        ) : (
          <img
            src={`/api/streetview?lat=${cafe.lat}&lng=${cafe.lng}`}
            alt={`Street view of ${cafe.name}`}
            className="h-full w-full object-cover"
            onError={(e) => ((e.currentTarget as HTMLImageElement).style.display = "none")}
          />
        )}
        <button onClick={props.onClose} className="absolute right-2 top-2 rounded-full bg-black/60 px-2.5 py-1 text-sm">
          ✕
        </button>
        {photos && photos.length > 1 && (
          <span className="absolute bottom-2 right-2 rounded-full bg-black/60 px-2 py-0.5 text-[10px]">
            {photoIdx + 1}/{photos.length} · tap
          </span>
        )}
        <span className="absolute bottom-2 left-2 rounded bg-black/60 px-1.5 py-0.5 text-[10px] text-white/80">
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
          ) : photos ? (
            "Google Street View"
          ) : null}
        </span>
      </div>

      <div className="space-y-3 p-4">
        <div>
          <h2 className="font-display text-2xl leading-tight">{cafe.name}</h2>
          <p className="mt-1 flex items-center gap-2 text-sm">
            <span className="h-2.5 w-2.5 rounded-full" style={{ background: STATUS_COLORS[status.status] }} />
            {status.label}
            {props.distance != null && <span className="text-oat/60">· {Math.round(props.distance * 1000)} m away</span>}
          </p>
          {cafe.address && <p className="text-xs text-oat/60">{cafe.address}</p>}
          <div className="mt-1 flex gap-3 text-xs">
            {cafe.website && (
              <a href={cafe.website} target="_blank" rel="noreferrer" className="text-latte underline">
                Website
              </a>
            )}
            {mapsUri && (
              <a href={mapsUri} target="_blank" rel="noreferrer" className="text-latte underline">
                Directions
              </a>
            )}
            {cafe.internet_access && cafe.internet_access !== "no" && <span className="text-oat/60">📶 Wi-Fi</span>}
          </div>
        </div>

        <div className="flex items-center gap-3">
          <button
            disabled={!props.canVote}
            onClick={() => (voted ? props.onUnvote() : props.onVote(tags))}
            className={`flex-1 rounded-xl py-3 font-semibold transition active:scale-95 ${
              voted ? "bg-crema/20 text-crema ring-1 ring-crema" : "caffeinate-btn text-white"
            }`}
          >
            {voted ? "☕ Voted! (tap to undo)" : "🔥 Upvote this cafe"}
          </button>
          <div className="text-center">
            <div className="font-display text-2xl text-crema">{score?.votes ?? 0}</div>
            <div className="text-[10px] text-oat/60">votes</div>
          </div>
        </div>

        <div>
          <p className="mb-1.5 text-xs text-latte">What&apos;s the vibe? {voted ? "" : "(pick before voting)"}</p>
          <div className="flex flex-wrap gap-1.5">
            {VIBES.map((v) => (
              <button
                key={v.key}
                onClick={() => toggleTag(v.key)}
                className={`rounded-full border px-2.5 py-1 text-xs ${
                  tags.includes(v.key) ? "border-crema bg-crema/15 text-crema" : "border-white/15 text-oat/80"
                }`}
              >
                {v.label} {score && score[v.key] > 0 && <span className="opacity-70">{score[v.key]}</span>}
              </button>
            ))}
          </div>
        </div>

        <div>
          <p className="mb-1.5 text-xs text-latte">📱 TikToks about this spot</p>
          {props.videos.length > 0 && (
            <div className="mb-2 flex snap-x gap-2 overflow-x-auto">
              {props.videos.map((v) => (
                <iframe
                  key={v.id}
                  src={`https://www.tiktok.com/player/v1/${v.tiktok_id}?music_info=0&description=0&rel=0`}
                  className="h-[420px] w-[236px] shrink-0 snap-center rounded-xl"
                  allow="encrypted-media; fullscreen"
                  title="TikTok"
                />
              ))}
            </div>
          )}
          <div className="flex gap-2">
            <input
              value={link}
              onChange={(e) => setLink(e.target.value)}
              placeholder="Paste a TikTok link"
              className="min-w-0 flex-1 rounded-lg border border-white/15 bg-black/30 px-3 py-2 text-sm outline-none focus:border-crema"
            />
            <button
              onClick={addVideo}
              disabled={!link || adding || !props.canVote}
              className="rounded-lg bg-latte px-3 text-sm font-semibold text-night disabled:opacity-50"
            >
              {adding ? "…" : "Add"}
            </button>
          </div>
          {linkError && <p className="mt-1 text-xs text-red-300">{linkError}</p>}
        </div>
      </div>
    </div>
  );
}

function Feed(props: {
  videos: Video[];
  cafeById: Map<number, Cafe>;
  scores: Map<number, Score>;
  myVotes: Map<number, string[]>;
  onVote: (cafeId: number) => void;
  onGo: (cafeId: number) => void;
  onClose: () => void;
}) {
  return (
    <div className="fixed inset-0 z-50 bg-black">
      <button onClick={props.onClose} className="absolute left-4 top-4 z-10 rounded-full bg-black/60 px-4 py-2 text-sm">
        ← Map
      </button>
      {props.videos.length === 0 ? (
        <div className="grid h-full place-items-center p-8 text-center">
          <div>
            <p className="font-display text-3xl">No TikToks yet</p>
            <p className="mt-2 text-oat/70">Open any cafe and paste a TikTok link to start the feed.</p>
          </div>
        </div>
      ) : (
        <div className="h-full snap-y snap-mandatory overflow-y-scroll">
          {props.videos.map((v) => {
            const cafe = props.cafeById.get(v.cafe_id);
            const voted = props.myVotes.has(v.cafe_id);
            return (
              <section key={v.id} className="relative flex h-dvh snap-start items-center justify-center">
                <iframe
                  src={`https://www.tiktok.com/player/v1/${v.tiktok_id}?autoplay=1&loop=1&music_info=0&description=0&rel=0`}
                  className="h-full w-full max-w-[min(100vw,56.25dvh)]"
                  allow="autoplay; encrypted-media; fullscreen"
                  loading="lazy"
                  title={cafe?.name ?? "TikTok"}
                />
                {cafe && (
                  <div className="absolute bottom-24 right-4 flex flex-col items-center gap-4">
                    <button
                      onClick={() => !voted && props.onVote(cafe.id)}
                      className={`grid h-14 w-14 place-items-center rounded-full text-2xl ${voted ? "bg-crema" : "caffeinate-btn"}`}
                    >
                      🔥
                    </button>
                    <span className="-mt-3 text-sm font-semibold">{props.scores.get(cafe.id)?.votes ?? 0}</span>
                    <button onClick={() => props.onGo(cafe.id)} className="rounded-full bg-white/90 px-3 py-2 text-xs font-semibold text-night">
                      📍 Take me there
                    </button>
                  </div>
                )}
                {cafe && (
                  <div className="pointer-events-none absolute bottom-8 left-4 right-24">
                    <p className="font-display text-2xl drop-shadow">{cafe.name}</p>
                    {cafe.address && <p className="text-sm text-white/80 drop-shadow">{cafe.address}</p>}
                  </div>
                )}
              </section>
            );
          })}
        </div>
      )}
    </div>
  );
}
