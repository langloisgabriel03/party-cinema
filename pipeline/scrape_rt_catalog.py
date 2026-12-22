"""
Scrape Rotten Tomatoes' entire movie catalog into data/movies.db.

This is the broad-coverage counterpart to scrape_4k_list.py (one curated
Letterboxd list) and scrape_studios.py (19 hand-picked, mostly-American
studio filmographies). Those two only ever contain what someone thought to
add, which is why plainly real films — "Brice de Nice" (French),
"Teenage Sex and Death at Camp Miasma" (recent indie horror) — were missing
from the library despite having Rotten Tomatoes pages. This script instead
walks RT's own sitemap (rt_sitemap.py), so coverage is "whatever RT has",
across every country and era.

Unlike every other scraper here it needs no search step: the sitemap hands
over canonical /m/ URLs, so each movie is one direct request via
rt_scraper.get_movie_from_url. That means

  * no search-mismatching is even possible (the URL *is* the identity — see
    CLAUDE.md's long history of search-ranking bugs), and
  * it stays off /search, which RT's robots.txt disallows.

Because it also fetches the score in that same request, it is the one
exception to "refresh_scores.py is the only script that touches RT scores"
— re-reading a page later just to fill in a column it already returned would
double the request count for no benefit. refresh_scores.py still owns
*refreshing* those scores afterwards, as normal.

    python scrape_rt_catalog.py                # full catalog (long; see below)
    python scrape_rt_catalog.py --limit 500    # try a slice first
    python scrape_rt_catalog.py --recent-only  # just newly-added films

No score/review-count filter here: every movie that resolves to a real page
is stored, including ones with no score at all or a bad one. An earlier
version filtered out anything under 50 reviews at scrape time, on the theory
that low-review-count meant obscure -- but that discarded the review COUNT
without ever recording the SCORE, so a great film that just hasn't been
widely reviewed yet was indistinguishable from a bad one once discarded.
Obscurity filtering (review count > 25, or on a curated list -- see
sync_to_supabase.py's clears_quality_bar/MIN_REVIEW_COUNT) happens once, at
the Supabase-push step, where it's cheap to see and change without
re-scraping. This local DB is meant to be the complete archive; storage for
~250k rows is on the order of 200MB, which is not a real constraint.

Safe to interrupt and re-run: every movie is committed as it's scraped, and
a movie already in the database is skipped (or merely tagged) rather than
re-fetched, so a second run resumes where the first stopped.

Scale warning: RT's catalog is ~250k movies. At the default politeness
settings this is several hours. --limit exists so you can sanity-check a
slice first.
"""

import argparse
import json
import random
import re
import sys
import time
from concurrent.futures import ThreadPoolExecutor, as_completed
from pathlib import Path

import requests
from requests.adapters import HTTPAdapter
from urllib3.util import Retry

import db
import rt_scraper as rts
import rt_sitemap
from franchise import detect_franchise

LIST_NAME = "rt_catalog"
WORKERS = 8
# Politeness: a small random pause per request, on top of the natural pacing
# from a bounded worker pool. This job is long, so it should stay gentle.
DELAY_RANGE = (0.05, 0.25)

SCHEMA_PATH = Path(__file__).parent / "data" / "filter_schema.json"
GENRE_ALIASES = json.loads(SCHEMA_PATH.read_text(encoding="utf-8"))["genre_aliases"]

URL_CACHE = Path(__file__).parent / "data" / "rt_movie_urls.txt"


def make_session() -> requests.Session:
    session = requests.Session()
    retry = Retry(total=3, backoff_factor=0.5, status_forcelist=[500, 502, 503, 504])
    adapter = HTTPAdapter(max_retries=retry, pool_maxsize=WORKERS * 2)
    session.mount("https://", adapter)
    session.mount("http://", adapter)
    return session


def normalize_genres(genres):
    """Same normalization scrape_studios.py applies: split RT's compound
    categories ('Mystery & Thriller') then alias each part, so genre naming
    stays consistent with the Letterboxd-sourced rows."""
    normalized = []
    for genre in genres or []:
        for part in str(genre).split(" & "):
            part = GENRE_ALIASES.get(part, part)
            if part and part not in normalized:
                normalized.append(part)
    return normalized


def rt_slug(url: str) -> str:
    return url.rstrip("/").rsplit("/m/", 1)[-1]


