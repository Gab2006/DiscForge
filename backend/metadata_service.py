"""Music search, YouTube source matching, and ID3 tag reading/writing."""

from __future__ import annotations

import base64
from collections import OrderedDict
import functools
import html
import io
import json
import re
import shutil
import threading
import time
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from typing import Any, Callable
from urllib.parse import parse_qs, urlparse

import requests
from requests.adapters import HTTPAdapter
from mutagen.id3 import (
    APIC,
    COMM,
    ID3,
    ID3NoHeaderError,
    TALB,
    TCON,
    TDRC,
    TIT2,
    TPE1,
    TPE2,
    TPOS,
    TRCK,
    TYER,
)
from mutagen.mp3 import MP3
from PIL import Image

USER_AGENT = "DiscForge/1.0 (+https://localhost)"
_http_local = threading.local()


def _get_yt_dlp():
    """Lazily import yt_dlp on first use to keep desktop startup fast."""
    import yt_dlp

    return yt_dlp


def _get_http_session() -> requests.Session:
    """Return a per-thread reusable requests.Session with connection pooling."""
    sess = getattr(_http_local, "session", None)
    if sess is None:
        sess = requests.Session()
        adapter = HTTPAdapter(pool_connections=6, pool_maxsize=12)
        sess.mount("https://", adapter)
        sess.mount("http://", adapter)
        sess.headers.update({"User-Agent": USER_AGENT})
        _http_local.session = sess
    return sess


class _SingleflightCache:
    """Thread-safe bounded LRU+TTL cache with in-flight deduplication per key."""

    def __init__(self, maxsize: int = 128, ttl_sec: float = 900.0) -> None:
        self._maxsize = max(1, maxsize)
        self._ttl_sec = ttl_sec
        self._lock = threading.Lock()
        self._entries: OrderedDict[Any, tuple[float, Any]] = OrderedDict()
        self._inflight: dict[Any, dict[str, Any]] = {}

    def get_or_load(
        self,
        key: Any,
        loader: Callable[[], Any],
        *,
        should_cache: Callable[[Any], bool] | None = None,
    ) -> Any:
        while True:
            now = time.monotonic()
            with self._lock:
                hit = self._entries.get(key)
                if hit is not None:
                    ts, val = hit
                    if self._ttl_sec <= 0 or (now - ts) < self._ttl_sec:
                        self._entries.move_to_end(key)
                        return val
                    self._entries.pop(key, None)

                inflight = self._inflight.get(key)
                if inflight is None:
                    inflight = {"event": threading.Event(), "value": None, "error": None}
                    self._inflight[key] = inflight
                    is_leader = True
                else:
                    is_leader = False

            if not is_leader:
                inflight["event"].wait()
                if inflight["error"] is not None:
                    raise inflight["error"]
                return inflight["value"]

            try:
                value = loader()
                if should_cache is None or should_cache(value):
                    with self._lock:
                        self._entries[key] = (time.monotonic(), value)
                        self._entries.move_to_end(key)
                        while len(self._entries) > self._maxsize:
                            self._entries.popitem(last=False)
                inflight["value"] = value
                return value
            except Exception as exc:
                inflight["error"] = exc
                raise
            finally:
                with self._lock:
                    self._inflight.pop(key, None)
                inflight["event"].set()

    def clear(self) -> None:
        with self._lock:
            self._entries.clear()


_yt_resolve_cache = _SingleflightCache(maxsize=256, ttl_sec=900.0)
_cover_bytes_cache = _SingleflightCache(maxsize=128, ttl_sec=1800.0)


def clear_metadata_caches() -> None:
    """Clear all in-memory YouTube source resolution and cover artwork caches."""
    _yt_resolve_cache.clear()
    _cover_bytes_cache.clear()


@functools.lru_cache(maxsize=1)
def has_node_runtime() -> bool:
    """Return True if Node.js is available in PATH (cached per process)."""
    return bool(shutil.which("node"))


@functools.lru_cache(maxsize=1)
def has_ffmpeg() -> bool:
    """Return True if FFmpeg is available in PATH (cached per process)."""
    return bool(shutil.which("ffmpeg"))

