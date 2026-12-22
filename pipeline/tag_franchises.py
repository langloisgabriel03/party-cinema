"""
Backfill `franchise` for every movie already in data/movies.db, using
franchise.detect_franchise(title). Safe to re-run any time (e.g. after
extending FRANCHISE_PATTERNS in franchise.py) — it just recomputes and
overwrites the franchise column, nothing else.

New imports (scrape_4k_list.py, scrape_studios.py) already set franchise at
insert time; this script exists to catch up movies added before that, or
after franchise.py's patterns are extended.

Run: python tag_franchises.py
"""

import db
from franchise import detect_franchise


def main():
    conn = db.get_connection()
    movies = list(db.all_movies(conn))
    print(f"Tagging franchise for {len(movies)} movies...", flush=True)

    updated = 0
    matched = 0
    for movie in movies:
        franchise = detect_franchise(movie["title"])
        if franchise != movie.get("franchise"):
            db.set_franchise(conn, movie["slug"], franchise)
            updated += 1
        if franchise:
            matched += 1

    print(f"Done. {matched}/{len(movies)} movies matched a franchise ({updated} rows changed).", flush=True)


if __name__ == "__main__":
    main()
