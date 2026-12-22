"""
sync_to_supabase.py -- One-way mirror: local SQLite (source of truth) -> Supabase Postgres
`movies` table (read-only for the app -- see party-cinema/supabase/movies_schema.sql).

Run any time after refresh_scores.py, a new scrape, or dedupe_movies.py --apply:
    python sync_to_supabase.py

Upserts every row by `slug` (full column overwrite -- SQLite is already fully merged, so no
list-merging is needed here, unlike db.upsert_movie). Also deletes any Postgres row whose slug
no longer exists locally, so a dedupe merge on the SQLite side doesn't leave stale rows behind.
Uses the service_role key (bypasses RLS) -- see .env.example. Never run this with the anon key;
it doesn't have write access, by design (see movies_schema.sql).
"""

import os
import sys
import time
from datetime import datetime, timezone

import requests
from dotenv import load_dotenv
from requests.adapters import HTTPAdapter
from urllib3.util import Retry

import db

BATCH_SIZE = 500
DELETE_CHUNK_SIZE = 200
MIN_REVIEW_COUNT = 25

load_dotenv()
SUPABASE_URL = os.environ.get("SUPABASE_URL")
SERVICE_KEY = os.environ.get("SUPABASE_SERVICE_ROLE_KEY")

if not SUPABASE_URL or not SERVICE_KEY:
    sys.exit(
        "Missing SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY -- copy .env.example to .env and "
        "fill in the service_role key from Supabase: Project Settings -> API."
    )

REST_URL = f"{SUPABASE_URL.rstrip('/')}/rest/v1/movies"
HEADERS = {
    "apikey": SERVICE_KEY,
    "Authorization": f"Bearer {SERVICE_KEY}",
    "Content-Type": "application/json",
}

_ROW_FIELDS = [
    "slug", "title", "year", "decade", "genres", "director", "cast",
    "runtime_minutes", "poster", "synopsis", "countries", "letterboxd_url",
    "lists", "franchise", "tomatometer", "audience_score", "critic_review_count",
    "audience_rating_count", "rt_url", "rt_last_refreshed", "data_sources",
]


def make_session() -> requests.Session:
    session = requests.Session()
    retry = Retry(total=3, backoff_factor=0.5, status_forcelist=[500, 502, 503, 504])
    session.mount("https://", HTTPAdapter(max_retries=retry))
    return session


def clears_quality_bar(movie: dict, min_count: int = MIN_REVIEW_COUNT) -> bool:
    """True if the movie belongs in Supabase: either it's on a curated list,
    or it's reviewed/rated enough to be worth including from the raw catalog.

    A movie on any list besides rt_catalog (4k_uhd, a studio list, ...) was
    already hand-vetted by that list's own inclusion criteria -- a physical
    4K release, a real theatrical release from a tracked studio -- so it was
    never "niche/random" to begin with, and the review-count filter doesn't
    apply to it at all, regardless of how few people have rated it on RT (or
    whether it's been matched to an RT page yet at all). Confirmed via an
    incident: the first real run of this filter, before this carve-out
    existed, deleted 424 movies from curated lists -- Turning Red, Ghost,
    The Raid among them -- because they'd never been successfully matched to
    an RT page, so their review counts read as 0.

    Only rt_catalog-only membership (RT's whole sitemap, unfiltered, ~250k
    movies) actually needs a *review count* threshold, not a score threshold
    -- this is about obscurity, not quality. This is now the only place that
    threshold is enforced: party-cinema's frontend used to duplicate it
    (movieCatalog.js's MIN_AUDIENCE_RATING_COUNT), but that's been removed --
    the frontend trusts that anything in the table already cleared this
    check, rather than keeping two copies of the same rule in sync by hand.
    Either count clearing the bar is enough -- a movie many critics
    reviewed but few members of the public have rated yet (or vice versa)
    still counts as not-obscure.
    """
    if set(movie["lists"]) - {"rt_catalog"}:
        return True
    critic = movie["critic_review_count"] or 0
    audience = movie["audience_rating_count"] or 0
    return critic > min_count or audience > min_count


def to_row(movie: dict, now: str) -> dict:
    row = {field: movie[field] for field in _ROW_FIELDS}
    row["synced_at"] = now
    return row


