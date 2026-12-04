"""Tests for performance optimizations: singleflight caches, dynamic concurrency, RAM cap, and non-blocking I/O."""

from __future__ import annotations

import io
import json
import shutil
import tempfile
import threading
import time
import unittest
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from unittest.mock import MagicMock, patch

from PIL import Image

from backend import app as app_module
from backend import config as config_module
from backend import cover_store as cover_store_module
from backend import download_manager as dm_module
from backend import metadata_service as ms_module


class OptimizationTests(unittest.TestCase):
    def setUp(self) -> None:
        self.tmp_dir = Path(tempfile.mkdtemp(prefix="discforge_opt_test_"))
        self.data_dir = self.tmp_dir / "data"
        self.output_dir = self.tmp_dir / "output"
        self.data_dir.mkdir(parents=True, exist_ok=True)
        self.output_dir.mkdir(parents=True, exist_ok=True)

        self._orig_paths = (
            config_module.DATA_DIR,
            config_module.SETTINGS_FILE,
            config_module.HISTORY_FILE,
            config_module.CD_PROJECT_FILE,
            dm_module.HISTORY_FILE,
            dm_module.CD_PROJECT_FILE,
        )
        config_module.DATA_DIR = self.data_dir
        config_module.SETTINGS_FILE = self.data_dir / "settings.json"
        config_module.HISTORY_FILE = self.data_dir / "history.json"
        config_module.CD_PROJECT_FILE = self.data_dir / "cd_project.json"
        dm_module.HISTORY_FILE = self.data_dir / "history.json"
        dm_module.CD_PROJECT_FILE = self.data_dir / "cd_project.json"
        cover_store_module._ensured_dirs.clear()
        ms_module._yt_resolve_cache.clear()
        ms_module._cover_bytes_cache.clear()

        config_module.save_settings({"output_dir": str(self.output_dir), "max_concurrent_downloads": 2})
        self.flask_app = app_module.create_app()
        self.client = self.flask_app.test_client()
        self.manager: dm_module.DownloadManager = self.flask_app.extensions["download_manager"]

    def tearDown(self) -> None:
        self.manager.flush()
        (
            config_module.DATA_DIR,
            config_module.SETTINGS_FILE,
            config_module.HISTORY_FILE,
            config_module.CD_PROJECT_FILE,
            dm_module.HISTORY_FILE,
            dm_module.CD_PROJECT_FILE,
        ) = self._orig_paths
        cover_store_module._ensured_dirs.clear()
        shutil.rmtree(self.tmp_dir, ignore_errors=True)

    def test_live_concurrency_update_via_settings_api(self) -> None:
        self.assertEqual(self.manager._download_gate.limit, 2)

        resp4 = self.client.put("/api/settings", json={"max_concurrent_downloads": 4})
        self.assertEqual(resp4.status_code, 200)
        self.assertEqual(self.manager._download_gate.limit, 4)

        resp1 = self.client.put("/api/settings", json={"max_concurrent_downloads": 1})
        self.assertEqual(resp1.status_code, 200)
        self.assertEqual(self.manager._download_gate.limit, 1)

        # Verify _DynamicGate unblocks a waiting worker immediately when limit increases
        gate = dm_module._DynamicGate(1)
        self.assertTrue(gate.acquire())
        acquired_second = threading.Event()

        def _waiter() -> None:
            if gate.acquire():
                acquired_second.set()
                gate.release()

        t = threading.Thread(target=_waiter, daemon=True)
        t.start()
        time.sleep(0.05)
        self.assertFalse(acquired_second.is_set())
        gate.set_limit(2)
        self.assertTrue(acquired_second.wait(timeout=1.0))
        gate.release()
        t.join(timeout=1.0)

    def test_resolve_youtube_source_singleflight_and_nonempty_cache(self) -> None:
        calls = 0
        call_lock = threading.Lock()

        def fake_search(q: str, limit: int = 6):
            nonlocal calls
            with call_lock:
                calls += 1
            time.sleep(0.05)
            return [
                {
                    "id": "yt-abc",
                    "source": "youtube",
                    "raw_title": "Queen - Bohemian Rhapsody (Official Audio)",
                    "title": "Bohemian Rhapsody",
                    "artist": "Queen",
                    "channel": "Queen - Topic",
                    "duration_sec": 355,
                    "artwork_url": "https://i.ytimg.com/vi/abc/hqdefault.jpg",
                    "youtube_url": "https://www.youtube.com/watch?v=abc",
                    "youtube_id": "abc",
                }
            ]

        with patch.object(ms_module, "search_youtube", side_effect=fake_search):
            with ThreadPoolExecutor(max_workers=5) as pool:
                results = list(
                    pool.map(
                        lambda _: ms_module.resolve_youtube_source("Bohemian Rhapsody", "Queen", 355),
                        range(5),
                    )
                )

        self.assertEqual(calls, 1)
        self.assertEqual(len(results), 5)
        for r in results:
            self.assertEqual(r["best"]["youtube_id"], "abc")

        # Mutating caller result must not corrupt cache
        results[0]["best"]["title"] = "MUTATED"
        second = ms_module.resolve_youtube_source("bohemian rhapsody", "queen", 355)
        self.assertEqual(second["best"]["title"], "Bohemian Rhapsody")

        # Empty results must not be cached
        empty_calls = 0

        def fake_empty(q: str, limit: int = 6):
            nonlocal empty_calls
            empty_calls += 1
            return []

        with patch.object(ms_module, "search_youtube", side_effect=fake_empty):
            ms_module.resolve_youtube_source("Nonexistent Track XYZ", "Nobody", 200)
            ms_module.resolve_youtube_source("Nonexistent Track XYZ", "Nobody", 200)
        self.assertEqual(empty_calls, 4)  # 2 tries per call (official audio + base)

    def test_cover_jpeg_singleflight_and_baseline_cache(self) -> None:
        buf = io.BytesIO()
        Image.new("RGBA", (800, 800), (20, 120, 220, 255)).save(buf, format="PNG")
        png_bytes = buf.getvalue()

        http_calls = 0
        http_lock = threading.Lock()
        fake_session = MagicMock()

        def fake_get(url: str, timeout: int = 12):
            nonlocal http_calls
            with http_lock:
                http_calls += 1
            time.sleep(0.05)
            resp = MagicMock()
            resp.content = png_bytes
            resp.raise_for_status = MagicMock()
            return resp

        fake_session.get.side_effect = fake_get

        with patch.object(ms_module, "_get_http_session", return_value=fake_session):
            with ThreadPoolExecutor(max_workers=6) as pool:
                covers = list(
                    pool.map(
                        lambda _: ms_module._load_cover_jpeg_bytes(
                            artwork_url="https://example.com/shared-album-cover.png",
                            max_size=500,
                        ),
                        range(6),
                    )
                )

        self.assertEqual(http_calls, 1)
        self.assertTrue(all(c is not None and c == covers[0] for c in covers))
        with Image.open(io.BytesIO(covers[0])) as img:
            self.assertEqual(img.format, "JPEG")
            self.assertLessEqual(max(img.size), 500)
            self.assertFalse(bool(img.info.get("progressive", False)))

    def test_history_unbounded_and_skips_redundant_cover_reread(self) -> None:
        # Seed 250 history entries directly in manager RAM and ensure adding more is never capped
        with self.manager._lock:
            self.manager._history = [
                {
                    "id": f"old-{i}",
                    "filepath": str(self.output_dir / f"old_{i}.mp3"),
                    "filename": f"old_{i}.mp3",
                    "title": f"Old {i}",
                    "artist": "Old Artist",
                    "downloaded_at": float(i),
                }
                for i in range(250)
            ]

        buf = io.BytesIO()
        Image.new("RGB", (300, 300), (240, 80, 40)).save(buf, format="JPEG")
        cover_jpeg = buf.getvalue()

        read_calls: list[dict[str, bool]] = []

        class FakeYdl:
            def __init__(self, opts):
                self.opts = opts

            def __enter__(self):
                return self

            def __exit__(self, *args):
                return False

            def extract_info(self, url, download=True):
                outtmpl = Path(self.opts["outtmpl"].replace("%(id)s", "vid1").replace("%(ext)s", "webm"))
                outtmpl.write_bytes(b"FAKE_WEBM")
                return {"id": "vid1", "ext": "webm", "duration": 200}

            def prepare_filename(self, info):
                return str(Path(self.opts["outtmpl"].replace("%(id)s", "vid1").replace("%(ext)s", "webm")))

        def fake_transcode(raw_audio: Path, target_mp3: Path, **kwargs):
            target_mp3.write_bytes(b"FAKE_MP3_DATA")

        def fake_write_tags(*args, **kwargs):
            return cover_jpeg

        def fake_read_tags(path, include_artwork=True, include_artwork_bytes=False):
            read_calls.append(
                {"include_artwork": include_artwork, "include_artwork_bytes": include_artwork_bytes}
            )
            p = Path(path)
            return {
                "filepath": str(p),
                "filename": p.name,
                "size_bytes": 13,
                "duration_sec": 200,
                "bitrate_kbps": 320,
                "sample_rate": 44100,
                "id3_version": "ID3v2.3",
                "title": "Fresh Track",
                "artist": "Fresh Artist",
                "album": "Fresh Album",
                "album_artist": "Fresh Artist",
                "track_number": "1",
                "track_total": "",
                "disc_number": "1",
                "year": "2026",
                "genre": "Pop",
                "comment": "",
                "artwork_data_url": "",
            }

        with (
            patch("yt_dlp.YoutubeDL", FakeYdl),
            patch.object(self.manager, "_transcode_audio_to_mp3", side_effect=fake_transcode),
            patch.object(dm_module, "write_mp3_tags", side_effect=fake_write_tags),
            patch.object(dm_module, "read_mp3_tags", side_effect=fake_read_tags),
        ):
            job_id = "job-test-cap"
            with self.manager._lock:
                self.manager._jobs[job_id] = {
                    "id": job_id,
                    "status": "queued",
                    "stage_label": "In coda",
                    "progress": 0.0,
                    "speed": "",
                    "eta": "",
                    "error": "",
                    "youtube_url": "https://www.youtube.com/watch?v=vid1",
                    "output_dir": str(self.output_dir),
                    "add_to_cd": False,
                    "filepath": "",
                    "filename": "",
                    "size_bytes": 0,
                    "created_at": time.time(),
                    "metadata": {
                        "title": "Fresh Track",
                        "artist": "Fresh Artist",
                        "album": "Fresh Album",
                        "artwork_url": "https://example.com/c.jpg",
                    },
                }
                self.manager._job_order.append(job_id)
                self.manager._cancel_events[job_id] = threading.Event()
            self.manager._process_job(job_id)

        self.manager.flush()
        with self.manager._lock:
            self.assertEqual(len(self.manager._history), 251)
            self.assertEqual(self.manager._history[0]["title"], "Fresh Track")
            self.assertTrue(bool(self.manager._history[0]["artwork_hash"]))

        self.assertEqual(len(read_calls), 1)
        self.assertFalse(read_calls[0]["include_artwork_bytes"])
        persisted = json.loads((self.data_dir / "history.json").read_text(encoding="utf-8"))
        self.assertEqual(len(persisted), 251)

    def test_sync_cd_tags_does_not_block_get_state(self) -> None:
        tracks = []
        for idx in range(1, 5):
            fp = self.output_dir / f"{idx:02d} - Art - Song {idx}.mp3"
            fp.write_bytes(b"FAKE_MP3")
            tracks.append(
                {
                    "id": f"sync-{idx}",
                    "filepath": str(fp),
                    "filename": fp.name,
                    "title": f"Song {idx}",
                    "artist": "Art",
                    "track_number": str(idx),
                    "duration_sec": 180,
                    "size_bytes": 8,
                    "file_exists": True,
                }
            )
        with self.manager._lock:
            self.manager._cd_tracks = tracks

        def slow_write(*args, **kwargs):
            time.sleep(0.15)
            return None

        sync_done = threading.Event()
        with (
            patch.object(dm_module, "read_mp3_tags", return_value={"title": "Song", "artist": "Art"}),
            patch.object(dm_module, "write_mp3_tags", side_effect=slow_write),
        ):
            t = threading.Thread(
                target=lambda: (self.manager.sync_cd_tags_and_filenames(rename_files=False), sync_done.set()),
                daemon=True,
            )
            t.start()
            time.sleep(0.05)

            t0 = time.monotonic()
            state = self.manager.get_state()
            elapsed = time.monotonic() - t0

            self.assertEqual(len(state["cd_project"]["tracks"]), 4)
            self.assertLess(elapsed, 0.25)
            self.assertTrue(sync_done.wait(timeout=3.0))

    def test_cached_cover_endpoint_serves_conditional_etag(self) -> None:
        buf = io.BytesIO()
        Image.new("RGB", (120, 120), (10, 200, 140)).save(buf, format="JPEG")
        cover_hash, cache_url = cover_store_module.store_cover_bytes(buf.getvalue())
        self.assertTrue(bool(cover_hash))

        with self.client.get(cache_url) as resp:
            self.assertEqual(resp.status_code, 200)
            self.assertIn("immutable", resp.headers.get("Cache-Control", ""))
            etag = resp.headers.get("ETag")
            self.assertTrue(bool(etag))

        with self.client.get(cache_url, headers={"If-None-Match": etag}) as resp304:
            self.assertEqual(resp304.status_code, 304)


if __name__ == "__main__":
    unittest.main(verbosity=2)