NOISE_TITLE_PATTERNS = re.compile(
    r"\s*[\(\[]\s*(?:official\s*(?:music\s*)?(?:video|audio|lyric\s*video|visualizer)|"
    r"lyrics?|audio|hd|4k|hq|remastered(?:\s+\d{4})?|explicit|clean|video\s*ufficiale)\s*[\)\]]",
    re.IGNORECASE,
)

PENALTY_KEYWORDS = [
    "live",
    "concert",
    "cover",
    "karaoke",
    "instrumental",
    "remix",
    "slowed",
    "reverb",
    "nightcore",
    "sped up",
    "8d",
    "reaction",
    "tutorial",
    "1 hour",
    "loop",
    "mashup",
]


def get_ydl_base_opts() -> dict[str, Any]:
    """Return base yt-dlp options configured with Node runtime when available."""
    opts: dict[str, Any] = {
        "quiet": True,
        "no_warnings": True,
        "ignoreerrors": False,
    }
    if has_node_runtime():
        opts["js_runtimes"] = {"node": {}}
        opts["remote_components"] = ["ejs:github"]
    return opts


def clean_song_title(raw_title: str) -> str:
    """Strip common YouTube noise tags such as (Official Video) from titles."""
    cleaned = NOISE_TITLE_PATTERNS.sub("", raw_title or "").strip()
    cleaned = re.sub(r"\s{2,}", " ", cleaned).strip(" -|")
    return cleaned or (raw_title or "").strip()


def split_artist_title(raw_title: str, uploader: str = "") -> tuple[str, str]:
    """Heuristically split 'Artist - Song Title' from a video title."""
    cleaned = clean_song_title(raw_title)
    for sep in (" - ", " – ", " — ", " | "):
        if sep in cleaned:
            left, right = cleaned.split(sep, 1)
            if left.strip() and right.strip():
                return left.strip(), clean_song_title(right)

    artist = (uploader or "").replace(" - Topic", "").strip()
    return artist, cleaned


def is_url(text: str) -> bool:
    """Return True if the search input looks like an HTTP(S) URL."""
    lower = (text or "").strip().lower()
    return lower.startswith(("http://", "https://")) or any(
        host in lower
        for host in ("youtube.com/", "youtu.be/", "music.youtube.com/", "music.apple.com/")
    )


def is_apple_music_url(text: str) -> bool:
    """Return True if the input URL points to Apple Music."""
    lower = (text or "").strip().lower()
    return "music.apple.com/" in lower


def _itunes_item_to_candidate(item: dict[str, Any]) -> dict[str, Any]:
    """Normalize an iTunes Search/Lookup track dictionary."""
    art_100 = item.get("artworkUrl100") or ""
    art_600 = art_100.replace("100x100bb", "600x600bb") if art_100 else ""
    release = item.get("releaseDate") or ""
    year = release[:4] if len(release) >= 4 and release[:4].isdigit() else ""
    dur_ms = item.get("trackTimeMillis") or 0
    track_num = item.get("trackNumber")
    track_cnt = item.get("trackCount")
    disc_num = item.get("discNumber")

    return {
        "id": f"itunes-{item.get('trackId')}",
        "source": "itunes",
        "title": (item.get("trackName") or "").strip(),
        "artist": (item.get("artistName") or "").strip(),
        "album": (item.get("collectionName") or "").strip(),
        "album_artist": (item.get("collectionArtistName") or item.get("artistName") or "").strip(),
        "track_number": str(track_num) if track_num else "",
        "track_total": str(track_cnt) if track_cnt else "",
        "disc_number": str(disc_num) if disc_num else "1",
        "year": year,
        "genre": (item.get("primaryGenreName") or "").strip(),
        "duration_sec": round(dur_ms / 1000) if dur_ms else 0,
        "artwork_url": art_600,
        "artwork_thumb": art_100,
        "preview_url": item.get("previewUrl") or "",
        "youtube_url": "",
        "youtube_id": "",
    }


