"""Configuration persistence and path helpers for DiscForge."""

from __future__ import annotations

import json
import os
import re
import sys
import tempfile
import threading
from pathlib import Path
from typing import Any

try:
    import orjson as _orjson
except ImportError:  # pragma: no cover
    _orjson = None  # type: ignore[assignment]

APP_NAME = "DiscForge"
APP_VERSION = "1.0.0"
IS_FROZEN = bool(getattr(sys, "frozen", False))

if IS_FROZEN:
    APP_EXEC_DIR = Path(sys.executable).resolve().parent
    RESOURCE_DIR = Path(getattr(sys, "_MEIPASS", APP_EXEC_DIR))
    BASE_DIR = APP_EXEC_DIR
else:
    APP_EXEC_DIR = Path(__file__).resolve().parent.parent
    RESOURCE_DIR = APP_EXEC_DIR
    BASE_DIR = APP_EXEC_DIR


def _resolve_data_dir() -> Path:
    override = (os.environ.get("DISCFORGE_DATA_DIR") or "").strip()
    if override:
        return Path(override).expanduser()
    if IS_FROZEN:
        appdata = os.environ.get("APPDATA") or str(Path.home() / "AppData" / "Roaming")
        return Path(appdata) / APP_NAME
    return BASE_DIR / "data"


def configure_bundled_tools() -> None:
    """Prepend bundled bin/ directories (ffmpeg, node) to PATH when present."""
    candidates = [
        APP_EXEC_DIR / "bin",
        RESOURCE_DIR / "bin",
        BASE_DIR / "bin",
    ]
    current_path = os.environ.get("PATH", "")
    parts = [p for p in current_path.split(os.pathsep) if p]
    norm_existing = {os.path.normcase(os.path.normpath(p)) for p in parts}

    prepend: list[str] = []
    for candidate in candidates:
        if candidate.is_dir():
            c_str = str(candidate)
            c_norm = os.path.normcase(os.path.normpath(c_str))
            if c_norm not in norm_existing:
                prepend.append(c_str)
                norm_existing.add(c_norm)

    if prepend:
        os.environ["PATH"] = os.pathsep.join([*prepend, *parts])


configure_bundled_tools()

DATA_DIR = _resolve_data_dir()
FRONTEND_DIST_DIR = RESOURCE_DIR / "frontend" / "dist"
ASSETS_DIR = RESOURCE_DIR / "assets"
SETTINGS_FILE = DATA_DIR / "settings.json"
HISTORY_FILE = DATA_DIR / "history.json"
CD_PROJECT_FILE = DATA_DIR / "cd_project.json"

WINDOWS_RESERVED_NAMES = {
    "CON", "PRN", "AUX", "NUL",
    "COM1", "COM2", "COM3", "COM4", "COM5", "COM6", "COM7", "COM8", "COM9",
    "LPT1", "LPT2", "LPT3", "LPT4", "LPT5", "LPT6", "LPT7", "LPT8", "LPT9",
}

DEFAULT_SETTINGS: dict[str, Any] = {
    "output_dir": str(Path.home() / "Music" / "DiscForge"),
    "bitrate": "320",
    "sample_rate": 44100,
    "id3v23": True,
    "embed_cover": True,
    "cover_max_size": 500,
    "cd_prefix_track": True,
    "cd_capacity_mb": 700,
    "cd_max_minutes": 80,
    "cd_project_name": "Il Mio CD MP3",
    "cd_warn_long_names": True,
    "cd_max_filename_chars": 64,
    "cd_max_folder_chars": 64,
    "cd_split_folders": True,
    "cd_folder_size": 25,
    "max_concurrent_downloads": 2,
    "theme": "system",
    "language": "en",
    "sidebar_collapsed": False,
}

_settings_lock = threading.Lock()
_settings_cache: dict[str, Any] | None = None
_settings_cache_path: Path | None = None
_settings_cache_mtime_ns: int | None = None


def ensure_data_dir() -> None:
    """Create the local data directory if it does not exist."""
    DATA_DIR.mkdir(parents=True, exist_ok=True)


def loads_json(raw: bytes | str) -> Any:
    """Parse JSON bytes or string using orjson when available."""
    if _orjson is not None:
        return _orjson.loads(raw)
    if isinstance(raw, bytes):
        return json.loads(raw.decode("utf-8"))
    return json.loads(raw)


