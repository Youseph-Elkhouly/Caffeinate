// TikTok search shared by the app's API route and scripts/scrape-tiktoks.mjs. No Next.js imports here, so
// Node can run it directly from the script.

export type FoundVideo = {
  id: string;
  url: string;
  author: string;
  title: string | null;
  thumb: string | null;
  preview: string | null;
  duration: string | null;
  date: string | null;
};
type Hit = { link: string; title?: string; snippet?: string; imageUrl?: string; videoUrl?: string; duration?: string; date?: string };

const VIDEO_URL = /tiktok\.com\/@([^/?#]+)\/video\/(\d{8,})/;
const BROWSER_UA = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";
// Words too common in cafe names to tell one cafe from another.
const GENERIC = new Set(["cafe", "coffee", "espresso", "bar", "the", "and", "roasters", "co", "shop", "house", "tea"]);
// A one-word name ("Deco", "Higher") is easy to match by accident, so the video must also be about a cafe
// in the cafe's city.
const CAFE_WORDS = new Set(["cafe", "cafes", "coffee", "espresso", "latte", "matcha", "bakery", "brunch", "tea", "barista", "croissant"]);
const STREET_WORDS =new Set(["street", "avenue", "road", "west", "east", "north", "south", "st", "ave", "rd"]);
// A matching video must also be about a cafe here: it names the cafe's city (hashtags count: #torontocafe), or
// it's about food or drink and doesn't name a place abroad. That drops the Black Cat poem, the Four Seasons
// hotel and NYC's Russian Tea Room, which share a name with a cafe but aren't about it. Words of four letters
// or more also count inside hashtags (#pilotcoffee); shorter ones must stand alone ("tea", not "steady").
const FOOD_WORDS = [
  "cafe", "coffee", "espresso", "latte", "matcha", "bakery", "brunch", "barista", "croissant", "pastry", "pastries",
  "cappuccino", "americano", "brew", "donut", "dessert", "breakfast", "juice", "smoothie", "bagel", "sandwich",
  "gelato", "crepe", "waffle", "pancake", "boulangerie", "patisserie", "cinnamon", "cookie", "cake", "menu",
  "lunch", "dinner", "tacos", "foodie", "culinary",
  "tea", "chai", "boba", "acai",
];
const ABROAD = new Set([
  "usa", "uk", "nyc", "newyork", "brooklyn", "manhattan", "chicago", "seattle", "portland", "austin", "dallas",
  "houston", "miami", "boston", "philadelphia", "atlanta", "denver", "losangeles", "la", "sanfrancisco", "sf",
  "texas", "tx", "california", "florida", "ny", "wyoming", "virginia", "irvine", "anaheim", "london", "paris",
  "seoul", "tokyo", "osaka", "dubai", "sydney", "melbourne", "singapore", "bangkok", "manila", "mumbai", "delhi",
  "mexico", "madrid", "barcelona", "rome", "milan", "berlin", "amsterdam", "lisbon", "dublin", "istanbul",
  "taipei", "hongkong", "shanghai", "beijing", "bali", "hampshire",
]);
// Nicknames people tag cities with.
const CITY_TAGS: Record<string, string[]> = {
  toronto: ["yyz", "6ix", "the6ix", "tdot", "416"],
  montreal: ["mtl", "yul", "514"],
  vancouver: ["yvr", "604"],
  calgary: ["yyc"],
  edmonton: ["yeg"],
  ottawa: ["yow", "613"],
  winnipeg: ["ywg"],
  halifax: ["hfx"],
  victoria: ["yyj"],
  hamilton: ["hamont"],
};
const CITY_FILLER = new Set(["saint", "sainte", "north", "south", "east", "west", "port", "mount", "lake", "river", "falls", "city"]);
// Whether a video's text places it at a cafe in this city (see FOOD_WORDS). The saved scrape was already checked
// against cafe names, so scripts/refilter-tiktoks.mjs re-checks it with this alone.
export const inCafeCity = (city: string | null) => {
  const here = aboutHere(city);
  return (textToCheck: string) => here(words(textToCheck));
};
function aboutHere(city: string | null) {
  const all = words(city || "Toronto");
  const keys = [all.join(""), ...all.filter((w) => w.length >= 5 && !CITY_FILLER.has(w))];
  const tags = all.flatMap((w) => CITY_TAGS[w] ?? []);
  // "London" is abroad unless the cafe is in London, Ontario.
  const abroad = [...ABROAD].filter((w) => !all.includes(w));
  return (list: string[]) =>
    list.some((t) => keys.some((k) => t.includes(k)) || tags.includes(t)) ||
    (!list.some((t) => abroad.includes(t)) &&
      list.some((t) => FOOD_WORDS.some((w) => t === w || (w.length >= 4 && t.includes(w)))));
}
const words = (s: string) =>
  s.toLowerCase().normalize("NFKD").replace(/[̀-ͯ]/g, "").replace(/[^a-z0-9 ]/g, " ").split(/\s+/).filter((w) => w.length > 1);

// Hand-picked TikToks, keyed by cafe name, shown without a search (and without spending Serper credits).
const PINNED: Record<string, { author: string; id: string; title: string }[]> = {
  "vintage cat cafe toronto": [
    { author: "blogto", id: "7417530876675902726", title: "You see this cat cafe? Very cutesy, very mindful, very demure." },
    { author: "funthingstoronto", id: "7450552560974302470", title: "Cat lovers' dream cafe: Toronto's new Vintage Cat Cafe is seriously adorable!" },
    { author: "eatsbyjoo", id: "7512659225743609108", title: "The little white kitten is my spirit animal. $25 for 60 min with the cats and a drink." },
    { author: "torontofoodguide", id: "7513699676550417720", title: "I just found the cutest cat cafe in Toronto and it's 100% worth the drive!" },
    { author: "dishedtoronto", id: "7411262202704825606", title: "Dreams really do come true" },
  ],
};

export function pinnedTikToks(name: string): FoundVideo[] | null {
  const videos = PINNED[words(name).join(" ")];
  return (
    videos?.map(({ author, id, title }) => ({
      id,
      url: `https://www.tiktok.com/@${author}/video/${id}`,
      author,
      title,
      thumb: null,
      preview: null,
      duration: null,
      date: null,
    })) ?? null
  );
}

// Serper caps requests per second (50 on the current plan) and the feed searches many cafes at once, so calls
// queue up and go out at most 40 a second; a 429 that slips through waits and tries again.
const SERPER_PER_SECOND = 40;
let nextSlot = 0;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function throttle() {
  const now = Date.now();
  const at = Math.max(now, nextSlot);
  nextSlot = at + 1000 / SERPER_PER_SECOND;
  if (at > now) await sleep(at - now);
}

// When the credits are gone, every search throws "out-of-credits", which sends the app to the backup search
// (services/tiktok-fallback). Two ways to tell, since Serper doesn't document its out-of-credits error:
// its account endpoint reports the balance (checked every few minutes, so a search is never spent on an empty
// account), and any error that mentions credits counts. Once out, Serper isn't asked again for a while.
const BALANCE_CHECK_MS = 5 * 60_000;
const CREDIT_PAUSE_MS = 10 * 60_000;
let outOfCreditsUntil = 0;
let balanceCheckedAt = 0;

function outOfCredits(): never {
  outOfCreditsUntil = Date.now() + CREDIT_PAUSE_MS;
  throw new Error("out-of-credits");
}

async function checkBalance(key: string) {
  if (Date.now() - balanceCheckedAt < BALANCE_CHECK_MS) return;
  balanceCheckedAt = Date.now();
  // If the check itself fails, search anyway: the search's own error still says when the credits are gone.
  const res = await fetch("https://google.serper.dev/account", { headers: { "X-API-KEY": key }, signal: AbortSignal.timeout(5_000) }).catch(
    () => null,
  );
  const balance = res?.ok ? ((await res.json().catch(() => null)) as { balance?: number } | null)?.balance : undefined;
  if (typeof balance === "number" && balance <= 0) outOfCredits();
}

async function videoSearch(q: string, key: string): Promise<Hit[]> {
  if (Date.now() < outOfCreditsUntil) throw new Error("out-of-credits");
  await checkBalance(key);
  for (let attempt = 0; ; attempt++) {
    await throttle();
    const res = await fetch("https://google.serper.dev/videos", {
      method: "POST",
      headers: { "X-API-KEY": key, "Content-Type": "application/json" },
      body: JSON.stringify({ q, gl: "ca" }),
      signal: AbortSignal.timeout(20_000),
    });
    if (res.status === 429 && attempt < 3) {
      await sleep(1000 * (attempt + 1));
      continue;
    }
    if (!res.ok) {
      const body = await res.text();
      if (res.status === 402 || /credit/i.test(body)) outOfCredits();
      throw new Error(`Serper ${res.status}: ${body}`);
    }
    return (await res.json()).videos ?? [];
  }
}

// Google wraps some results in a google.com/goto redirect; follow it to the real TikTok link.
async function resolve(link: string) {
  if (VIDEO_URL.test(link) || !link.includes("google.com/goto")) return link;
  const res = await fetch(link, { headers: { "User-Agent": BROWSER_UA }, redirect: "manual", signal: AbortSignal.timeout(10_000) }).catch(() => null);
  if (!res) return link;
  return res.headers.get("location") ?? (await res.text()).match(/https:\/\/www\.tiktok\.com\/@[^"'<>\s]+/)?.[0] ?? link;
}

// Whether a video's text (title and caption) is about this cafe, so a common name doesn't pull in some other
// place. For a chain, the text must also name this location's street, or it could be any of hundreds of stores.
// Whole words only, so "Deco" doesn't match "decorator".
export function aboutCafe(name: string, street: string | null, city: string | null) {
  const cityWords = words(city || "Toronto");
  const here = aboutHere(city);
  const distinctive = words(name).filter((w) => !GENERIC.has(w));
  const required = distinctive.length ? distinctive : words(name);
  const streetWord = street ? words(street).find((w) => !STREET_WORDS.has(w) && !/^\d+$/.test(w)) : null;
  // The name's first two words must appear side by side ("Simon Sushi", not "Simon" and "sushi" apart).
  const lead = ` ${words(name).slice(0, 2).join(" ")} `;
  // A caption's hashtag spelling out the whole name (#cafeolimpico) names the cafe too, and is specific enough
  // without the extra checks a one-word name needs.
  const nameTag = words(name).length > 1 ? words(name).join("") : null;
  return (textToCheck: string) => {
    const list = words(textToCheck);
    const text = new Set(list);
    if (streetWord && !text.has(streetWord)) return false;
    if (!here(list)) return false;
    if (nameTag && text.has(nameTag)) return true;
    return (
      ` ${list.join(" ")} `.includes(lead) &&
      required.every((w) => text.has(w)) &&
      (required.length > 1 || (cityWords.every((w) => text.has(w)) && [...CAFE_WORDS].some((w) => text.has(w))))
    );
  };
}

// TikTok has no public search API, so videos are found through Google's video results (via Serper). Each
// comes with Google's thumbnail and, often, a short preview clip. Failures throw.
// `thorough` runs a second wording too (the bulk scrape, run deliberately); live searches from the app run one,
// since each search costs a credit and the app runs them for every cafe the scrape hasn't covered.
export async function findTikToks(
  name: string,
  street: string | null,
  key: string,
  thorough = false,
  city: string | null = null,
): Promise<FoundVideo[]> {
  // Serper's free plan rejects quotes and site:, so the queries stay plain.
  const q = searchQuery(name, street, city);
  const matches = aboutCafe(name, street, city);
  // Only the video's title and the creator's caption, which Google quotes in the snippet (“…”). The rest of a
  // snippet can be Google's own summary of the cafe pinned to an unrelated video.
  const isRelevant = (h: Hit) => !!h.link && matches(`${h.title ?? ""} ${h.snippet?.match(/“([^”]+)/)?.[1] ?? ""}`);

  let relevant = (await videoSearch(`${q} tiktok`, key)).filter(isRelevant);
  if (thorough) relevant = relevant.concat((await videoSearch(`${q} review tiktok`, key)).filter(isRelevant));

  const videos = await Promise.all(
    relevant.map(async (h) => {
      const m = (await resolve(h.link)).match(VIDEO_URL);
      if (!m) return null;
      // The snippet quotes the creator's caption: “…”. Fall back to the result title.
      const caption = h.snippet?.match(/“([^”]+)/)?.[1] ?? h.title ?? null;
      return {
        id: m[2],
        url: `https://www.tiktok.com/@${m[1]}/video/${m[2]}`,
        author: decodeURIComponent(m[1]),
        title: caption?.replace(/(\.{3}|…)$/, "").trim() || null,
        thumb: h.imageUrl ?? null,
        preview: h.videoUrl ?? null,
        duration: h.duration ?? null,
        date: h.date ?? null,
      } satisfies FoundVideo;
    }),
  );

  const seen = new Set<string>();
  return videos
    .filter((v): v is FoundVideo => !!v && !seen.has(v.id) && !!seen.add(v.id))
    .sort((a, b) => Number(!!b.preview) - Number(!!a.preview))
    .slice(0, 10);
}

const searchQuery = (name: string, street: string | null, city: string | null) =>
  `${name} ${street ?? ""} ${city || "Toronto"}`.replace(/\s+/g, " ").trim();

// The backup search on the home server (services/tiktok-fallback), for once Serper's credits run out. It asks
// TikTok itself: a keyword search, then the cafe's own hashtag. The hashtag is only tried for names of two or
// more words, since a one-word tag (#higher) is about everything but the cafe.
export function fallbackQuery(name: string, street: string | null, city: string | null) {
  const all = words(name);
  return { q: searchQuery(name, street, city), tags: all.length > 1 ? [all.join("")] : [] };
}

// A video as the backup service returns it: the fields it keeps from TikTok's own video data.
export type FallbackVideo = {
  id: string;
  author: string;
  desc: string;
  cover: string | null;
  duration: number | null;
  createTime: number | null;
};

// Keeps the backup's videos that are about the cafe, in the shape the app uses. TikTok's covers are signed links
// that expire after a few days, so these answers are cached for less time than Serper's. There's no preview clip.
export function fromFallback(videos: FallbackVideo[], name: string, street: string | null, city: string | null): FoundVideo[] {
  const matches = aboutCafe(name, street, city);
  return videos
    .filter((v) => matches(v.desc))
    .slice(0, 10)
    .map((v) => ({
      id: v.id,
      url: `https://www.tiktok.com/@${v.author}/video/${v.id}`,
      author: v.author,
      title: v.desc.trim() || null,
      thumb: v.cover,
      preview: null,
      duration: v.duration ? `${Math.floor(v.duration / 60)}:${String(v.duration % 60).padStart(2, "0")}` : null,
      date: v.createTime
        ? new Date(v.createTime * 1000).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" })
        : null,
    }));
}
