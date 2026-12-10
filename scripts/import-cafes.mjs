// Imports every named cafe inside the City of Toronto from OpenStreetMap into Supabase.
// Usage: DATABASE_URL=... node scripts/import-cafes.mjs [overpass-dump.json]
import { readFileSync, writeFileSync } from "node:fs";
import { execFileSync } from "node:child_process";

const QUERY = `[out:json][timeout:180];
rel["boundary"="administrative"]["admin_level"="6"]["name"="Toronto"](43.5,-79.7,43.9,-79.1);
map_to_area->.a;
nwr(area.a)["amenity"="cafe"]["name"];
out center tags;`;

const MIRRORS = [
  "https://overpass.kumi.systems/api/interpreter",
  "https://overpass.private.coffee/api/interpreter",
  "https://maps.mail.ru/osm/tools/overpass/api/interpreter",
  "https://overpass-api.de/api/interpreter",
];

async function fetchOverpass() {
  for (const url of MIRRORS) {
    try {
      const res = await fetch(url, {
        method: "POST",
        body: new URLSearchParams({ data: QUERY }),
        signal: AbortSignal.timeout(200_000),
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const json = await res.json();
      console.log(`fetched ${json.elements.length} cafes from ${url}`);
      return json;
    } catch (err) {
      console.warn(`${url} failed: ${err.message}`);
    }
  }
  throw new Error("all Overpass mirrors failed");
}

const dump = process.argv[2]
  ? JSON.parse(readFileSync(process.argv[2], "utf8"))
  : await fetchOverpass();

const sql = (v) => (v == null || v === "" ? "null" : `'${String(v).replaceAll("'", "''")}'`);
const seen = new Set();
const rows = [];
for (const e of dump.elements) {
  const t = e.tags ?? {};
  const lat = e.lat ?? e.center?.lat;
  const lng = e.lon ?? e.center?.lon;
  if (!t.name || lat == null) continue;
  const id = (e.type === "node" ? 1 : e.type === "way" ? 2 : 3) * 1e11 + e.id;
  if (seen.has(id)) continue;
  seen.add(id);
  const street = [t["addr:housenumber"], t["addr:street"]].filter(Boolean).join(" ");
  rows.push(
    `(${id},${sql(`${e.type}/${e.id}`)},${sql(t.name)},${lat},${lng},${sql(street)},${sql(t.opening_hours)},` +
      `${sql(t.website ?? t["contact:website"])},${sql(t.brand)},${sql(t.cuisine)},${sql(t.internet_access)},${sql(t.outdoor_seating)})`,
  );
}

const file = "/tmp/caffeinate-cafes.sql";
writeFileSync(
  file,
  `insert into public.cafes (id, osm_id, name, lat, lng, address, opening_hours, website, brand, cuisine, internet_access, outdoor_seating) values\n${rows.join(",\n")}\non conflict (id) do update set name = excluded.name, lat = excluded.lat, lng = excluded.lng, address = excluded.address, opening_hours = excluded.opening_hours, website = excluded.website, brand = excluded.brand, cuisine = excluded.cuisine, internet_access = excluded.internet_access, outdoor_seating = excluded.outdoor_seating;\n`,
);
execFileSync("psql", [process.env.DATABASE_URL, "-v", "ON_ERROR_STOP=1", "-q", "-f", file], { stdio: "inherit" });
console.log(`imported ${rows.length} Toronto cafes`);
