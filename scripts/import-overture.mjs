// Adds the cafes OpenStreetMap is missing, from Overture Maps Places (CDLA-Permissive-2.0), which is much
// stronger on small independent businesses. A place is skipped when a cafe already on file has the same name
// within 150 m, or when anything already on file is within 15 m.
//
// Input: newline-delimited JSON exported from Overture with DuckDB, one place per line with
//   { id, name, lat, lng, confidence, brand, website, street, city, region, category? }
// e.g.
//   COPY (SELECT id, names.primary AS name, ST_Y(geometry) AS lat, ST_X(geometry) AS lng, confidence,
//                brand.names.primary AS brand, websites[1] AS website, addresses[1].freeform AS street,
//                addresses[1].locality AS city, addresses[1].region AS region
//         FROM read_parquet('s3://overturemaps-us-west-2/release/<release>/theme=places/type=place/*')
//         WHERE addresses[1].country = 'CA' AND basic_category IN ('coffee_shop', 'cafe', ...)) TO 'cafes.ndjson';
//
// Usage: DATABASE_URL=... node scripts/import-overture.mjs cafes.ndjson [--dry-run]
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";

const MIN_CONFIDENCE = 0.5;
const SAME_NAME_M = 150;
const ANYTHING_M = 15;
const BATCH = 2000;
// Overture cafes get ids in their own range, after OpenStreetMap's node/way/relation ranges (1e11 to 4e11).
const ID_BASE = 4e11;

const db = process.env.DATABASE_URL;
const dryRun = process.argv.includes("--dry-run");

const GENERIC = new Set(["cafe", "coffee", "the", "and", "co", "bar", "espresso", "shop", "roasters", "house", "tea", "inc", "ltd", "de", "le", "la"]);
const words = (s) =>
  (s ?? "")
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/[^a-z0-9 ]/g, " ")
    .split(/\s+/)
    .filter((w) => w.length > 1 && !GENERIC.has(w));
const metres = (a, b) => Math.hypot((b.lng - a.lng) * Math.cos((a.lat * Math.PI) / 180), b.lat - a.lat) * 111_000;

// Cafes already on file, bucketed into ~1 km cells so each lookup checks only its neighbours.
const cell = (lat, lng) => `${Math.floor(lat * 100)}:${Math.floor(lng * 70)}`;
const grid = new Map();
for (const line of execFileSync("psql", [db, "-At", "-F", "\t", "-c", "select name, lat, lng, coalesce(city, '') from public.cafes"], {
  maxBuffer: 1 << 28,
})
  .toString()
  .split("\n")) {
  if (!line) continue;
  const [name, lat, lng, city] = line.split("\t");
  const c = { name: new Set(words(name)), lat: +lat, lng: +lng, city: city || null };
  const k = cell(c.lat, c.lng);
  if (!grid.has(k)) grid.set(k, []);
  grid.get(k).push(c);
}
const near = (p) => {
  const out = [];
  const [a, b] = [Math.floor(p.lat * 100), Math.floor(p.lng * 70)];
  for (let i = -1; i <= 1; i++) for (let j = -1; j <= 1; j++) out.push(...(grid.get(`${a + i}:${b + j}`) ?? []));
  return out;
};

const PROVINCE = { AB: "AB", BC: "BC", MB: "MB", NB: "NB", NL: "NL", NS: "NS", NT: "NT", NU: "NU", ON: "ON", PE: "PE", QC: "QC", SK: "SK", YT: "YT" };
const sql = (v) => (v == null || v === "" ? "null" : `'${String(v).replaceAll("'", "''")}'`);

const rows = [];
let skipped = 0;
let lowConfidence = 0;
for (const line of readFileSync(process.argv[2], "utf8").split("\n")) {
  if (!line.trim()) continue;
  const p = JSON.parse(line);
  if (!p.name || p.lat == null) continue;
  if ((p.confidence ?? 0) < MIN_CONFIDENCE) {
    lowConfidence++;
    continue;
  }
  const name = new Set(words(p.name));
  const dup = near(p).some((c) => {
    const d = metres(p, c);
    return d < ANYTHING_M || (d < SAME_NAME_M && [...name].some((w) => c.name.has(w)));
  });
  if (dup) {
    skipped++;
    continue;
  }
  // Two Overture records for the same place would both pass the check above, so new ones join the grid too.
  const k = cell(p.lat, p.lng);
  if (!grid.has(k)) grid.set(k, []);
  grid.get(k).push({ name, lat: p.lat, lng: p.lng, city: null });

  // Overture's locality is sometimes a regional district ("Capital" for Victoria), so a cafe takes the city of
  // the nearest cafe already on file when one is within a kilometre.
  let city = p.city;
  let best = 1000;
  for (const c of near(p)) {
    const d = metres(p, c);
    if (c.city && d < best) [city, best] = [c.city, d];
  }

  const id = ID_BASE + (parseInt(createHash("sha1").update(p.id).digest("hex").slice(0, 12), 16) % 1e11);
  const region = p.region?.toUpperCase().replace(/^CA-/, "");
  rows.push(
    `(${id},${sql(`overture/${p.id}`)},${sql(p.name)},${p.lat},${p.lng},${sql(p.street)},null,${sql(p.website)},` +
      `${sql(p.brand)},null,null,null,${sql(city)},${sql(PROVINCE[region] ?? null)},${sql(p.category ?? "coffee")})`,
  );
}
console.log(`${rows.length} new cafes; ${skipped} already on file; ${lowConfidence} below confidence ${MIN_CONFIDENCE}`);
if (dryRun) process.exit(0);

const cols = "id, osm_id, name, lat, lng, address, opening_hours, website, brand, cuisine, internet_access, outdoor_seating, city, province, category";
for (let i = 0; i < rows.length; i += BATCH) {
  const file = join(tmpdir(), "caffeinate-overture.sql");
  writeFileSync(file, `insert into public.cafes (${cols}) values\n${rows.slice(i, i + BATCH).join(",\n")}\non conflict (id) do nothing;\n`);
  execFileSync("psql", [db, "-v", "ON_ERROR_STOP=1", "-q", "-f", file], { stdio: "inherit" });
  console.log(`imported ${Math.min(i + BATCH, rows.length)}/${rows.length}`);
}
