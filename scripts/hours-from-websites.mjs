// Fills in opening hours for cafes that have none, from each cafe's own website: many sites publish their
// hours for search engines as schema.org data (JSON-LD `openingHours` / `openingHoursSpecification`, or
// microdata). Only sites whose robots.txt allows it are read. Hours are checked with the same parser the app
// uses before they're saved, and `hours_source` records where they came from.
// Usage: DATABASE_URL=... node scripts/hours-from-websites.mjs [--limit N] [--dry-run]
import { execFileSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import opening_hours from "opening_hours";

const UA = "CaffeinateBot/1.0 (+https://caffeinate.live/support)";
const CONCURRENCY = 24;
const db = process.env.DATABASE_URL;
const dryRun = process.argv.includes("--dry-run");
const limitArg = process.argv.indexOf("--limit");
const limit = limitArg > 0 ? Number(process.argv[limitArg + 1]) : Infinity;

// A chain's homepage lists no store's hours, so a cafe whose website is just that homepage is skipped.
const CHAIN_HOMEPAGES = /^(www\.)?(mcdonalds|timhortons|starbucks|secondcup|boosterjuice|countrystyle|cobsbread|chezcora|instagram|facebook|aroma|davidstea|coffeeculturecafe|blenz|waves|starbucks)\.[a-z.]+$/;

const rows = execFileSync(
  "psql",
  [db, "-At", "-F", "\t", "-c", "select id, website from public.cafes where opening_hours is null and website is not null order by id"],
  { maxBuffer: 1 << 28 },
)
  .toString()
  .split("\n")
  .filter(Boolean)
  .map((l) => {
    const [id, website] = l.split("\t");
    return { id, website: /^https?:\/\//.test(website) ? website : `https://${website}` };
  })
  .filter(({ website }) => {
    try {
      const u = new URL(website);
      return !(CHAIN_HOMEPAGES.test(u.hostname) && u.pathname.replace(/\/$/, "") === "");
    } catch {
      return false;
    }
  })
  .slice(0, limit);
console.log(`${rows.length} cafes with a website to check`);

// robots.txt, read once per site: is our path allowed for user agent * (or ours)?
const robots = new Map();
async function allowed(url) {
  const u = new URL(url);
  if (!robots.has(u.origin))
    robots.set(
      u.origin,
      fetch(`${u.origin}/robots.txt`, { headers: { "User-Agent": UA }, signal: AbortSignal.timeout(8000) })
        .then((r) => (r.ok ? r.text() : ""))
        .catch(() => ""),
    );
  const text = await robots.get(u.origin);
  let applies = false;
  const disallow = [];
  for (const raw of text.split("\n")) {
    const line = raw.split("#")[0].trim();
    const [field, ...rest] = line.split(":");
    const value = rest.join(":").trim();
    if (/^user-agent$/i.test(field)) applies = value === "*" || /caffeinatebot/i.test(value);
    else if (applies && /^disallow$/i.test(field) && value) disallow.push(value);
  }
  return !disallow.some((rule) => u.pathname.startsWith(rule.replace(/\*.*$/, "")));
}

const DAYS = { monday: "Mo", tuesday: "Tu", wednesday: "We", thursday: "Th", friday: "Fr", saturday: "Sa", sunday: "Su" };
const ORDER = ["Mo", "Tu", "We", "Th", "Fr", "Sa", "Su"];
const hhmm = (t) => (t ?? "").slice(0, 5);

// schema.org openingHoursSpecification -> OSM opening_hours, grouping consecutive days with the same hours.
function fromSpecification(specs) {
  const byDay = {};
  for (const s of [specs].flat()) {
    if (!s?.opens || !s?.closes) continue;
    for (const d of [s.dayOfWeek].flat()) {
      const day = DAYS[String(d ?? "").split("/").pop().toLowerCase()];
      if (day) (byDay[day] ??= []).push(`${hhmm(s.opens)}-${hhmm(s.closes)}`.replace("-00:00", "-24:00"));
    }
  }
  const parts = [];
  for (let i = 0; i < 7; ) {
    const hours = byDay[ORDER[i]]?.join(",");
    let j = i;
    while (j + 1 < 7 && byDay[ORDER[j + 1]]?.join(",") === hours) j++;
    if (hours) parts.push(`${ORDER[i]}${j > i ? `-${ORDER[j]}` : ""} ${hours}`);
    i = j + 1;
  }
  return parts.join("; ");
}

function hoursFromHtml(html) {
  const found = [];
  for (const m of html.matchAll(/<script[^>]+application\/ld\+json[^>]*>([\s\S]*?)<\/script>/gi)) {
    let data;
    try {
      data = JSON.parse(m[1].trim());
    } catch {
      continue;
    }
    const walk = (o) => {
      if (!o || typeof o !== "object") return;
      if (Array.isArray(o)) return o.forEach(walk);
      if (o.openingHoursSpecification) found.push(fromSpecification(o.openingHoursSpecification));
      if (o.openingHours) found.push([o.openingHours].flat().join("; "));
      Object.values(o).forEach(walk);
    };
    walk(data);
  }
  for (const m of html.matchAll(/itemprop=["']openingHours["'][^>]*content=["']([^"']+)["']/gi)) found.push(m[1]);
  return found.map((h) => h.replace(/\s+/g, " ").trim()).find(valid) ?? null;
}

function valid(value) {
  if (!value || value.length > 300) return false;
  try {
    new opening_hours(value, { lat: 50, lon: -95, address: { country_code: "ca", state: "Ontario" } });
    return /\d{2}:\d{2}/.test(value);
  } catch {
    return false;
  }
}

const results = [];
let checked = 0;
async function work({ id, website }) {
  try {
    if (!(await allowed(website))) return;
    const res = await fetch(website, { headers: { "User-Agent": UA, Accept: "text/html" }, redirect: "follow", signal: AbortSignal.timeout(10000) });
    if (!res.ok || !(res.headers.get("content-type") ?? "").includes("html")) return;
    const hours = hoursFromHtml((await res.text()).slice(0, 2_000_000));
    if (hours) results.push({ id, hours });
  } catch {
    // unreachable or slow sites are skipped
  } finally {
    if (++checked % 500 === 0) console.log(`${checked}/${rows.length} checked, ${results.length} with hours`);
  }
}

const queue = [...rows];
await Promise.all(Array.from({ length: CONCURRENCY }, async () => { while (queue.length) await work(queue.shift()); }));
console.log(`Found hours for ${results.length} of ${rows.length} cafes.`);
for (const r of results.slice(0, 8)) console.log(`  ${r.id}: ${r.hours}`);
if (dryRun || !results.length) process.exit(0);

const sql = (v) => `'${String(v).replaceAll("'", "''")}'`;
const file = join(tmpdir(), "caffeinate-hours.sql");
writeFileSync(
  file,
  `update public.cafes c set opening_hours = v.hours, hours_source = 'website' from (values\n${results
    .map((r) => `(${r.id}::bigint, ${sql(r.hours)})`)
    .join(",\n")}\n) as v(id, hours) where c.id = v.id and c.opening_hours is null;\n`,
);
execFileSync("psql", [db, "-v", "ON_ERROR_STOP=1", "-q", "-f", file], { stdio: "inherit" });
console.log(`Saved hours for ${results.length} cafes.`);
