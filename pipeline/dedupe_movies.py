"""
One-time cleanup: merge duplicate rows that share the same Rotten Tomatoes
URL — the same movie scraped twice under different slugs (Letterboxd's
hyphenated slug vs a studio scrape's rt_-prefixed one), which
find_by_title_year didn't catch because the two sources disagreed on exact
title spelling or year.

Sharing an rt_url is a strong signal but not proof — the RT search-matching
logic in rt_scraper.py has needed several rounds of tightening (see CLAUDE.md
and the incident this script exists to clean up after), and could still be
wrong for a query it's never seen. So this script re-verifies independently,
comparing the two DB rows' own titles/years directly against each other
(sources trusted at scrape time — Letterboxd, Wikipedia — not re-derived from
a search):

1. Exact title match after normalization -> same movie, regardless of year.
   A title as specific as "2001: A Space Odyssey" or "Killers of the Flower
   Moon" is not going to collide with an unrelated film; a wildly different
   year here means one source had bad year data (confirmed: several studio
   Wikipedia tables have garbage years), not a different movie.
2. Close-but-not-exact title (fuzzy similarity >= 0.92) -> only trusted if
   the years are also within 2 of each other. This is what catches "Alice
   Through the Looking Glass" (2016) vs. the unrelated "Through the Looking
   Glass" (1976) — a large substring match scores deceptively high on title
   alone, so year has to agree too.
3. Anything else is printed as SKIP (ambiguous) and left alone completely —
   neither row is touched. When in doubt, don't delete.

For groups that do merge, keeps one row and deletes the rest:
- Prefer a row with letterboxd_url set (richer data: full cast, Letterboxd
  synopsis/poster) — this is "the 4K UHD version" whenever one exists.
- Otherwise prefer whichever has a poster set, then the most genres.
All `lists` from the deleted rows are merged onto the kept row first, so no
list membership is lost.

Run once after any refresh_scores.py --force-search that might have fixed
mismatched rt_urls (a stale duplicate group is a leftover from before the
fix, not a real duplicate — always re-run the force-search first).

    python dedupe_movies.py           # prints what it would do
    python dedupe_movies.py --apply   # actually deletes
"""

import difflib
import json
import re
import sys
import unicodedata
from collections import defaultdict

import db

if hasattr(sys.stdout, "reconfigure"):
    sys.stdout.reconfigure(encoding="utf-8", errors="replace")

FUZZY_THRESHOLD = 0.92
YEAR_TOLERANCE = 2


_ROMAN_NUMERALS = {"i", "ii", "iii", "iv", "v", "vi", "vii", "viii", "ix", "x"}

# Spelled-out numbers normalize to their digit form so "Ocean's Eight" lines
# up with "Ocean's 8" and "Twelve Monkeys" with "12 Monkeys" -- these are
# formatting variants of the same title, not different movies, but were
# scoring below FUZZY_THRESHOLD and getting skipped as ambiguous.
_NUMBER_WORDS = {
    "one": "1", "two": "2", "three": "3", "four": "4", "five": "5",
    "six": "6", "seven": "7", "eight": "8", "nine": "9", "ten": "10",
    "eleven": "11", "twelve": "12", "thirteen": "13", "fourteen": "14",
    "fifteen": "15", "sixteen": "16", "seventeen": "17", "eighteen": "18",
    "nineteen": "19", "twenty": "20",
}


def _normalize(s: str) -> str:
    s = unicodedata.normalize("NFKC", s)
    s = re.sub(r"[^a-z0-9]+", " ", s.lower()).strip()
    return " ".join(_NUMBER_WORDS.get(w, w) for w in s.split())


def _trailing_marker(normalized: str):
    """Trailing sequence marker (roman numeral or digit), if any. Two titles
    that are otherwise near-identical but end in a different marker are
    different installments, not the same movie with a formatting quirk —
    "Watchmen: Chapter I" vs "Watchmen: Chapter II" score ~0.97 similar."""
    words = normalized.split()
    if not words:
        return None
    last = words[-1]
    if last.isdigit() or last in _ROMAN_NUMERALS:
        return last
    return None


GENERIC_YEAR_TOLERANCE = 10
DISTINCTIVE_WORD_COUNT = 4


def same_movie(a: dict, b: dict) -> bool:
    a_norm, b_norm = _normalize(a["title"]), _normalize(b["title"])
    if a_norm == b_norm:
        # An exact title match is usually the same movie with one source's
        # year wrong (confirmed: several studio Wikipedia tables have plainly
        # bad years — "Avengers: Endgame" listed as 2026, etc.), but a short,
        # generic title ("Mother", "The Monkey", "Mirror Mirror") can
        # genuinely collide with an unrelated film of the same name. Only
        # trust the year gap unconditionally once the title has enough words
        # to make that collision implausible.
        if len(a_norm.split()) >= DISTINCTIVE_WORD_COUNT:
            return True
        if a["year"] is None or b["year"] is None:
            # Can't confirm a short/generic title without a year on both
            # sides -- trusting this unconditionally is what let a yearless
            # "Pi" placeholder row merge with both the real 1998 and an
            # unrelated 2023 "Pi".
            return False
        return abs(a["year"] - b["year"]) <= GENERIC_YEAR_TOLERANCE
    a_marker, b_marker = _trailing_marker(a_norm), _trailing_marker(b_norm)
    if a_marker is not None and b_marker is not None and a_marker != b_marker:
        return False
    similarity = difflib.SequenceMatcher(None, a_norm, b_norm).ratio()
    if similarity < FUZZY_THRESHOLD:
        return False
    if a["year"] is None or b["year"] is None:
        return False  # no year to confirm a non-exact title match with
    return abs(a["year"] - b["year"]) <= YEAR_TOLERANCE


