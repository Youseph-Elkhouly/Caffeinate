// Imports every named cafe in Canada into Supabase, with its city and province.
// Input: one GeoJSON-lines file per province from Geofabrik extracts, filtered with osmium to cafes plus
// city/town points (see the commands below). Cafes keep the same ids as the Toronto import, so votes stay put.
//
//   osmium tags-filter ontario-latest.osm.pbf nwr/amenity=cafe n/place=city,town -o ontario.small.pbf
//   osmium export ontario.small.pbf -f geojsonseq -a type,id --geometry-types=point,polygon \
//     -x print_record_separator=false -o ontario.geojsonseq
//
// Usage: DATABASE_URL=... node scripts/import-canada.mjs <dir with *.geojsonseq>
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { join } from "node:path";

const PROVINCES = {
  "alberta": "AB",
  "british-columbia": "BC",
  "manitoba": "MB",
  "new-brunswick": "NB",
  "newfoundland-and-labrador": "NL",
  "northwest-territories": "NT",
  "nova-scotia": "NS",
  "nunavut": "NU",
  "ontario": "ON",
  "prince-edward-island": "PE",
  "quebec": "QC",
  "saskatchewan": "SK",
  "yukon": "YT",
};
const TYPE_PREFIX = { node: 1, way: 2, relation: 3 };
const BATCH = 2000;

// A polygon's centre: the average of its outer ring is close enough for a building or a lot.
function centre(geometry) {
  if (geometry.type === "Point") return geometry.coordinates;
  const ring = geometry.type === "Polygon" ? geometry.coordinates[0] : geometry.coordinates[0][0];
  const [x, y] = ring.reduce(([sx, sy], [px, py]) => [sx + px, sy + py], [0, 0]);
  return [x / ring.length, y / ring.length];
}

const dir = process.argv[2];
const cafes = [];
const places = [];
for (const file of readdirSync(dir).filter((f) => f.endsWith(".geojsonseq"))) {
  const province = PROVINCES[file.replace(".geojsonseq", "")];
  for (const line of readFileSync(join(dir, file), "utf8").split("\n")) {
    if (!line.trim()) continue;
    const f = JSON.parse(line);
    const p = f.properties;
    const [lng, lat] = centre(f.geometry);
    if (p.place && p.name) places.push({ name: p.name, lat, lng, city: p.place === "city" });
    else if (p.amenity === "cafe" && p.name) cafes.push({ p, lat, lng, province });
  }
}
console.log(`${cafes.length} cafes, ${places.length} cities and towns`);

// Cafes without an addr:city take the nearest city or town. A city counts as twice as close as a town,
// so a cafe in a big city's suburb belongs to the city, not a small town that happens to be nearer.
const km = (a, b) => {
  const x = (b.lng - a.lng) * Math.cos(((a.lat + b.lat) / 2) * (Math.PI / 180));
  return Math.hypot(x, b.lat - a.lat) * 111;
};
function nearestPlace(c) {
  let best = null;
  let bestScore = Infinity;
  for (const pl of places) {
    if (Math.abs(pl.lat - c.lat) > 1) continue;
    const score = km(c, pl) / (pl.city ? 2 : 1);
    if (score < bestScore) [best, bestScore] = [pl, score];
  }
  return best && bestScore < 40 ? best.name : null;
}

const sql = (v) => (v == null || v === "" ? "null" : `'${String(v).replaceAll("'", "''")}'`);
const seen = new Set();
const rows = [];
for (const { p, lat, lng, province } of cafes) {
  const id = TYPE_PREFIX[p["@type"]] * 1e11 + p["@id"];
  if (seen.has(id)) continue;
  seen.add(id);
  const street = [p["addr:housenumber"], p["addr:street"]].filter(Boolean).join(" ");
  const city = p["addr:city"] ?? nearestPlace({ lat, lng });
  rows.push(
    `(${id},${sql(`${p["@type"]}/${p["@id"]}`)},${sql(p.name)},${lat},${lng},${sql(street)},${sql(p.opening_hours)},` +
      `${sql(p.website ?? p["contact:website"])},${sql(p.brand)},${sql(p.cuisine)},${sql(p.internet_access)},` +
      `${sql(p.outdoor_seating)},${sql(city)},${sql(province)})`,
  );
}

const cols = "id, osm_id, name, lat, lng, address, opening_hours, website, brand, cuisine, internet_access, outdoor_seating, city, province";
const update = cols
  .split(", ")
  .filter((c) => c !== "id")
  .map((c) => `${c} = excluded.${c}`)
  .join(", ");
for (let i = 0; i < rows.length; i += BATCH) {
  const file = join(dir, "import.sql");
  writeFileSync(file, `insert into public.cafes (${cols}) values\n${rows.slice(i, i + BATCH).join(",\n")}\non conflict (id) do update set ${update};\n`);
  execFileSync("psql", [process.env.DATABASE_URL, "-v", "ON_ERROR_STOP=1", "-q", "-f", file], { stdio: "inherit" });
  console.log(`imported ${Math.min(i + BATCH, rows.length)}/${rows.length}`);
}
