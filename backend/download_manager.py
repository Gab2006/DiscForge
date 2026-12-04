"""Background MP3 download queue, live progress tracking, and CD project management."""

from __future__ import annotations

import atexit
import queue
import re
import shutil
import subprocess
import tempfile
import threading
import time
import uuid
import weakref
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from typing import Any

from .config import (
    CD_PROJECT_FILE,
    HISTORY_FILE,
    atomic_write_json,
    ensure_data_dir,
    load_settings,
    read_json_file,
    reset_settings,
    sanitize_filename,
)
from .cover_store import (
    clear_all_covers,
    gc_unused_covers,
    get_covers_dir,
    migrate_records_covers,
    store_cover_bytes,
    store_cover_data_url,
)
from .duplicates import (
    ACTIVE_JOB_STATUSES,
    SongDuplicateIndex,
    _song_fields,
    are_songs_duplicate,
    extract_youtube_id,
    find_duplicate_match,
)
from .metadata_service import (
    clear_metadata_caches,
    extract_mp3_cover_bytes,
    get_ydl_base_opts,
    read_mp3_tags,
    resolve_youtube_source,
    write_mp3_tags,
)


def _unique_destination(directory: Path, stem: str, ext: str = ".mp3") -> Path:
    """Return a non-colliding file path in directory."""
    candidate = directory / f"{stem}{ext}"
    if not candidate.exists():
        return candidate
    idx = 2
    while True:
        candidate = directory / f"{stem} ({idx}){ext}"
        if not candidate.exists():
            return candidate
        idx += 1


class _DynamicGate:
    """Thread-safe resizable concurrency gate supporting live limit updates and cancellation."""

    def __init__(self, limit: int) -> None:
        self._cond = threading.Condition()
        self._limit = max(1, int(limit))
        self._active = 0

    @property
    def limit(self) -> int:
        with self._cond:
            return self._limit

    def set_limit(self, new_limit: int) -> None:
        with self._cond:
            self._limit = max(1, int(new_limit))
            self._cond.notify_all()

    def notify(self) -> None:
        with self._cond:
            self._cond.notify_all()

    def acquire(self, cancel_ev: threading.Event | None = None, poll_sec: float = 0.2) -> bool:
        with self._cond:
            while self._active >= self._limit:
                if cancel_ev is not None and cancel_ev.is_set():
                    return False
                self._cond.wait(timeout=poll_sec)
            if cancel_ev is not None and cancel_ev.is_set():
                return False
            self._active += 1
            return True

    def release(self) -> None:
        with self._cond:
            if self._active > 0:
                self._active -= 1
            self._cond.notify_all()


