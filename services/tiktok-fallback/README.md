# TikTok backup search

Caffeinate finds TikToks about a cafe through Serper (Google's video results). Once Serper's credits run out,
the site's search route (`src/app/api/tiktok/search/route.ts`) asks this service instead. It runs on a home
server and searches TikTok directly with [TikTokApi](https://github.com/davidteather/TikTok-Api): a keyword video
search, then the cafe's own hashtag (`#cafeolimpico`). The site keeps only the videos whose captions name the
cafe, the same check it applies to Serper's results, and caches each answer for a day.

## Status (2026-12-11)

**Not returning videos yet.** Since July 2026 TikTok requires a new request signature that TikTokApi 7.3.6
doesn't produce, so every call comes back empty, even with a valid `MS_TOKEN`
([issue #1242](https://github.com/davidteather/TikTok-Api/issues/1242),
[#1311](https://github.com/davidteather/TikTok-Api/issues/1311)). The fix is
[PR #1310](https://github.com/davidteather/TikTok-Api/pull/1310), still unmerged. Once a release includes it,
bump `TikTokApi` in `pyproject.toml` and test with the `curl` below.

Until then the site behaves as if there's no backup: saved and cached videos keep showing, and cafes that
were never searched show "TikTok search isn't available right now".

## Run it

Needs Python 3.11–3.13 and [uv](https://docs.astral.sh/uv/).

```sh
cd services/tiktok-fallback
uv sync
uv run python -m playwright install --with-deps chromium

export FALLBACK_SECRET="$(openssl rand -hex 32)"   # shared with the site, see below
export MS_TOKEN="…"                                # see below
uv run uvicorn app:app --host 127.0.0.1 --port 8787
```

- `MS_TOKEN`: sign in at tiktok.com with a **separate** TikTok account (not your personal one, in case TikTok
  bans it). In Chrome DevTools, open Application → Cookies → https://www.tiktok.com and copy `msToken`.
- `MIN_GAP_SECONDS` (default 3): the pause between calls to TikTok. Searches run one at a time.

Test it:

```sh
curl -H "Authorization: Bearer $FALLBACK_SECRET" \
  "http://127.0.0.1:8787/search?q=Cafe%20Olimpico%20Montreal&tag=cafeolimpico"
```

## Connect it to the site

Vercel has to reach the server over HTTPS, for example with a
[Cloudflare Tunnel](https://developers.cloudflare.com/cloudflare-one/connections/connect-networks/) or
[Tailscale Funnel](https://tailscale.com/kb/1223/funnel). Then set these Vercel environment variables and
redeploy:

- `TIKTOK_FALLBACK_URL`: the public URL, e.g. `https://tiktok-backup.example.com`
- `TIKTOK_FALLBACK_SECRET`: the same value as `FALLBACK_SECRET`

The site only calls the service when Serper is out of credits or `SERPER_API_KEY` is unset.
