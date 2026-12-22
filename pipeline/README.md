# Score refresh pipeline

Refreshes Rotten Tomatoes scores in the local database, then mirrors it to Supabase.
Run from the repo root:

    pip install -r pipeline/requirements.txt
    python pipeline/refresh_scores.py      # safe to interrupt
    python pipeline/sync_to_supabase.py    # also deletes Supabase rows that no longer qualify

- `data/movies.db` is the source of truth. It is gitignored (over GitHub's 100 MB limit), so back it up separately.
- `.env` holds the Supabase service_role key. It is gitignored. See `.env.example`.
- See the docstring in `refresh_scores.py` for `--missing-only` and `--force-search`.

Moved from rt-dashboard: the 4K list and catalog scrapers (`scrape_4k_list.py`, `scrape_rt_catalog.py`, `scrape_studios.py`) and maintenance scripts.
