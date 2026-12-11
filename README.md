<p align="center">
  <img src="assets/icon-1024.png" alt="Caffeinate" width="96" height="96" />
</p>

<h1 align="center">Caffeinate</h1>

<p align="center">
  <strong>Find the best coffee near you, for you.</strong><br />
  Every cafe in Canada on one map, ranked by live votes from the people who actually go there.
</p>

<p align="center">
  <a href="https://caffeinate.live"><strong>caffeinate.live</strong></a>
  ·
  Built at Supabase Builder Day Toronto
</p>

---

## Why

Google ratings are full of fake reviews and tourists. Caffeinate ranks cafes by votes from locals, and the rankings update live as people vote. It's free for cafes and not for profit.

## Features

- **Every cafe in Canada**, from OpenStreetMap plus Overture Maps for the small independents OpenStreetMap misses.
- **Open now, at a glance.** Cafes are cup icons coloured by status: green open, amber closing soon, grey closed. "Open now" is on by default.
- **Live votes, no sign-up.** One vote per person per cafe through anonymous Supabase Auth, with rankings pushed in real time.
- **Tags as filters.** Laptop-friendly, quiet, meetings or date spot, saved with your vote.
- **Near you or city top 10.** Closest first, or the most-voted cafes in your city.
- **3D at street level.** Buildings rise as you zoom in, and the ones with a cafe inside get a red roof.
- **TikToks for every cafe.** A full-screen swipe feed of videos about cafes nearby, plus each cafe's own videos.
- **Photos, reviews and directions**, pulled live from Google Places and never stored.
- **Search anywhere in Canada** by name, closest first.
- **Live counts.** How many people are on the site right now, and how many have ever opened it.
- **Too cold for cafes.** Empty, rural parts of the map frost over and snow. Outside Canada, the app says it's coming soon and shows our favourite spot in Toronto.
- **iPhone app.** A native Capacitor shell around the site, with location, haptics, the share sheet and an offline screen.

## Tech stack

| Layer | What |
|---|---|
| Frontend | [Next.js](https://nextjs.org) 16, React 19, Tailwind CSS 4 |
| Map | [MapLibre GL](https://maplibre.org) 6 with [OpenFreeMap](https://openfreemap.org) tiles |
| Backend | [Supabase](https://supabase.com): Postgres, anonymous Auth, Realtime and Presence, row-level security |
| Data | [OpenStreetMap](https://www.openstreetmap.org) (via Geofabrik) and [Overture Maps](https://overturemaps.org) Places |
| Enrichment | Google Places (photos, reviews, live hours), Serper (TikTok search) |
| Hosting | [Vercel](https://vercel.com) |
| iOS | [Capacitor](https://capacitorjs.com) 9, built and uploaded by GitHub Actions |

## Getting started

### 1. Install

```bash
git clone https://github.com/Youseph-Elkhouly/Caffeinate.git
cd Caffeinate
npm install
```

### 2. Set up Supabase

Create a Supabase project and run [`supabase/schema.sql`](supabase/schema.sql) in the SQL editor. It creates:

| | |
|---|---|
| `cafes` | every cafe, with its location, hours, website, brand, category, city and province |
| `votes` | one row per person per cafe, with their tags |
| `cafe_videos` | TikToks added by hand for a cafe |
| `cafe_scores` | a view of each cafe's vote and tag counts |
| `search_cafes()` | name search, closest first |
| `user_count()` | how many people have ever opened the app |

Then, under **Authentication → Sign In / Providers**, turn on **anonymous sign-ins**. Voting needs it.

### 3. Add environment variables

Create `.env.local`:

```bash
# Required
NEXT_PUBLIC_SUPABASE_URL=https://<project>.supabase.co
NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY=<publishable key>

# Optional
GOOGLE_MAPS_API_KEY=<key with Places API (New) and Street View Static API>
SERPER_API_KEY=<serper.dev key, for live TikTok search>
OPEN_NOW_DAILY_CAP=5000                # max live "open now" lookups per server per day
TIKTOK_FALLBACK_URL=<url>              # backup TikTok search, see services/tiktok-fallback
TIKTOK_FALLBACK_SECRET=<shared secret>
```

Without the optional keys, photos, reviews, live hours and live TikTok search turn off. Everything else works.

### 4. Load cafes

The scripts write straight to Postgres, using the connection string from **Project Settings → Database**.

```bash
export DATABASE_URL=...

node scripts/import-cafes.mjs                         # Toronto only, from an Overpass dump
node scripts/import-canada.mjs <dir>                  # all of Canada, from Geofabrik extracts (osmium steps in the script's header)
node scripts/import-overture.mjs <places.ndjson>      # independents OpenStreetMap is missing, from Overture Maps
node scripts/hours-from-websites.mjs                  # fill in missing hours from each cafe's own website
node scripts/make-cold-zones.mjs                      # rebuild the "too cold" map layer
node scripts/scrape-tiktoks.mjs                       # find TikToks for every cafe (uses Serper credits)
node scripts/refilter-tiktoks.mjs                     # drop saved TikToks that aren't about the cafe
```

### 5. Run it

```bash
npm run dev
```

Open [localhost:3000](http://localhost:3000). To pretend you're somewhere else, add `?at=lat,lng`, for example [`?at=43.6532,-79.3832`](http://localhost:3000/?at=43.6532,-79.3832) for downtown Toronto, or a point outside Canada to see the "coming soon" screen.

## Project layout

```
src/
  app/
    page.tsx                the app
    api/
      cafe-dots/            every cafe as a light dot, for the zoomed-out map
      locate/               approximate location from Vercel's IP headers
      open-now/             live "open now" from Google, for cafes with no hours on file
      place/                Google photos, reviews and hours (never stored)
      streetview/           Street View fallback image
      tiktok/known/         TikToks already on file, for many cafes at once
      tiktok/search/        live TikTok search for one cafe
    privacy/  support/      pages for the App Store listing
  components/CafeApp.tsx    map, list, cafe page, voting and the TikTok feed
  lib/                      Supabase client, opening hours, native bridge, TikTok search
  data/tiktoks.json         scraped TikToks per cafe
scripts/                    cafe imports, hours, TikTok scrape, cold-zone builder
services/tiktok-fallback/   backup TikTok search for when Serper's credits run out
supabase/schema.sql         tables, view, functions and security policies
ios/                        Capacitor iOS project and App Store listing notes
mobile/www/                 offline screen bundled into the iOS app
```

## iPhone app

The iOS app is a Capacitor shell that loads [caffeinate.live](https://caffeinate.live), so every web deploy reaches the app straight away, without an App Store update. Native plugins handle location, haptics, sharing, the status bar and the splash screen.

Builds run in GitHub Actions ([`.github/workflows/ios.yml`](.github/workflows/ios.yml)) on the latest Xcode:

- **Without secrets:** an unsigned archive, to prove the app builds.
- **With `ASC_KEY_ID`, `ASC_ISSUER_ID` and `ASC_KEY_P8`** (an App Store Connect API key): a signed build uploaded to TestFlight.

Listing copy, privacy answers and review notes are in [`ios/AppStore.md`](ios/AppStore.md).

## Data and credits

- Cafe data © [OpenStreetMap](https://www.openstreetmap.org/copyright) contributors (ODbL) and [Overture Maps Foundation](https://overturemaps.org) (CDLA-Permissive-2.0)
- Map tiles by [OpenFreeMap](https://openfreemap.org) and [OpenMapTiles](https://openmaptiles.org)
- Photos, reviews and live hours from Google Maps, shown with attribution and never stored
- Videos are TikTok's embeds of public posts
