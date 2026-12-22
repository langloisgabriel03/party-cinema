"""
One-time (and re-runnable) scrape of the Letterboxd list
https://letterboxd.com/donovandeez/list/the-4k-uhd-blu-ray-release-list-every-all/

Writes title/year/genres/director/cast/runtime/poster/synopsis into
data/movies.db (table `movies`, list name "4k_uhd"). This script never
touches Rotten Tomatoes or the tomatometer/audience_score columns — run
`python refresh_scores.py` afterwards (or anytime) to populate/refresh those.

Safe to re-run: movies already in the DB are skipped, so this only fetches
new additions to the list.
"""

import threading
import time
from concurrent.futures import ThreadPoolExecutor, as_completed
from pathlib import Path

import requests
from requests.adapters import HTTPAdapter
from urllib3.util import Retry

import db
import lb_scraper as lb
from franchise import detect_franchise

LIST_URL = "https://letterboxd.com/donovandeez/list/the-4k-uhd-blu-ray-release-list-every-all/"
LIST_NAME = "4k_uhd"
MAX_LIST_PAGES = 40
WORKERS = 10

SCHEMA_PATH = Path(__file__).parent / "data" / "filter_schema.json"
import json as _json

schema = _json.loads(SCHEMA_PATH.read_text(encoding="utf-8"))
GENRE_ALIASES = schema["genre_aliases"]

lock = threading.Lock()


def make_session() -> requests.Session:
    session = requests.Session()
    retry = Retry(total=3, backoff_factor=0.5, status_forcelist=[500, 502, 503, 504])
    adapter = HTTPAdapter(max_retries=retry, pool_maxsize=WORKERS * 2)
    session.mount("https://", adapter)
    session.mount("http://", adapter)
    return session


def normalize_genres(genres):
    return [GENRE_ALIASES.get(g, g) for g in genres]


def scrape_one(entry: lb.ListEntry, session: requests.Session) -> dict:
    time.sleep(0.05 + 0.15 * (hash(entry.slug) % 100) / 100)
    record = {
        "slug": entry.slug,
        "title": entry.title,
        "year": entry.year,
        "decade": (entry.year // 10 * 10) if entry.year else None,
        "genres": [],
        "director": [],
        "cast": [],
        "runtime_minutes": None,
        "poster": None,
        "synopsis": None,
        "countries": [],
        "letterboxd_url": entry.url,
        "lists": [LIST_NAME],
        "franchise": detect_franchise(entry.title),
        "tomatometer": None,
        "audience_score": None,
        "critic_review_count": None,
        "audience_rating_count": None,
        "rt_url": None,
        "rt_last_refreshed": None,
        "data_sources": ["letterboxd"],
    }
    try:
        details = lb.fetch_film_details(entry.url, session)
        record["genres"] = normalize_genres(details.genres)
        record["director"] = details.director
        record["cast"] = details.cast
        record["runtime_minutes"] = details.runtime_minutes
        record["poster"] = details.poster
        record["synopsis"] = details.synopsis
        record["countries"] = details.countries
    except Exception as exc:
        record["data_sources"] = ["letterboxd:error"]
        print(f"  ! failed to fetch details for {entry.title}: {exc}", flush=True)
    return record


def main():
    conn = db.get_connection()
    session = make_session()

    print("Fetching list pages...", flush=True)
    entries = lb.fetch_all_list_entries(LIST_URL, MAX_LIST_PAGES, session)
    print(f"Found {len(entries)} movies in the list.", flush=True)

    already = db.existing_slugs(conn, LIST_NAME)
    todo = [e for e in entries if e.slug not in already]
    print(f"{len(already)} already in the database, {len(todo)} left to scrape.", flush=True)

    completed = 0
    start = time.time()
    with ThreadPoolExecutor(max_workers=WORKERS) as pool:
        futures = {pool.submit(scrape_one, entry, session): entry for entry in todo}
        for future in as_completed(futures):
            record = future.result()
            db.upsert_movie(conn, record)
            completed += 1
            if completed % 100 == 0 or completed == len(todo):
                elapsed = time.time() - start
                print(f"  {completed}/{len(todo)} done ({elapsed:.0f}s elapsed)", flush=True)

    db.set_meta(conn, "4k_uhd_last_list_scrape", time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()))
    db.set_meta(conn, "4k_uhd_source_url", LIST_URL)
    total = len(list(db.all_movies(conn, LIST_NAME)))
    print(f"Done. {total} movies in list '{LIST_NAME}'. Run refresh_scores.py to fetch RT scores.", flush=True)


if __name__ == "__main__":
    main()