def extract_apple_music_url(url: str) -> dict[str, Any]:
    """Extract track metadata from a public Apple Music song, album, or playlist URL."""
    raw = url.strip()
    if not raw.startswith(("http://", "https://")):
        raw = f"https://{raw}"
    parsed = urlparse(raw)
    parts = [p for p in parsed.path.split("/") if p]
    country = parts[0].lower() if parts and len(parts[0]) == 2 else "it"
    qs = parse_qs(parsed.query)

    # 1. Single track link: .../album/.../<album_id>?i=<track_id>
    session = _get_http_session()
    if "i" in qs and qs["i"]:
        track_id = qs["i"][0].strip()
        resp = session.get(
            "https://itunes.apple.com/lookup",
            params={"id": track_id, "country": country},
            timeout=12,
        )
        resp.raise_for_status()
        resp.encoding = "utf-8"
        tracks = [
            _itunes_item_to_candidate(item)
            for item in resp.json().get("results", [])
            if item.get("wrapperType") == "track" and item.get("trackName")
        ]
        return {
            "tracks": tracks,
            "collection_title": tracks[0]["album"] if tracks else "",
            "is_playlist": False,
        }

    # 2. Album link: .../album/<slug>/<album_id>
    if "album" in parts and parts[-1].isdigit():
        album_id = parts[-1]
        resp = session.get(
            "https://itunes.apple.com/lookup",
            params={"id": album_id, "entity": "song", "country": country},
            timeout=12,
        )
        resp.raise_for_status()
        resp.encoding = "utf-8"
        results = resp.json().get("results", [])
        collection_title = ""
        tracks: list[dict[str, Any]] = []
        for item in results:
            if item.get("wrapperType") == "collection" and not collection_title:
                collection_title = (item.get("collectionName") or "").strip()
            elif item.get("wrapperType") == "track" and item.get("trackName"):
                tracks.append(_itunes_item_to_candidate(item))
        return {
            "tracks": tracks,
            "collection_title": collection_title,
            "is_playlist": len(tracks) > 1,
        }

    # 3. Public Playlist link: .../playlist/<slug>/<pl.xxx>
    browser_headers = {
        "User-Agent": (
            "Mozilla/5.0 (Windows NT 10.0; Win64; x64) "
            "AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36"
        ),
        "Accept-Language": "it-IT,it;q=0.9,en;q=0.8",
    }
    resp = session.get(raw, headers=browser_headers, timeout=18)
    if resp.status_code == 404:
        raise ValueError(
            "Playlist Apple Music non trovata o privata. Imposta la playlist su 'Pubblica' nelle opzioni di condivisione Apple Music."
        )
    resp.raise_for_status()
    resp.encoding = "utf-8"

    match = re.search(
        r'<script[^>]+id=["\']serialized-server-data["\'][^>]*>(.*?)</script>',
        resp.text,
        re.S,
    )
    if not match:
        raise ValueError("Impossibile leggere le tracce da questo link Apple Music.")

    server_data = json.loads(match.group(1))
    title_match = re.search(r"<title>(.*?)</title>", resp.text, re.S | re.I)
    collection_title = ""
    if title_match:
        raw_ct = html.unescape(title_match.group(1))
        raw_ct = re.sub(r"[\u200b-\u200f\u202a-\u202e\ufeff]", "", raw_ct)
        collection_title = re.sub(r"\s*[-–|]\s*Apple Music.*$", "", raw_ct).strip()

    raw_tracks: list[dict[str, Any]] = []

    def _walk(obj: Any) -> None:
        if isinstance(obj, dict):
            if (
                "title" in obj
                and ("artistName" in obj or "subtitleLinks" in obj)
                and ("duration" in obj or "tertiaryLinks" in obj)
            ):
                raw_tracks.append(obj)
            for v in obj.values():
                _walk(v)
        elif isinstance(obj, list):
            for v in obj:
                _walk(v)

    _walk(server_data)

    seen_ids: set[str] = set()
    tracks = []
    for idx, t in enumerate(raw_tracks, start=1):
        title = (t.get("title") or "").strip()
        if not title:
            continue
        artist = (t.get("artistName") or "").strip()
        if not artist and isinstance(t.get("subtitleLinks"), list):
            artist = ", ".join(
                (s.get("title") or "").strip()
                for s in t["subtitleLinks"]
                if isinstance(s, dict) and s.get("title")
            )
        album = ""
        if isinstance(t.get("tertiaryLinks"), list) and t["tertiaryLinks"]:
            first_alb = t["tertiaryLinks"][0]
            if isinstance(first_alb, dict):
                album = (first_alb.get("title") or "").strip()

        uid = str(t.get("id") or f"{artist}::{title}::{idx}")
        if uid in seen_ids:
            continue
        seen_ids.add(uid)

        art_tpl = ""
        art_dict = (t.get("artwork") or {}).get("dictionary") if isinstance(t.get("artwork"), dict) else None
        if isinstance(art_dict, dict):
            art_tpl = art_dict.get("url") or ""
        art_600 = (
            art_tpl.replace("{w}", "600").replace("{h}", "600").replace("{f}", "jpg")
            if art_tpl
            else ""
        )
        art_100 = (
            art_tpl.replace("{w}", "100").replace("{h}", "100").replace("{f}", "jpg")
            if art_tpl
            else ""
        )

        dur_ms = t.get("duration") or 0
        dur_sec = round(dur_ms / 1000) if isinstance(dur_ms, (int, float)) and dur_ms > 0 else 0

        tracks.append(
            {
                "id": f"am-{len(tracks) + 1}-{abs(hash(uid))}",
                "source": "itunes",
                "title": title,
                "artist": artist,
                "album": album,
                "album_artist": artist,
                "track_number": str(len(tracks) + 1),
                "track_total": "",
                "disc_number": "1",
                "year": "",
                "genre": "",
                "duration_sec": dur_sec,
                "artwork_url": art_600,
                "artwork_thumb": art_100,
                "preview_url": "",
                "youtube_url": "",
                "youtube_id": "",
            }
        )

    total_str = str(len(tracks))
    for tr in tracks:
        tr["track_total"] = total_str

    return {"tracks": tracks, "collection_title": collection_title, "is_playlist": True}


