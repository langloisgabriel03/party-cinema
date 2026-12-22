"""
Minimal Rotten Tomatoes scraper.

The published `rottentomatoes-python` package (the one this project was
originally built around) is broken against the current RT site: RT renamed
the search page's `tomatometerscore` attribute to `tomatometer-score`, and
the movie page no longer uses the `slot="titleIntro"` markup the package
looks for. Rather than patch a third-party package's internals, this module
reads the same JSON blobs RT's own frontend uses to render the page
(`media-scorecard-json`, `media-hero-json`, and the schema.org ld+json block),
which are far less likely to shift than CSS classes or slot names.
"""

import difflib
import json
import re
import unicodedata
from dataclasses import dataclass
from typing import List, Optional

import requests
from bs4 import BeautifulSoup

HEADERS = {
    "User-Agent": (
        "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 "
        "(KHTML, like Gecko) Chrome/124.0 Safari/537.36"
    )
}
SEARCH_URL = "https://www.rottentomatoes.com/search"
_DURATION_RE = re.compile(r"(?:(\d+)\s*h)?\s*(?:(\d+)\s*m)?", re.I)
_BANDED_COUNT_RE = re.compile(r"^([\d,]+)\+?\s")


def _parse_banded_count(banded: Optional[str]) -> Optional[int]:
    """Parse RT's audience-count display string ('25,000+ Ratings', '2,500+
    Verified Ratings', '0 Ratings') into an int.

    This is the number actually shown on the page next to the Popcornmeter
    score -- confirmed against several movies' live pages directly (e.g.
    Superman (2025): page shows "90% Popcornmeter / 25,000+ Verified
    Ratings", and this field is exactly "25,000+ Verified Ratings" where it
    parses to 25000). scorecard.audienceScore.reviewCount, which this
    replaces as the audience_rating_count source, is a different, much
    smaller internal metric (possibly review-with-text count, not total
    ratings) that undercounted the real, displayed figure by 5-25x across
    every movie checked -- never the number a person looking at the page
    would report. A trailing "+" means the true count is at least this
    number, not exactly it; parsed as the floor either way, since that's
    still far closer to reality than reviewCount and is what "25,000+" itself
    already communicates.
    """
    if not banded:
        return None
    match = _BANDED_COUNT_RE.match(banded.strip())
    if not match:
        return None
    try:
        return int(match.group(1).replace(",", ""))
    except ValueError:
        return None


def parse_duration_to_minutes(duration: Optional[str]) -> Optional[int]:
    """Parse RT's duration string (e.g. '2h 10m', '58m', '2h') into minutes."""
    if not duration:
        return None
    match = _DURATION_RE.search(duration)
    if not match or not (match.group(1) or match.group(2)):
        return None
    hours = int(match.group(1) or 0)
    minutes = int(match.group(2) or 0)
    return hours * 60 + minutes or None


class MovieNotFoundError(LookupError):
    pass


_YEAR_ONLY_RE = re.compile(r"^\d{4}$")
_DURATION_ONLY_RE = re.compile(r"^(?:\d+h)?(?:\d+m)?$", re.I)
_KNOWN_RATINGS = {
    "G", "PG", "PG-13", "R", "NC-17", "NR", "UNRATED", "M", "M/PG", "X", "GP",
    "APPROVED", "PASSED", "TV-Y", "TV-Y7", "TV-G", "TV-PG", "TV-14", "TV-MA",
}


def _classify_metadata_props(props):
    """Pull (rating, year, duration) out of RT's metadataProps list by shape.

    The list is positional but *variable length* — a film with an MPAA rating
    gives ['R', '2026', '1h 52m'], while one without gives just
    ['2005', '1h 35m']. Reading fixed indexes therefore assigns the duration
    string to `year` for every unrated film (a large share of the
    international catalog). Classify each entry by what it looks like
    instead, and ignore anything that matches nothing (e.g. the literal
    "Now Playing" that stands in for a year while a film is in theaters —
    the caller falls back to ld+json's dateCreated for those).
    """
    rating = year = duration = None
    for raw in props or []:
        if not isinstance(raw, str):
            continue
        value = raw.strip()
        if not value:
            continue
        if year is None and _YEAR_ONLY_RE.match(value):
            year = value
        elif duration is None and _DURATION_ONLY_RE.match(value.replace(" ", "")) and any(c.isdigit() for c in value):
            duration = value
        elif rating is None and value.upper() in _KNOWN_RATINGS:
            rating = value
    return rating, year, duration


