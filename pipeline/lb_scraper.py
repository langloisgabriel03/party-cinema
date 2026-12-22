"""
Scraper for a Letterboxd list or studio page (title/year/slug per entry) and
per-film detail pages (genres, director, cast, runtime, poster, Letterboxd
rating, synopsis).

Works against both `/list/<slug>/page/N/` (community lists) and
`/studio/<slug>/page/N/` (studio filmographies) — they use different `<li>`
wrapper classes (`posteritem` vs `griditem`) but the same paginated URL shape
and the same `data-component-class="LazyPoster"` div with the fields this
module reads, so a single selector on that div covers both.

Letterboxd's `/film/<slug>/json/` AJAX endpoint and `/search/...` pages are
behind a Cloudflare challenge for plain requests, so this only uses the
plain server-rendered list/studio pages and `/film/<slug>/` pages, which are
not Cloudflare-gated and are not disallowed by robots.txt (only `/genre/`,
`/decade/`, `/year/`, `/by/`, `/on/` sort/filter URLs are).
"""

import json
import re
import time
from dataclasses import dataclass, field
from typing import List, Optional

import requests
from bs4 import BeautifulSoup

HEADERS = {
    "User-Agent": (
        "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 "
        "(KHTML, like Gecko) Chrome/124.0 Safari/537.36"
    )
}

TITLE_YEAR_RE = re.compile(r"^(.*)\s+\((\d{4})\)$")
DURATION_RE = re.compile(r"PT(?:(\d+)H)?(?:(\d+)M)?")


@dataclass
class ListEntry:
    title: str
    year: Optional[int]
    slug: str
    url: str


@dataclass
class FilmDetails:
    genres: List[str] = field(default_factory=list)
    director: List[str] = field(default_factory=list)
    cast: List[str] = field(default_factory=list)
    runtime_minutes: Optional[int] = None
    poster: Optional[str] = None
    synopsis: Optional[str] = None
    letterboxd_rating: Optional[float] = None
    letterboxd_rating_count: Optional[int] = None
    countries: List[str] = field(default_factory=list)


def fetch_list_page(list_url: str, page: int, session: requests.Session) -> List[ListEntry]:
    url = list_url if page == 1 else f"{list_url.rstrip('/')}/page/{page}/"
    resp = session.get(url, headers=HEADERS, timeout=15)
    resp.raise_for_status()
    soup = BeautifulSoup(resp.text, "html.parser")

    entries = []
    for div in soup.select('div[data-component-class="LazyPoster"]'):
        name = div.get("data-item-full-display-name") or div.get("data-item-name") or ""
        link = div.get("data-item-link") or ""
        slug = div.get("data-item-slug") or link.strip("/").split("/")[-1]

        match = TITLE_YEAR_RE.match(name)
        if match:
            title, year = match.group(1), int(match.group(2))
        else:
            title, year = name, None

        entries.append(ListEntry(title=title, year=year, slug=slug, url=f"https://letterboxd.com{link}"))
    return entries


def fetch_all_list_entries(
    list_url: str, max_pages: int, session: requests.Session, delay: float = 0.4
) -> List[ListEntry]:
    all_entries: List[ListEntry] = []
    for page in range(1, max_pages + 1):
        if page > 1 and delay:
            time.sleep(delay)
        entries = fetch_list_page(list_url, page, session)
        if not entries:
            break
        all_entries.extend(entries)
    return all_entries


def _parse_duration(duration: Optional[str]) -> Optional[int]:
    if not duration:
        return None
    match = DURATION_RE.match(duration)
    if not match:
        return None
    hours = int(match.group(1) or 0)
    minutes = int(match.group(2) or 0)
    total = hours * 60 + minutes
    return total or None


def fetch_film_details(url: str, session: requests.Session) -> FilmDetails:
    resp = session.get(url, headers=HEADERS, timeout=15)
    resp.raise_for_status()
    content = resp.text

    match = re.search(
        r'<script type="application/ld\+json">\s*/\* <!\[CDATA\[ \*/\s*(.*?)\s*/\* \]\]> \*/\s*</script>',
        content,
        re.S,
    )
    if not match:
        match = re.search(r'<script type="application/ld\+json">(.*?)</script>', content, re.S)
    ld = json.loads(match.group(1)) if match else {}

    rating = ld.get("aggregateRating") or {}
    countries = [c.get("name") for c in ld.get("countryOfOrigin", []) if isinstance(c, dict)]

    return FilmDetails(
        genres=list(ld.get("genre") or []),
        director=[d.get("name") for d in ld.get("director", []) if isinstance(d, dict)],
        cast=[a.get("name") for a in ld.get("actor", []) if isinstance(a, dict)][:8],
        runtime_minutes=_parse_duration(ld.get("duration")),
        poster=ld.get("image"),
        synopsis=ld.get("description"),
        letterboxd_rating=rating.get("ratingValue"),
        letterboxd_rating_count=rating.get("ratingCount"),
        countries=countries,
    )
