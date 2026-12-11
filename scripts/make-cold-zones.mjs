// Builds public/cold-zones.geojson: the parts of Canada more than COLD_KM from any cafe, which the map frosts
// over (a soft field drawn from one point per cold cell) with drifting snowflakes and "Too cold for cafés"
// labels. Re-run after importing cafes.
// Usage: node scripts/make-cold-zones.mjs
import { readFileSync, writeFileSync } from "node:fs";

const COLD_KM = 100;
const CELL = 0.5; // degrees
const FLAKE_EVERY = 6; // one snowflake per this many cells, each way

const env = Object.fromEntries(
  readFileSync(new URL("../.env.local", import.meta.url), "utf8")
    .split("\n")
    .map((l) => l.match(/^([A-Z_]+)=(.*)$/))
    .filter(Boolean)
    .map(([, k, v]) => [k, v.trim()]),
);

const cafes = [];
for (let from = 0; ; from += 1000) {
  const res = await fetch(`${env.NEXT_PUBLIC_SUPABASE_URL}/rest/v1/cafes?select=lat,lng&order=id&offset=${from}&limit=1000`, {
    headers: { apikey: env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY },
  });
  const page = await res.json();
  cafes.push(...page);
  if (page.length < 1000) break;
}
console.log(`${cafes.length} cafes`);

// Cafes bucketed by whole degree, so each cell only checks the cafes around it.
const buckets = new Map();
for (const c of cafes) {
  const k = `${Math.floor(c.lat)}:${Math.floor(c.lng)}`;
  if (!buckets.has(k)) buckets.set(k, []);
  buckets.get(k).push(c);
}
const km = (a, b) => {
  const r = Math.PI / 180;
  const x = (b.lng - a.lng) * r * Math.cos(((a.lat + b.lat) / 2) * r);
  return Math.hypot(x, (b.lat - a.lat) * r) * 6371;
};
function nearCafe(p) {
  const lngSpan = Math.ceil(COLD_KM / (111 * Math.cos((p.lat * Math.PI) / 180))) + 1;
  for (let dy = -2; dy <= 2; dy++)
    for (let dx = -lngSpan; dx <= lngSpan; dx++)
      for (const c of buckets.get(`${Math.floor(p.lat) + dy}:${Math.floor(p.lng) + dx}`) ?? []) if (km(p, c) < COLD_KM) return true;
  return false;
}

// The same rough outline of Canada the app uses; the map's own mask covers anything past the real border.
const CANADA = [
  [-141, 69.7], [-141, 60.3], [-139, 60], [-137.5, 59], [-135, 59.6], [-133.4, 58.4], [-131, 56.4], [-130, 55.9],
  [-130.6, 54.7], [-133.5, 54.2], [-128.5, 50.5], [-125.5, 48.5], [-123.4, 48.25], [-123, 48.75], [-123.25, 49],
  [-95.15, 49], [-95.15, 49.38], [-94.6, 48.7], [-93, 48.6], [-89.6, 48], [-88.4, 48.3], [-84.8, 46.9],
  [-84.1, 46.5], [-83.5, 46.1], [-82.4, 45.2], [-82.4, 43], [-83.1, 42.3], [-82.5, 41.7], [-81.2, 42.2],
  [-79.8, 42.6], [-78.9, 42.9], [-79.1, 43.3], [-76.8, 43.6], [-76.2, 44.2], [-75.3, 44.85], [-74.7, 45],
  [-71.5, 45], [-71.1, 45.3], [-70.3, 45.9], [-69.2, 47.45], [-68.2, 47.35], [-67.8, 47.05], [-67.8, 45.7],
  [-67, 45.1], [-66.9, 44.6], [-60, 43], [-52, 46], [-52, 60], [-60, 70], [-60, 83.5], [-141, 83.5],
];
function inCanada({ lat, lng }) {
  let inside = false;
  for (let i = 0, j = CANADA.length - 1; i < CANADA.length; j = i++) {
    const [xi, yi] = CANADA[i];
    const [xj, yj] = CANADA[j];
    if (yi > lat !== yj > lat && lng < ((xj - xi) * (lat - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

// One point per cold cell (the map blurs them into a field), plus a sparser grid of snowflakes.
const features = [];
const coldPoints = [];
for (let lat = 41.5, row = 0; lat < 84; lat += CELL, row++) {
  for (let lng = -141.5, col = 0; lng <= -52; lng += CELL, col++) {
    const centre = { lat: lat + CELL / 2, lng: lng + CELL / 2 };
    const cold = inCanada(centre) && !nearCafe(centre);
    if (cold) {
      coldPoints.push([centre.lng, centre.lat]);
      // Staggered rows, like falling snow rather than a grid.
      const offset = (row / FLAKE_EVERY) % 2 === 0 ? 0 : FLAKE_EVERY / 2;
      if (row % FLAKE_EVERY === 0 && (col + offset) % FLAKE_EVERY === 0)
        features.push({ type: "Feature", properties: { kind: "flake" }, geometry: { type: "Point", coordinates: [centre.lng, centre.lat] } });
    }
  }
}

features.push({ type: "Feature", properties: { kind: "cold" }, geometry: { type: "MultiPoint", coordinates: coldPoints } });

// Labels across the biggest empty stretches.
for (const [lng, lat] of [[-96, 76], [-108, 66], [-72, 56.5], [-86, 55]])
  if (inCanada({ lat, lng }) && !nearCafe({ lat, lng }))
    features.push({ type: "Feature", properties: { kind: "label" }, geometry: { type: "Point", coordinates: [lng, lat] } });

const round = (v) => (Array.isArray(v) ? v.map(round) : Math.round(v * 100) / 100);
for (const f of features) f.geometry.coordinates = round(f.geometry.coordinates);
writeFileSync(new URL("../public/cold-zones.geojson", import.meta.url), JSON.stringify({ type: "FeatureCollection", features }));
const count = (k) => features.filter((f) => f.properties.kind === k).length;
console.log(`${coldPoints.length} cold cells, ${count("flake")} snowflakes, ${count("label")} labels`);