def search_itunes(query: str, limit: int = 10) -> list[dict[str, Any]]:
    """Search iTunes Store catalog for clean song metadata and cover art."""
    if not query.strip():
        return []
    resp = _get_http_session().get(
        "https://itunes.apple.com/search",
        params={"term": query.strip(), "entity": "song", "limit": limit, "country": "IT"},
        timeout=10,
    )
    resp.raise_for_status()
    resp.encoding = "utf-8"
    payload = resp.json()
    results: list[dict[str, Any]] = []
    for item in payload.get("results", []):
        if item.get("wrapperType") != "track" or not item.get("trackName"):
            continue
        results.append(_itunes_item_to_candidate(item))
    return results


def _normalize_yt_entry(entry: dict[str, Any]) -> dict[str, Any] | None:
    """Convert a raw yt-dlp entry into a UI-ready song candidate."""
    if not entry:
        return None
    vid = entry.get("id") or ""
    url = entry.get("webpage_url") or entry.get("url") or ""
    if not url and vid:
        url = f"https://www.youtube.com/watch?v={vid}"
    if url and not url.startswith("http") and vid:
        url = f"https://www.youtube.com/watch?v={vid}"
    if not url:
        return None

    raw_title = entry.get("title") or "Sconosciuto"
    channel = entry.get("channel") or entry.get("uploader") or ""
    artist_guess, title_guess = split_artist_title(raw_title, channel)
    duration = int(entry.get("duration") or 0)
    thumb = entry.get("thumbnail") or ""
    if not thumb and vid:
        thumb = f"https://i.ytimg.com/vi/{vid}/hqdefault.jpg"

    return {
        "id": f"yt-{vid or abs(hash(url))}",
        "source": "youtube",
        "raw_title": raw_title,
        "title": title_guess,
        "artist": artist_guess,
        "album": entry.get("album") or "",
        "album_artist": artist_guess,
        "track_number": "",
        "track_total": "",
        "disc_number": "1",
        "year": str(entry.get("release_year") or "")[:4],
        "genre": "",
        "duration_sec": duration,
        "artwork_url": thumb,
        "artwork_thumb": thumb,
        "preview_url": "",
        "youtube_url": url,
        "youtube_id": vid,
        "channel": channel,
    }


