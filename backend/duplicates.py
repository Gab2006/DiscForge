"""Song identity normalization and duplicate detection helpers."""

from __future__ import annotations

import functools
import re
import unicodedata
from typing import Any
from urllib.parse import parse_qs, urlparse

NOISE_PARENS_RE = re.compile(
    r"\s*[\(\[]\s*(?:"
    r"(?:feat\.?|ft\.?|featuring|with)\s+[^\)\]]+|"
    r"official\s*(?:music\s*)?(?:video|audio|lyric\s*video|visualizer)|"
    r"lyrics?|lyric\s*video|audio(?:\s+ufficiale)?|video\s+ufficiale|visualizer|"
    r"testo|con\s+testo|hd|4k|hq|explicit|clean|"
    r"radio\s*(?:edit|version)|album\s*version|single\s*version|bonus\s*track|"
    r"remaster(?:ed)?(?:\s*\d{4})?|\d{4}\s+remaster(?:ed)?"
    r")\s*[\)\]]",
    re.IGNORECASE,
)

TRAILING_FEAT_RE = re.compile(r"\s+(?:feat\.?|ft\.?|featuring)\s+.+$", re.IGNORECASE)
TRAILING_NOISE_RE = re.compile(
    r"\s*(?:-|–|—|\|)?\s*(?:official\s*(?:music\s*)?(?:video|audio|lyric\s*video|visualizer)|"
    r"lyrics?|audio\s+ufficiale|video\s+ufficiale)$",
    re.IGNORECASE,
)
FEAT_IN_TITLE_RE = re.compile(
    r"[\(\[]\s*(?:feat\.?|ft\.?|featuring|with)\s+([^\)\]]+)[\)\]]|"
    r"\s+(?:feat\.?|ft\.?|featuring)\s+(.+)$",
    re.IGNORECASE,
)
ARTIST_SPLIT_RE = re.compile(
    r"\s*(?:,(?!\s*the\b)|&|\+|;|/|\s+(?:feat\.?|ft\.?|featuring|with|vs\.?|x)\s+)\s*",
    re.IGNORECASE,
)
TOPIC_SUFFIX_RE = re.compile(r"\s*-\s*topic\s*$", re.IGNORECASE)
VERSION_PENALTY_RE = re.compile(
    r"\b(?:remix|live|acoustic|instrumental|karaoke|cover|mashup|sped\s*up|slowed|reverb|8d|nightcore)\b",
    re.IGNORECASE,
)

PLACEHOLDER_ARTISTS = {
    "",
    "artista sconosciuto",
    "unknown",
    "unknown artist",
    "various artists",
}

ACTIVE_JOB_STATUSES = {"queued", "resolving", "downloading", "converting", "tagging"}


@functools.lru_cache(maxsize=2048)
def repair_mojibake(text: str) -> str:
    """Repair common UTF-8-decoded-as-Latin1/CP1252 strings when present."""
    if not text:
        return ""
    if text.isascii():
        return text
    for enc in ("latin-1", "cp1252"):
        try:
            fixed = text.encode(enc).decode("utf-8")
            if fixed != text:
                return fixed
        except (UnicodeEncodeError, UnicodeDecodeError):
            continue
    return text


@functools.lru_cache(maxsize=2048)
def normalize_text(text: str) -> str:
    """Normalize text for accent-, case-, and punctuation-insensitive comparisons."""
    cleaned = repair_mojibake(text or "")
    cleaned = unicodedata.normalize("NFKD", cleaned)
    cleaned = "".join(ch for ch in cleaned if unicodedata.category(ch) != "Mn")
    cleaned = cleaned.lower().replace("$", "s")
    cleaned = re.sub(r"['’`]", "", cleaned)
    cleaned = re.sub(r"[^a-z0-9]+", " ", cleaned)
    return re.sub(r"\s+", " ", cleaned).strip()


