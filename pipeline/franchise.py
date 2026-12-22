"""
Best-effort franchise detection from a movie title, so the library can filter
"show me every sequel/trilogy movie" without hand-tagging each row.

Two layers, checked in order:
1. A curated table of well-known franchises that use subtitles instead of
   numbers (Harry Potter, Batman, Mission: Impossible, ...), matched by
   title prefix. This is inherently a hand-maintained list — extend
   FRANCHISE_PATTERNS when a new franchise shows up a lot in the data.
2. A generic fallback: strip a trailing sequel marker (" 2", " II", " Part 3",
   " Chapter 2", ...) and use what's left as the franchise name. Catches
   numbered sequels (Toy Story 2, Iron Man 3, Shrek 2) that layer 1 doesn't
   need to know about individually.

Movies that match neither layer get franchise=None (standalone film).
"""

import re
from typing import Optional

# (title prefix to match, case-insensitive, franchise display name)
FRANCHISE_PATTERNS = [
    ("harry potter", "Harry Potter"),
    ("fantastic beasts", "Harry Potter"),
    ("batman", "Batman"),
    ("the dark knight", "Batman"),
    ("superman", "Superman"),
    ("man of steel", "Superman"),
    ("wonder woman", "Wonder Woman"),
    ("aquaman", "Aquaman"),
    ("justice league", "Justice League"),
    ("suicide squad", "Suicide Squad"),
    ("joker", "Joker"),
    ("mission: impossible", "Mission: Impossible"),
    ("mission impossible", "Mission: Impossible"),
    ("jurassic park", "Jurassic Park"),
    ("jurassic world", "Jurassic Park"),
    ("fast & furious", "Fast & Furious"),
    ("fast and furious", "Fast & Furious"),
    ("the fast and the furious", "Fast & Furious"),
    ("2 fast 2 furious", "Fast & Furious"),
    ("fast five", "Fast & Furious"),
    ("fast x", "Fast & Furious"),
    ("furious 7", "Fast & Furious"),
    ("furious seven", "Fast & Furious"),
    ("the fate of the furious", "Fast & Furious"),
    ("f9", "Fast & Furious"),
    ("x-men", "X-Men"),
    ("deadpool", "X-Men"),
    ("wolverine", "X-Men"),
    ("the wolverine", "X-Men"),
    ("logan", "X-Men"),
    ("spider-man", "Spider-Man"),
    ("the amazing spider-man", "Spider-Man"),
    ("venom", "Spider-Man"),
    ("transformers", "Transformers"),
    ("shrek", "Shrek"),
    ("despicable me", "Despicable Me"),
    ("minions", "Despicable Me"),
    ("how to train your dragon", "How to Train Your Dragon"),
    ("pirates of the caribbean", "Pirates of the Caribbean"),
    ("indiana jones", "Indiana Jones"),
    ("john wick", "John Wick"),
    ("kung fu panda", "Kung Fu Panda"),
    ("ice age", "Ice Age"),
    ("cars", "Cars"),
    ("toy story", "Toy Story"),
    ("frozen", "Frozen"),
    ("the avengers", "Avengers"),
    ("avengers:", "Avengers"),
    ("iron man", "Iron Man"),
    ("thor", "Thor"),
    ("captain america", "Captain America"),
    ("guardians of the galaxy", "Guardians of the Galaxy"),
    ("ant-man", "Ant-Man"),
    ("doctor strange", "Doctor Strange"),
    ("black panther", "Black Panther"),
    ("captain marvel", "Captain Marvel"),
    ("the conjuring", "The Conjuring"),
    ("annabelle", "The Conjuring"),
    ("the nun", "The Conjuring"),
    ("halloween", "Halloween"),
    ("scream", "Scream"),
    ("scary movie", "Scary Movie"),
    ("insidious", "Insidious"),
    ("the purge", "The Purge"),
    ("paranormal activity", "Paranormal Activity"),
    ("star wars", "Star Wars"),
    ("national treasure", "National Treasure"),
    ("men in black", "Men in Black"),
    ("planet of the apes", "Planet of the Apes"),
    ("madagascar", "Madagascar"),
    ("the hunger games", "The Hunger Games"),
    ("maze runner", "Maze Runner"),
    ("divergent", "Divergent"),
    ("now you see me", "Now You See Me"),
    ("bad boys", "Bad Boys"),
    ("top gun", "Top Gun"),
]

_SEQUEL_SUFFIX_RE = re.compile(
    r"^(.*?)(?:\s+(?:\d{1,2}|I{1,3}|IV|V|VI{0,3}|IX|X)"
    r"|\s*:?\s+part\s+\w+|\s*:?\s+chapter\s+\w+)\s*$",
    re.IGNORECASE,
)


def detect_franchise(title: str) -> Optional[str]:
    lower = title.lower()
    for prefix, franchise in FRANCHISE_PATTERNS:
        if lower.startswith(prefix):
            return franchise

    match = _SEQUEL_SUFFIX_RE.match(title.strip())
    if match:
        base = match.group(1).strip().rstrip(":").strip()
        if base and base.lower() != lower:
            return base

    return None
