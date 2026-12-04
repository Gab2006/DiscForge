"""Disk-backed cover artwork cache (Cover Vault) for DiscForge."""

from __future__ import annotations

import base64
import hashlib
import re
from pathlib import Path
from typing import Any

from . import config as config_module

VALID_COVER_NAME_RE = re.compile(r"^[a-f0-9]{16,64}\.jpg$")
_ensured_dirs: set[str] = set()


def get_covers_dir() -> Path:
    """Return the active covers cache directory derived from config.DATA_DIR."""
    return config_module.DATA_DIR / "covers"


def ensure_covers_dir() -> Path:
    """Create the covers cache directory if needed."""
    covers_dir = get_covers_dir()
    key = str(covers_dir)
    if key not in _ensured_dirs or not covers_dir.exists():
        covers_dir.mkdir(parents=True, exist_ok=True)
        _ensured_dirs.add(key)
    return covers_dir


def is_valid_cover_filename(filename: str) -> bool:
    """Return True if filename is a safe SHA-prefix cover image name."""
    return bool(VALID_COVER_NAME_RE.match(filename or ""))


def cover_url_for_hash(cover_hash: str) -> str:
    """Build the local HTTP cache URL for a cover hash."""
    return f"/api/covers/{cover_hash}.jpg"


def detect_image_mime(raw_bytes: bytes) -> str:
    """Detect common image MIME types from magic bytes."""
    if raw_bytes.startswith(b"\x89PNG\r\n\x1a\n"):
        return "image/png"
    if raw_bytes[:4] == b"RIFF" and raw_bytes[8:12] == b"WEBP":
        return "image/webp"
    return "image/jpeg"


def store_cover_bytes(raw_bytes: bytes) -> tuple[str, str]:
    """Deduplicate and store raw cover image bytes on disk, returning (hash, cache_url)."""
    if not raw_bytes:
        return "", ""
    cover_hash = hashlib.sha256(raw_bytes).hexdigest()[:24]
    covers_dir = ensure_covers_dir()
    target = covers_dir / f"{cover_hash}.jpg"
    if not target.is_file():
        config_module.atomic_write_bytes(target, raw_bytes)
    return cover_hash, cover_url_for_hash(cover_hash)


def decode_data_url_bytes(data_url: str) -> bytes | None:
    """Decode a base64 image data URL into raw bytes."""
    if not data_url or not data_url.startswith("data:image") or "," not in data_url:
        return None
    _, b64 = data_url.split(",", 1)
    try:
        return base64.b64decode(b64)
    except Exception:
        return None


def store_cover_data_url(data_url: str) -> tuple[str, str]:
    """Persist an inline data URL cover into the Cover Vault."""
    raw_bytes = decode_data_url_bytes(data_url)
    if not raw_bytes:
        return "", ""
    return store_cover_bytes(raw_bytes)


def get_cover_file_path(filename: str) -> Path | None:
    """Resolve a validated cover filename to disk if it exists."""
    if not is_valid_cover_filename(filename):
        return None
    path = get_covers_dir() / filename
    return path if path.is_file() else None


def migrate_records_covers(records: list[dict[str, Any]]) -> bool:
    """Extract inline base64 artwork_data_url fields into Cover Vault files."""
    changed = False
    for rec in records:
        if not isinstance(rec, dict):
            continue
        data_url = str(rec.get("artwork_data_url") or "")
        if data_url:
            cover_hash, cache_url = store_cover_data_url(data_url)
            if cover_hash:
                rec["artwork_hash"] = cover_hash
                rec["artwork_cache_url"] = cache_url
            rec.pop("artwork_data_url", None)
            changed = True
        elif "artwork_data_url" in rec and rec["artwork_data_url"] == "":
            rec.pop("artwork_data_url", None)
            changed = True
    return changed


def gc_unused_covers(referenced_hashes: set[str]) -> int:
    """Delete cached cover files no longer referenced by any record."""
    covers_dir = get_covers_dir()
    if not covers_dir.exists():
        return 0
    removed = 0
    for item in covers_dir.iterdir():
        if not item.is_file() or not is_valid_cover_filename(item.name):
            continue
        stem = item.stem
        if stem not in referenced_hashes:
            try:
                item.unlink()
                removed += 1
            except OSError:
                pass
    return removed


def clear_all_covers() -> int:
    """Delete all cached cover artwork files from the Cover Vault."""
    covers_dir = get_covers_dir()
    if not covers_dir.exists():
        return 0
    removed = 0
    for item in covers_dir.iterdir():
        if not item.is_file():
            continue
        try:
            item.unlink()
            removed += 1
        except OSError:
            pass
    return removed

