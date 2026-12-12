// Searches TikTok (through Serper) for every cafe in Supabase, by name and city, and saves the results to src/data/tiktoks.json,
// which the app serves instead of searching live. Safe to stop and re-run: cafes already in the file are skipped.
// With --chains, it searches chain locations instead, each by its own street (as the app's live search does),
// biggest cities first, until the list or Serper's credits run out.
// --quick runs one query per cafe instead of two, to stretch the credits further.
// Usage: node scripts/scrape-tiktoks.mjs [--chains] [--quick] [--limit N]
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { findTikToks, pinnedTikToks } from "../src/lib/tiktok-core.ts";

const OUT = new URL("../src/data/tiktoks.json", import.meta.url);
const CONCURRENCY = 40;

const env = Object.fromEntries(
  readFileSync(new URL("../.env.local", import.meta.url), "utf8")
    .split("\n")
    .map((l) => l.match(/^([A-Z_]+)=(.*)$/))
    .filter(Boolean)
    .map(([, k, v]) => [k, v.trim()]),
);
const { NEXT_PUBLIC_SUPABASE_URL: url, NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: anon, SERPER_API_KEY: key } = env;
const limitArg = process.argv.indexOf("--limit");
const limit = limitArg > 0 ? Number(process.argv[limitArg + 1]) : Infinity;
const chains = process.argv.includes("--chains");
const thorough = !process.argv.includes("--quick");

async function loadCafes() {
  const all = [];
  for (let from = 0; ; from += 1000) {
    const res = await fetch(`${url}/rest/v1/cafes?select=id,name,address,brand,city&order=id&offset=${from}&limit=1000`, {
      headers: { apikey: anon },
    });
    if (!res.ok) throw new Error(`Supabase ${res.status}: ${await res.text()}`);
    const page = await res.json();
    all.push(...page);
    if (page.length < 1000) return all;
  }
}

const cafes = await loadCafes();
// Same chain rule as the app: a brand tag, or a name shared by three or more cafes.
const counts = new Map();
for (const c of cafes) counts.set(c.name, (counts.get(c.name) ?? 0) + 1);

const results = existsSync(OUT) ? JSON.parse(readFileSync(OUT, "utf8")) : {};
const save = () => writeFileSync(OUT, JSON.stringify(results) + "\n");
// Chains are left out: their videos rarely mean one location, so the app searches those live if opened.
const isChain = (c) => !!c.brand || counts.get(c.name) >= 3;
const inCity = new Map();
for (const c of cafes) inCity.set(c.city, (inCity.get(c.city) ?? 0) + 1);
// The app's street for a chain: its address without the house number.
const streetOf = (c) => c.address?.replace(/^[\d\s-]+/, "") || null;
const todo = cafes
  .filter((c) => !(String(c.id) in results) && !pinnedTikToks(c.name) && isChain(c) === chains && (!chains || streetOf(c)))
  .sort((a, b) => (chains ? (inCity.get(b.city) ?? 0) - (inCity.get(a.city) ?? 0) : 0))
  .slice(0, limit);
console.log(`${cafes.length} cafes, ${Object.keys(results).length} already done, ${todo.length} to search`);

let done = 0;
let found = 0;
let stop = false;
async function work(cafe) {
  try {
    const videos = chains
      ? await findTikToks(cafe.name, streetOf(cafe), key, false, cafe.city)
      : await findTikToks(cafe.name, null, key, thorough, cafe.city);
    results[cafe.id] = videos;
    if (videos.length) found++;
  } catch (e) {
    if (e.message === "out-of-credits") stop = true;
    else console.warn(`${cafe.name}: ${e.message}`);
  }
}

const queue = [...todo];
await Promise.all(
  Array.from({ length: CONCURRENCY }, async () => {
    while (queue.length && !stop) {
      await work(queue.shift());
      if (++done % 50 === 0) {
        save();
        console.log(`${done}/${todo.length} searched, ${found} with videos`);
      }
    }
  }),
);
save();
const total = Object.values(results);
console.log(
  stop ? "Stopped: Serper is out of credits. Re-run after topping up to finish." : "Done.",
  `${total.length} cafes saved, ${total.filter((v) => v.length).length} with videos, ${total.reduce((n, v) => n + v.length, 0)} videos.`,
);
