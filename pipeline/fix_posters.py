"""
One-time fix: re-fetch posters for every RT-only-sourced movie (no
letterboxd_url) using the corrected image priority in rt_scraper.py.

Before the fix, `image` came from RT's media-hero-json `posterSrc`, which is
a 68x102 thumbnail. The fix prefers the schema.org ld+json `image` field
instead, which is the same picture at full resolution. Movies that came
from Letterboxd (the 4k_uhd list) already have a good poster from
Letterboxd's own CDN and are left untouched.

Safe to interrupt: each poster commits to the database as soon as it's
fetched. Safe to re-run.

Run: python fix_posters.py
"""

import time
from concurrent.futures import ThreadPoolExecutor, as_completed

import requests
from requests.adapters import HTTPAdapter
from urllib3.util import Retry

import db
import rt_scraper as rts

WORKERS = 10


def make_session() -> requests.Session:
    session = requests.Session()
    retry = Retry(total=3, backoff_factor=0.5, status_forcelist=[500, 502, 503, 504])
    adapter = HTTPAdapter(max_retries=retry, pool_maxsize=WORKERS * 2)
    session.mount("https://", adapter)
    session.mount("http://", adapter)
    return session


def fetch_poster(movie: dict, session: requests.Session):
    try:
        rt_movie = rts.get_movie_from_url(movie["rt_url"], session=session)
    except Exception:
        return movie["slug"], None
    return movie["slug"], rt_movie.image


def main():
    conn = db.get_connection()
    session = make_session()

    movies = [
        m for m in db.all_movies(conn)
        if not m["letterboxd_url"] and m["rt_url"]
    ]
    print(f"Fixing posters for {len(movies)} RT-only-sourced movies...", flush=True)

    updated = 0
    skipped = 0
    completed = 0
    start = time.time()
    with ThreadPoolExecutor(max_workers=WORKERS) as pool:
        futures = {pool.submit(fetch_poster, m, session): m for m in movies}
        for future in as_completed(futures):
            slug, poster = future.result()
            if poster:
                db.update_poster(conn, slug, poster)
                updated += 1
            else:
                skipped += 1
            completed += 1
            if completed % 100 == 0 or completed == len(movies):
                elapsed = time.time() - start
                print(
                    f"  {completed}/{len(movies)} done "
                    f"({updated} updated, {skipped} skipped, {elapsed:.0f}s elapsed)",
                    flush=True,
                )

    print(f"Done. {updated} posters updated, {skipped} skipped.", flush=True)


if __name__ == "__main__":
    main()