def search_youtube_detailed(query: str, limit: int = 8) -> dict[str, Any]:
    """Search YouTube via yt-dlp or inspect a direct video/playlist URL with playlist metadata."""
    q = (query or "").strip()
    if not q:
        return {"items": [], "is_playlist": False, "collection_title": ""}

    url_input = is_url(q)
    opts = get_ydl_base_opts()
    opts.update(
        {
            "extract_flat": "in_playlist",
            "skip_download": True,
            "socket_timeout": 15,
            "playlistend": 200 if url_input else 40,
        }
    )

    target = q if url_input else f"ytsearch{limit}:{q}"
    yt_dlp = _get_yt_dlp()
    with yt_dlp.YoutubeDL(opts) as ydl:
        info = ydl.extract_info(target, download=False)

    if not info:
        return {"items": [], "is_playlist": False, "collection_title": ""}

    if "entries" in info and info["entries"] is not None:
        items = []
        seen_ids: dict[str, int] = {}
        for entry in info["entries"]:
            normalized = _normalize_yt_entry(entry)
            if normalized:
                base_id = normalized["id"]
                count = seen_ids.get(base_id, 0) + 1
                seen_ids[base_id] = count
                if count > 1:
                    normalized["id"] = f"{base_id}-dup{count}"
                items.append(normalized)
        return {
            "items": items,
            "is_playlist": url_input,
            "collection_title": (info.get("title") or "").strip() if url_input else "",
        }

    single = _normalize_yt_entry(info)
    return {
        "items": [single] if single else [],
        "is_playlist": False,
        "collection_title": "",
    }


def search_youtube(query: str, limit: int = 8) -> list[dict[str, Any]]:
    """Search YouTube via yt-dlp or inspect a direct YouTube/video/playlist URL."""
    return search_youtube_detailed(query, limit=limit)["items"]


def search_music(query: str, mode: str = "smart") -> dict[str, Any]:
    """Search both iTunes (for clean tags) and YouTube (for audio sources)."""
    q = (query or "").strip()
    if not q:
        return {"query": q, "is_url": False, "itunes": [], "youtube": []}

    if is_apple_music_url(q):
        extracted = extract_apple_music_url(q)
        return {
            "query": q,
            "is_url": True,
            "is_apple_music": True,
            "is_playlist": bool(extracted.get("is_playlist", False)),
            "collection_title": extracted.get("collection_title", ""),
            "itunes": extracted.get("tracks", []),
            "youtube": [],
        }

    if is_url(q):
        yt_res = search_youtube_detailed(q, limit=1)
        yt_items = yt_res["items"]
        itunes_items: list[dict[str, Any]] = []
        if len(yt_items) == 1 and not yt_res["is_playlist"]:
            guessed_query = f"{yt_items[0]['artist']} {yt_items[0]['title']}".strip()
            if guessed_query:
                try:
                    itunes_items = search_itunes(guessed_query, limit=4)
                except Exception:
                    itunes_items = []
        return {
            "query": q,
            "is_url": True,
            "is_playlist": yt_res["is_playlist"],
            "collection_title": yt_res["collection_title"],
            "itunes": itunes_items,
            "youtube": yt_items,
        }

    itunes_res: list[dict[str, Any]] = []
    youtube_res: list[dict[str, Any]] = []
    errors: list[str] = []

    def _run_itunes() -> list[dict[str, Any]]:
        if mode == "youtube":
            return []
        return search_itunes(q, limit=10)

    def _run_youtube() -> list[dict[str, Any]]:
        if mode == "itunes":
            return []
        return search_youtube(q, limit=8)

    with ThreadPoolExecutor(max_workers=2) as pool:
        f_it = pool.submit(_run_itunes)
        f_yt = pool.submit(_run_youtube)
        try:
            itunes_res = f_it.result()
        except Exception as exc:
            errors.append(f"iTunes: {exc}")
        try:
            youtube_res = f_yt.result()
        except Exception as exc:
            errors.append(f"YouTube: {exc}")

    return {
        "query": q,
        "is_url": False,
        "itunes": itunes_res,
        "youtube": youtube_res,
        "errors": errors,
    }