@dataclass
class Movie:
    title: str
    year: Optional[str]
    rating: Optional[str]
    duration: Optional[str]
    genres: List[str]
    tomatometer: Optional[int]
    audience_score: Optional[int]
    image: Optional[str]
    actors: List[str]
    directors: List[str]
    synopsis: Optional[str]
    critics_consensus: Optional[str]
    critic_review_count: Optional[int]
    audience_rating_count: Optional[int]
    url: str

    @property
    def weighted_score(self) -> Optional[int]:
        t, a = self.tomatometer, self.audience_score
        if t is None and a is None:
            return None
        if t is None:
            return a
        if a is None:
            return t
        return round((2 / 3) * t + (1 / 3) * a)


def _get(url: str, params: Optional[dict] = None, session: Optional[requests.Session] = None) -> str:
    client = session or requests
    resp = client.get(url, headers=HEADERS, params=params, timeout=10)
    resp.raise_for_status()
    return resp.text


def _find_json_script(html: str, script_id: str) -> Optional[dict]:
    match = re.search(rf'<script[^>]+id="{script_id}"[^>]*>(.*?)</script>', html, re.S)
    if not match:
        return None
    return json.loads(match.group(1))


_NUMBER_WORDS = {
    "one": "1", "two": "2", "three": "3", "four": "4", "five": "5",
    "six": "6", "seven": "7", "eight": "8", "nine": "9", "ten": "10",
    "eleven": "11", "twelve": "12", "thirteen": "13", "fourteen": "14", "fifteen": "15",
}


def _normalize_title(s: str) -> str:
    # NFKC first so stylized numerals in titles (Alien³, Se7en's "7" is
    # already ASCII but Accountant²-style superscripts aren't) collapse to
    # plain digits instead of being stripped as punctuation — otherwise
    # "Alien³" and "Alien" normalize identically and falsely "exact match".
    s = unicodedata.normalize("NFKC", s)
    normalized = re.sub(r"[^a-z0-9]+", " ", s.lower()).strip()
    # RT sometimes uses the numeral where the common title spells it out
    # ("Ocean's Eight" is officially listed as "Ocean's 8") — fold both to
    # the same digit form so they compare equal.
    words = [_NUMBER_WORDS.get(w, w) for w in normalized.split()]
    return " ".join(words)


_TRAILING_YEAR_RE = re.compile(r"^(.*?)\s+(\d{4})$")


_FUZZY_MATCH_THRESHOLD = 0.85

_WRAPPED_IMAGE_RE = re.compile(r"^https?://resizing\.flixster\.com/[^/]+/\d+x\d+/v2/(https?://.+)$")

# Poster cards render at ~300px wide (pages/1_Movie_Library.py's own
# placeholder SVG is 300x450); 400x600 gives a sharp result on high-DPI
# screens without pulling full-size originals that run 1-2MB+ each.
_POSTER_TARGET_SIZE = "400x600"


def _sized_poster_image(url: Optional[str]) -> Optional[str]:
    """Rewrap the image URL through Flixster's resizing proxy at a size
    that's actually sensible for a poster card, instead of either extreme.

    RT's JSON blobs hand back a thumbnail like
    'resizing.flixster.com/<hash>/68x102/v2/<original-url>' — visibly blurry
    at card size. Stripping the wrapper entirely gets the original instead,
    but that's frequently 1920x1080+ and 1-2MB, since it's whatever resolution
    RT has on file, not sized for any particular UI. The hash segment isn't a
    real signature though (confirmed empirically: the proxy honors any hash
    string paired with any width x height, returning a correctly resized
    image regardless) — so after unwrapping down to the original, rewrap it
    at a fixed sensible size rather than either serving the thumbnail or the
    unbounded original.
    """
    while url:
        match = _WRAPPED_IMAGE_RE.match(url)
        if not match:
            break
        url = match.group(1)
    if not url:
        return url
    return f"https://resizing.flixster.com/-/{_POSTER_TARGET_SIZE}/v2/{url}"


_LEADING_ARTICLE_RE = re.compile(r"^(?:the|a|an) ")


def _strip_leading_article(s: str) -> str:
    return _LEADING_ARTICLE_RE.sub("", s, count=1)


def _is_exact_match(query_norm: str, candidate_norm: str) -> bool:
    """True for a literal match, or one that differs only by a leading
    article — RT sometimes drops "The"/"A"/"An" from a classic title's
    canonical listing (e.g. "The Last House on the Left" is listed as just
    "Last House on the Left"), which would otherwise fail both the exact and
    suffix tiers and fall through to a year-blind fuzzy/single-candidate
    guess."""
    return (
        query_norm == candidate_norm
        or _strip_leading_article(query_norm) == _strip_leading_article(candidate_norm)
    )


def _is_suffix_match(query_norm: str, candidate_norm: str) -> bool:
    """True when one title is the other with extra words tacked on at either
    end — query "animal house" against official "national lampoons animal
    house" (extra prefix), or query "f9" against official "f9 the fast saga"
    (extra suffix). Both directions are checked; the risk of a short query
    accidentally prefix/suffix-matching a longer unrelated title is bounded
    by the caller's existing disambiguation (year, or exactly-one-candidate)
    before a tier match is ever trusted."""
    if candidate_norm == query_norm:
        return False
    return (
        candidate_norm.endswith(" " + query_norm)
        or candidate_norm.startswith(query_norm + " ")
    )


