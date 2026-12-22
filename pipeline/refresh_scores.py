"""
Refresh Tomatometer / Popcornmeter scores for every movie in data/movies.db,
regardless of which list added it. This is the ONLY script that touches
Rotten Tomatoes, and the ONLY thing it updates is tomatometer, audience_score,
critic_review_count, audience_rating_count, rt_url, and rt_last_refreshed —
genre/director/cast/etc. are left untouched.

Run it any time you want fresh scores:

    python refresh_scores.py

Safe to interrupt: each movie's score is committed to the database as soon
as it's fetched, so a partial run just leaves older movies with older scores
until the next run.

Pass --force-search to ignore every cached rt_url and do a fresh search for
every movie instead of the normal fast path. Use this after a matching-logic
change in rt_scraper.py (like the exact/year-aware rewrite of
search_movie_url) — a movie that was mis-matched under the old logic has a
*wrong* cached rt_url, so the fast path would just keep re-confirming that
wrong page instead of re-searching:

    python refresh_scores.py --force-search

Pass --missing-only to only retry movies with no tomatometer score AND no
cached rt_url -- i.e. never successfully matched to an RT page at all, so a
retry can actually change the outcome. A movie with tomatometer IS NULL but
a real rt_url (the common case after scrape_rt_catalog.py, which fetches by
direct URL and so is never a matching failure to begin with) means RT itself
has no score for that page -- re-fetching the identical URL would just
re-confirm the same "no score" result at the cost of a full request, not
find anything new:

    python refresh_scores.py --missing-only
"""

import random
import sys
import time
from concurrent.futures import ThreadPoolExecutor, as_completed

import requests
from requests.adapters import HTTPAdapter
from urllib3.util import Retry

import db
import rt_scraper as rts

WORKERS = 8


def make_session() -> requests.Session:
    session = requests.Session()
    retry = Retry(total=3, backoff_factor=0.5, status_forcelist=[500, 502, 503, 504])
    adapter = HTTPAdapter(max_retries=retry, pool_maxsize=WORKERS * 2)
    session.mount("https://", adapter)
    session.mount("http://", adapter)
    return session


def refresh_one(movie: dict, session: requests.Session, force_search: bool = False) -> dict:
    time.sleep(random.uniform(0.05, 0.2))
    title, year, rt_url = movie["title"], movie["year"], movie["rt_url"]

    rt_movie = None
    if rt_url and not force_search:
        try:
            rt_movie = rts.get_movie_from_url(rt_url, session=session)
        except Exception:
            rt_movie = None  # page moved/removed; fall back to a fresh search below

    if rt_movie is None:
        try:
            rt_movie = rts.get_movie(title, year=year, session=session)
        except Exception:
            rt_movie = None

    # Under --force-search, a failed lookup means the fresh search found no
    # confident match — keeping the old cached rt_url here would silently
    # preserve whatever wrong match the pre-fix matching logic produced.
    # Without force_search, a failure is more likely transient (network,
    # page moved), so keeping the last-known-good url is the safer default.
    fallback_rt_url = None if force_search else rt_url

    return {
        "slug": movie["slug"],
        "tomatometer": rt_movie.tomatometer if rt_movie else None,
        "audience_score": rt_movie.audience_score if rt_movie else None,
        "critic_review_count": rt_movie.critic_review_count if rt_movie else None,
        "audience_rating_count": rt_movie.audience_rating_count if rt_movie else None,
        "rt_url": rt_movie.url if rt_movie else fallback_rt_url,
        "found": rt_movie is not None,
    }


def main():
    force_search = "--force-search" in sys.argv
    missing_only = "--missing-only" in sys.argv
    conn = db.get_connection()
    session = make_session()
    movies = list(db.all_movies(conn))
    if missing_only:
        movies = [m for m in movies if m["tomatometer"] is None and m["rt_url"] is None]
    mode = " (forcing a fresh search for every movie)" if force_search else ""
    mode += " (missing scores only)" if missing_only else ""
    print(f"Refreshing RT scores for {len(movies)} movies{mode}...", flush=True)

    completed = 0
    not_found = 0
    start = time.time()
    with ThreadPoolExecutor(max_workers=WORKERS) as pool:
        futures = {pool.submit(refresh_one, movie, session, force_search): movie for movie in movies}
        for future in as_completed(futures):
            result = future.result()
            now = time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime())
            db.update_scores(
                conn,
                slug=result["slug"],
                tomatometer=result["tomatometer"],
                audience_score=result["audience_score"],
                critic_review_count=result["critic_review_count"],
                audience_rating_count=result["audience_rating_count"],
                rt_url=result["rt_url"],
                refreshed_at=now,
            )
            completed += 1
            if not result["found"]:
                not_found += 1
            if completed % 100 == 0 or completed == len(movies):
                elapsed = time.time() - start
                print(
                    f"  {completed}/{len(movies)} done "
                    f"({not_found} not found on RT, {elapsed:.0f}s elapsed)",
                    flush=True,
                )

    db.set_meta(conn, "last_score_refresh", time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()))
    print(f"Done. {len(movies) - not_found}/{len(movies)} movies matched on Rotten Tomatoes.", flush=True)


if __name__ == "__main__":
    main()
