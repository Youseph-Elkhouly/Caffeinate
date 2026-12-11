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
// queue up and go out at most 20 a second; a 429 that slips through waits and tries again.
const SERPER_PER_SECOND = 20;
let nextSlot = 0;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function throttle() {
  const now = Date.now();
  const at = Math.max(now, nextSlot);
  nextSlot = at + 1000 / SERPER_PER_SECOND;
  if (at > now) await sleep(at - now);
}

// Once Serper says the credits are gone, stop asking for a while instead of failing on every cafe.
const CREDIT_PAUSE_MS = 60_000;
let outOfCreditsUntil = 0;

async function videoSearch(q: string, key: string): Promise<Hit[]> {
  if (Date.now() < outOfCreditsUntil) throw new Error("out-of-credits");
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
      if (!body.includes("Not enough credits")) throw new Error(`Serper ${res.status}: ${body}`);
      outOfCreditsUntil = Date.now() + CREDIT_PAUSE_MS;
      throw new Error("out-of-credits");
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

// TikTok has no public search API, so videos are found through Google's video results (via Serper). Each
// comes with Google's thumbnail and, often, a short preview clip. Failures throw.
// `thorough` runs both query wordings for every cafe (the bulk scrape); otherwise the second wording only
// runs when the first finds nothing, since each search costs a credit.
export async function findTikToks(
  name: string,
  street: string | null,
  key: string,
  thorough = false,
  city: string | null = null,
): Promise<FoundVideo[]> {
  const place = city || "Toronto";
  // Serper's free plan rejects quotes and site:, so the queries stay plain.
  const q = `${name} ${street ?? ""} ${place}`.replace(/\s+/g, " ").trim();
  const cityWords = words(place);

  // Keep hits that actually mention the cafe, so a common name doesn't pull in some other place.
  // For a chain, a hit must also name this location's street, or it could be any of hundreds of stores.
  const distinctive = words(name).filter((w) => !GENERIC.has(w));
  const required = distinctive.length ? distinctive : words(name);
  const streetWord = street ? words(street).find((w) => !STREET_WORDS.has(w) && !/^\d+$/.test(w)) : null;
  // The name's first two words must appear side by side ("Simon Sushi", not "Simon" and "sushi" apart).
  const lead = ` ${words(name).slice(0, 2).join(" ")} `;
  const isRelevant = (h: Hit) => {
    // Whole words only, so "Deco" doesn't match "decorator".
    const list = words(`${h.title ?? ""} ${h.snippet ?? ""}`);
    const text = new Set(list);
    return (
      !!h.link &&
      ` ${list.join(" ")} `.includes(lead) &&
      required.every((w) => text.has(w)) &&
      (!streetWord || text.has(streetWord)) &&
      (required.length > 1 || (cityWords.every((w) => text.has(w)) && [...CAFE_WORDS].some((w) => text.has(w))))
    );
  };

  let relevant = (await videoSearch(`${q} tiktok`, key)).filter(isRelevant);
  if (thorough || !relevant.length) relevant = relevant.concat((await videoSearch(`${q} review tiktok`, key)).filter(isRelevant));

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