def build_record(url: str, movie) -> dict:
    year = int(movie.year) if movie.year and str(movie.year).isdigit() else None
    return {
        "slug": f"rt_{rt_slug(url)}",
        "title": movie.title,
        "year": year,
        "decade": (year // 10 * 10) if year else None,
        "genres": normalize_genres(movie.genres),
        "director": movie.directors or [],
        "cast": movie.actors or [],
        "runtime_minutes": rts.parse_duration_to_minutes(movie.duration),
        "poster": movie.image,
        "synopsis": movie.synopsis,
        "countries": [],
        "letterboxd_url": None,
        "lists": [LIST_NAME],
        "franchise": detect_franchise(movie.title),
        "tomatometer": movie.tomatometer,
        "audience_score": movie.audience_score,
        "critic_review_count": movie.critic_review_count,
        "audience_rating_count": movie.audience_rating_count,
        "rt_url": movie.url or url,
        "rt_last_refreshed": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
        "data_sources": ["rottentomatoes"],
    }


def scrape_one(url: str, session: requests.Session) -> dict:
    time.sleep(random.uniform(*DELAY_RANGE))
    try:
        movie = rts.get_movie_from_url(url, session=session)
    except Exception as exc:
        return {"url": url, "error": str(exc)}
    if not movie.title:
        return {"url": url, "error": "no title on page"}
    return {"url": url, "record": build_record(url, movie)}


def load_urls(session: requests.Session, recent_only: bool, refresh_urls: bool) -> list:
    if recent_only:
        print("Fetching recently-added movie URLs from RT's browse listings...", flush=True)
        return rt_sitemap.fetch_recent_urls(session)

    if URL_CACHE.exists() and not refresh_urls:
        urls = [l.strip() for l in URL_CACHE.read_text(encoding="utf-8").splitlines() if l.strip()]
        print(f"Loaded {len(urls)} movie URLs from cache ({URL_CACHE.name}); "
              f"pass --refresh-urls to re-fetch the sitemap.", flush=True)
        return urls

    print("Fetching RT sitemap (this is a few dozen requests)...", flush=True)
    urls = rt_sitemap.fetch_all_movie_urls(session)
    recent = rt_sitemap.fetch_recent_urls(session)
    urls = sorted(set(urls) | set(recent))
    URL_CACHE.parent.mkdir(exist_ok=True)
    URL_CACHE.write_text("\n".join(urls), encoding="utf-8")
    print(f"Found {len(urls)} movie URLs (cached to {URL_CACHE.name}).", flush=True)
    return urls


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--limit", type=int, default=None,
                        help="only scrape the first N not-yet-known movies (for a trial run)")
    parser.add_argument("--recent-only", action="store_true",
                        help="skip the sitemap; only scrape RT's current browse listings")
    parser.add_argument("--refresh-urls", action="store_true",
                        help="re-fetch the sitemap instead of using the cached URL list")
    args = parser.parse_args()

    conn = db.get_connection()
    session = make_session()

    urls = load_urls(session, args.recent_only, args.refresh_urls)

    # Resume support: anything already stored under this RT url (from any
    # list) doesn't need fetching again.
    known_urls = {
        row["rt_url"] for row in conn.execute("SELECT rt_url FROM movies WHERE rt_url IS NOT NULL")
    }
    known_slugs = db.existing_slugs(conn)
    todo = [u for u in urls if u not in known_urls and f"rt_{rt_slug(u)}" not in known_slugs]
    remaining = len(todo)
    if args.limit:
        todo = todo[:args.limit]

    print(f"{len(urls)} catalog URLs, {len(urls) - remaining} already known, "
          f"{remaining} still to scrape"
          + (f" (limited to {len(todo)} this run)." if args.limit else "."), flush=True)
    if not todo:
        print("Nothing to do.", flush=True)
        return

    added = tagged = failed = 0
    start = time.time()
    with ThreadPoolExecutor(max_workers=WORKERS) as pool:
        futures = {pool.submit(scrape_one, u, session): u for u in todo}
        for done, future in enumerate(as_completed(futures), start=1):
            result = future.result()
            if "error" in result:
                failed += 1
            else:
                record = result["record"]
                # Another list may already hold this movie under a different
                # slug (Letterboxd-style). Tag it rather than inserting a
                # duplicate -- same safe-merge rule the other scrapers follow.
                existing = db.find_by_rt_url(conn, record["rt_url"])
                if not existing and record["year"]:
                    existing = db.find_by_title_year(conn, record["title"], record["year"])
                if existing:
                    db.add_to_list(conn, existing, LIST_NAME)
                    tagged += 1
                else:
                    db.upsert_movie(conn, record)
                    added += 1

            if done % 250 == 0 or done == len(todo):
                elapsed = time.time() - start
                rate = done / elapsed if elapsed else 0
                remaining = (len(todo) - done) / rate if rate else 0
                print(f"  {done}/{len(todo)}  (+{added} new, {tagged} tagged, "
                      f"{failed} failed)  "
                      f"{rate:.1f}/s, ~{remaining / 60:.0f}m left", flush=True)

    db.set_meta(conn, "rt_catalog_last_scrape", time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()))
    print(f"\nDone. {added} movies added, {tagged} existing movies tagged '{LIST_NAME}', "
          f"{failed} pages failed.", flush=True)


if __name__ == "__main__":
    main()
