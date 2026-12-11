"""Backup TikTok search for Caffeinate, used once the Serper credits run out.

Runs on a home server with TikTokApi (https://github.com/davidteather/TikTok-Api), which drives a real browser
session on TikTok. The site calls

    GET /search?q=<cafe name and city>&tag=<hashtag>&tag=<hashtag>
    Authorization: Bearer <FALLBACK_SECRET>

and gets back the raw videos TikTok returned. The site decides which ones are really about the cafe, the same
way it checks Serper's results, and caches the answer, so each cafe reaches this service rarely.

TikTok search: a keyword video search first, then each hashtag in turn while fewer than MAX_VIDEOS have been
found. Requests are handled one at a time with a pause between TikTok calls, so the service never sends TikTok
more than a trickle of traffic.
"""

import asyncio
import os
import secrets
import time
from contextlib import asynccontextmanager

from fastapi import FastAPI, Header, HTTPException, Query
from TikTokApi import TikTokApi

SECRET = os.environ["FALLBACK_SECRET"]
# From a browser signed in to a TikTok account (cookie "msToken"). Use a separate account, not a personal one.
MS_TOKEN = os.environ.get("MS_TOKEN") or None
BROWSER = os.environ.get("TIKTOK_BROWSER", "chromium")
MIN_GAP_SECONDS = float(os.environ.get("MIN_GAP_SECONDS", "3"))
MAX_VIDEOS = 20

api: TikTokApi | None = None
lock = asyncio.Lock()
last_call = 0.0


async def session() -> TikTokApi:
    global api
    if api is None:
        api = TikTokApi()
        await api.create_sessions(
            ms_tokens=[MS_TOKEN] if MS_TOKEN else None,
            num_sessions=1,
            sleep_after=3,
            browser=BROWSER,
        )
    return api


async def reset():
    """Drops the browser session after a failure, so the next request starts a fresh one."""
    global api
    if api is not None:
        try:
            await api.close_sessions()
            await api.stop_playwright()
        except Exception:
            pass
    api = None


async def paced():
    global last_call
    wait = last_call + MIN_GAP_SECONDS - time.monotonic()
    if wait > 0:
        await asyncio.sleep(wait)
    last_call = time.monotonic()


def video(item: dict) -> dict | None:
    """The fields the site needs from one of TikTok's video items."""
    author = (item.get("author") or {}).get("uniqueId")
    if not item.get("id") or not author:
        return None
    info = item.get("video") or {}
    return {
        "id": str(item["id"]),
        "author": author,
        "desc": item.get("desc") or "",
        "cover": info.get("cover") or info.get("originCover") or None,
        "duration": info.get("duration") or None,
        "createTime": item.get("createTime") or None,
    }


async def keyword_search(tiktok: TikTokApi, q: str) -> list[dict]:
    await paced()
    data = await tiktok.make_request(
        url="https://www.tiktok.com/api/search/item/full/",
        params={"keyword": q, "count": MAX_VIDEOS, "cursor": 0, "source": "search_video"},
    )
    return data.get("item_list") or []


async def hashtag_videos(tiktok: TikTokApi, tag: str) -> list[dict]:
    await paced()
    items = []
    async for v in tiktok.hashtag(name=tag).videos(count=MAX_VIDEOS):
        items.append(v.as_dict)
        if len(items) >= MAX_VIDEOS:
            break
    return items


@asynccontextmanager
async def lifespan(_: FastAPI):
    yield
    await reset()


app = FastAPI(lifespan=lifespan)


@app.get("/health")
async def health():
    return {"ok": True, "session": api is not None}


@app.get("/search")
async def search(
    q: str = Query(min_length=2, max_length=200),
    tag: list[str] = Query(default=[], max_length=3),
    authorization: str = Header(default=""),
):
    if not secrets.compare_digest(authorization, f"Bearer {SECRET}"):
        raise HTTPException(status_code=401)

    async with lock:
        try:
            tiktok = await session()
        except Exception as e:
            await reset()
            raise HTTPException(status_code=502, detail=f"Couldn't start a TikTok session: {e}") from e

        # Each source can fail on its own (keyword search needs a signed-in MS_TOKEN); the request only fails
        # when every source did.
        found: dict[str, dict] = {}
        errors: list[str] = []
        sources = [lambda: keyword_search(tiktok, q)] + [lambda t=t: hashtag_videos(tiktok, t.lstrip("#")) for t in tag]
        for source in sources:
            if len(found) >= MAX_VIDEOS:
                break
            try:
                for item in await source():
                    if (v := video(item)) is not None:
                        found.setdefault(v["id"], v)
            except Exception as e:
                errors.append(str(e))
        if errors and len(errors) == len(sources):
            await reset()
            raise HTTPException(status_code=502, detail=f"TikTok search failed: {'; '.join(errors)}")
        return {"videos": list(found.values())[:MAX_VIDEOS]}
