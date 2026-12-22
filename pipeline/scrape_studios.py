"""
One-time (and re-runnable) scrape of major studio/franchise catalogs, added
to the shared data/movies.db alongside the 4K UHD list.

Rotten Tomatoes has no browsable "every movie by studio X" page, and
Letterboxd's studio pages get Cloudflare-challenged past page 1 — so this
uses Wikipedia's "List of X films" articles (wiki_scraper.py) purely as a
title/year source, and Rotten Tomatoes (rt_scraper.py) for everything else:
genre, director, cast, runtime, poster, synopsis, and score. Wikipedia is
never used for anything beyond "which films exist and when".

Safety: a movie already in the database (from this or any other list, e.g.
the 4k_uhd list) is never re-scraped — it's matched by (title, year) and just
tagged with the new list name via db.add_to_list, which touches nothing else.
Only genuinely new movies get a fresh Rotten Tomatoes lookup.

Run: python scrape_studios.py
Then: python refresh_scores.py   (keeps scores fresh going forward; also
                                   covers any movie this script left scoreless)
"""

import json
import re
import time
from concurrent.futures import ThreadPoolExecutor, as_completed
from pathlib import Path

import requests
from requests.adapters import HTTPAdapter
from urllib3.util import Retry

import db
import rt_scraper as rts
import wiki_scraper as wiki
from franchise import detect_franchise

MIN_YEAR = 1990
MAX_YEAR = 2026
WORKERS = 8

def _decades(base: str) -> list:
    """Some mega-studio filmographies are split into per-decade Wikipedia
    articles instead of one page (e.g. 'List of Universal Pictures films'
    is just an index; the tables live in '...(1990–1999)' etc.)."""
    return [f"{base} ({d}–{d + 9})" for d in (1990, 2000, 2010, 2020)]


# (Wikipedia article title OR list of titles, list name stored in db, display label, badge icon)
STUDIOS = [
    ("List of Walt Disney Pictures films", "disney", "Disney", "🏰"),
    ("List of Pixar films", "pixar", "Pixar", "💡"),
    ("List of Marvel Studios films", "marvel", "Marvel", "🦸"),
    ("List of Star Wars films", "star_wars", "Star Wars", "⚔️"),
    ("List of films based on DC Comics", "dc", "DC", "🦇"),
    (_decades("List of Warner Bros. films"), "warner_bros", "Warner Bros.", "🎬"),
    (_decades("List of Universal Pictures films"), "universal", "Universal", "🌎"),
    ("List of Blumhouse Productions projects", "blumhouse", "Blumhouse", "🔪"),
    ("List of Dimension Films films", "dimension_films", "Dimension Films", "🎭"),
    ("List of A24 films", "a24", "A24", "🅰️"),
    ("Platinum Dunes", "platinum_dunes", "Platinum Dunes", "🩸"),
    ("Ghost House Pictures", "ghost_house", "Ghost House Pictures", "👻"),
    ("Dark Castle Entertainment", "dark_castle", "Dark Castle Entertainment", "🏚️"),
    ("List of Screen Gems films", "screen_gems", "Screen Gems", "🧟"),
    ("List of Neon films", "neon", "Neon", "💀"),
    (_decades("List of Paramount Pictures films"), "paramount", "Paramount", "⛰️"),
    (_decades("List of Columbia Pictures films"), "columbia", "Columbia Pictures", "🗽"),
    ("List of New Line Cinema films", "new_line", "New Line Cinema", "🎞️"),
    ("List of 20th Century Studios films", "20th_century", "20th Century Studios", "🦊"),
]

SCHEMA_PATH = Path(__file__).parent / "data" / "filter_schema.json"
_schema_for_genres = json.loads(SCHEMA_PATH.read_text(encoding="utf-8"))
GENRE_ALIASES = _schema_for_genres["genre_aliases"]


def make_session() -> requests.Session:
    session = requests.Session()
    retry = Retry(total=3, backoff_factor=0.5, status_forcelist=[500, 502, 503, 504])
    adapter = HTTPAdapter(max_retries=retry, pool_maxsize=WORKERS * 2)
    session.mount("https://", adapter)
    session.mount("http://", adapter)
    return session


def slugify(text: str) -> str:
    return re.sub(r"[^a-z0-9]+", "-", text.lower()).strip("-") or "untitled"


def normalize_genres(genres):
    """RT sometimes returns compound categories like 'Mystery & Thriller' or
    'Kids & Family' as one string — split those, then alias each part so
    genre naming stays consistent with Letterboxd-sourced movies."""
    normalized = []
    for g in genres:
        for part in g.split(" & "):
            part = GENRE_ALIASES.get(part, part)
            if part not in normalized:
                normalized.append(part)
    return normalized


