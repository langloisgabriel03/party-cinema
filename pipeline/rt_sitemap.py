"""
Discover every movie URL Rotten Tomatoes publishes, via RT's own sitemap.

Why a sitemap instead of more "List of X films" sources: the studio/Wikipedia
approach (scrape_studios.py) can only ever cover studios someone thought to
add, and Wikipedia's studio filmographies skew heavily American — which is
why films like "Brice de Nice" (French) were absent from the library entirely
even though RT has a page for them. RT's sitemap is RT's own index of its
whole catalog, so it covers every country and every era, and it's the exact
set of pages that can actually yield a score.

It is also the *polite* source. RT's robots.txt disallows `/search` (which
rt_scraper.search_movie_url uses) and `/m/*/pictures`, while explicitly
advertising this sitemap for crawlers. Scraping straight from sitemap URLs
means one request per movie against an allowed path, with no search step —
so it's both more compliant and immune to the search-mismatching problems
documented in CLAUDE.md (the URL *is* the identity; nothing to mis-rank).

Caveat: the sitemap is regenerated periodically, not continuously (observed
`lastmod` lagged ~9 months behind on one visit), so films RT added very
recently can be missing from it. `fetch_recent_urls()` covers that gap from
the /browse/ listings, which are robots-allowed and render server-side.
"""

import gzip
import re
import time
from concurrent.futures import ThreadPoolExecutor, as_completed
from typing import List, Optional, Set

import requests

HEADERS = {
    "User-Agent": (
        "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 "
        "(KHTML, like Gecko) Chrome/124.0 Safari/537.36"
    )
}
SITEMAP_INDEX = "https://www.rottentomatoes.com/sitemaps/sitemap.xml"
_LOC_RE = re.compile(r"<loc>(.*?)</loc>", re.S)
# Only the per-movie sitemaps. The movies_at_home / movies_in_theaters /
# movies_coming_soon sitemaps hold /browse/ landing pages, not movie pages.
_MOVIE_SITEMAP_RE = re.compile(r"/movie_\d+\.xml$")

BROWSE_LISTINGS = (
    "https://www.rottentomatoes.com/browse/movies_in_theaters/sort:newest",
    "https://www.rottentomatoes.com/browse/movies_at_home/sort:newest",
    "https://www.rottentomatoes.com/browse/movies_coming_soon/sort:newest",
)


def _fetch(url: str, session: Optional[requests.Session] = None) -> str:
    client = session or requests
    resp = client.get(url, headers=HEADERS, timeout=60)
    resp.raise_for_status()
    content = resp.content
    if content[:2] == b"\x1f\x8b":  # some sitemaps are gzipped regardless of extension
        content = gzip.decompress(content)
    return content.decode("utf-8", errors="replace")


def _clean_movie_urls(urls) -> Set[str]:
    """Keep only canonical /m/ movie pages.

    robots.txt disallows /m/*/pictures, and those appear interleaved with the
    real movie URLs in the sitemaps, so they must be dropped here rather than
    filtered at request time. /m/*/videos pages are similarly interleaved but
    aren't robots-disallowed -- they're just not movie pages (video-clip
    listings, no year/score of their own), and were confirmed getting scraped
    as 12k+ bogus "movie" rows with year=None before this filter existed.
    """
    keep = set()
    for url in urls:
        if "/m/" not in url or "/pictures" in url or "/videos" in url:
            continue
        keep.add(url.split("?")[0].rstrip("/"))
    return keep


def fetch_all_movie_urls(session: Optional[requests.Session] = None, workers: int = 6) -> List[str]:
    """Every movie URL in RT's sitemap (~250k). One request per sub-sitemap."""
    session = session or requests.Session()
    index = _fetch(SITEMAP_INDEX, session)
    sub_sitemaps = [u for u in _LOC_RE.findall(index) if _MOVIE_SITEMAP_RE.search(u)]

    found: Set[str] = set()
    with ThreadPoolExecutor(max_workers=workers) as pool:
        futures = {pool.submit(_fetch, u, session): u for u in sub_sitemaps}
        for future in as_completed(futures):
            try:
                found |= _clean_movie_urls(_LOC_RE.findall(future.result()))
            except Exception as exc:
                print(f"  ! sitemap {futures[future]} failed: {exc}", flush=True)
    return sorted(found)


def fetch_recent_urls(session: Optional[requests.Session] = None) -> List[str]:
    """Movie URLs from RT's /browse/ listings, to catch films added since the
    sitemap was last regenerated. Server-rendered, so the first page of each
    listing is readable without executing the grid's JS pagination."""
    session = session or requests.Session()
    found: Set[str] = set()
    for listing in BROWSE_LISTINGS:
        try:
            html = _fetch(listing, session)
        except Exception as exc:
            print(f"  ! browse {listing} failed: {exc}", flush=True)
            continue
        hrefs = re.findall(r'href="(/m/[^"]+)"', html)
        found |= _clean_movie_urls("https://www.rottentomatoes.com" + h for h in hrefs)
        time.sleep(0.5)
    return sorted(found)


if __name__ == "__main__":
    urls = fetch_all_movie_urls()
    recent = fetch_recent_urls()
    combined = sorted(set(urls) | set(recent))
    print(f"sitemap: {len(urls)}  browse-recent: {len(recent)}  combined unique: {len(combined)}")
