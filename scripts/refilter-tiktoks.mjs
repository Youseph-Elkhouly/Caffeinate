// Re-checks the TikToks saved in src/data/tiktoks.json and drops the ones that aren't about a cafe in the cafe's
// city (inCafeCity in src/lib/tiktok-core.ts). Names were already matched when the scrape saved them, against
// Google's title as well as the caption, so they aren't re-checked here. It spends no search credits: it only
// re-reads what the scrape already found. A cafe left with no videos keeps its empty entry, so the app still
// knows it was searched and doesn't search it live.
// Usage: node scripts/refilter-tiktoks.mjs [--dry-run]
import { readFileSync, writeFileSync } from "node:fs";
import { inCafeCity } from "../src/lib/tiktok-core.ts";

const FILE = new URL("../src/data/tiktoks.json", import.meta.url);
const dryRun = process.argv.includes("--dry-run");

const env = Object.fromEntries(
  readFileSync(new URL("../.env.local", import.meta.url), "utf8")
    .split("\n")
    .map((l) => l.match(/^([A-Z_]+)=(.*)$/))
    .filter(Boolean)
    .map(([, k, v]) => [k, v.trim()]),
);
const { NEXT_PUBLIC_SUPABASE_URL: url, NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: anon } = env;

async function loadCafes() {
  const all = [];
  for (let from = 0; ; from += 1000) {
    const res = await fetch(`${url}/rest/v1/cafes?select=id,city&order=id&offset=${from}&limit=1000`, {
      headers: { apikey: anon },
    });
    if (!res.ok) throw new Error(`Supabase ${res.status}: ${await res.text()}`);
    const page = await res.json();
    all.push(...page);
    if (page.length < 1000) return all;
  }
}

const cafes = new Map((await loadCafes()).map((c) => [String(c.id), c]));
const saved = JSON.parse(readFileSync(FILE, "utf8"));
let before = 0;
let after = 0;
let emptied = 0;
for (const [id, videos] of Object.entries(saved)) {
  const cafe = cafes.get(id);
  // Cafes that have since been removed keep what they had; nothing shows them anyway.
  if (!cafe || !videos.length) continue;
  const matches = inCafeCity(cafe.city);
  const kept = videos.filter((v) => matches(v.title ?? ""));
  before += videos.length;
  after += kept.length;
  if (!kept.length) emptied++;
  saved[id] = kept;
}
console.log(`${before} videos checked, ${after} kept, ${before - after} dropped; ${emptied} cafes now have none`);
if (!dryRun) writeFileSync(FILE, JSON.stringify(saved) + "\n");
