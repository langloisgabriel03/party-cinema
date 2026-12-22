"""
Local SQLite store for every movie scraped in this project, from any list.

One row per movie (unique by Letterboxd slug). Genre/director/cast/runtime/
poster/synopsis come from whichever curated list first added the movie
(currently only Letterboxd lists, via `lb_scraper.py`). Tomatometer and
Popcornmeter always come from Rotten Tomatoes (`rt_scraper.py`), regardless
of which list the movie is on, and are the only fields `refresh_scores.py`
touches on later runs — see CLAUDE.md.
"""

import json
import sqlite3
from pathlib import Path
from typing import Iterable, Optional

DB_PATH = Path(__file__).parent / "data" / "movies.db"

SCHEMA = """
CREATE TABLE IF NOT EXISTS movies (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    slug TEXT UNIQUE NOT NULL,
    title TEXT NOT NULL,
    year INTEGER,
    decade INTEGER,
    genres TEXT,              -- JSON array
    director TEXT,            -- JSON array
    cast TEXT,                -- JSON array
    runtime_minutes INTEGER,
    poster TEXT,
    synopsis TEXT,
    countries TEXT,           -- JSON array
    letterboxd_url TEXT,
    lists TEXT,               -- JSON array, e.g. ["4k_uhd"]
    franchise TEXT,           -- best-effort, e.g. "Toy Story" — see franchise.py
    tomatometer INTEGER,
    audience_score INTEGER,
    critic_review_count INTEGER,   -- RT Tomatometer review count
    audience_rating_count INTEGER, -- RT Popcornmeter rating count
    rt_url TEXT,
    rt_last_refreshed TEXT,   -- ISO 8601 UTC timestamp
    data_sources TEXT         -- JSON array
);

CREATE TABLE IF NOT EXISTS meta (
    key TEXT PRIMARY KEY,
    value TEXT
);
"""

_ARRAY_FIELDS = {"genres", "director", "cast", "countries", "lists", "data_sources"}


def _migrate(conn: sqlite3.Connection) -> None:
    columns = {row["name"] for row in conn.execute("PRAGMA table_info(movies)")}
    if "num_of_reviews" in columns and "critic_review_count" not in columns:
        conn.execute("ALTER TABLE movies RENAME COLUMN num_of_reviews TO critic_review_count")
    if "audience_rating_count" not in columns:
        conn.execute("ALTER TABLE movies ADD COLUMN audience_rating_count INTEGER")
    if "franchise" not in columns:
        conn.execute("ALTER TABLE movies ADD COLUMN franchise TEXT")
    conn.commit()


def get_connection() -> sqlite3.Connection:
    DB_PATH.parent.mkdir(exist_ok=True)
    conn = sqlite3.connect(DB_PATH)
    conn.row_factory = sqlite3.Row
    conn.executescript(SCHEMA)
    _migrate(conn)
    return conn


def _encode(record: dict) -> dict:
    encoded = dict(record)
    for field in _ARRAY_FIELDS:
        if field in encoded and not isinstance(encoded[field], str):
            encoded[field] = json.dumps(encoded[field] or [], ensure_ascii=False)
    return encoded


def decode_row(row: sqlite3.Row) -> dict:
    record = dict(row)
    for field in _ARRAY_FIELDS:
        if record.get(field):
            record[field] = json.loads(record[field])
        else:
            record[field] = []
    return record


def upsert_movie(conn: sqlite3.Connection, record: dict) -> None:
    """Insert a movie, or merge `lists` into an existing row with the same slug."""
    encoded = _encode(record)
    existing = conn.execute("SELECT lists FROM movies WHERE slug = ?", (encoded["slug"],)).fetchone()

    if existing:
        merged_lists = sorted(set(json.loads(existing["lists"] or "[]")) | set(record.get("lists", [])))
        encoded["lists"] = json.dumps(merged_lists, ensure_ascii=False)
        columns = [c for c in encoded if c != "slug"]
        set_clause = ", ".join(f"{c} = :{c}" for c in columns)
        conn.execute(f"UPDATE movies SET {set_clause} WHERE slug = :slug", encoded)
    else:
        columns = list(encoded.keys())
        placeholders = ", ".join(f":{c}" for c in columns)
        conn.execute(f"INSERT INTO movies ({', '.join(columns)}) VALUES ({placeholders})", encoded)
    conn.commit()