def find_orphan_matches(movies: list) -> list:
    """Rows with no RT match at all (rt_url is None) that share a normalized
    title with an existing, populated row.

    These come from the same root cause as the rt_url-sharing groups above —
    a source (usually a studio's Wikipedia table) had a wrong year for a
    movie already in the DB under its correct year — but a matching-logic
    fix upstream (rt_scraper.py) now makes RT search correctly refuse to
    guess a wrong year rather than mismatching to a real page, so these never
    get a shared rt_url to be caught by the grouping above. Left alone,
    they'd sit as permanent orphans and silently drop their list tag instead
    of it landing on the real row.

    Reuses same_movie() unchanged (it only ever reads title/year, never
    rt_url), so this is the same trust bar as every other merge decision
    here, not a new heuristic.
    """
    by_title = defaultdict(list)
    for m in movies:
        by_title[_normalize(m["title"])].append(m)

    matches = []
    for group in by_title.values():
        if len(group) < 2:
            continue
        orphans = [m for m in group if not m["rt_url"]]
        populated = [m for m in group if m["rt_url"]]
        for o in orphans:
            candidates = [p for p in populated if same_movie(o, p)]
            if len(candidates) == 1:
                matches.append((o, candidates[0]))
            # zero or >1 confident candidates: leave alone, don't guess
    return matches


def pick_primary(group: list) -> dict:
    def rank(m):
        return (
            bool(m["letterboxd_url"]),
            bool(m["poster"]),
            len(m["genres"]),
            len(m["synopsis"] or ""),
        )
    return max(group, key=rank)


def main():
    apply_changes = "--apply" in sys.argv
    # Orphan matches (find_orphan_matches) are a separate, weaker-evidence
    # tier gated behind their own flag: when one side has no year, same_movie()
    # trusts an exact short-title match unconditionally (no year check at
    # all), which can merge genuinely different films that share a generic
    # title (confirmed: "Pi" 1998 vs a different "Pi" 2023 both matching a
    # yearless ".../videos" placeholder row). Don't apply this tier until
    # that gap is fixed and the list has been eyeballed.
    apply_orphans = "--apply-orphans" in sys.argv

    conn = db.get_connection()
    movies = list(db.all_movies(conn))

    by_url = defaultdict(list)
    for m in movies:
        if m["rt_url"]:
            by_url[m["rt_url"]].append(m)
    groups = [g for g in by_url.values() if len(g) > 1]

    print(f"{len(groups)} duplicate groups covering {sum(len(g) for g in groups)} rows "
          f"({sum(len(g) - 1 for g in groups)} to remove)\n")

    total_removed = 0
    total_skipped = 0
    for group in groups:
        primary = pick_primary(group)
        candidates = [m for m in group if m["slug"] != primary["slug"]]
        others = [m for m in candidates if same_movie(primary, m)]
        ambiguous = [m for m in candidates if m not in others]

        if not others:
            for m in ambiguous:
                print(f"SKIP (ambiguous) {primary['slug']!r} ({primary['title']} {primary['year']}) "
                      f"vs {m['slug']!r} ({m['title']} {m['year']})")
            total_skipped += len(ambiguous)
            continue

        merged_lists = set(primary["lists"])
        for m in others:
            merged_lists.update(m["lists"])

        print(f"KEEP {primary['slug']!r} ({primary['title']} {primary['year']}) "
              f"lists -> {sorted(merged_lists)}")
        for m in others:
            print(f"  DROP {m['slug']!r} ({m['title']} {m['year']}) lists was {m['lists']}")
        for m in ambiguous:
            print(f"  SKIP (ambiguous) {m['slug']!r} ({m['title']} {m['year']}) — left untouched")

        total_removed += len(others)
        total_skipped += len(ambiguous)

        if apply_changes:
            conn.execute(
                "UPDATE movies SET lists = ? WHERE slug = ?",
                (json.dumps(sorted(merged_lists)), primary["slug"]),
            )
            for m in others:
                conn.execute("DELETE FROM movies WHERE slug = ?", (m["slug"],))
            conn.commit()

    orphan_matches = find_orphan_matches(movies)
    print(
        f"\n{len(orphan_matches)} orphaned rows (no RT match) matched to an existing movie by "
        "title+year alone -- weaker evidence than the groups above (no shared RT page to confirm "
        "it), since an unrelated movie can genuinely share a title. Verify each one by hand before "
        "applying.\n"
    )
    for orphan, sibling in orphan_matches:
        merged_lists = sorted(set(sibling["lists"]) | set(orphan["lists"]))
        print(f"KEEP {sibling['slug']!r} ({sibling['title']} {sibling['year']}) lists -> {merged_lists}")
        print(f"  DROP {orphan['slug']!r} ({orphan['title']} {orphan['year']}) lists was {orphan['lists']}")
        if apply_orphans:
            conn.execute(
                "UPDATE movies SET lists = ? WHERE slug = ?",
                (json.dumps(merged_lists), sibling["slug"]),
            )
            conn.execute("DELETE FROM movies WHERE slug = ?", (orphan["slug"],))
            conn.commit()
    if apply_orphans:
        total_removed += len(orphan_matches)

    print(f"\n{total_removed} rows to remove, {total_skipped} ambiguous rows left untouched.")
    if not apply_changes:
        print("Dry run only — re-run with --apply to actually merge/delete.")
    elif orphan_matches and not apply_orphans:
        print(f"Applied {total_removed} group merges. {len(orphan_matches)} orphan matches listed "
              "above were NOT applied -- re-run with --apply-orphans once verified.")
    else:
        print(f"Done. Removed {total_removed} duplicate rows.")


if __name__ == "__main__":
    main()