class DownloadManager:
    """Thread-safe queue manager for MP3 downloads, tags, and CD project tracks."""

    _CD_STAT_TTL_SEC = 5.0

    def __init__(self) -> None:
        ensure_data_dir()
        self._lock = threading.RLock()
        self._persist_lock = threading.Lock()
        self._cd_io_lock = threading.Lock()
        self._jobs: dict[str, dict[str, Any]] = {}
        self._job_order: list[str] = []
        self._cancel_events: dict[str, threading.Event] = {}
        self._subscribers: list[queue.Queue[dict[str, Any]]] = []
        self._history: list[dict[str, Any]] = self._load_json(HISTORY_FILE, [])
        self._cd_tracks: list[dict[str, Any]] = self._load_json(CD_PROJECT_FILE, [])
        self._cd_last_stat_at = 0.0
        self._history_dirty = False
        self._cd_dirty = False
        self._history_ver = 0
        self._cd_ver = 0
        self._history_persisted_ver = 0
        self._cd_persisted_ver = 0
        self._reset_epoch = 0
        self._save_timer: threading.Timer | None = None
        self._dir_mtimes_cache: dict[str, int | None] = {}
        self._stop_watcher = threading.Event()

        hist_migrated = migrate_records_covers(self._history)
        cd_migrated = migrate_records_covers(self._cd_tracks)
        hist_pruned = self._prune_missing_history_startup()
        self._refresh_cd_tracks_status_unlocked(force=True)
        if hist_migrated or hist_pruned:
            self._write_history_now(list(self._history))
            if hist_pruned:
                gc_unused_covers(self._collect_cover_refs_unlocked())
        if cd_migrated:
            self._write_cd_now(list(self._cd_tracks))

        settings = load_settings()
        max_conc = max(1, min(4, int(settings.get("max_concurrent_downloads", 2))))
        self._resolve_gate = _DynamicGate(4)
        self._download_gate = _DynamicGate(max_conc)
        self._convert_gate = _DynamicGate(3)
        self._executor = ThreadPoolExecutor(
            max_workers=6,
            thread_name_prefix="discforge-dl",
        )
        self._watcher_thread = threading.Thread(
            target=self._fs_watch_loop,
            name="discforge-fs-watch",
            daemon=True,
        )
        self._watcher_thread.start()

        self_ref = weakref.ref(self)

        def _on_exit() -> None:
            mgr = self_ref()
            if mgr is not None:
                mgr._stop_watcher.set()
                mgr.flush()

        atexit.register(_on_exit)

    def update_concurrency(self, max_concurrent: int) -> None:
        """Dynamically adjust the maximum simultaneous active downloads without restarting."""
        clamped = max(1, min(4, int(max_concurrent)))
        self._download_gate.set_limit(clamped)

    @staticmethod
    def _load_json(path: Path, default: Any) -> Any:
        return read_json_file(path, default)

    @staticmethod
    def _write_history_now(snapshot: list[dict[str, Any]]) -> None:
        ensure_data_dir()
        atomic_write_json(HISTORY_FILE, snapshot, indent=False)

    @staticmethod
    def _write_cd_now(snapshot: list[dict[str, Any]]) -> None:
        ensure_data_dir()
        atomic_write_json(CD_PROJECT_FILE, snapshot, indent=False)

    def _schedule_persist_unlocked(self, delay_sec: float = 0.25) -> None:
        if self._save_timer is not None:
            self._save_timer.cancel()
        self._save_timer = threading.Timer(delay_sec, self.flush)
        self._save_timer.daemon = True
        self._save_timer.start()

    def _persist_snapshots(
        self,
        hist_pair: tuple[int, list[dict[str, Any]]] | None,
        cd_pair: tuple[int, list[dict[str, Any]]] | None,
    ) -> None:
        if hist_pair is None and cd_pair is None:
            return
        with self._persist_lock:
            if hist_pair is not None:
                h_ver, h_snap = hist_pair
                if h_ver > self._history_persisted_ver:
                    self._write_history_now(h_snap)
                    self._history_persisted_ver = h_ver
            if cd_pair is not None:
                c_ver, c_snap = cd_pair
                if c_ver > self._cd_persisted_ver:
                    self._write_cd_now(c_snap)
                    self._cd_persisted_ver = c_ver

    def _save_history(self, *, immediate: bool = True) -> None:
        hist_pair: tuple[int, list[dict[str, Any]]] | None = None
        with self._lock:
            self._history_ver += 1
            self._history_dirty = True
            if not immediate:
                self._schedule_persist_unlocked()
                return
            hist_pair = (self._history_ver, list(self._history))
            self._history_dirty = False
        self._persist_snapshots(hist_pair, None)

    def _save_cd_project(self, *, immediate: bool = True) -> None:
        cd_pair: tuple[int, list[dict[str, Any]]] | None = None
        with self._lock:
            self._cd_ver += 1
            self._cd_dirty = True
            if not immediate:
                self._schedule_persist_unlocked()
                return
            cd_pair = (self._cd_ver, [dict(t) for t in self._cd_tracks])
            self._cd_dirty = False
        self._persist_snapshots(None, cd_pair)

    def flush(self) -> None:
        """Synchronously flush any pending deferred persistence writes to disk without lock inversion."""
        hist_pair: tuple[int, list[dict[str, Any]]] | None = None
        cd_pair: tuple[int, list[dict[str, Any]]] | None = None
        with self._lock:
            if self._save_timer is not None:
                self._save_timer.cancel()
                self._save_timer = None
            if self._history_dirty:
                hist_pair = (self._history_ver, list(self._history))
                self._history_dirty = False
            if self._cd_dirty:
                cd_pair = (self._cd_ver, [dict(t) for t in self._cd_tracks])
                self._cd_dirty = False
        self._persist_snapshots(hist_pair, cd_pair)

    def _collect_cover_refs_unlocked(self) -> set[str]:
        refs: set[str] = set()
        for item in self._history:
            h = str(item.get("artwork_hash") or "")
            if h:
                refs.add(h)
        for tr in self._cd_tracks:
            h = str(tr.get("artwork_hash") or "")
            if h:
                refs.add(h)
        for job in self._jobs.values():
            meta = job.get("metadata") or {}
            h = str(meta.get("artwork_hash") or "")
            if h:
                refs.add(h)
        return refs

    @staticmethod
    def _extract_cover_refs(inspected: dict[str, Any]) -> tuple[str, str]:
        cover_bytes = inspected.get("artwork_bytes")
        if isinstance(cover_bytes, (bytes, bytearray)) and cover_bytes:
            return store_cover_bytes(bytes(cover_bytes))
        data_url = str(inspected.get("artwork_data_url") or "")
        if data_url:
            return store_cover_data_url(data_url)
        return str(inspected.get("artwork_hash") or ""), str(inspected.get("artwork_cache_url") or "")

    @staticmethod
    def _slim_job(job: dict[str, Any]) -> dict[str, Any]:
        out = dict(job)
        meta = job.get("metadata")
        if isinstance(meta, dict) and meta.get("artwork_data_url"):
            slim_meta = dict(meta)
            slim_meta.pop("artwork_data_url", None)
            out["metadata"] = slim_meta
        return out

    def subscribe(self) -> queue.Queue[dict[str, Any]]:
        """Subscribe to real-time state updates."""
        q: queue.Queue[dict[str, Any]] = queue.Queue(maxsize=100)
        with self._lock:
            self._subscribers.append(q)
        return q

    def unsubscribe(self, q: queue.Queue[dict[str, Any]]) -> None:
        """Remove an SSE subscriber queue."""
        with self._lock:
            if q in self._subscribers:
                self._subscribers.remove(q)

    def _broadcast_event(self, event_type: str, data: dict[str, Any]) -> None:
        payload = {"type": event_type, "data": data}
        with self._lock:
            subs = list(self._subscribers)
        if not subs:
            return
        dead: list[queue.Queue[dict[str, Any]]] = []
        for q in subs:
            try:
                q.put_nowait(payload)
            except queue.Full:
                try:
                    while True:
                        q.get_nowait()
                except queue.Empty:
                    pass
                try:
                    q.put_nowait({"type": "state", "data": self.get_state()})
                except Exception:
                    dead.append(q)
        if dead:
            with self._lock:
                for q in dead:
                    if q in self._subscribers:
                        self._subscribers.remove(q)

    def _broadcast(self, event_type: str = "state") -> None:
        self._broadcast_event(event_type, self.get_state())

    def _refresh_cd_tracks_status_unlocked(self, *, force: bool = False) -> None:
        now = time.monotonic()
        if not force and (now - self._cd_last_stat_at) < self._CD_STAT_TTL_SEC:
            return
        for track in self._cd_tracks:
            self._refresh_track_file_status(track)
        self._cd_last_stat_at = now

    def _build_cd_project_unlocked(self, *, refresh_files: bool = False) -> dict[str, Any]:
        self._refresh_cd_tracks_status_unlocked(force=refresh_files)
        cd_tracks = [dict(t) for t in self._cd_tracks]
        total_bytes = sum(int(t.get("size_bytes") or 0) for t in cd_tracks)
        total_duration = sum(int(t.get("duration_sec") or 0) for t in cd_tracks)
        return {
            "tracks": cd_tracks,
            "track_count": len(cd_tracks),
            "total_bytes": total_bytes,
            "total_duration_sec": total_duration,
        }

    def _build_jobs_list_unlocked(self) -> list[dict[str, Any]]:
        return [self._slim_job(self._jobs[jid]) for jid in reversed(self._job_order) if jid in self._jobs]

    def get_state(self, *, refresh_files: bool = False) -> dict[str, Any]:
        """Return full synchronized state for queue, history, and CD project."""
        if refresh_files:
            self.sync_library_with_disk(force=True, save=True, broadcast=False)
        with self._lock:
            return {
                "jobs": self._build_jobs_list_unlocked(),
                "history": [dict(h) for h in self._history],
                "cd_project": self._build_cd_project_unlocked(refresh_files=refresh_files),
            }

    def _prune_missing_history_startup(self) -> bool:
        """Remove history entries loaded from disk whose MP3 files no longer exist."""
        kept: list[dict[str, Any]] = []
        pruned = False
        for item in self._history:
            fp = str(item.get("filepath") or "").strip()
            if fp and Path(fp).is_file():
                kept.append(item)
            else:
                pruned = True
        if pruned:
            self._history = kept
        return pruned

    def _fs_watch_loop(self) -> None:
        """Low-overhead polling loop detecting deletions in tracked MP3 directories."""
        while not self._stop_watcher.wait(timeout=1.5):
            try:
                with self._lock:
                    has_clients = bool(self._subscribers)
                    has_history = bool(self._history)
                if not has_clients or not has_history:
                    continue
                self.sync_library_with_disk(force=False, save=True, broadcast=True)
            except Exception:
                pass

    def sync_library_with_disk(
        self,
        *,
        force: bool = False,
        save: bool = True,
        broadcast: bool = True,
    ) -> dict[str, Any]:
        """Remove history items whose MP3 files were deleted from disk and notify clients."""
        output_dir = str(load_settings().get("output_dir") or "").strip()
        with self._cd_io_lock:
            with self._lock:
                snapshot = [(str(h.get("id") or ""), str(h.get("filepath") or "").strip()) for h in self._history]

            if not snapshot:
                self._dir_mtimes_cache.clear()
                return {"removed_count": 0, "history": []}

            watched_dirs: set[str] = set()
            if output_dir:
                watched_dirs.add(output_dir)
            for _, fp in snapshot:
                if fp:
                    watched_dirs.add(str(Path(fp).parent))

            current_mtimes: dict[str, int | None] = {}
            dirs_changed = force or not self._dir_mtimes_cache
            for d in watched_dirs:
                try:
                    mtime: int | None = Path(d).stat().st_mtime_ns
                except OSError:
                    mtime = None
                current_mtimes[d] = mtime
                if self._dir_mtimes_cache.get(d) != mtime:
                    dirs_changed = True

            self._dir_mtimes_cache = current_mtimes
            if not dirs_changed:
                with self._lock:
                    return {"removed_count": 0, "history": [dict(h) for h in self._history]}

            missing_ids: set[str] = set()
            for item_id, fp in snapshot:
                if not fp or not Path(fp).is_file():
                    missing_ids.add(item_id)

            cover_refs: set[str] | None = None
            cd_changed = False
            cd_payload: dict[str, Any] | None = None
            with self._lock:
                if missing_ids:
                    before_len = len(self._history)
                    self._history = [h for h in self._history if str(h.get("id") or "") not in missing_ids]
                    removed_count = before_len - len(self._history)
                    if removed_count > 0:
                        cover_refs = self._collect_cover_refs_unlocked()
                        for tr in self._cd_tracks:
                            was_exists = tr.get("file_exists")
                            self._refresh_track_file_status(tr)
                            if tr.get("file_exists") != was_exists:
                                cd_changed = True
                        if cd_changed and broadcast and self._subscribers:
                            cd_payload = self._build_cd_project_unlocked(refresh_files=False)
                else:
                    removed_count = 0
                history_payload = [dict(h) for h in self._history]

        if removed_count > 0:
            if save:
                self._save_history(immediate=False)
                if cover_refs is not None:
                    gc_unused_covers(cover_refs)
            if broadcast:
                self._broadcast_event("history_updated", {"history": history_payload})
                if cd_changed and cd_payload is not None:
                    self._broadcast_event("cd_updated", {"cd_project": cd_payload})

        return {"removed_count": removed_count, "history": history_payload}

    @staticmethod
    def _refresh_track_file_status(track: dict[str, Any]) -> dict[str, Any]:
        fp = track.get("filepath") or ""
        p = Path(fp) if fp else None
        exists = bool(p and p.is_file())
        track["file_exists"] = exists
        if exists and p is not None:
            track["size_bytes"] = p.stat().st_size
            track["filename"] = p.name
        return track

    def enqueue_checked(self, items: list[dict[str, Any]]) -> dict[str, Any]:
        """Add non-duplicate tracks to the download queue and report skipped duplicates."""
        settings = load_settings()
        created: list[dict[str, Any]] = []
        skipped: list[dict[str, Any]] = []

        with self._lock:
            active_jobs = [
                j for j in self._jobs.values() if j.get("status") in ACTIVE_JOB_STATUSES
            ]
            cd_idx = SongDuplicateIndex(self._cd_tracks)
            queue_idx = SongDuplicateIndex(active_jobs)
            batch_idx = SongDuplicateIndex()

            for raw in items:
                raw_art_data_url = (raw.get("artwork_data_url") or "").strip()
                art_hash = str(raw.get("artwork_hash") or "").strip()
                art_cache_url = str(raw.get("artwork_cache_url") or "").strip()
                art_path = (raw.get("artwork_path") or "").strip()

                if raw_art_data_url and not art_path:
                    h, curl = store_cover_data_url(raw_art_data_url)
                    if h:
                        art_hash = h
                        art_cache_url = curl
                        art_path = str(get_covers_dir() / f"{h}.jpg")
                        raw_art_data_url = ""

                meta: dict[str, Any] = {
                    "title": (raw.get("title") or "Traccia Sconosciuta").strip(),
                    "artist": (raw.get("artist") or "").strip(),
                    "album": (raw.get("album") or "").strip(),
                    "album_artist": (raw.get("album_artist") or raw.get("artist") or "").strip(),
                    "track_number": str(raw.get("track_number") or "").strip(),
                    "track_total": str(raw.get("track_total") or "").strip(),
                    "disc_number": str(raw.get("disc_number") or "1").strip(),
                    "year": str(raw.get("year") or "").strip()[:4],
                    "genre": (raw.get("genre") or "").strip(),
                    "comment": (raw.get("comment") or "").strip(),
                    "artwork_url": (raw.get("artwork_url") or "").strip(),
                    "artwork_path": art_path,
                    "artwork_hash": art_hash,
                    "artwork_cache_url": art_cache_url,
                    "duration_sec": int(raw.get("duration_sec") or 0),
                }
                if raw_art_data_url:
                    meta["artwork_data_url"] = raw_art_data_url

                yt_url = (raw.get("youtube_url") or "").strip()
                probe = {
                    "title": meta["title"],
                    "artist": meta["artist"],
                    "youtube_url": yt_url,
                    "youtube_id": str(raw.get("youtube_id") or "").strip(),
                    "raw_title": str(raw.get("raw_title") or "").strip(),
                    "channel": str(raw.get("channel") or "").strip(),
                    "source": str(raw.get("source") or "").strip(),
                }
                probe_fields = _song_fields(probe)

                dup: dict[str, str] | None = None
                prev = batch_idx.find_match(probe, probe_fields)
                if prev is not None:
                    dup = {
                        "reason": "duplicate_in_batch",
                        "matched_id": "",
                        "matched_title": str(prev.get("title") or ""),
                        "matched_artist": str(prev.get("artist") or ""),
                    }
                else:
                    cd_match = cd_idx.find_match(probe, probe_fields)
                    if cd_match is not None:
                        dup = {
                            "reason": "in_playlist",
                            "matched_id": str(cd_match.get("id") or ""),
                            "matched_title": str(cd_match.get("title") or cd_match.get("filename") or ""),
                            "matched_artist": str(cd_match.get("artist") or ""),
                        }
                    else:
                        q_match = queue_idx.find_match(probe, probe_fields)
                        if q_match is not None:
                            q_meta = q_match.get("metadata") if isinstance(q_match.get("metadata"), dict) else {}
                            dup = {
                                "reason": "in_queue",
                                "matched_id": str(q_match.get("id") or ""),
                                "matched_title": str(q_meta.get("title") or ""),
                                "matched_artist": str(q_meta.get("artist") or ""),
                            }

                if dup:
                    skipped.append(
                        {
                            "title": meta["title"],
                            "artist": meta["artist"],
                            "reason": dup["reason"],
                            "matched_title": dup["matched_title"],
                            "matched_artist": dup["matched_artist"],
                        }
                    )
                    continue

                job_id = str(uuid.uuid4())[:12]
                job = {
                    "id": job_id,
                    "status": "queued",
                    "stage_label": "In coda",
                    "progress": 0.0,
                    "speed": "",
                    "eta": "",
                    "error": "",
                    "youtube_url": yt_url,
                    "output_dir": (raw.get("output_dir") or settings["output_dir"]).strip(),
                    "add_to_cd": bool(raw.get("add_to_cd", True)),
                    "filepath": "",
                    "filename": "",
                    "size_bytes": 0,
                    "created_at": time.time(),
                    "metadata": meta,
                }

                self._jobs[job_id] = job
                self._job_order.append(job_id)
                self._cancel_events[job_id] = threading.Event()
                created.append(self._slim_job(job))
                batch_idx.add(probe, probe_fields)
                self._executor.submit(self._process_job, job_id)

            jobs_payload = self._build_jobs_list_unlocked() if created else None

        if jobs_payload is not None:
            self._broadcast_event("jobs_sync", {"jobs": jobs_payload})
        return {
            "jobs": created,
            "skipped_duplicates": skipped,
            "skipped_count": len(skipped),
        }

    def enqueue(self, items: list[dict[str, Any]]) -> list[dict[str, Any]]:
        """Add one or more non-duplicate tracks to the download queue."""
        return self.enqueue_checked(items)["jobs"]

    def cancel_job(self, job_id: str) -> bool:
        """Request cancellation of a queued or active job."""
        cancelled_job: dict[str, Any] | None = None
        with self._lock:
            if job_id not in self._jobs:
                return False
            ev = self._cancel_events.get(job_id)
            if ev:
                ev.set()
            job = self._jobs[job_id]
            if job["status"] == "queued":
                job["status"] = "cancelled"
                job["stage_label"] = "Annullato"
                cancelled_job = self._slim_job(job)
        self._resolve_gate.notify()
        self._download_gate.notify()
        self._convert_gate.notify()
        if cancelled_job is not None:
            self._broadcast_event("job_update", {"job": cancelled_job})
        return True

    def retry_job_detailed(self, job_id: str) -> dict[str, Any]:
        """Re-enqueue a failed or cancelled job, reporting if it is already a duplicate."""
        with self._lock:
            job = self._jobs.get(job_id)
            if not job:
                return {"found": False, "job": None, "duplicate": False}
            payload = {
                **job["metadata"],
                "youtube_url": job["youtube_url"],
                "output_dir": job["output_dir"],
                "add_to_cd": job["add_to_cd"],
            }
        result = self.enqueue_checked([payload])
        if not result["jobs"]:
            return {"found": True, "job": None, "duplicate": True}
        return {"found": True, "job": result["jobs"][0], "duplicate": False}

    def retry_job(self, job_id: str) -> dict[str, Any] | None:
        """Re-enqueue a failed or cancelled job if not already in playlist or active queue."""
        return self.retry_job_detailed(job_id)["job"]

    def clear_finished_jobs(self) -> None:
        """Remove completed, cancelled, and errored jobs from the active queue panel."""
        with self._lock:
            keep = [jid for jid in self._job_order if self._jobs.get(jid, {}).get("status") in ACTIVE_JOB_STATUSES]
            for jid in list(self._jobs.keys()):
                if jid not in keep:
                    del self._jobs[jid]
                    self._cancel_events.pop(jid, None)
            self._job_order = keep
            jobs_payload = self._build_jobs_list_unlocked()
        self._broadcast_event("jobs_sync", {"jobs": jobs_payload})

    def _update_job(self, job_id: str, *, broadcast_mode: str = "job_update", **fields: Any) -> None:
        slim_job: dict[str, Any] | None = None
        progress_payload: dict[str, Any] | None = None
        with self._lock:
            job = self._jobs.get(job_id)
            if job is None:
                return
            job.update(fields)
            if broadcast_mode == "job_progress":
                progress_payload = {
                    "id": job_id,
                    "status": job.get("status"),
                    "stage_label": job.get("stage_label"),
                    "progress": job.get("progress"),
                    "speed": job.get("speed"),
                    "eta": job.get("eta"),
                }
            else:
                slim_job = self._slim_job(job)

        if progress_payload is not None:
            self._broadcast_event("job_progress", progress_payload)
        elif slim_job is not None:
            self._broadcast_event("job_update", {"job": slim_job})

    def _build_filename_stem(self, meta: dict[str, Any], settings: dict[str, Any], cd_index: int | None = None) -> str:
        artist = meta.get("artist") or ""
        title = meta.get("title") or "Traccia"
        base = f"{artist} - {title}" if artist else title
        if settings.get("cd_prefix_track", True):
            track_str = str(cd_index) if cd_index is not None else str(meta.get("track_number") or "").split("/")[0].strip()
            if track_str.isdigit():
                base = f"{int(track_str):02d} - {base}"
        return sanitize_filename(base)

    @staticmethod
    def _transcode_audio_to_mp3(
        raw_audio: Path,
        target_mp3: Path,
        bitrate: str,
        sample_rate: int,
        cancel_ev: threading.Event | None = None,
    ) -> None:
        """Convert downloaded source audio to CBR MP3 using FFmpeg without blocking network slots."""
        cmd = [
            "ffmpeg",
            "-y",
            "-nostdin",
            "-loglevel",
            "error",
            "-i",
            str(raw_audio),
            "-vn",
            "-ar",
            str(sample_rate),
            "-ac",
            "2",
            "-c:a",
            "libmp3lame",
            "-b:a",
            f"{bitrate}k",
            "-threads",
            "0",
            str(target_mp3),
        ]
        creationflags = getattr(subprocess, "CREATE_NO_WINDOW", 0)
        try:
            with subprocess.Popen(
                cmd,
                stdout=subprocess.DEVNULL,
                stderr=subprocess.PIPE,
                creationflags=creationflags,
            ) as proc:
                while True:
                    ret = proc.poll()
                    if ret is not None:
                        break
                    if cancel_ev is not None:
                        if cancel_ev.wait(timeout=0.1):
                            proc.terminate()
                            try:
                                proc.wait(timeout=3)
                            except subprocess.TimeoutExpired:
                                proc.kill()
                            raise RuntimeError("__CANCELLED__")
                    else:
                        time.sleep(0.1)

                stderr_bytes = proc.stderr.read() if proc.stderr else b""
        except FileNotFoundError as exc:
            raise RuntimeError("Conversione MP3 non riuscita (verifica FFmpeg nel PATH).") from exc

        if ret != 0 or not target_mp3.is_file():
            err_msg = stderr_bytes.decode("utf-8", errors="replace").strip()
            raise RuntimeError(err_msg or "Conversione MP3 non riuscita (verifica FFmpeg).")

    def _process_job(self, job_id: str) -> None:
        import yt_dlp

        cancel_ev = self._cancel_events.get(job_id)
        temp_dir = Path(tempfile.mkdtemp(prefix="discforge_"))
        last_emit = 0.0

        try:
            with self._lock:
                reset_epoch = self._reset_epoch
                raw_job = self._jobs.get(job_id)
                if raw_job is None:
                    return
                job = dict(raw_job)
            if cancel_ev and cancel_ev.is_set():
                self._update_job(job_id, status="cancelled", stage_label="Annullato")
                return

            settings = load_settings()
            meta = dict(job["metadata"])
            yt_url = job["youtube_url"]

            # 1. Stage Resolve: find YouTube source in parallel without holding download slots
            if not yt_url:
                if not self._resolve_gate.acquire(cancel_ev):
                    self._update_job(job_id, status="cancelled", stage_label="Annullato")
                    return
                try:
                    self._update_job(job_id, status="resolving", stage_label="Ricerca sorgente audio...", progress=5.0)
                    resolved = resolve_youtube_source(
                        title=meta.get("title", ""),
                        artist=meta.get("artist", ""),
                        duration_sec=int(meta.get("duration_sec") or 0),
                    )
                finally:
                    self._resolve_gate.release()

                best = resolved.get("best")
                if not best or not best.get("youtube_url"):
                    raise RuntimeError("Nessuna sorgente audio trovata su YouTube per questo brano.")
                yt_url = best["youtube_url"]
                if not meta.get("duration_sec") and best.get("duration_sec"):
                    meta["duration_sec"] = int(best["duration_sec"])
                if not meta.get("artwork_url") and best.get("artwork_url"):
                    meta["artwork_url"] = best["artwork_url"]
                with self._lock:
                    if self._reset_epoch != reset_epoch or job_id not in self._jobs:
                        raise yt_dlp.utils.DownloadCancelled("Annullato dal ripristino")
                    self._jobs[job_id]["youtube_url"] = yt_url
                    self._jobs[job_id]["metadata"] = meta

            if cancel_ev and cancel_ev.is_set():
                self._update_job(job_id, status="cancelled", stage_label="Annullato")
                return

            # 2. Stage Download: acquire dynamic download gate (only network transfer holds this slot)
            bitrate = str(settings.get("bitrate", "320"))
            sample_rate = int(settings.get("sample_rate", 44100))

            if not self._download_gate.acquire(cancel_ev):
                self._update_job(job_id, status="cancelled", stage_label="Annullato")
                return

            raw_audio: Path | None = None
            try:
                self._update_job(job_id, status="downloading", stage_label="Download audio...", progress=10.0)

                def _progress_hook(d: dict[str, Any]) -> None:
                    nonlocal last_emit
                    if cancel_ev and cancel_ev.is_set():
                        raise yt_dlp.utils.DownloadCancelled("Annullato dall'utente")

                    st = d.get("status")
                    if st == "downloading":
                        total = d.get("total_bytes") or d.get("total_bytes_estimate") or 0
                        downloaded = d.get("downloaded_bytes") or 0
                        pct = (downloaded / total * 70.0) + 10.0 if total else 35.0
                        speed = d.get("_speed_str") or ""
                        eta = d.get("_eta_str") or ""
                        now = time.monotonic()
                        if now - last_emit >= 0.25:
                            last_emit = now
                            self._update_job(
                                job_id,
                                broadcast_mode="job_progress",
                                status="downloading",
                                stage_label="Download audio...",
                                progress=round(min(80.0, pct), 1),
                                speed=speed.strip(),
                                eta=eta.strip(),
                            )

                ydl_opts = get_ydl_base_opts()
                ydl_opts.update(
                    {
                        "format": "bestaudio[acodec!=none]/bestaudio/best",
                        "outtmpl": str(temp_dir / "%(id)s.%(ext)s"),
                        "noplaylist": True,
                        "concurrent_fragment_downloads": 4,
                        "socket_timeout": 15,
                        "retries": 2,
                        "fragment_retries": 3,
                        "progress_hooks": [_progress_hook],
                    }
                )

                with yt_dlp.YoutubeDL(ydl_opts) as ydl:
                    info = ydl.extract_info(yt_url, download=True)
                    if not meta.get("duration_sec") and info and info.get("duration"):
                        meta["duration_sec"] = int(info["duration"])
                    if info:
                        prepared = ydl.prepare_filename(info)
                        if prepared and Path(prepared).is_file():
                            raw_audio = Path(prepared)

                if raw_audio is None:
                    candidates = [p for p in temp_dir.iterdir() if p.is_file()]
                    if candidates:
                        raw_audio = candidates[0]
            finally:
                self._download_gate.release()

            if raw_audio is None or not raw_audio.is_file():
                raise RuntimeError("Download audio non riuscito.")

            if cancel_ev and cancel_ev.is_set():
                self._update_job(job_id, status="cancelled", stage_label="Annullato")
                return

            # 3. Stage Convert & Tag: runs in parallel with the next job's network download
            if not self._convert_gate.acquire(cancel_ev):
                self._update_job(job_id, status="cancelled", stage_label="Annullato")
                return
            try:
                self._update_job(
                    job_id,
                    status="converting",
                    stage_label=f"Conversione MP3 {bitrate} kbps CBR...",
                    progress=84.0,
                    speed="",
                    eta="",
                )
                temp_mp3 = temp_dir / f"{job_id}_converted.mp3"
                try:
                    self._transcode_audio_to_mp3(
                        raw_audio,
                        temp_mp3,
                        bitrate=bitrate,
                        sample_rate=sample_rate,
                        cancel_ev=cancel_ev,
                    )
                except RuntimeError as exc:
                    if str(exc) == "__CANCELLED__":
                        raise yt_dlp.utils.DownloadCancelled("Annullato dall'utente") from exc
                    raise
                finally:
                    try:
                        raw_audio.unlink(missing_ok=True)
                    except OSError:
                        pass

                if cancel_ev and cancel_ev.is_set():
                    self._update_job(job_id, status="cancelled", stage_label="Annullato")
                    return

                # Assign CD track number if adding to CD project and no track number set
                cd_index: int | None = None
                if job.get("add_to_cd"):
                    with self._lock:
                        cd_index = len(self._cd_tracks) + 1
                    if not meta.get("track_number"):
                        meta["track_number"] = str(cd_index)

                # Write ID3v2.3 + cover art (reusing cached JPEG bytes directly for Cover Vault)
                self._update_job(job_id, status="tagging", stage_label="Scrittura tag ID3v2.3 e copertina...", progress=93.0)
                embedded_cover_bytes = write_mp3_tags(
                    temp_mp3,
                    meta,
                    id3v23=bool(settings.get("id3v23", True)),
                    embed_cover=bool(settings.get("embed_cover", True)),
                    cover_max_size=int(settings.get("cover_max_size", 500)),
                    preserve_existing_cover=False,
                )

                # Abort before moving output if cancelled or reset occurred during conversion
                with self._lock:
                    if (
                        (cancel_ev and cancel_ev.is_set())
                        or self._reset_epoch != reset_epoch
                        or job_id not in self._jobs
                    ):
                        raise yt_dlp.utils.DownloadCancelled("Annullato dal ripristino")

                # Move final MP3 to destination folder
                dest_dir = Path(job["output_dir"] or settings["output_dir"])
                dest_dir.mkdir(parents=True, exist_ok=True)
                stem = self._build_filename_stem(meta, settings, cd_index=None)
                dest_path = _unique_destination(dest_dir, stem, ".mp3")
                shutil.move(str(temp_mp3), str(dest_path))

                need_cover_read = bool(settings.get("embed_cover", True)) and not embedded_cover_bytes
                inspected = read_mp3_tags(
                    dest_path,
                    include_artwork=False,
                    include_artwork_bytes=need_cover_read,
                )
                if embedded_cover_bytes:
                    inspected["artwork_bytes"] = embedded_cover_bytes
                art_hash, art_cache_url = self._extract_cover_refs(inspected)
            finally:
                self._convert_gate.release()

            history_entry = {
                "id": str(uuid.uuid4())[:12],
                "filepath": str(dest_path),
                "filename": dest_path.name,
                "title": inspected["title"],
                "artist": inspected["artist"],
                "album": inspected["album"],
                "album_artist": inspected["album_artist"],
                "track_number": inspected["track_number"],
                "track_total": inspected["track_total"],
                "disc_number": inspected["disc_number"],
                "year": inspected["year"],
                "genre": inspected["genre"],
                "duration_sec": inspected["duration_sec"],
                "size_bytes": inspected["size_bytes"],
                "bitrate_kbps": inspected["bitrate_kbps"],
                "id3_version": inspected["id3_version"],
                "artwork_hash": art_hash,
                "artwork_cache_url": art_cache_url,
                "youtube_url": yt_url,
                "downloaded_at": time.time(),
            }

            cd_added = False
            cd_payload: dict[str, Any] | None = None
            history_payload: list[dict[str, Any]] | None = None
            with self._lock:
                if self._reset_epoch != reset_epoch or job_id not in self._jobs:
                    return
                self._history.insert(0, history_entry)
                self._save_history(immediate=False)
                if job.get("add_to_cd"):
                    _, cd_added = self._add_track_to_cd_unlocked(history_entry, save=False)
                    if cd_added:
                        self._save_cd_project(immediate=False)
                        if self._subscribers:
                            cd_payload = self._build_cd_project_unlocked(refresh_files=False)
                if self._subscribers:
                    history_payload = [dict(h) for h in self._history]

            final_meta = {k: v for k, v in meta.items() if k != "artwork_data_url"}
            final_meta["artwork_hash"] = art_hash
            final_meta["artwork_cache_url"] = art_cache_url

            self._update_job(
                job_id,
                status="completed",
                stage_label="Completato",
                progress=100.0,
                speed="",
                eta="",
                filepath=str(dest_path),
                filename=dest_path.name,
                size_bytes=inspected["size_bytes"],
                metadata=final_meta,
            )
            if history_payload is not None:
                self._broadcast_event("history_updated", {"history": history_payload})
            if cd_added and cd_payload is not None:
                self._broadcast_event("cd_updated", {"cd_project": cd_payload})
        except yt_dlp.utils.DownloadCancelled:
            self._update_job(job_id, status="cancelled", stage_label="Annullato", speed="", eta="")
        except Exception as exc:
            self._update_job(
                job_id,
                status="error",
                stage_label="Errore",
                error=str(exc),
                speed="",
                eta="",
            )
        finally:
            shutil.rmtree(temp_dir, ignore_errors=True)

    # --- CD Project management ---

    def _find_cd_duplicate_unlocked(self, track_data: dict[str, Any]) -> dict[str, Any] | None:
        for existing in self._cd_tracks:
            if are_songs_duplicate(track_data, existing):
                return existing
        return None

    def _add_track_to_cd_unlocked(
        self,
        track_data: dict[str, Any],
        *,
        save: bool = True,
        cd_index: SongDuplicateIndex | None = None,
    ) -> tuple[dict[str, Any], bool]:
        fp = track_data.get("filepath") or ""
        existing = (
            cd_index.find_match(track_data)
            if cd_index is not None
            else self._find_cd_duplicate_unlocked(track_data)
        )
        if existing is not None:
            return existing, False

        art_hash, art_cache_url = self._extract_cover_refs(track_data)
        yt_url = str(track_data.get("youtube_url") or "").strip()
        yt_id = extract_youtube_id(track_data)
        entry = {
            "id": str(uuid.uuid4())[:12],
            "filepath": fp,
            "filename": track_data.get("filename") or (Path(fp).name if fp else ""),
            "file_exists": bool(fp and Path(fp).is_file()),
            "title": track_data.get("title") or "",
            "artist": track_data.get("artist") or "",
            "album": track_data.get("album") or "",
            "album_artist": track_data.get("album_artist") or "",
            "track_number": str(len(self._cd_tracks) + 1),
            "year": track_data.get("year") or "",
            "genre": track_data.get("genre") or "",
            "duration_sec": int(track_data.get("duration_sec") or 0),
            "size_bytes": int(track_data.get("size_bytes") or 0),
            "bitrate_kbps": int(track_data.get("bitrate_kbps") or 320),
            "artwork_hash": art_hash,
            "artwork_cache_url": art_cache_url,
            "youtube_url": yt_url,
            "youtube_id": yt_id,
        }
        self._cd_tracks.append(entry)
        if cd_index is not None:
            cd_index.add(entry)
        if save:
            self._save_cd_project()
        return entry, True

    def add_files_to_cd_detailed(self, filepaths: list[str]) -> dict[str, Any]:
        """Import existing local MP3 files into the CD project, skipping duplicates without holding the state lock during disk I/O."""
        inspected_items: list[tuple[Path, dict[str, Any]]] = []
        for fp in filepaths:
            p = Path(fp)
            if not p.is_file() or p.suffix.lower() != ".mp3":
                continue
            inspected = read_mp3_tags(p)
            art_hash, art_cache_url = self._extract_cover_refs(inspected)
            if art_hash:
                inspected["artwork_hash"] = art_hash
                inspected["artwork_cache_url"] = art_cache_url
            inspected.pop("artwork_data_url", None)
            inspected.pop("artwork_bytes", None)
            inspected["file_exists"] = True
            inspected_items.append((p, inspected))

        added: list[dict[str, Any]] = []
        skipped: list[dict[str, Any]] = []
        cd_payload: dict[str, Any] | None = None
        with self._lock:
            cd_index = SongDuplicateIndex(self._cd_tracks)
            for p, inspected in inspected_items:
                entry, was_added = self._add_track_to_cd_unlocked(
                    inspected,
                    save=False,
                    cd_index=cd_index,
                )
                if was_added:
                    added.append(entry)
                else:
                    skipped.append(
                        {
                            "title": inspected.get("title") or p.stem,
                            "artist": inspected.get("artist") or "",
                            "matched_title": entry.get("title") or "",
                            "matched_artist": entry.get("artist") or "",
                        }
                    )
            if added and self._subscribers:
                cd_payload = self._build_cd_project_unlocked(refresh_files=False)

        if added:
            self._save_cd_project()
            if cd_payload is not None:
                self._broadcast_event("cd_updated", {"cd_project": cd_payload})
        return {
            "added": added,
            "skipped_duplicates": skipped,
            "skipped_count": len(skipped),
        }

    def add_files_to_cd(self, filepaths: list[str]) -> list[dict[str, Any]]:
        """Import existing local MP3 files into the CD project."""
        return self.add_files_to_cd_detailed(filepaths)["added"]

    def add_history_item_to_cd_detailed(self, filepath: str) -> dict[str, Any] | None:
        """Add an existing downloaded MP3 file to the CD project if not already present."""
        p = Path(filepath)
        if not p.is_file():
            return None
        inspected = read_mp3_tags(p)
        has_hist_cover = False
        with self._lock:
            for hist in self._history:
                if hist.get("filepath") == str(p):
                    if hist.get("youtube_url"):
                        inspected["youtube_url"] = hist["youtube_url"]
                    if hist.get("artwork_hash"):
                        inspected["artwork_hash"] = hist["artwork_hash"]
                        inspected["artwork_cache_url"] = hist.get("artwork_cache_url") or ""
                        has_hist_cover = True
                    break
        if has_hist_cover:
            inspected.pop("artwork_data_url", None)
        elif inspected.get("artwork_data_url"):
            art_hash, art_cache_url = self._extract_cover_refs(inspected)
            if art_hash:
                inspected["artwork_hash"] = art_hash
                inspected["artwork_cache_url"] = art_cache_url
            inspected.pop("artwork_data_url", None)

        cd_payload: dict[str, Any] | None = None
        with self._lock:
            item, was_added = self._add_track_to_cd_unlocked(inspected, save=False)
            if was_added and self._subscribers:
                cd_payload = self._build_cd_project_unlocked(refresh_files=False)
        if was_added:
            self._save_cd_project()
            if cd_payload is not None:
                self._broadcast_event("cd_updated", {"cd_project": cd_payload})
        return {
            "item": item,
            "was_added": was_added,
        }

    def add_history_item_to_cd(self, filepath: str) -> dict[str, Any] | None:
        """Add an existing downloaded MP3 file to the CD project."""
        res = self.add_history_item_to_cd_detailed(filepath)
        return res["item"] if res else None

    def remove_cd_duplicates(self) -> dict[str, Any]:
        """Remove duplicate tracks from the CD project, keeping the first occurrence of each song."""
        cd_payload: dict[str, Any] | None = None
        cover_refs: set[str] | None = None
        with self._lock:
            unique_tracks: list[dict[str, Any]] = []
            kept_index = SongDuplicateIndex()
            removed: list[dict[str, Any]] = []
            for track in self._cd_tracks:
                if kept_index.find_match(track) is not None:
                    removed.append(track)
                else:
                    unique_tracks.append(track)
                    kept_index.add(track)
            if removed:
                for idx, track in enumerate(unique_tracks, start=1):
                    track["track_number"] = str(idx)
                self._cd_tracks = unique_tracks
                cover_refs = self._collect_cover_refs_unlocked()
                cd_payload = self._build_cd_project_unlocked(refresh_files=False)
                tracks = cd_payload["tracks"]
            else:
                tracks = self._build_cd_project_unlocked(refresh_files=False)["tracks"]
        if removed:
            self._save_cd_project()
            if cover_refs is not None:
                gc_unused_covers(cover_refs)
            if cd_payload is not None:
                self._broadcast_event("cd_updated", {"cd_project": cd_payload})
        return {
            "removed_count": len(removed),
            "removed_ids": [str(t.get("id") or "") for t in removed],
            "tracks": tracks,
        }

    def remove_cd_track(self, track_id: str) -> bool:
        """Remove a track from the CD project (does not delete file from disk)."""
        return self.remove_cd_tracks([track_id])["removed_count"] > 0

    def remove_cd_tracks(self, track_ids: list[str]) -> dict[str, Any]:
        """Remove multiple tracks from the CD project atomically (never deletes files on disk)."""
        target_ids = {str(tid) for tid in track_ids if tid}
        if not target_ids:
            with self._lock:
                tracks = self._build_cd_project_unlocked(refresh_files=False)["tracks"]
            return {"removed_count": 0, "removed_ids": [], "tracks": tracks}

        removed_ids: list[str] = []
        cover_refs: set[str] | None = None
        with self._lock:
            kept: list[dict[str, Any]] = []
            for track in self._cd_tracks:
                tid = str(track.get("id") or "")
                if tid in target_ids:
                    removed_ids.append(tid)
                else:
                    kept.append(track)
            if not removed_ids:
                tracks = self._build_cd_project_unlocked(refresh_files=False)["tracks"]
                return {"removed_count": 0, "removed_ids": [], "tracks": tracks}
            for idx, track in enumerate(kept, start=1):
                track["track_number"] = str(idx)
            self._cd_tracks = kept
            cover_refs = self._collect_cover_refs_unlocked()
            cd_payload = self._build_cd_project_unlocked(refresh_files=False)
        self._save_cd_project()
        if cover_refs is not None:
            gc_unused_covers(cover_refs)
        self._broadcast_event("cd_updated", {"cd_project": cd_payload})
        return {
            "removed_count": len(removed_ids),
            "removed_ids": removed_ids,
            "tracks": cd_payload["tracks"],
        }

    def clear_cd_project(self) -> None:
        """Clear all tracks from the CD project."""
        with self._lock:
            self._cd_tracks = []
            cover_refs = self._collect_cover_refs_unlocked()
            cd_payload = self._build_cd_project_unlocked(refresh_files=False) if self._subscribers else None
        self._save_cd_project()
        gc_unused_covers(cover_refs)
        if cd_payload is not None:
            self._broadcast_event("cd_updated", {"cd_project": cd_payload})

    def reset_all(self) -> dict[str, Any]:
        """Clear saved history, CD project, queue, cover vault, caches, and restore default settings."""
        with self._lock:
            prev_history_count = len(self._history)
            prev_cd_count = len(self._cd_tracks)
            prev_job_count = len(self._jobs)

            self._reset_epoch += 1
            if self._save_timer is not None:
                self._save_timer.cancel()
                self._save_timer = None

            for ev in self._cancel_events.values():
                ev.set()
            self._jobs.clear()
            self._job_order.clear()
            self._cancel_events.clear()

            self._history = []
            self._cd_tracks = []
            self._cd_last_stat_at = 0.0
            self._history_dirty = False
            self._cd_dirty = False
            self._history_ver += 1
            self._cd_ver += 1
            hist_pair = (self._history_ver, [])
            cd_pair = (self._cd_ver, [])

        self._resolve_gate.notify()
        self._download_gate.notify()
        self._convert_gate.notify()

        self._persist_snapshots(hist_pair, cd_pair)
        removed_covers = clear_all_covers()
        clear_metadata_caches()
        default_settings = reset_settings()
        self.update_concurrency(int(default_settings.get("max_concurrent_downloads", 2)))

        with self._lock:
            state_payload = {
                "settings": default_settings,
                "jobs": self._build_jobs_list_unlocked(),
                "history": [],
                "cd_project": self._build_cd_project_unlocked(refresh_files=False),
            }

        self._broadcast_event("state", state_payload)
        return {
            "ok": True,
            "cleared_history": prev_history_count,
            "cleared_cd_tracks": prev_cd_count,
            "cleared_jobs": prev_job_count,
            "removed_covers": removed_covers,
            "state": state_payload,
        }

    @staticmethod
    def _max_folder_chars(settings: dict[str, Any] | None = None) -> int:
        cfg = settings if settings is not None else load_settings()
        try:
            return max(16, min(120, int(cfg.get("cd_max_folder_chars", 64))))
        except (TypeError, ValueError):
            return 64

    @staticmethod
    def _sanitize_folder_name(name: str, max_len: int | None = None) -> str:
        raw = re.sub(r'[<>:"/\\|?*\x00-\x1f]', "", (name or "").strip()).strip(" .")
        if not raw:
            raise ValueError("Inserisci un nome cartella valido.")
        limit = max_len if max_len is not None else DownloadManager._max_folder_chars()
        return sanitize_filename(raw, max_len=limit)

    @staticmethod
    def _normalize_folder_blocks(tracks: list[dict[str, Any]]) -> list[dict[str, Any]]:
        """Keep every named custom folder as a single contiguous block in track order."""
        by_folder: dict[str, list[dict[str, Any]]] = {}
        for tr in tracks:
            folder = str(tr.get("folder") or "").strip()
            if folder:
                tr["folder"] = folder
                by_folder.setdefault(folder, []).append(tr)
            else:
                tr.pop("folder", None)

        if not by_folder:
            return tracks

        result: list[dict[str, Any]] = []
        placed: set[str] = set()
        for tr in tracks:
            folder = str(tr.get("folder") or "")
            if not folder:
                result.append(tr)
            elif folder not in placed:
                placed.add(folder)
                result.extend(by_folder[folder])
        return result

    @staticmethod
    def _move_against_units(
        tracks: list[dict[str, Any]],
        selected_ids: set[str],
        direction: str,
        *,
        group_unselected_folders: bool,
    ) -> tuple[list[dict[str, Any]], bool]:
        selected: list[dict[str, Any]] = []
        selected_indices: list[int] = []
        units: list[tuple[int, int, list[dict[str, Any]]]] = []

        cur_folder: str | None = None
        cur_items: list[dict[str, Any]] = []
        cur_min = 0
        cur_max = 0

        def _flush_unit() -> None:
            nonlocal cur_folder, cur_items
            if cur_items:
                units.append((cur_min, cur_max, cur_items))
                cur_items = []
                cur_folder = None

        for idx, tr in enumerate(tracks):
            if str(tr.get("id") or "") in selected_ids:
                selected.append(tr)
                selected_indices.append(idx)
                continue
            folder = str(tr.get("folder") or "") if group_unselected_folders else ""
            if folder:
                if cur_folder == folder and cur_items:
                    cur_items.append(tr)
                    cur_max = idx
                else:
                    _flush_unit()
                    cur_folder = folder
                    cur_items = [tr]
                    cur_min = idx
                    cur_max = idx
            else:
                _flush_unit()
                units.append((idx, idx, [tr]))
        _flush_unit()

        if not units or not selected:
            return tracks, False

        first_sel = selected_indices[0]
        last_sel = selected_indices[-1]

        if direction == "top":
            insert_pos = 0
        elif direction == "bottom":
            insert_pos = len(units)
        elif direction == "up":
            before_first = sum(1 for _, max_i, _ in units if max_i < first_sel)
            insert_pos = max(0, before_first - 1)
        else:
            before_last = sum(1 for min_i, _, _ in units if min_i < last_sel)
            insert_pos = min(len(units), before_last + 1)

        rebuilt: list[dict[str, Any]] = []
        for u_idx, (_, _, items) in enumerate(units):
            if u_idx == insert_pos:
                rebuilt.extend(selected)
            rebuilt.extend(items)
        if insert_pos >= len(units):
            rebuilt.extend(selected)

        changed = (
            [t.get("id") for t in rebuilt] != [t.get("id") for t in tracks]
            or [str(t.get("folder") or "") for t in rebuilt] != [str(t.get("folder") or "") for t in tracks]
        )
        return rebuilt, changed

    @classmethod
    def _compute_block_move(
        cls,
        tracks: list[dict[str, Any]],
        selected_ids: set[str],
        direction: str,
    ) -> tuple[list[dict[str, Any]], bool]:
        if direction not in {"up", "down", "top", "bottom"}:
            raise ValueError("Direzione spostamento non valida.")
        selected = [dict(t) for t in tracks if str(t.get("id") or "") in selected_ids]
        if not selected or len(selected) == len(tracks):
            return tracks, False

        sel_folders = {str(t.get("folder") or "") for t in selected}
        if len(sel_folders) == 1:
            only_folder = next(iter(sel_folders))
            if only_folder:
                folder_indices = [
                    i for i, t in enumerate(tracks) if str(t.get("folder") or "") == only_folder
                ]
                if len(selected) < len(folder_indices):
                    start, end = folder_indices[0], folder_indices[-1] + 1
                    sub = [dict(t) for t in tracks[start:end]]
                    new_sub, changed = cls._move_against_units(
                        sub, selected_ids, direction, group_unselected_folders=False
                    )
                    if not changed:
                        return tracks, False
                    return tracks[:start] + new_sub + tracks[end:], True

        total_per_folder: dict[str, int] = {}
        sel_per_folder: dict[str, int] = {}
        for t in tracks:
            f = str(t.get("folder") or "")
            if f:
                total_per_folder[f] = total_per_folder.get(f, 0) + 1
                if str(t.get("id") or "") in selected_ids:
                    sel_per_folder[f] = sel_per_folder.get(f, 0) + 1

        partial_folders = {
            f for f, cnt in sel_per_folder.items() if 0 < cnt < total_per_folder.get(f, 0)
        }
        working = [dict(t) for t in tracks]
        for t in working:
            if str(t.get("id") or "") in selected_ids and str(t.get("folder") or "") in partial_folders:
                t.pop("folder", None)

        rebuilt, changed = cls._move_against_units(
            working, selected_ids, direction, group_unselected_folders=True
        )
        if not changed:
            return tracks, False
        return cls._normalize_folder_blocks(rebuilt), True

    def move_cd_tracks_block(self, track_ids: list[str], direction: str) -> dict[str, Any]:
        """Move selected tracks together as a contiguous block up/down/top/bottom."""
        target_ids = {str(tid) for tid in track_ids if tid}
        if not target_ids:
            raise ValueError("Nessun brano selezionato.")
        cd_payload: dict[str, Any] | None = None
        with self._lock:
            new_order, moved = self._compute_block_move(self._cd_tracks, target_ids, direction)
            if moved:
                for idx, track in enumerate(new_order, start=1):
                    track["track_number"] = str(idx)
                self._cd_tracks = new_order
                cd_payload = self._build_cd_project_unlocked(refresh_files=False)
            else:
                tracks = self._build_cd_project_unlocked(refresh_files=False)["tracks"]
        if moved and cd_payload is not None:
            self._save_cd_project()
            self._broadcast_event("cd_updated", {"cd_project": cd_payload})
            tracks = cd_payload["tracks"]
        return {"moved": moved, "tracks": tracks}

    def create_cd_folder(self, folder_name: str, track_ids: list[str]) -> dict[str, Any]:
        """Group selected tracks into a newly named custom folder in the CD project."""
        clean_name = self._sanitize_folder_name(folder_name)
        target_ids = {str(tid) for tid in track_ids if tid}
        if not target_ids:
            raise ValueError("Seleziona almeno un brano da inserire nella cartella.")

        with self._lock:
            existing_by_lower = {
                str(t.get("folder") or "").lower(): str(t.get("folder"))
                for t in self._cd_tracks
                if str(t.get("folder") or "").strip()
            }
            if clean_name.lower() in existing_by_lower:
                raise FileExistsError(
                    f'Esiste già una cartella chiamata "{existing_by_lower[clean_name.lower()]}".'
                )

            selected: list[dict[str, Any]] = []
            remaining: list[tuple[int, dict[str, Any]]] = []
            anchor_idx: int | None = None
            anchor_folder = ""
            for idx, tr in enumerate(self._cd_tracks):
                if str(tr.get("id") or "") in target_ids:
                    if anchor_idx is None:
                        anchor_idx = idx
                        anchor_folder = str(tr.get("folder") or "")
                    copied = dict(tr)
                    copied["folder"] = clean_name
                    selected.append(copied)
                else:
                    remaining.append((idx, dict(tr)))

            if not selected or anchor_idx is None:
                raise ValueError("Nessun brano valido selezionato.")

            insert_pos = len(remaining)
            anchor_rem_indices = [
                pos
                for pos, (orig_idx, tr) in enumerate(remaining)
                if anchor_folder and str(tr.get("folder") or "") == anchor_folder
            ]
            if anchor_rem_indices:
                has_before = any(remaining[pos][0] < anchor_idx for pos in anchor_rem_indices)
                insert_pos = (
                    anchor_rem_indices[-1] + 1 if has_before else anchor_rem_indices[0]
                )
            else:
                for pos, (orig_idx, _) in enumerate(remaining):
                    if orig_idx >= anchor_idx:
                        insert_pos = pos
                        break

            rem_tracks = [tr for _, tr in remaining]
            new_order = rem_tracks[:insert_pos] + selected + rem_tracks[insert_pos:]
            new_order = self._normalize_folder_blocks(new_order)
            for idx, track in enumerate(new_order, start=1):
                track["track_number"] = str(idx)
            self._cd_tracks = new_order
            cd_payload = self._build_cd_project_unlocked(refresh_files=False)

        self._save_cd_project()
        self._broadcast_event("cd_updated", {"cd_project": cd_payload})
        return {
            "folder_name": clean_name,
            "track_count": len(selected),
            "tracks": cd_payload["tracks"],
        }

    def assign_cd_tracks_to_folder(self, folder_name: str, track_ids: list[str]) -> dict[str, Any]:
        """Move selected tracks into an existing folder or remove them from folders when empty."""
        target_ids = {str(tid) for tid in track_ids if tid}
        if not target_ids:
            raise ValueError("Seleziona almeno un brano.")

        raw_name = (folder_name or "").strip()
        target_folder = self._sanitize_folder_name(raw_name) if raw_name else ""

        with self._lock:
            if target_folder:
                for tr in self._cd_tracks:
                    existing = str(tr.get("folder") or "").strip()
                    if existing and existing.lower() == target_folder.lower():
                        target_folder = existing
                        break

            selected: list[dict[str, Any]] = []
            remaining: list[tuple[int, dict[str, Any]]] = []
            first_sel_idx: int | None = None
            last_sel_idx: int | None = None
            last_sel_folder = ""

            for idx, tr in enumerate(self._cd_tracks):
                if str(tr.get("id") or "") in target_ids:
                    if first_sel_idx is None:
                        first_sel_idx = idx
                    last_sel_idx = idx
                    last_sel_folder = str(tr.get("folder") or "")
                    copied = dict(tr)
                    if target_folder:
                        copied["folder"] = target_folder
                    else:
                        copied.pop("folder", None)
                    selected.append(copied)
                else:
                    remaining.append((idx, dict(tr)))

            if not selected or first_sel_idx is None or last_sel_idx is None:
                raise ValueError("Nessun brano valido selezionato.")

            rem_tracks = [tr for _, tr in remaining]
            if target_folder:
                folder_positions = [
                    pos
                    for pos, tr in enumerate(rem_tracks)
                    if str(tr.get("folder") or "").lower() == target_folder.lower()
                ]
                if folder_positions:
                    insert_pos = folder_positions[-1] + 1
                else:
                    insert_pos = len(rem_tracks)
                    for pos, (orig_idx, _) in enumerate(remaining):
                        if orig_idx >= first_sel_idx:
                            insert_pos = pos
                            break
            else:
                former_positions = [
                    pos
                    for pos, tr in enumerate(rem_tracks)
                    if last_sel_folder and str(tr.get("folder") or "") == last_sel_folder
                ]
                if former_positions:
                    insert_pos = former_positions[-1] + 1
                else:
                    insert_pos = len(rem_tracks)
                    for pos, (orig_idx, _) in enumerate(remaining):
                        if orig_idx >= first_sel_idx:
                            insert_pos = pos
                            break

            new_order = rem_tracks[:insert_pos] + selected + rem_tracks[insert_pos:]
            new_order = self._normalize_folder_blocks(new_order)
            for idx, track in enumerate(new_order, start=1):
                track["track_number"] = str(idx)
            self._cd_tracks = new_order
            cd_payload = self._build_cd_project_unlocked(refresh_files=False)

        self._save_cd_project()
        self._broadcast_event("cd_updated", {"cd_project": cd_payload})
        return {
            "folder_name": target_folder,
            "tracks": cd_payload["tracks"],
        }

    def rename_cd_folder(self, old_name: str, new_name: str) -> dict[str, Any]:
        """Rename an existing custom folder in the CD project."""
        old_clean = (old_name or "").strip()
        if not old_clean:
            raise ValueError("Nome cartella originale mancante.")
        new_clean = self._sanitize_folder_name(new_name)

        with self._lock:
            matching = [
                tr for tr in self._cd_tracks if str(tr.get("folder") or "").strip() == old_clean
            ]
            if not matching:
                raise LookupError("Cartella non trovata nel Progetto CD.")

            for tr in self._cd_tracks:
                other = str(tr.get("folder") or "").strip()
                if other and other != old_clean and other.lower() == new_clean.lower():
                    raise FileExistsError(f'Esiste già una cartella chiamata "{other}".')

            for tr in matching:
                tr["folder"] = new_clean
            cd_payload = self._build_cd_project_unlocked(refresh_files=False)

        self._save_cd_project()
        self._broadcast_event("cd_updated", {"cd_project": cd_payload})
        return {
            "folder_name": new_clean,
            "tracks": cd_payload["tracks"],
        }

    def dissolve_cd_folder(self, folder_name: str) -> dict[str, Any]:
        """Remove a custom folder grouping while keeping all its tracks in the CD project."""
        target = (folder_name or "").strip()
        if not target:
            raise ValueError("Nome cartella mancante.")
        changed = False
        with self._lock:
            for tr in self._cd_tracks:
                if str(tr.get("folder") or "").strip() == target:
                    tr.pop("folder", None)
                    changed = True
            if changed:
                cd_payload = self._build_cd_project_unlocked(refresh_files=False)
            else:
                tracks = self._build_cd_project_unlocked(refresh_files=False)["tracks"]
        if changed:
            self._save_cd_project()
            self._broadcast_event("cd_updated", {"cd_project": cd_payload})
            tracks = cd_payload["tracks"]
        return {"dissolved": changed, "tracks": tracks}

    def reorder_cd_tracks(
        self,
        ordered_ids: list[str],
        track_folders: dict[str, str] | None = None,
    ) -> list[dict[str, Any]]:
        """Reorder tracks in the CD project by ID list, optionally updating folder tags."""
        with self._lock:
            by_id = {t["id"]: t for t in self._cd_tracks}
            new_order = [by_id[tid] for tid in ordered_ids if tid in by_id]
            seen = set(ordered_ids)
            for t in self._cd_tracks:
                if t["id"] not in seen:
                    new_order.append(t)
            if isinstance(track_folders, dict):
                for tid, raw_folder in track_folders.items():
                    tr = by_id.get(str(tid))
                    if tr is None:
                        continue
                    cleaned = str(raw_folder or "").strip()
                    if cleaned:
                        tr["folder"] = sanitize_filename(cleaned, max_len=64)
                    else:
                        tr.pop("folder", None)
            new_order = self._normalize_folder_blocks(new_order)
            for idx, track in enumerate(new_order, start=1):
                track["track_number"] = str(idx)
            self._cd_tracks = new_order
            cd_payload = self._build_cd_project_unlocked(refresh_files=False)
        self._save_cd_project()
        self._broadcast_event("cd_updated", {"cd_project": cd_payload})
        return cd_payload["tracks"]

    @staticmethod
    def _track_export_stem(track: dict[str, Any], idx: int) -> str:
        custom_name = str(track.get("custom_name") or "").strip()
        if custom_name:
            return sanitize_filename(f"{idx:02d} - {custom_name}")
        artist = str(track.get("artist") or "").strip()
        fp = str(track.get("filepath") or "")
        title = str(track.get("title") or (Path(fp).stem if fp else "traccia")).strip()
        return sanitize_filename(f"{idx:02d} - {artist} - {title}" if artist else f"{idx:02d} - {title}")

    def rename_cd_track(self, track_id: str, new_name: str) -> dict[str, Any] | None:
        """Set a custom filename base for a CD track and rename the file on disk without blocking state reads."""
        cleaned = (new_name or "").strip()
        if cleaned.lower().endswith(".mp3"):
            cleaned = cleaned[:-4].strip()
        cleaned = sanitize_filename(cleaned, max_len=110) if cleaned else ""
        if not cleaned:
            raise ValueError("Inserisci un nome file valido.")

        with self._cd_io_lock:
            with self._lock:
                target_idx: int | None = None
                target_snap: dict[str, Any] | None = None
                for idx, tr in enumerate(self._cd_tracks, start=1):
                    if tr.get("id") == track_id:
                        target_idx = idx
                        target_snap = dict(tr)
                        break
            if target_snap is None or target_idx is None:
                return None

            target_snap["custom_name"] = cleaned
            new_stem = self._track_export_stem(target_snap, target_idx)
            old_fp_str = str(target_snap.get("filepath") or "")
            fp = Path(old_fp_str) if old_fp_str else None

            new_fp_str = old_fp_str
            new_filename = f"{new_stem}.mp3"
            new_size: int | None = None
            file_exists = False
            if fp and fp.is_file():
                target_path = fp.parent / f"{new_stem}.mp3"
                if target_path != fp:
                    if target_path.exists():
                        target_path = _unique_destination(fp.parent, new_stem, ".mp3")
                    fp.rename(target_path)
                new_fp_str = str(target_path)
                new_filename = target_path.name
                new_size = target_path.stat().st_size
                file_exists = True

            history_changed = False
            history_payload: list[dict[str, Any]] | None = None
            cd_payload: dict[str, Any] | None = None
            refreshed: dict[str, Any] | None = None

            with self._lock:
                target_track = next((tr for tr in self._cd_tracks if tr.get("id") == track_id), None)
                if target_track is None:
                    return None
                target_track["custom_name"] = cleaned
                target_track["filename"] = new_filename
                if file_exists and new_size is not None:
                    target_track["filepath"] = new_fp_str
                    target_track["size_bytes"] = new_size
                    target_track["file_exists"] = True
                    history_changed = self._sync_history_filepath(old_fp_str, new_fp_str, {})
                refreshed = dict(target_track)
                if self._subscribers:
                    cd_payload = self._build_cd_project_unlocked(refresh_files=False)
                    if history_changed:
                        history_payload = [dict(h) for h in self._history]

        self._save_cd_project()
        if history_changed:
            self._save_history()
        if cd_payload is not None:
            self._broadcast_event("cd_updated", {"cd_project": cd_payload})
        if history_payload is not None:
            self._broadcast_event("history_updated", {"history": history_payload})
        return refreshed

    def sync_cd_tags_and_filenames(self, rename_files: bool = True) -> dict[str, Any]:
        """Write sequential CD track numbers into ID3v2.3 tags and optionally rename files off-lock."""
        settings = load_settings()
        updated = 0
        errors: list[str] = []

        with self._cd_io_lock:
            with self._lock:
                tracks_snap = [(idx, dict(t)) for idx, t in enumerate(self._cd_tracks, start=1)]
            total = len(tracks_snap)
            applied_updates: dict[str, tuple[str, str, str, str, int, dict[str, Any]]] = {}

            for idx, track in tracks_snap:
                fp = Path(track.get("filepath") or "")
                if not fp.is_file():
                    errors.append(f"File mancante: {track.get('filename')}")
                    continue
                try:
                    current_tags = read_mp3_tags(fp, include_artwork=False)
                    current_tags["track_number"] = str(idx)
                    current_tags["track_total"] = str(total)
                    if track.get("title"):
                        current_tags["title"] = track["title"]
                    if track.get("artist"):
                        current_tags["artist"] = track["artist"]
                    if track.get("album"):
                        current_tags["album"] = track["album"]
                    if track.get("year"):
                        current_tags["year"] = track["year"]
                    if track.get("genre"):
                        current_tags["genre"] = track["genre"]

                    write_mp3_tags(
                        fp,
                        current_tags,
                        id3v23=bool(settings.get("id3v23", True)),
                        embed_cover=bool(settings.get("embed_cover", True)),
                        cover_max_size=int(settings.get("cover_max_size", 500)),
                        preserve_existing_cover=True,
                    )

                    new_fp = fp
                    if rename_files:
                        stem = self._track_export_stem(
                            {
                                **track,
                                "artist": current_tags.get("artist") or track.get("artist") or "",
                                "title": current_tags.get("title") or track.get("title") or fp.stem,
                            },
                            idx,
                        )
                        target = fp.parent / f"{stem}.mp3"
                        if target != fp:
                            if target.exists():
                                target = _unique_destination(fp.parent, stem, ".mp3")
                            fp.rename(target)
                            new_fp = target

                    tid = str(track.get("id") or "")
                    applied_updates[tid] = (
                        str(fp),
                        str(new_fp),
                        new_fp.name,
                        str(idx),
                        new_fp.stat().st_size,
                        current_tags,
                    )
                    updated += 1
                except Exception as exc:
                    errors.append(f"{fp.name}: {exc}")

            cd_payload: dict[str, Any] | None = None
            history_payload: list[dict[str, Any]] | None = None
            with self._lock:
                for track in self._cd_tracks:
                    tid = str(track.get("id") or "")
                    upd = applied_updates.get(tid)
                    if upd is None:
                        continue
                    old_fp_str, new_fp_str, new_name, idx_str, size_bytes, current_tags = upd
                    track["filepath"] = new_fp_str
                    track["filename"] = new_name
                    track["track_number"] = idx_str
                    track["file_exists"] = True
                    track["size_bytes"] = size_bytes
                    self._sync_history_filepath(old_fp_str, new_fp_str, current_tags)

                self._cd_last_stat_at = time.monotonic()
                if self._subscribers:
                    cd_payload = self._build_cd_project_unlocked(refresh_files=False)
                    history_payload = [dict(h) for h in self._history]

        self._save_cd_project()
        self._save_history()
        if cd_payload is not None:
            self._broadcast_event("cd_updated", {"cd_project": cd_payload})
        if history_payload is not None:
            self._broadcast_event("history_updated", {"history": history_payload})
        return {"updated": updated, "errors": errors}

    def export_cd_folder(
        self,
        destination_dir: str,
        project_name: str = "",
        split_folders: bool | None = None,
        folder_size: int | None = None,
    ) -> dict[str, Any]:
        """Export ordered, ID3v2.3-tagged MP3s + TRACKLIST.txt + playlist.m3u into a CD burn folder."""
        settings = load_settings()
        max_folder_chars = self._max_folder_chars(settings)
        folder_name = sanitize_filename(
            project_name or settings.get("cd_project_name") or "CD_MP3",
            max_len=max_folder_chars,
        )
        dest_root = Path(destination_dir) / folder_name
        dest_root.mkdir(parents=True, exist_ok=True)

        use_split = (
            bool(settings.get("cd_split_folders", True))
            if split_folders is None
            else bool(split_folders)
        )
        chunk_size = (
            int(settings.get("cd_folder_size", 25))
            if folder_size is None
            else int(folder_size)
        )
        chunk_size = max(5, min(250, chunk_size))

        exported: list[str] = []
        folders_created: list[str] = []
        tracklist_lines: list[str] = [f"=== {folder_name} ===", ""]
        m3u_lines: list[str] = ["#EXTM3U"]
        errors: list[str] = []

        with self._lock:
            tracks = [dict(t) for t in self._cd_tracks]

        total = len(tracks)
        custom_folder_names = {
            sanitize_filename(str(t.get("folder") or "").strip(), max_len=max_folder_chars).lower()
            for t in tracks
            if str(t.get("folder") or "").strip()
        }
        has_custom_folders = bool(custom_folder_names)
        should_split_legacy = (not has_custom_folders) and use_split and total > chunk_size
        unassigned_total = sum(1 for t in tracks if not str(t.get("folder") or "").strip())
        should_split_unassigned = has_custom_folders and use_split and unassigned_total > chunk_size
        current_group = -1
        unassigned_seen = 0
        last_section: str | None = None
        seen_folders: set[str] = set()

        for idx, track in enumerate(tracks, start=1):
            src = Path(track.get("filepath") or "")
            if not src.is_file():
                errors.append(f"File mancante: {track.get('filename')}")
                continue

            sub_name = ""
            target_dir = dest_root
            custom_folder = str(track.get("folder") or "").strip()

            if has_custom_folders:
                if custom_folder:
                    sub_name = sanitize_filename(custom_folder, max_len=max_folder_chars)
                    target_dir = dest_root / sub_name
                    target_dir.mkdir(parents=True, exist_ok=True)
                    section_label = sub_name
                elif should_split_unassigned:
                    u_group = unassigned_seen // chunk_size
                    unassigned_seen += 1
                    candidate_part = sanitize_filename(
                        f"Parte {u_group + 1:02d}",
                        max_len=max_folder_chars,
                    )
                    if candidate_part.lower() in custom_folder_names:
                        candidate_part = sanitize_filename(
                            f"Altri brani - Parte {u_group + 1:02d}",
                            max_len=max_folder_chars,
                        )
                    sub_name = candidate_part
                    target_dir = dest_root / sub_name
                    target_dir.mkdir(parents=True, exist_ok=True)
                    section_label = sub_name
                else:
                    section_label = "Cartella principale"

                if sub_name and sub_name not in seen_folders:
                    seen_folders.add(sub_name)
                    folders_created.append(sub_name)
                if section_label != last_section:
                    last_section = section_label
                    if tracklist_lines and tracklist_lines[-1] != "":
                        tracklist_lines.append("")
                    tracklist_lines.append(f"[{section_label}]")
            elif should_split_legacy:
                group_idx = (idx - 1) // chunk_size
                start_num = group_idx * chunk_size + 1
                end_num = min(total, (group_idx + 1) * chunk_size)
                sub_name = sanitize_filename(
                    f"Parte {group_idx + 1:02d} ({start_num:02d}-{end_num:02d})",
                    max_len=max_folder_chars,
                )
                target_dir = dest_root / sub_name
                target_dir.mkdir(parents=True, exist_ok=True)
                if group_idx != current_group:
                    current_group = group_idx
                    folders_created.append(sub_name)
                    if tracklist_lines and tracklist_lines[-1] != "":
                        tracklist_lines.append("")
                    tracklist_lines.append(f"[{sub_name}]")

            artist = track.get("artist") or ""
            title = track.get("title") or src.stem
            stem = self._track_export_stem(track, idx)
            dst = _unique_destination(target_dir, stem, ".mp3")
            shutil.copy2(str(src), str(dst))

            try:
                tags = read_mp3_tags(dst, include_artwork=False)
                tags["track_number"] = str(idx)
                tags["track_total"] = str(total)
                write_mp3_tags(
                    dst,
                    tags,
                    id3v23=bool(settings.get("id3v23", True)),
                    embed_cover=bool(settings.get("embed_cover", True)),
                    cover_max_size=int(settings.get("cover_max_size", 500)),
                    preserve_existing_cover=True,
                )
            except Exception as exc:
                errors.append(f"{dst.name}: {exc}")

            dur = int(track.get("duration_sec") or 0)
            mm, ss = divmod(dur, 60)
            label = f"{artist} - {title}" if artist else title
            tracklist_lines.append(f"{idx:02d}. {label} [{mm:02d}:{ss:02d}]")
            rel_path = f"{sub_name}/{dst.name}" if sub_name else dst.name
            m3u_lines.append(f"#EXTINF:{dur},{label}")
            m3u_lines.append(rel_path)
            exported.append(rel_path)

        (dest_root / "TRACKLIST.txt").write_text("\n".join(tracklist_lines) + "\n", encoding="utf-8")
        (dest_root / "playlist.m3u").write_text("\n".join(m3u_lines) + "\n", encoding="utf-8")

        return {
            "export_dir": str(dest_root),
            "exported_count": len(exported),
            "folder_count": len(folders_created) if folders_created else 1,
            "folders": folders_created,
            "errors": errors,
        }

    def update_file_tags(self, filepath: str, metadata: dict[str, Any]) -> dict[str, Any]:
        """Update ID3 tags and artwork on an existing MP3 file and sync CD/history entries."""
        settings = load_settings()
        path = Path(filepath)
        write_mp3_tags(
            path,
            metadata,
            id3v23=bool(settings.get("id3v23", True)),
            embed_cover=bool(settings.get("embed_cover", True)),
            cover_max_size=int(settings.get("cover_max_size", 500)),
            preserve_existing_cover=True,
        )
        inspected = read_mp3_tags(path, include_artwork=True, include_artwork_bytes=True)
        art_hash, art_cache_url = self._extract_cover_refs(inspected)
        inspected.pop("artwork_bytes", None)
        if not inspected.get("artwork_data_url"):
            art_hash = ""
            art_cache_url = ""

        cover_sync_meta = {
            **inspected,
            "artwork_hash": art_hash,
            "artwork_cache_url": art_cache_url,
            "clear_cover": not bool(art_hash),
        }

        with self._lock:
            self._sync_history_filepath(str(path), str(path), cover_sync_meta)
            for track in self._cd_tracks:
                if track.get("filepath") == str(path):
                    track.update(
                        {
                            "title": inspected["title"],
                            "artist": inspected["artist"],
                            "album": inspected["album"],
                            "album_artist": inspected["album_artist"],
                            "year": inspected["year"],
                            "genre": inspected["genre"],
                            "size_bytes": inspected["size_bytes"],
                            "file_exists": True,
                            "artwork_hash": art_hash,
                            "artwork_cache_url": art_cache_url,
                        }
                    )
                    track.pop("artwork_data_url", None)
            cover_refs = self._collect_cover_refs_unlocked()
            cd_payload = self._build_cd_project_unlocked(refresh_files=False) if self._subscribers else None
            history_payload = [dict(h) for h in self._history] if self._subscribers else None

        self._save_cd_project()
        self._save_history()
        gc_unused_covers(cover_refs)
        if cd_payload is not None:
            self._broadcast_event("cd_updated", {"cd_project": cd_payload})
        if history_payload is not None:
            self._broadcast_event("history_updated", {"history": history_payload})
        return inspected

    def _sync_history_filepath(self, old_fp: str, new_fp: str, inspected: dict[str, Any]) -> bool:
        updated = False
        for item in self._history:
            if item.get("filepath") == old_fp:
                updated = True
                item.update(
                    {
                        "filepath": new_fp,
                        "filename": Path(new_fp).name,
                        "title": inspected.get("title", item.get("title", "")),
                        "artist": inspected.get("artist", item.get("artist", "")),
                        "album": inspected.get("album", item.get("album", "")),
                        "album_artist": inspected.get("album_artist", item.get("album_artist", "")),
                        "track_number": inspected.get("track_number", item.get("track_number", "")),
                        "track_total": inspected.get("track_total", item.get("track_total", "")),
                        "year": inspected.get("year", item.get("year", "")),
                        "genre": inspected.get("genre", item.get("genre", "")),
                        "size_bytes": inspected.get("size_bytes", item.get("size_bytes", 0)),
                    }
                )
                if "artwork_hash" in inspected:
                    item["artwork_hash"] = inspected["artwork_hash"]
                    item["artwork_cache_url"] = inspected.get("artwork_cache_url", "")
                    item.pop("artwork_data_url", None)
        return updated

    def resolve_cover_fallback(self, cover_hash: str) -> bytes | None:
        """Recover cover bytes from an associated MP3 on disk if a cached cover file is missing."""
        target_fp = ""
        with self._lock:
            for item in self._cd_tracks:
                if item.get("artwork_hash") == cover_hash and item.get("filepath"):
                    target_fp = str(item["filepath"])
                    break
            if not target_fp:
                for item in self._history:
                    if item.get("artwork_hash") == cover_hash and item.get("filepath"):
                        target_fp = str(item["filepath"])
                        break
        if not target_fp:
            return None
        raw = extract_mp3_cover_bytes(target_fp)
        if raw:
            store_cover_bytes(raw)
        return raw