def search_movie_url(title: str, year: Optional[int] = None, session: Optional[requests.Session] = None) -> str:
    """Return the RT url of the search result that best matches `title`.

    RT's search ranks by its own relevance signals, not title similarity —
    searching "Frailty 2001" can return "2001: A Space Odyssey" (score 90)
    ahead of the actual "Frailty" (score 76), because "2001" matches. Taking
    the first scored result blindly attaches the wrong movie's data.

    `year`, when known, is a real parameter rather than text folded into
    `title` — it must survive even when a caller retries without a year
    match (see below), because a lone "exact title" candidate is otherwise
    trusted with zero verification. That blind-trust path is what silently
    matched "The Last House on the Left" (1972) to the 2009 remake's page:
    RT's own listing for the 1972 film drops the leading "The", so it never
    passed the exact-match check under its full title, only the unrelated
    2009 remake did — and a year-less retry accepted that lone match without
    checking it was 37 years off.

    Matching is three-tier, most confident first:
    1. Exact match after normalization (punctuation/case-insensitive), or a
       match that differs only by a leading "The"/"A"/"An" — RT sometimes
       drops the article from a classic title's canonical listing.
    2. Suffix match — the query is the tail end of a longer official title
       (see _is_suffix_match), e.g. "Animal House" vs. the RT-listed
       "National Lampoon's Animal House".
    3. Only if neither above exists, fuzzy similarity with a strict
       threshold — a loose one lets "964 Pinocchio" match bare "Pinocchio",
       or "Space: 1999" match "Space Jam", purely off a shared word.
    Within tiers 1-2, a search result missing the tomatometer-score
    attribute is still considered (RT sometimes omits it from the search
    snippet for a movie that has a real score on its own page) — only the
    fuzzy tier requires a visible score, since that's what excludes
    non-movie noise (TV specials, award shows) from a weaker text match.
    Ties are broken by `year` against each candidate's release-year, when
    available. If nothing clears a tier with confidence, raise
    MovieNotFoundError rather than guess — a wrong match is worse than no
    match.
    """
    query_year = year
    query_norm = _normalize_title(title)

    # Search RT with the bare title, never "title year" combined as one
    # string — the literal year digits feed into RT's own relevance ranking
    # and can change which candidates come back at all, not just their
    # order. Confirmed case: querying "101 Dalmatians 1996" returns only an
    # orphaned RT page with zero reviews, while querying bare "101
    # Dalmatians" returns the correct, scored 1996 page alongside it.
    # `query_year` still does all the disambiguation below — it's just never
    # sent as literal search text.
    html = _get(SEARCH_URL, params={"search": title}, session=session)
    soup = BeautifulSoup(html, "html.parser")

    candidates = []
    for row in soup.find_all("search-page-media-row"):
        link = row.find("a", {"data-qa": "info-name"})
        if not link or "/m/" not in link.get("href", ""):
            continue
        candidate_norm = _normalize_title(link.get_text(strip=True))
        raw_score = row.get("tomatometer-score")
        release_year = row.get("release-year")
        candidates.append({
            "exact": _is_exact_match(query_norm, candidate_norm),
            "suffix": _is_suffix_match(query_norm, candidate_norm),
            "similarity": difflib.SequenceMatcher(None, query_norm, candidate_norm).ratio(),
            "score": int(raw_score) if raw_score and raw_score.isdigit() else None,
            "has_score": bool(raw_score),
            "release_year": int(release_year) if release_year and release_year.isdigit() else None,
            "href": link["href"],
        })

    if not candidates:
        raise MovieNotFoundError(f"No movie found for '{title}'.")

    def pick(bucket):
        """Disambiguate a same-confidence bucket by year; None means the
        bucket exists but nothing in it can be trusted without a guess."""
        dated = [c for c in bucket if c["release_year"] is not None]
        if query_year is not None and dated:
            dated.sort(key=lambda c: (abs(c["release_year"] - query_year), -(c["score"] or -1)))
            best = dated[0]
            return best["href"] if abs(best["release_year"] - query_year) <= 1 else None
        if len(bucket) == 1:
            return bucket[0]["href"]
        return None

    for tier_name, tier_filter in (
        ("exact", lambda c: c["exact"]),
        ("suffix", lambda c: c["suffix"]),
    ):
        bucket = [c for c in candidates if tier_filter(c)]
        if bucket:
            result = pick(bucket)
            if result:
                return result
            raise MovieNotFoundError(f"Ambiguous {tier_name} match for '{title}'.")

    scored = [c for c in candidates if c["has_score"]]
    scored.sort(key=lambda c: c["similarity"], reverse=True)
    if scored and scored[0]["similarity"] >= _FUZZY_MATCH_THRESHOLD:
        return scored[0]["href"]

    raise MovieNotFoundError(f"No confident match for '{title}'.")


