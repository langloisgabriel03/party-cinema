"""
Scrape a Wikipedia "List of X films" (or company filmography) article for
(title, year) pairs, used only as a movie-title source for studios/franchises
that Rotten Tomatoes and Letterboxd have no reliable way to browse by studio.

Rotten Tomatoes remains the only source for scores/genre/cast/etc. — this
module only extracts what a Wikipedia filmography table already tells you
for free: which films exist and when they came out.
"""

import re
from dataclasses import dataclass
from typing import List, Optional

import requests
from bs4 import BeautifulSoup

HEADERS = {
    "User-Agent": "party-cinema-pipeline/1.0 (+https://github.com/langloisgabriel03/party-cinema)"
}
YEAR_RE = re.compile(r"\b(19\d{2}|20\d{2})\b")
_TRAILING_CITATION_RE = re.compile(r"\[\d+\]\s*$")

# A studio's Wikipedia page often bundles other media (TV, books, comics,
# podcasts, video games, stage productions) as additional table.wikitable
# blocks under their own subsection headings, using the same row shape a
# film table uses -- e.g. Blumhouse's page has a "Books" section listing
# "The Blumhouse Book of Nightmares" and a "Video games" section listing
# "Fear the Spotlight". Skip a table if its nearest preceding heading names
# a clearly non-film section; a table with no such heading (a page that's
# just one flat filmography table) is assumed to be films, as before.
_NON_FILM_HEADING_KEYWORDS = (
    "television", "tv series", "book", "comic", "podcast", "video game",
    "theatre", "theater", "stage", "musical", "soundtrack", "discography", "award",
)


@dataclass
class WikiFilmEntry:
    title: str
    year: int


def _is_film_table(table) -> bool:
    heading = table.find_previous(["h2", "h3", "h4"])
    if not heading:
        return True
    heading_text = heading.get_text(" ", strip=True).lower()
    return not any(kw in heading_text for kw in _NON_FILM_HEADING_KEYWORDS)


def _resolve_rows(table) -> List[dict]:
    """Reconstruct each row as {column_index: cell}, carrying forward any
    cell with an active rowspan/colspan from an earlier row or column.

    Wikipedia release-date tables commonly rowspan the Year/Release-date
    cell across several films sharing one date -- a row like that has fewer
    <td> elements than the header, so naive positional indexing (cells[N])
    silently shifts every later column (Title included) one slot left for
    just that row.
    """
    active: dict = {}  # column -> [cell, remaining_rowspan]
    resolved = []
    for tr in table.select("tr"):
        cells = tr.find_all(["td", "th"])
        row = {}
        col = 0
        idx = 0
        while idx < len(cells) or any(remaining > 0 for _, remaining in active.values()):
            if col in active and active[col][1] > 0:
                row[col] = active[col][0]
                active[col][1] -= 1
                if active[col][1] == 0:
                    del active[col]
                col += 1
                continue
            if idx >= len(cells):
                break
            cell = cells[idx]
            idx += 1
            try:
                rowspan = int(cell.get("rowspan", 1))
            except (TypeError, ValueError):
                rowspan = 1
            try:
                colspan = int(cell.get("colspan", 1))
            except (TypeError, ValueError):
                colspan = 1
            for offset in range(colspan):
                row[col + offset] = cell
                if rowspan > 1:
                    active[col + offset] = [cell, rowspan - 1]
            col += colspan
        resolved.append(row)
    return resolved


def _row_text(row: dict) -> str:
    seen_ids = set()
    parts = []
    for col in sorted(row):
        cell = row[col]
        if id(cell) in seen_ids:
            continue
        seen_ids.add(id(cell))
        parts.append(cell.get_text(" ", strip=True))
    return " ".join(parts)


def fetch_film_list(
    wikipedia_title: str, min_year: int, max_year: int, session: Optional[requests.Session] = None
) -> List[WikiFilmEntry]:
    client = session or requests
    url = "https://en.wikipedia.org/wiki/" + wikipedia_title.replace(" ", "_")
    resp = client.get(url, headers=HEADERS, timeout=15)
    resp.raise_for_status()
    soup = BeautifulSoup(resp.text, "html.parser")

    seen = set()
    entries: List[WikiFilmEntry] = []
    for table in soup.select("table.wikitable"):
        if not _is_film_table(table):
            continue

        rows = _resolve_rows(table)
        if not rows:
            continue
        header_cells = [rows[0][c] for c in sorted(rows[0])]
        # Filmography tables head this column "Title" on some pages and
        # "Film" on others (Pixar, Marvel, Platinum Dunes all use "Film").
        title_col = next(
            (
                i for i, c in enumerate(header_cells)
                if c.get_text(strip=True).lower().startswith(("title", "film"))
            ),
            None,
        )
        if title_col is None:
            continue  # not a film-list-shaped table (no Title/Film column at all)

        for row in rows[1:]:
            if title_col not in row or len(row) < 2:
                continue

            # The title cell's own link (when the film has its own article) is
            # the title -- not just the first link anywhere in the row, which
            # for an unreleased film with no article yet is often the
            # Director's or Distributor's own (linked) Wikipedia page instead.
            title_cell = row[title_col]
            title_link = title_cell.find("a", href=re.compile(r"/wiki/"))
            if title_link:
                title = title_link.get_text(strip=True)
            else:
                title = _TRAILING_CITATION_RE.sub("", title_cell.get_text(strip=True)).strip()
            if not title:
                continue

            row_text = _row_text(row)
            year_matches = YEAR_RE.findall(row_text)
            if not year_matches:
                continue
            year = int(year_matches[0])

            if not (min_year <= year <= max_year):
                continue
            key = (title.lower(), year)
            if key in seen:
                continue
            seen.add(key)
            entries.append(WikiFilmEntry(title=title, year=year))

    return entries