def upsert_batch(session: requests.Session, batch: list) -> None:
    headers = {**HEADERS, "Prefer": "resolution=merge-duplicates,return=minimal"}
    resp = session.post(f"{REST_URL}?on_conflict=slug", headers=headers, json=batch, timeout=30)
    if not resp.ok:
        raise RuntimeError(f"Upsert batch failed ({resp.status_code}): {resp.text[:500]}")


def fetch_remote_slugs(session: requests.Session) -> set:
    slugs, offset, page_size = set(), 0, 1000
    while True:
        headers = {**HEADERS, "Range": f"{offset}-{offset + page_size - 1}"}
        resp = session.get(f"{REST_URL}?select=slug", headers=headers, timeout=30)
        resp.raise_for_status()
        page = resp.json()
        slugs.update(r["slug"] for r in page)
        if len(page) < page_size:
            return slugs
        offset += page_size


# Every other table in party-cinema's schema that FKs to movies(id), and the column(s) that do
# it -- see plan_schema.sql, add_outer_banks.sql, bracket_schema.sql. Some are `on delete
# cascade` (deleting the movie deletes the referencing row outright: a watchlist pick, a night's
# attached film, a bracket vote); others are `on delete set null` (the movie vanishes from a
# bracket match/champion silently, leaving a gap). Both are worse than just not deleting the
# movie -- a housekeeping sync run should never surprise someone by touching what they're
# actively using, regardless of what its review counts say.
PROTECTED_REFERENCES = [
    ("watchlist_items", ["movie_id"]),
    ("night_movies", ["movie_id"]),
    ("bracket_votes", ["movie_id"]),
    ("brackets", ["champion_movie_id"]),
    ("bracket_matches", ["movie_a", "movie_b", "winner"]),
]


def fetch_protected_slugs(session: requests.Session) -> set:
    """Slugs currently referenced by any table in PROTECTED_REFERENCES -- these are excluded
    from deletion no matter what, even if they no longer clear the review-count bar or aren't
    in the local DB at all (e.g. a movie added straight into Supabase by hand, like
    add_outer_banks.sql -- there's no local row to protect it otherwise)."""
    referenced_ids = set()
    for table, cols in PROTECTED_REFERENCES:
        for col in cols:
            offset, page_size = 0, 1000
            while True:
                headers = {**HEADERS, "Range": f"{offset}-{offset + page_size - 1}"}
                resp = session.get(
                    f"{SUPABASE_URL.rstrip('/')}/rest/v1/{table}?select={col}",
                    headers=headers, timeout=30,
                )
                resp.raise_for_status()
                page = resp.json()
                referenced_ids.update(r[col] for r in page if r.get(col) is not None)
                if len(page) < page_size:
                    break
                offset += page_size

    if not referenced_ids:
        return set()
    ids_csv = ",".join(str(i) for i in referenced_ids)
    resp = session.get(f"{REST_URL}?id=in.({ids_csv})&select=slug", headers=HEADERS, timeout=30)
    resp.raise_for_status()
    return {r["slug"] for r in resp.json()}


def fetch_manually_added_slugs(session: requests.Session) -> set:
    """Slugs whose data_sources includes 'manual' or 'rt-daily' (the daily GitHub job) --
    added straight into Supabase. 'manual' ones come from
    party-cinema's admin UI (fetch-rt-movie.ts + addManualMovie), not scraped from any local
    list here. There is no local SQLite row for these at all, so without this they'd read as
    "removed from every list" on every run and the local-deletions cleanup below would erase
    them the very first time anyone ran this script after adding one.

    add_outer_banks.sql predates this convention (its data_sources is just ['rottentomatoes'])
    and was retroactively tagged 'manual' by hand after this function was added -- see that
    file's own comment for the one-off UPDATE that did it. Any *new* manual addition already
    carries the tag from the moment it's created, so this needs no maintenance going forward.
    """
    resp = session.get(
        f"{REST_URL}?data_sources=ov.%7Bmanual,rt-daily%7D&select=slug", headers=HEADERS, timeout=30
    )
    resp.raise_for_status()
    return {r["slug"] for r in resp.json()}


