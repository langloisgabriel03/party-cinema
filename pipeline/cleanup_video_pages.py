"""
One-time cleanup: delete DB rows that are actually RT /m/*/videos sub-pages
(video-clip listings, not movie pages -- no year, no score of their own),
scraped as if they were separate movies before rt_sitemap.py's
_clean_movie_urls() filtered them out. See CLAUDE.md / dedupe_movies.py for
the related discovery: these yearless rows were also causing wrongful
orphan-match merges (e.g. "Pi" 1998 vs an unrelated "Pi" 2023 both matching
a yearless .../videos placeholder).

Only deletes rows that are slug-suffixed "/videos", tagged only
["rt_catalog"], and have zero critic/audience review count -- i.e. junk with
no real data and no list membership to lose. Run dry (default) first.

    python cleanup_video_pages.py           # prints what it would delete
    python cleanup_video_pages.py --apply   # actually deletes
"""
import sys

import db

conn = db.get_connection()
rows = [m for m in db.all_movies(conn) if m["slug"].endswith("/videos")]
victims = [
    m for m in rows
    if m["lists"] == ["rt_catalog"]
    and not (m["critic_review_count"] or 0)
    and not (m["audience_rating_count"] or 0)
]

print(f"{len(rows)} /videos rows found, {len(victims)} qualify for deletion "
      f"(rt_catalog-only, zero review counts)")
if len(victims) != len(rows):
    skipped = [m for m in rows if m not in victims]
    print(f"  {len(skipped)} skipped (not pure rt_catalog junk) -- left untouched:")
    for m in skipped[:20]:
        print(f"    {m['slug']!r} {m['title']} {m['lists']}")

if "--apply" in sys.argv:
    for m in victims:
        conn.execute("DELETE FROM movies WHERE slug = ?", (m["slug"],))
    conn.commit()
    print(f"Deleted {len(victims)} rows.")
else:
    print("Dry run only -- re-run with --apply to actually delete.")