def build_record(entry: wiki.WikiFilmEntry, list_name: str, rt_movie) -> dict:
    now = time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime())
    if rt_movie:
        rt_slug = rt_movie.url.rstrip("/").rsplit("/m/", 1)[-1]
        slug = f"rt_{rt_slug}"
    else:
        slug = f"rt_unmatched_{slugify(entry.title)}_{entry.year}"

    return {
        "slug": slug,
        "title": rt_movie.title if rt_movie else entry.title,
        "year": entry.year,
        "decade": (entry.year // 10 * 10) if entry.year else None,
        "genres": normalize_genres(rt_movie.genres) if rt_movie else [],
        "director": rt_movie.directors if rt_movie else [],
        "cast": rt_movie.actors if rt_movie else [],
        "runtime_minutes": rts.parse_duration_to_minutes(rt_movie.duration) if rt_movie else None,
        "poster": rt_movie.image if rt_movie else None,
        "synopsis": rt_movie.synopsis if rt_movie else None,
        "countries": [],
        "letterboxd_url": None,
        "lists": [list_name],
        "franchise": detect_franchise(entry.title),
        "tomatometer": rt_movie.tomatometer if rt_movie else None,
        "audience_score": rt_movie.audience_score if rt_movie else None,
        "critic_review_count": rt_movie.critic_review_count if rt_movie else None,
        "audience_rating_count": rt_movie.audience_rating_count if rt_movie else None,
        "rt_url": rt_movie.url if rt_movie else None,
        "rt_last_refreshed": now if rt_movie else None,
        "data_sources": ["wikipedia", "rottentomatoes"] if rt_movie else ["wikipedia"],
    }


def scrape_new_movie(entry: wiki.WikiFilmEntry, list_name: str, session: requests.Session) -> dict:
    try:
        rt_movie = rts.get_movie(entry.title, year=entry.year, session=session)
    except Exception:
        rt_movie = None
    return build_record(entry, list_name, rt_movie)


def process_studio(wikipedia_titles, list_name: str, label: str, session: requests.Session, conn) -> dict:
    titles = [wikipedia_titles] if isinstance(wikipedia_titles, str) else wikipedia_titles
    print(f"[{label}] fetching Wikipedia list(s) ({', '.join(titles)})...", flush=True)

    entries = []
    seen = set()
    for title in titles:
        for entry in wiki.fetch_film_list(title, MIN_YEAR, MAX_YEAR, session):
            key = (entry.title.lower(), entry.year)
            if key not in seen:
                seen.add(key)
                entries.append(entry)

    entries.sort(key=lambda e: e.year)  # oldest first, so imports proceed chronologically
    print(f"[{label}] {len(entries)} films {MIN_YEAR}-{MAX_YEAR}", flush=True)

    tagged = 0
    to_scrape = []
    for entry in entries:
        existing_slug = db.find_by_title_year(conn, entry.title, entry.year)
        if existing_slug:
            db.add_to_list(conn, existing_slug, list_name)
            tagged += 1
        else:
            to_scrape.append(entry)

    print(f"[{label}] {tagged} already known (tagged only), {len(to_scrape)} new to look up on RT", flush=True)

    new_count = 0
    not_found = 0
    if to_scrape:
        with ThreadPoolExecutor(max_workers=WORKERS) as pool:
            futures = {pool.submit(scrape_new_movie, e, list_name, session): e for e in to_scrape}
            for future in as_completed(futures):
                record = future.result()
                # find_by_title_year missed it (e.g. "Virgin" vs "Virgin",
                # hyphenation, differing Wikipedia/Letterboxd years) but RT's
                # own canonical URL proves it's the same movie — tag, don't insert.
                existing_slug = db.find_by_rt_url(conn, record["rt_url"])
                if existing_slug:
                    db.add_to_list(conn, existing_slug, list_name)
                    tagged += 1
                else:
                    db.upsert_movie(conn, record)
                    new_count += 1
                    if record["tomatometer"] is None:
                        not_found += 1
                if (new_count + tagged) % 25 == 0:
                    print(f"[{label}]   {new_count + tagged}/{len(to_scrape)} scraped", flush=True)

    return {
        "label": label, "total": len(entries), "tagged": tagged,
        "new": new_count, "not_found_on_rt": not_found,
    }


def main():
    conn = db.get_connection()
    session = make_session()
    schema = json.loads(SCHEMA_PATH.read_text(encoding="utf-8"))
    list_labels = schema.setdefault("list_labels", {})

    summary = []
    for wikipedia_title, list_name, label, icon in STUDIOS:
        list_labels[list_name] = {"label": label, "icon": icon}
        start = time.time()
        result = process_studio(wikipedia_title, list_name, label, session, conn)
        result["elapsed"] = round(time.time() - start, 1)
        summary.append(result)

    SCHEMA_PATH.write_text(json.dumps(schema, indent=2, ensure_ascii=False), encoding="utf-8")
    db.set_meta(conn, "studios_last_scrape", time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()))

    print("\n=== Summary ===", flush=True)
    for r in summary:
        print(
            f"{r['label']:22s} {r['total']:4d} films  "
            f"({r['tagged']} already known, {r['new']} new, {r['not_found_on_rt']} not found on RT)  "
            f"{r['elapsed']}s",
            flush=True,
        )
    print("\nRun `python refresh_scores.py` to fill in any remaining missing scores.", flush=True)


if __name__ == "__main__":
    main()