@functools.lru_cache(maxsize=2048)
def normalize_title(title: str) -> str:
    """Normalize a song title, stripping noise tags and featuring credits."""
    t = repair_mojibake(title or "").strip()
    while True:
        prev = t
        t = NOISE_PARENS_RE.sub("", t).strip()
        t = TRAILING_NOISE_RE.sub("", t).strip()
        t = TRAILING_FEAT_RE.sub("", t).strip()
        if t == prev:
            break
    return normalize_text(t)


@functools.lru_cache(maxsize=1024)
def extract_featured_artists(title: str) -> tuple[str, ...]:
    """Extract normalized featured artist tokens embedded in a track title."""
    tokens: list[str] = []
    fixed_title = repair_mojibake(title or "")
    for match in FEAT_IN_TITLE_RE.finditer(fixed_title):
        chunk = match.group(1) or match.group(2) or ""
        for part in ARTIST_SPLIT_RE.split(chunk):
            norm = normalize_text(part)
            if norm and norm not in PLACEHOLDER_ARTISTS and norm not in tokens:
                tokens.append(norm)
    return tuple(tokens)


@functools.lru_cache(maxsize=1024)
def extract_artist_tokens(artist: str) -> tuple[str, ...]:
    """Split an artist credit string into normalized individual artist names."""
    fixed = repair_mojibake(artist or "")
    cleaned = TOPIC_SUFFIX_RE.sub("", fixed).strip()
    tokens: list[str] = []
    for part in ARTIST_SPLIT_RE.split(cleaned):
        norm = normalize_text(part)
        if norm and norm not in PLACEHOLDER_ARTISTS and norm not in tokens:
            tokens.append(norm)
    return tuple(tokens)


def extract_youtube_id(item: dict[str, Any]) -> str:
    """Extract a canonical 11-char or raw YouTube video ID from a track/job dict."""
    direct = str(item.get("youtube_id") or "").strip()
    if direct:
        return direct
    url = str(item.get("youtube_url") or "").strip()
    if not url:
        return ""
    try:
        parsed = urlparse(url)
        host = (parsed.netloc or "").lower()
        if "youtu.be" in host:
            vid = parsed.path.strip("/").split("/")[0]
            return vid
        if "youtube.com" in host:
            qs = parse_qs(parsed.query)
            if "v" in qs and qs["v"]:
                return qs["v"][0].strip()
            parts = [p for p in parsed.path.split("/") if p]
            if len(parts) >= 2 and parts[0] in {"shorts", "embed", "live"}:
                return parts[1].strip()
    except Exception:
        pass
    return ""


def _song_fields(item: dict[str, Any]) -> dict[str, Any]:
    """Read title/artist/meta uniformly from Track, HistoryItem, SongCandidate, or DownloadJob."""
    meta = item.get("metadata") if isinstance(item.get("metadata"), dict) else {}
    title = str(item.get("title") or meta.get("title") or "")
    artist = str(item.get("artist") or meta.get("artist") or "")
    raw_title = str(item.get("raw_title") or "")
    channel = str(item.get("channel") or "")
    source = str(item.get("source") or "")
    filepath = str(item.get("filepath") or "").strip()
    yt_id = extract_youtube_id(item)

    norm_title = normalize_title(title)
    norm_artist_title = normalize_title(artist)
    primary_artists = extract_artist_tokens(artist)
    feat_artists = extract_featured_artists(title)
    all_artists = frozenset(primary_artists) | frozenset(feat_artists)
    is_messy_yt = (
        source == "youtube"
        and bool(raw_title)
        and not any(sep in raw_title for sep in (" - ", " – ", " — ", " | "))
    )

    return {
        "title": title,
        "artist": artist,
        "raw_title": raw_title,
        "channel": channel,
        "source": source,
        "filepath": filepath,
        "filepath_lower": filepath.lower(),
        "yt_id": yt_id,
        "norm_title": norm_title,
        "norm_artist_title": norm_artist_title,
        "primary_artists": primary_artists,
        "primary_set": frozenset(primary_artists),
        "all_artists": all_artists,
        "is_messy_yt": is_messy_yt,
    }