def _score_candidate(
    candidate: dict[str, Any],
    target_title: str,
    target_artist: str,
    target_duration: int,
) -> int:
    """Rank YouTube results so official studio audio wins over covers/remixes."""
    score = 0
    yt_title = (candidate.get("raw_title") or candidate.get("title") or "").lower()
    channel = (candidate.get("channel") or "").lower()
    req_title = (target_title or "").lower()
    req_artist = (target_artist or "").lower()

    if channel.endswith("- topic"):
        score += 55
    if "official audio" in yt_title:
        score += 45
    elif "official music video" in yt_title or "official video" in yt_title:
        score += 20
    elif "audio" in yt_title:
        score += 15

    artist_tokens = [tok for tok in re.split(r"[\s,&/]+", req_artist) if len(tok) >= 2]
    if artist_tokens and any(tok in yt_title or tok in channel for tok in artist_tokens):
        score += 20

    title_tokens = [tok for tok in re.split(r"[\s,&/()-]+", req_title) if len(tok) >= 2]
    if title_tokens:
        matches = sum(1 for tok in title_tokens if tok in yt_title)
        score += min(30, matches * 8)

    for kw in PENALTY_KEYWORDS:
        if kw in yt_title and kw not in req_title and kw not in req_artist:
            score -= 65

    dur = int(candidate.get("duration_sec") or 0)
    if dur > 900 and target_duration < 600:
        score -= 120
    elif target_duration > 0 and dur > 0:
        diff = abs(dur - target_duration)
        if diff <= 4:
            score += 50
        elif diff <= 10:
            score += 32
        elif diff <= 22:
            score += 12
        elif diff > 45:
            score -= 45

    return score


def resolve_youtube_source(
    title: str,
    artist: str = "",
    duration_sec: int = 0,
    limit: int = 6,
) -> dict[str, Any]:
    """Find and rank the best YouTube audio candidates for a given song."""
    query_parts = [p.strip() for p in (artist, title) if p and p.strip()]
    base_query = " - ".join(query_parts) if len(query_parts) > 1 else (query_parts[0] if query_parts else "")
    if not base_query:
        return {"best": None, "candidates": []}

    cache_key = (
        re.sub(r"\s+", " ", (title or "").strip().lower()),
        re.sub(r"\s+", " ", (artist or "").strip().lower()),
        int(duration_sec or 0),
        int(limit),
    )

    def _compute() -> dict[str, Any]:
        candidates = search_youtube(f"{base_query} official audio", limit=limit)
        if not candidates:
            candidates = search_youtube(base_query, limit=limit)

        scored = []
        for cand in candidates:
            cand_copy = dict(cand)
            cand_copy["match_score"] = _score_candidate(cand_copy, title, artist, duration_sec)
            scored.append(cand_copy)

        scored.sort(key=lambda x: x["match_score"], reverse=True)
        return {
            "best": scored[0] if scored else None,
            "candidates": scored,
        }

    cached = _yt_resolve_cache.get_or_load(
        cache_key,
        _compute,
        should_cache=lambda res: bool(res and res.get("best")),
    )
    return {
        "best": dict(cached["best"]) if cached.get("best") else None,
        "candidates": [dict(c) for c in cached.get("candidates", [])],
    }


def _decode_and_encode_cover_jpeg(raw_bytes: bytes, max_size: int) -> bytes | None:
    if not raw_bytes:
        return None
    with Image.open(io.BytesIO(raw_bytes)) as img:
        if img.mode in ("RGBA", "LA", "P"):
            bg = Image.new("RGB", img.size, (10, 10, 10))
            converted = img.convert("RGBA")
            bg.paste(converted, mask=converted.split()[-1])
            rgb = bg
        else:
            rgb = img.convert("RGB")

        if max(rgb.size) > max_size:
            rgb.thumbnail((max_size, max_size), Image.Resampling.LANCZOS)

        out = io.BytesIO()
        # Baseline JPEG (progressive=False) maximizes compatibility with car stereos & MP3 CD players
        rgb.save(out, format="JPEG", quality=90, optimize=True, progressive=False)
        return out.getvalue()