def dumps_json_bytes(data: Any, *, indent: bool = False) -> bytes:
    """Serialize data to UTF-8 JSON bytes using orjson when available."""
    if _orjson is not None:
        opts = _orjson.OPT_INDENT_2 if indent else 0
        return _orjson.dumps(data, option=opts)
    text = json.dumps(data, indent=2 if indent else None, ensure_ascii=False, separators=None if indent else (",", ":"))
    return text.encode("utf-8")


def atomic_write_bytes(path: Path, data: bytes) -> None:
    """Write bytes atomically to path using a same-directory temp file and os.replace."""
    path.parent.mkdir(parents=True, exist_ok=True)
    fd, tmp_name = tempfile.mkstemp(
        dir=str(path.parent),
        prefix=f".{path.name}.",
        suffix=".tmp",
    )
    try:
        with os.fdopen(fd, "wb") as f:
            f.write(data)
        os.replace(tmp_name, path)
    except Exception:
        try:
            os.unlink(tmp_name)
        except OSError:
            pass
        raise


def atomic_write_json(path: Path, data: Any, *, indent: bool = False) -> None:
    """Serialize data to JSON and write atomically to path."""
    atomic_write_bytes(path, dumps_json_bytes(data, indent=indent))


def read_json_file(path: Path, default: Any) -> Any:
    """Load JSON file if present, returning default on missing or corrupt data."""
    if path.exists():
        try:
            data = loads_json(path.read_bytes())
            if isinstance(data, type(default)):
                return data
        except Exception:
            pass
    return default


def sanitize_filename(name: str, max_len: int = 120) -> str:
    """Sanitize a string into a safe Windows and ISO9660/Joliet filename."""
    cleaned = re.sub(r'[<>:"/\\|?*\x00-\x1f]', "", name or "")
    cleaned = re.sub(r"\s+", " ", cleaned).strip(" .")
    if not cleaned:
        cleaned = "traccia"
    stem = cleaned.split(".")[0].upper()
    if stem in WINDOWS_RESERVED_NAMES:
        cleaned = f"_{cleaned}"
    if len(cleaned) > max_len:
        cleaned = cleaned[:max_len].rstrip(" .")
    return cleaned or "traccia"


def load_settings() -> dict[str, Any]:
    """Load persisted settings merged with defaults, using an mtime-checked memory cache."""
    global _settings_cache, _settings_cache_path, _settings_cache_mtime_ns
    ensure_data_dir()
    with _settings_lock:
        current_path = SETTINGS_FILE
        current_mtime: int | None = None
        try:
            current_mtime = current_path.stat().st_mtime_ns
        except OSError:
            current_mtime = None

        if (
            _settings_cache is not None
            and _settings_cache_path == current_path
            and _settings_cache_mtime_ns == current_mtime
        ):
            return dict(_settings_cache)

        merged = dict(DEFAULT_SETTINGS)
        if current_mtime is not None:
            try:
                raw = loads_json(current_path.read_bytes())
                if isinstance(raw, dict):
                    merged.update({k: v for k, v in raw.items() if k in DEFAULT_SETTINGS})
            except Exception:
                pass
        # Ensure output directory exists or falls back cleanly
        out_dir = Path(merged["output_dir"])
        try:
            out_dir.mkdir(parents=True, exist_ok=True)
        except Exception:
            fallback = Path.home() / "Music" / "DiscForge"
            fallback.mkdir(parents=True, exist_ok=True)
            merged["output_dir"] = str(fallback)

        _settings_cache = dict(merged)
        _settings_cache_path = current_path
        _settings_cache_mtime_ns = current_mtime
        return merged