def _artists_match(fa: dict[str, Any], fb: dict[str, Any]) -> bool:
    pa = fa["primary_artists"]
    pb = fb["primary_artists"]
    aa = fa["all_artists"]
    ab = fb["all_artists"]

    if pa and pb:
        return bool(fa["primary_set"] & ab or fb["primary_set"] & aa)

    # One side lacks explicit artist metadata (e.g. raw YouTube upload or untagged MP3)
    if not pa and not pb:
        return True

    non_empty = fb if not pa else fa
    empty = fa if not pa else fb
    haystack = normalize_text(f"{empty['raw_title']} {empty['channel']} {empty['title']}")
    if not haystack:
        return False
    return any(
        len(tok) >= 2 and re.search(rf"\b{re.escape(tok)}\b", haystack) is not None
        for tok in non_empty["primary_artists"]
    )


def _are_song_fields_duplicate(fa: dict[str, Any], fb: dict[str, Any]) -> bool:
    """Return True if two precomputed song field dicts represent the same track."""
    if fa["filepath_lower"] and fb["filepath_lower"] and fa["filepath_lower"] == fb["filepath_lower"]:
        return True

    if fa["yt_id"] and fb["yt_id"] and fa["yt_id"] == fb["yt_id"]:
        return True

    ta = fa["norm_title"]
    tb = fb["norm_title"]
    if ta and tb and ta == tb and _artists_match(fa, fb):
        return True

    # Handle reversed YouTube "Title - Artist" splits
    if ta and tb:
        norm_art_a = fa["norm_artist_title"]
        norm_art_b = fb["norm_artist_title"]
        if fa["source"] == "youtube" and norm_art_a and ta == norm_art_b and norm_art_a == tb:
            return True
        if fb["source"] == "youtube" and norm_art_b and tb == norm_art_a and norm_art_b == ta:
            return True

    # Fallback for messy YouTube titles without "Artist - Title" separator
    for yt, ref in ((fa, fb), (fb, fa)):
        if (
            yt["is_messy_yt"]
            and ref["norm_title"]
            and ref["primary_artists"]
        ):
            raw_norm = normalize_title(yt["raw_title"])
            if VERSION_PENALTY_RE.search(raw_norm) and not VERSION_PENALTY_RE.search(ref["norm_title"]):
                continue
            remainder = raw_norm
            matched_artist = False
            artist_hay = normalize_text(f"{yt['raw_title']} {yt['channel']}")
            for tok in ref["primary_artists"]:
                if len(tok) >= 2 and re.search(rf"\b{re.escape(tok)}\b", artist_hay):
                    matched_artist = True
                    remainder = re.sub(rf"\b{re.escape(tok)}\b", " ", remainder)
            remainder = re.sub(r"\s+", " ", remainder).strip()
            if matched_artist and (remainder == ref["norm_title"] or raw_norm == ref["norm_title"]):
                return True

    return False


def are_songs_duplicate(a: dict[str, Any], b: dict[str, Any]) -> bool:
    """Return True if two song payloads represent the same track."""
    return _are_song_fields_duplicate(_song_fields(a), _song_fields(b))