def add_to_list(conn: sqlite3.Connection, slug: str, list_name: str) -> bool:
    """Tag an already-scraped movie with another list, without touching any other
    column. Use this (not upsert_movie) when a new list scrape encounters a movie
    that already exists from a different list — upsert_movie's UPDATE path would
    overwrite genre/director/etc. with whatever blank record the new scrape built,
    since it never re-fetched Letterboxd details for a movie it decided to skip.

    Returns False if the slug isn't in the database yet (caller should do a full
    scrape + upsert_movie instead).
    """
    row = conn.execute("SELECT lists FROM movies WHERE slug = ?", (slug,)).fetchone()
    if not row:
        return False
    current = json.loads(row["lists"] or "[]")
    if list_name not in current:
        current.append(list_name)
        conn.execute(
            "UPDATE movies SET lists = ? WHERE slug = ?",
            (json.dumps(sorted(current), ensure_ascii=False), slug),
        )
        conn.commit()
    return True


def update_scores(
    conn: sqlite3.Connection,
    slug: str,
    tomatometer: Optional[int],
    audience_score: Optional[int],
    critic_review_count: Optional[int],
    audience_rating_count: Optional[int],
    rt_url: Optional[str],
    refreshed_at: str,
) -> None:
    conn.execute(
        """UPDATE movies SET tomatometer = ?, audience_score = ?, critic_review_count = ?,
           audience_rating_count = ?, rt_url = ?, rt_last_refreshed = ? WHERE slug = ?""",
        (tomatometer, audience_score, critic_review_count, audience_rating_count, rt_url, refreshed_at, slug),
    )
    conn.commit()


def update_poster(conn: sqlite3.Connection, slug: str, poster: str) -> None:
    conn.execute("UPDATE movies SET poster = ? WHERE slug = ?", (poster, slug))
    conn.commit()


def set_franchise(conn: sqlite3.Connection, slug: str, franchise: Optional[str]) -> None:
    conn.execute("UPDATE movies SET franchise = ? WHERE slug = ?", (franchise, slug))
    conn.commit()


def find_by_title_year(conn: sqlite3.Connection, title: str, year: Optional[int]) -> Optional[str]:
    """Find an existing movie's slug by (title, year), case-insensitive.

    Different source scrapers mint slugs differently (Letterboxd's are
    hyphenated slugs, Rotten-Tomatoes-only entries use an `rt_` prefix), so a
    movie added via one source needs this to recognize it already exists
    under a different slug before add_to_list/upsert_movie can be used.
    """
    row = conn.execute(
        "SELECT slug FROM movies WHERE lower(title) = lower(?) AND year = ?",
        (title, year),
    ).fetchone()
    return row["slug"] if row else None


def find_by_rt_url(conn: sqlite3.Connection, rt_url: Optional[str]) -> Optional[str]:
    """Find an existing movie's slug by its Rotten Tomatoes URL.

    A stronger dedup signal than (title, year): RT's own canonicalization
    already resolved title spelling/formatting differences (Wikipedia vs
    Letterboxd) to one page, so two rows with the same rt_url are the same
    movie even if find_by_title_year missed it (e.g. "The 40 Year-Old
    Virgin" vs "The 40 Year Old Virgin"). Check this after fetching from RT,
    before inserting a "new" movie.
    """
    if not rt_url:
        return None
    row = conn.execute("SELECT slug FROM movies WHERE rt_url = ?", (rt_url,)).fetchone()
    return row["slug"] if row else None


def existing_slugs(conn: sqlite3.Connection, list_name: Optional[str] = None) -> set:
    rows = conn.execute("SELECT slug, lists FROM movies").fetchall()
    if list_name is None:
        return {r["slug"] for r in rows}
    return {r["slug"] for r in rows if list_name in json.loads(r["lists"] or "[]")}


def all_movies(conn: sqlite3.Connection, list_name: Optional[str] = None) -> Iterable[dict]:
    rows = conn.execute("SELECT * FROM movies").fetchall()
    for row in rows:
        record = decode_row(row)
        if list_name is None or list_name in record["lists"]:
            yield record


def set_meta(conn: sqlite3.Connection, key: str, value: str) -> None:
    conn.execute("INSERT OR REPLACE INTO meta (key, value) VALUES (?, ?)", (key, value))
    conn.commit()


def get_meta(conn: sqlite3.Connection, key: str) -> Optional[str]:
    row = conn.execute("SELECT value FROM meta WHERE key = ?", (key,)).fetchone()
    return row["value"] if row else None