SCORE_FIELDS = [
    "tomatometer", "audience_score", "critic_review_count", "audience_rating_count",
    "rt_url", "rt_last_refreshed",
]


def keep_newer_remote_scores(session: requests.Session, rows: list) -> int:
    """The daily GitHub job (scripts/refresh-scores.mjs) refreshes scores straight in Supabase,
    so a remote score can be newer than the local one. Copy those over the local values before
    the upsert, so this run doesn't roll them back. Returns how many rows that applied to."""
    remote, offset, page_size = {}, 0, 1000
    while True:
        headers = {**HEADERS, "Range": f"{offset}-{offset + page_size - 1}"}
        resp = session.get(f"{REST_URL}?select=slug,{','.join(SCORE_FIELDS)}&order=id",
                           headers=headers, timeout=60)
        resp.raise_for_status()
        page = resp.json()
        remote.update({r["slug"]: r for r in page})
        if len(page) < page_size:
            break
        offset += page_size

    kept = 0
    for row in rows:
        theirs = remote.get(row["slug"])
        if not theirs:
            continue
        ours = row["rt_last_refreshed"]
        if not ours or datetime.fromisoformat(theirs["rt_last_refreshed"]) > datetime.fromisoformat(ours):
            row.update({f: theirs[f] for f in SCORE_FIELDS})
            kept += 1
    return kept


def fetch_tombstoned_slugs(session: requests.Session) -> set:
    """Slugs an admin has deliberately deleted from the catalog (party-cinema's /movies page,
    see supabase/movies_admin_schema.sql's deleted_movies table). These must be held out of the
    upsert batch entirely, not just the delete-cleanup pass below -- the local SQLite row that
    produced a synced-then-deleted movie is untouched by the deletion, so an ordinary upsert
    would recreate it (as a brand new id) on this very run.

    movies_admin_schema.sql is a manual paste-in-dashboard migration, same as every other schema
    file in party-cinema/supabase/ -- it can lag behind this script running. Treat the table not
    existing yet as "nothing tombstoned" rather than crashing the whole sync over it.
    """
    slugs, offset, page_size = set(), 0, 1000
    while True:
        headers = {**HEADERS, "Range": f"{offset}-{offset + page_size - 1}"}
        resp = session.get(
            f"{SUPABASE_URL.rstrip('/')}/rest/v1/deleted_movies?select=slug",
            headers=headers, timeout=30,
        )
        if resp.status_code == 404:  # PGRST205 "could not find the table" -- confirmed live
            if offset == 0:
                print("  deleted_movies table not found -- has movies_admin_schema.sql been run? "
                      "Treating as no tombstones.", flush=True)
            return slugs
        resp.raise_for_status()
        page = resp.json()
        slugs.update(r["slug"] for r in page)
        if len(page) < page_size:
            return slugs
        offset += page_size


def delete_slugs(session: requests.Session, slugs: list) -> None:
    """Delete rows by slug, in chunks.

    The slug list goes into the query string (`?slug=in.(a,b,c)`), so a single
    request for a large deletion would build a URL of many KB and be rejected
    as 414 URI Too Long by PostgREST's proxy. That only shows up after a bulk
    removal (e.g. dedupe_movies.py --apply dropping a lot of rows at once),
    which is exactly when a confusing failure is least welcome -- so chunk it.
    """
    for i in range(0, len(slugs), DELETE_CHUNK_SIZE):
        chunk = slugs[i : i + DELETE_CHUNK_SIZE]
        csv = ",".join(f'"{s}"' for s in chunk)  # quoted: slugs may contain , or ( )
        resp = session.delete(f"{REST_URL}?slug=in.({csv})", headers=HEADERS, timeout=30)
        if not resp.ok:
            raise RuntimeError(f"Delete failed ({resp.status_code}): {resp.text[:500]}")