class SongDuplicateIndex:
    """Fast indexed duplicate detector preserving exact are_songs_duplicate semantics."""

    def __init__(self, items: list[dict[str, Any]] | None = None) -> None:
        self._items: list[tuple[dict[str, Any], dict[str, Any]]] = []
        self._by_filepath: dict[str, list[int]] = {}
        self._by_yt_id: dict[str, list[int]] = {}
        self._by_norm_title: dict[str, list[int]] = {}
        self._by_rev_title: dict[str, list[int]] = {}
        self._messy_yt: list[int] = []
        if items:
            for item in items:
                self.add(item)

    def add(self, item: dict[str, Any], precomputed_fields: dict[str, Any] | None = None) -> None:
        """Index a song payload."""
        fields = precomputed_fields if precomputed_fields is not None else _song_fields(item)
        idx = len(self._items)
        self._items.append((item, fields))

        if fields["filepath_lower"]:
            self._by_filepath.setdefault(fields["filepath_lower"], []).append(idx)
        if fields["yt_id"]:
            self._by_yt_id.setdefault(fields["yt_id"], []).append(idx)
        if fields["norm_title"]:
            self._by_norm_title.setdefault(fields["norm_title"], []).append(idx)
        if fields["norm_artist_title"] and fields["norm_title"]:
            rev_key = f"{fields['norm_artist_title']}::{fields['norm_title']}"
            self._by_rev_title.setdefault(rev_key, []).append(idx)
        if fields["is_messy_yt"]:
            self._messy_yt.append(idx)

    def find_match(
        self,
        candidate: dict[str, Any],
        precomputed_fields: dict[str, Any] | None = None,
    ) -> dict[str, Any] | None:
        """Return the first indexed item matching candidate, or None."""
        fa = precomputed_fields if precomputed_fields is not None else _song_fields(candidate)
        checked: set[int] = set()

        candidate_buckets: list[list[int]] = []
        if fa["filepath_lower"] and fa["filepath_lower"] in self._by_filepath:
            candidate_buckets.append(self._by_filepath[fa["filepath_lower"]])
        if fa["yt_id"] and fa["yt_id"] in self._by_yt_id:
            candidate_buckets.append(self._by_yt_id[fa["yt_id"]])
        if fa["norm_title"] and fa["norm_title"] in self._by_norm_title:
            candidate_buckets.append(self._by_norm_title[fa["norm_title"]])
        if fa["norm_artist_title"] and fa["norm_title"]:
            rev_key = f"{fa['norm_title']}::{fa['norm_artist_title']}"
            if rev_key in self._by_rev_title:
                candidate_buckets.append(self._by_rev_title[rev_key])
        if self._messy_yt:
            candidate_buckets.append(self._messy_yt)

        best_idx: int | None = None
        for bucket in candidate_buckets:
            for idx in bucket:
                if idx in checked or (best_idx is not None and idx >= best_idx):
                    continue
                checked.add(idx)
                item, fb = self._items[idx]
                if _are_song_fields_duplicate(fa, fb):
                    best_idx = idx

        if fa["is_messy_yt"]:
            for idx, (item, fb) in enumerate(self._items):
                if best_idx is not None and idx >= best_idx:
                    break
                if idx in checked:
                    continue
                if _are_song_fields_duplicate(fa, fb):
                    best_idx = idx
                    break

        return self._items[best_idx][0] if best_idx is not None else None


def find_duplicate_match(
    candidate: dict[str, Any],
    cd_tracks: list[dict[str, Any]],
    jobs: list[dict[str, Any]] | None = None,
) -> dict[str, str] | None:
    """Find whether a candidate already exists in the CD playlist or active download queue."""
    fa = _song_fields(candidate)
    for track in cd_tracks:
        if _are_song_fields_duplicate(fa, _song_fields(track)):
            return {
                "reason": "in_playlist",
                "matched_id": str(track.get("id") or ""),
                "matched_title": str(track.get("title") or track.get("filename") or ""),
                "matched_artist": str(track.get("artist") or ""),
            }

    for job in jobs or []:
        if job.get("status") not in ACTIVE_JOB_STATUSES:
            continue
        if _are_song_fields_duplicate(fa, _song_fields(job)):
            meta = job.get("metadata") if isinstance(job.get("metadata"), dict) else {}
            return {
                "reason": "in_queue",
                "matched_id": str(job.get("id") or ""),
                "matched_title": str(meta.get("title") or ""),
                "matched_artist": str(meta.get("artist") or ""),
            }

    return None