def parse_title_year(query: str) -> tuple:
    """Split free text like "Frailty 2001" into ("Frailty", 2001), for
    callers (the live search box) that let a user type a year inline. Movie
    titles that end in an actual 4-digit number (e.g. "Blade Runner 2049")
    are not affected since callers pass those through untouched — this is
    only used to opt in to year-qualified search from raw user text."""
    match = _TRAILING_YEAR_RE.match(query.strip())
    return (match.group(1), int(match.group(2))) if match else (query, None)


def get_movie(title: str, year: Optional[int] = None, session: Optional[requests.Session] = None) -> Movie:
    """Search for `title` on Rotten Tomatoes and scrape its movie page.

    Final safety net: the search page's release-year attribute is sometimes
    missing for the one scored candidate that matched the title exactly, in
    which case search_movie_url has no year signal to check and accepts it
    on title alone. The movie *page* always exposes a real year once
    fetched, so re-check `year` against it here — this is what catches
    "Ghostbusters" matching "Ghostbusters II", or "The Equalizer" matching
    "The Equalizer 2", which look identical enough by title alone.
    """
    url = search_movie_url(title, year=year, session=session)
    movie = get_movie_from_url(url, session=session)

    if year is not None and movie.year and movie.year.isdigit():
        if abs(int(movie.year) - year) > 1:
            raise MovieNotFoundError(
                f"'{title}' ({year}) matched '{movie.title}' but its actual year "
                f"({movie.year}) is too far from the requested {year} to trust."
            )
    return movie


def get_movie_from_url(url: str, session: Optional[requests.Session] = None) -> Movie:
    """Scrape a known Rotten Tomatoes movie page directly, skipping search.

    Used by the score-refresh job, which already knows each movie's RT url
    from the initial search and only needs to re-read the current scores.
    """
    html = _get(url, session=session)
    soup = BeautifulSoup(html, "html.parser")

    scorecard = _find_json_script(html, "media-scorecard-json") or {}
    hero = _find_json_script(html, "media-hero-json") or {}

    ld_match = re.search(r'<script type="application/ld\+json">(.*?)</script>', html, re.S)
    ld = json.loads(ld_match.group(1)) if ld_match else {}

    content = hero.get("content", {})
    rating, year, duration = _classify_metadata_props(content.get("metadataProps"))
    # metadataProps can carry "Now Playing" instead of a year for a film
    # currently in theaters, and omits the year entirely on some pages.
    # ld+json's dateCreated is a real ISO date on both, so use it as the
    # authoritative fallback.
    if not year:
        created = ld.get("dateCreated") or ""
        match = re.match(r"^(\d{4})", str(created))
        year = match.group(1) if match else None

    def _score(key: str) -> Optional[int]:
        entry = scorecard.get(key, {})
        # RT renamed "score" ("50") to "scorePercent" ("50%"); accept either.
        raw = str(entry.get("scorePercent") or entry.get("score") or "").rstrip("%")
        return int(raw) if raw.isdigit() else None

    consensus_div = soup.find("div", {"id": "critics-consensus"})
    consensus_p = consensus_div.find("p") if consensus_div else None

    return Movie(
        title=content.get("title") or ld.get("name") or url,
        year=year,
        rating=rating,
        duration=duration,
        genres=content.get("metadataGenres") or ld.get("genre") or [],
        tomatometer=_score("criticsScore"),
        audience_score=_score("audienceScore"),
        image=_sized_poster_image(ld.get("image") or content.get("posterSrc")),
        actors=[a["name"] for a in ld.get("actor", [])][:8],
        directors=[d["name"] for d in ld.get("director", [])],
        synopsis=scorecard.get("description"),
        critics_consensus=consensus_p.get_text(strip=True) if consensus_p else None,
        critic_review_count=scorecard.get("criticsScore", {}).get("reviewCount"),
        audience_rating_count=_audience_rating_count(scorecard.get("audienceScore", {})),
        url=url,
    )


def _audience_rating_count(audience_score: dict) -> Optional[int]:
    banded = _parse_banded_count(audience_score.get("bandedRatingCount"))
    # Fall back to the narrower reviewCount only if bandedRatingCount is
    # missing or unparseable -- some data is still better than none. Checked
    # explicitly for None, not `banded or ...`: a legitimately parsed 0 (a
    # real "0 Ratings" page) is falsy and must not fall through to the
    # fallback.
    return banded if banded is not None else audience_score.get("reviewCount")