def main():
    conn = db.get_connection()
    all_movies = list(db.all_movies(conn))
    movies = [m for m in all_movies if clears_quality_bar(m)]
    below_bar = len(all_movies) - len(movies)
    # movies.year/decade are NOT NULL in Postgres (movies_schema.sql) but
    # nullable in local SQLite -- a handful of RT pages (mostly theatrical
    # re-releases of old films) expose no parseable year at all, in either
    # metadataProps or ld+json's dateCreated. Pushing one crashes the whole
    # upsert batch it's in with a 23502 constraint violation, so skip them
    # here rather than let that happen mid-sync.
    no_year = sum(1 for m in movies if m["year"] is None)
    movies = [m for m in movies if m["year"] is not None]
    now = datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")
    rows = [to_row(m, now) for m in movies]
    # A movie already synced that no longer clears the bar (its review
    # counts dropped, or it was merged away by a dedupe pass) is simply
    # absent from local_slugs here -- the existing remote-minus-local diff
    # below deletes it, same as it already does for a movie removed from
    # SQLite entirely. No separate below-the-bar cleanup path needed.
    local_slugs = {r["slug"] for r in rows}
    # rt_url IS NULL means the local pipeline has never successfully
    # matched this movie to an RT page at all -- that's "unknown", not
    # "confirmed 0 reviews". clears_quality_bar() correctly excludes these
    # from being (re-)synced (there's no real data to push), but they must
    # NOT be treated as deletion candidates the way a genuinely-low-count
    # movie is: a Supabase row already sitting there from a past successful
    # match (Turning Red, Ghost, The Raid -- famous movies a stale/failed
    # local re-match briefly lost) is real data our current unmatched state
    # simply doesn't know about, not something safe to erase. Confirmed via
    # an incident: the first real run of this filter deleted 424 such rows
    # before this carve-out existed.
    never_matched_slugs = {m["slug"] for m in all_movies if m["rt_url"] is None}
    print(f"{len(all_movies)} local movies, {below_bar} skipped "
          f"(critic + audience review counts both <= {MIN_REVIEW_COUNT}), "
          f"{no_year} skipped (no parseable year), "
          f"{len(never_matched_slugs)} never matched to RT (protected from deletion, not synced), "
          f"{len(rows)} eligible to sync.", flush=True)

    session = make_session()

    # Deleted from party-cinema's admin UI -- never re-upload these, or an admin's deletion would
    # be undone by the very next sync (see fetch_tombstoned_slugs and movies_admin_schema.sql).
    tombstoned_slugs = fetch_tombstoned_slugs(session)
    before_tombstones = len(rows)
    rows = [r for r in rows if r["slug"] not in tombstoned_slugs]
    tombstoned_hits = before_tombstones - len(rows)
    if tombstoned_hits:
        print(f"  skipping {tombstoned_hits} row(s) deliberately deleted via the admin UI "
              f"(deleted_movies): {sorted(tombstoned_slugs & local_slugs)}", flush=True)
    local_slugs -= tombstoned_slugs

    kept = keep_newer_remote_scores(session, rows)
    print(f"  {kept} row(s) keep their newer Supabase scores.", flush=True)

    print(f"Syncing {len(rows)} movies to {SUPABASE_URL} ...", flush=True)
    start = time.time()

    for i in range(0, len(rows), BATCH_SIZE):
        batch = rows[i : i + BATCH_SIZE]
        upsert_batch(session, batch)
        print(f"  upserted {min(i + BATCH_SIZE, len(rows))}/{len(rows)}", flush=True)

    print("Checking for local deletions (dedupe/removed/filtered-out movies)...", flush=True)
    remote_slugs = fetch_remote_slugs(session)
    protected_slugs = fetch_protected_slugs(session) | fetch_manually_added_slugs(session)
    candidates = remote_slugs - local_slugs - never_matched_slugs
    to_delete = sorted(candidates - protected_slugs)
    protected_hits = sorted(candidates & protected_slugs)
    if protected_hits:
        print(f"  keeping {len(protected_hits)} row(s) despite not clearing the bar -- "
              f"in someone's watchlist, attached to a night, or in a bracket: {protected_hits}",
              flush=True)
    if to_delete:
        print(f"  deleting {len(to_delete)} row(s): {to_delete}", flush=True)
        delete_slugs(session, to_delete)
    else:
        print("  nothing to delete.", flush=True)

    print(f"Done in {time.time() - start:.0f}s. {len(rows)} synced, {len(to_delete)} deleted.", flush=True)


if __name__ == "__main__":
    main()