def _load_cover_jpeg_bytes(
    artwork_url: str = "",
    artwork_data_url: str = "",
    artwork_path: str = "",
    max_size: int = 500,
) -> bytes | None:
    """Fetch/decode cover artwork and normalize to baseline JPEG <= max_size px (singleflight cached)."""
    if artwork_data_url and artwork_data_url.startswith("data:image") and "," in artwork_data_url:
        _, b64 = artwork_data_url.split(",", 1)
        raw_bytes = base64.b64decode(b64)
        return _decode_and_encode_cover_jpeg(raw_bytes, max_size)

    if artwork_path:
        p = Path(artwork_path)
        if p.is_file():
            mtime_ns = p.stat().st_mtime_ns
            cache_key = ("path", str(p), mtime_ns, int(max_size))
            return _cover_bytes_cache.get_or_load(
                cache_key,
                lambda: _decode_and_encode_cover_jpeg(p.read_bytes(), max_size),
                should_cache=bool,
            )

    clean_url = (artwork_url or "").strip()
    if clean_url and clean_url.startswith(("http://", "https://")):
        cache_key = ("url", clean_url, int(max_size))

        def _fetch_and_encode() -> bytes | None:
            resp = _get_http_session().get(clean_url, timeout=12)
            resp.raise_for_status()
            return _decode_and_encode_cover_jpeg(resp.content, max_size)

        return _cover_bytes_cache.get_or_load(
            cache_key,
            _fetch_and_encode,
            should_cache=bool,
        )

    return None


def write_mp3_tags(
    filepath: str | Path,
    metadata: dict[str, Any],
    id3v23: bool = True,
    embed_cover: bool = True,
    cover_max_size: int = 500,
    preserve_existing_cover: bool = True,
) -> bytes | None:
    """Write complete ID3 tags and album art to an MP3 file, returning newly embedded cover JPEG bytes if any."""
    path = Path(filepath)
    if not path.is_file():
        raise FileNotFoundError(f"File MP3 non trovato: {path}")

    try:
        tags = ID3(str(path))
    except ID3NoHeaderError:
        tags = ID3()

    for frame_id in ("TIT2", "TPE1", "TALB", "TPE2", "TRCK", "TPOS", "TYER", "TDRC", "TCON", "COMM"):
        tags.delall(frame_id)

    title = (metadata.get("title") or "").strip()
    artist = (metadata.get("artist") or "").strip()
    album = (metadata.get("album") or "").strip()
    album_artist = (metadata.get("album_artist") or "").strip()
    track_number = str(metadata.get("track_number") or "").strip()
    track_total = str(metadata.get("track_total") or "").strip()
    disc_number = str(metadata.get("disc_number") or "").strip()
    year = str(metadata.get("year") or "").strip()[:4]
    genre = (metadata.get("genre") or "").strip()
    comment = (metadata.get("comment") or "").strip()

    encoding = 1 if id3v23 else 3  # UTF-16 for ID3v2.3 hardware players, UTF-8 for ID3v2.4

    if title:
        tags.add(TIT2(encoding=encoding, text=title))
    if artist:
        tags.add(TPE1(encoding=encoding, text=artist))
    if album:
        tags.add(TALB(encoding=encoding, text=album))
    if album_artist:
        tags.add(TPE2(encoding=encoding, text=album_artist))
    if track_number:
        trck_val = f"{track_number}/{track_total}" if track_total and "/" not in track_number else track_number
        tags.add(TRCK(encoding=encoding, text=trck_val))
    if disc_number:
        tags.add(TPOS(encoding=encoding, text=disc_number))
    if year:
        if id3v23:
            tags.add(TYER(encoding=encoding, text=year))
        else:
            tags.add(TDRC(encoding=encoding, text=year))
    if genre:
        tags.add(TCON(encoding=encoding, text=genre))
    if comment:
        tags.add(COMM(encoding=encoding, lang="ita", desc="", text=comment))

    clear_cover = bool(metadata.get("clear_cover"))
    embedded_cover_bytes: bytes | None = None
    if not embed_cover or clear_cover:
        tags.delall("APIC")
    else:
        art_url = str(metadata.get("artwork_url") or "")
        art_data_url = str(metadata.get("artwork_data_url") or "")
        art_path = str(metadata.get("artwork_path") or "")
        has_new_cover_source = bool(art_url or art_data_url or art_path)

        cover_bytes: bytes | None = None
        if has_new_cover_source:
            try:
                cover_bytes = _load_cover_jpeg_bytes(
                    artwork_url=art_url,
                    artwork_data_url=art_data_url,
                    artwork_path=art_path,
                    max_size=cover_max_size,
                )
            except Exception:
                cover_bytes = None

        if cover_bytes:
            tags.delall("APIC")
            tags.add(
                APIC(
                    encoding=3 if not id3v23 else 0,
                    mime="image/jpeg",
                    type=3,  # Front cover
                    desc="Cover",
                    data=cover_bytes,
                )
            )
            embedded_cover_bytes = cover_bytes
        elif not preserve_existing_cover:
            tags.delall("APIC")

    # Save with v1=2 (ID3v1 + ID3v2) for maximum car stereo & hardware CD player compatibility
    tags.save(str(path), v2_version=3 if id3v23 else 4, v1=2)
    return embedded_cover_bytes