def save_settings(updates: dict[str, Any]) -> dict[str, Any]:
    """Validate and persist updated application settings."""
    global _settings_cache, _settings_cache_path, _settings_cache_mtime_ns
    current = load_settings()
    allowed_bitrates = {"128", "192", "256", "320"}
    allowed_rates = {44100, 48000}

    with _settings_lock:
        if "output_dir" in updates and isinstance(updates["output_dir"], str):
            candidate = updates["output_dir"].strip()
            if candidate:
                Path(candidate).mkdir(parents=True, exist_ok=True)
                current["output_dir"] = str(Path(candidate))

        if "bitrate" in updates and str(updates["bitrate"]) in allowed_bitrates:
            current["bitrate"] = str(updates["bitrate"])

        if "sample_rate" in updates:
            try:
                sr = int(updates["sample_rate"])
                if sr in allowed_rates:
                    current["sample_rate"] = sr
            except (TypeError, ValueError):
                pass

        for bool_key in (
            "id3v23",
            "embed_cover",
            "cd_prefix_track",
            "cd_warn_long_names",
            "cd_split_folders",
            "sidebar_collapsed",
        ):
            if bool_key in updates:
                current[bool_key] = bool(updates[bool_key])

        if "theme" in updates and str(updates["theme"]) in {"system", "light", "dark"}:
            current["theme"] = str(updates["theme"])

        if "language" in updates and str(updates["language"]) in {"it", "en", "es", "fr", "de"}:
            current["language"] = str(updates["language"])

        if "cd_max_filename_chars" in updates:
            try:
                chars = int(updates["cd_max_filename_chars"])
                current["cd_max_filename_chars"] = max(31, min(120, chars))
            except (TypeError, ValueError):
                pass

        if "cd_max_folder_chars" in updates:
            try:
                fchars = int(updates["cd_max_folder_chars"])
                current["cd_max_folder_chars"] = max(16, min(120, fchars))
            except (TypeError, ValueError):
                pass

        if "cd_folder_size" in updates:
            try:
                fsize = int(updates["cd_folder_size"])
                current["cd_folder_size"] = max(5, min(250, fsize))
            except (TypeError, ValueError):
                pass

        if "cover_max_size" in updates:
            try:
                sz = int(updates["cover_max_size"])
                if 200 <= sz <= 1200:
                    current["cover_max_size"] = sz
            except (TypeError, ValueError):
                pass

        if "cd_capacity_mb" in updates:
            try:
                cap = int(updates["cd_capacity_mb"])
                if 100 <= cap <= 4700:
                    current["cd_capacity_mb"] = cap
            except (TypeError, ValueError):
                pass

        if "cd_max_minutes" in updates:
            try:
                mins = int(updates["cd_max_minutes"])
                if 20 <= mins <= 300:
                    current["cd_max_minutes"] = mins
            except (TypeError, ValueError):
                pass

        if "cd_project_name" in updates and isinstance(updates["cd_project_name"], str):
            name = updates["cd_project_name"].strip()
            if name:
                current["cd_project_name"] = name[:80]

        if "max_concurrent_downloads" in updates:
            try:
                conc = int(updates["max_concurrent_downloads"])
                current["max_concurrent_downloads"] = max(1, min(4, conc))
            except (TypeError, ValueError):
                pass

        ensure_data_dir()
        atomic_write_json(SETTINGS_FILE, current, indent=True)
        try:
            mtime_ns = SETTINGS_FILE.stat().st_mtime_ns
        except OSError:
            mtime_ns = None
        _settings_cache = dict(current)
        _settings_cache_path = SETTINGS_FILE
        _settings_cache_mtime_ns = mtime_ns
        return dict(current)


def reset_settings() -> dict[str, Any]:
    """Restore persisted application settings back to factory defaults."""
    global _settings_cache, _settings_cache_path, _settings_cache_mtime_ns
    defaults = dict(DEFAULT_SETTINGS)
    out_dir = Path(defaults["output_dir"])
    try:
        out_dir.mkdir(parents=True, exist_ok=True)
    except Exception:
        fallback = Path.home() / "Music" / "DiscForge"
        try:
            fallback.mkdir(parents=True, exist_ok=True)
        except Exception:
            pass
        defaults["output_dir"] = str(fallback)

    ensure_data_dir()
    with _settings_lock:
        atomic_write_json(SETTINGS_FILE, defaults, indent=True)
        try:
            mtime_ns = SETTINGS_FILE.stat().st_mtime_ns
        except OSError:
            mtime_ns = None
        _settings_cache = dict(defaults)
        _settings_cache_path = SETTINGS_FILE
        _settings_cache_mtime_ns = mtime_ns
        return dict(defaults)