def extract_mp3_cover_bytes(filepath: str | Path) -> bytes | None:
    """Read raw embedded front cover bytes from an MP3 file without decoding audio frames."""
    path = Path(filepath)
    if not path.is_file():
        return None
    try:
        tags = ID3(str(path))
        apics = tags.getall("APIC")
        if apics and apics[0].data:
            return bytes(apics[0].data)
    except Exception:
        pass
    return None


def read_mp3_tags(
    filepath: str | Path,
    include_artwork: bool = True,
    include_artwork_bytes: bool = False,
) -> dict[str, Any]:
    """Read ID3 tags, embedded artwork, and technical MP3 audio properties."""
    path = Path(filepath)
    if not path.is_file():
        raise FileNotFoundError(f"File MP3 non trovato: {path}")

    audio = MP3(str(path))
    info = audio.info
    tags = audio.tags

    def _first(key: str) -> str:
        if not tags or key not in tags:
            return ""
        val = tags[key]
        if hasattr(val, "text") and val.text:
            return str(val.text[0]).strip()
        return str(val).strip()

    trck_raw = _first("TRCK")
    track_number, track_total = (trck_raw.split("/", 1) + [""])[:2] if "/" in trck_raw else (trck_raw, "")
    year = _first("TYER") or _first("TDRC")
    year = year[:4] if year else ""

    comm_val = ""
    if tags:
        comms = tags.getall("COMM")
        if comms and comms[0].text:
            comm_val = str(comms[0].text[0]).strip()

    cover_data_url = ""
    cover_raw_bytes: bytes | None = None
    if tags and (include_artwork or include_artwork_bytes):
        apics = tags.getall("APIC")
        if apics and apics[0].data:
            raw = bytes(apics[0].data)
            if include_artwork_bytes:
                cover_raw_bytes = raw
            if include_artwork:
                mime = apics[0].mime or "image/jpeg"
                b64 = base64.b64encode(raw).decode("ascii")
                cover_data_url = f"data:{mime};base64,{b64}"

    id3_version = ""
    if tags and hasattr(tags, "version"):
        ver = tags.version
        id3_version = f"ID3v{ver[0]}.{ver[1]}"

    result: dict[str, Any] = {
        "filepath": str(path),
        "filename": path.name,
        "size_bytes": path.stat().st_size,
        "duration_sec": round(getattr(info, "length", 0) or 0),
        "bitrate_kbps": round((getattr(info, "bitrate", 0) or 0) / 1000),
        "sample_rate": getattr(info, "sample_rate", 0) or 0,
        "id3_version": id3_version,
        "title": _first("TIT2") or path.stem,
        "artist": _first("TPE1"),
        "album": _first("TALB"),
        "album_artist": _first("TPE2"),
        "track_number": track_number.strip(),
        "track_total": track_total.strip(),
        "disc_number": _first("TPOS"),
        "year": year,
        "genre": _first("TCON"),
        "comment": comm_val,
        "artwork_data_url": cover_data_url,
    }
    if include_artwork_bytes:
        result["artwork_bytes"] = cover_raw_bytes or b""
    return result
