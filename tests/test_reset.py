"""Tests for full factory reset (/api/reset & DownloadManager.reset_all)."""

from __future__ import annotations

import json
import shutil
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from backend import app as app_module
from backend import config as config_module
from backend import cover_store as cover_store_module
from backend import download_manager as dm_module
from backend import metadata_service as ms_module


class FactoryResetTests(unittest.TestCase):
    def setUp(self) -> None:
        self.tmp_dir = Path(tempfile.mkdtemp(prefix="discforge_reset_test_"))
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
        ms_module.clear_metadata_caches()

        # Seed cached cover + MP3 file on disk + persisted history + persisted CD playlist + custom settings
        cover_hash, cover_cache_url = cover_store_module.store_cover_bytes(b"FAKE_JPEG_DATA_FOR_TEST")
        self.mp3_file = self.output_dir / "01 - Artist - Track.mp3"
        self.mp3_file.write_bytes(b"FAKE_MP3_CONTENT")

        config_module.atomic_write_json(
            self.data_dir / "history.json",
            [
                {
                    "id": "hist-1",
                    "filepath": str(self.mp3_file),
                    "filename": self.mp3_file.name,
                    "title": "Track",
                    "artist": "Artist",
                    "album": "Album",
                    "album_artist": "Artist",
                    "track_number": "1",
                    "track_total": "10",
                    "disc_number": "1",
                    "year": "2024",
                    "genre": "Pop",
                    "duration_sec": 180,
                    "size_bytes": 16,
                    "bitrate_kbps": 192,
                    "id3_version": "ID3v2.3",
                    "artwork_hash": cover_hash,
                    "artwork_cache_url": cover_cache_url,
                    "youtube_url": "https://www.youtube.com/watch?v=dQw4w9WgXcQ",
                    "downloaded_at": 1700000000.0,
                }
            ],
        )
        config_module.atomic_write_json(
            self.data_dir / "cd_project.json",
            [
                {
                    "id": "cd-1",
                    "filepath": str(self.mp3_file),
                    "filename": self.mp3_file.name,
                    "title": "Track",
                    "artist": "Artist",
                    "album": "Album",
                    "album_artist": "Artist",
                    "track_number": "1",
                    "year": "2024",
                    "genre": "Pop",
                    "duration_sec": 180,
                    "size_bytes": 16,
                    "bitrate_kbps": 192,
                    "artwork_hash": cover_hash,
                    "artwork_cache_url": cover_cache_url,
                }
            ],
        )
        config_module.save_settings(
            {
                "output_dir": str(self.output_dir),
                "bitrate": "192",
                "sample_rate": 48000,
                "cd_max_filename_chars": 48,
                "max_concurrent_downloads": 4,
            }
        )

        # Populate in-memory caches in metadata_service
        ms_module._yt_resolve_cache.get_or_load(("test", "artist"), lambda: {"best": {"youtube_url": "x"}})
        ms_module._cover_bytes_cache.get_or_load(("cover", 500), lambda: b"cached_bytes")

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
        ms_module.clear_metadata_caches()
        shutil.rmtree(self.tmp_dir, ignore_errors=True)

    def test_api_reset_clears_history_cd_covers_queue_caches_and_restores_defaults(self) -> None:
        # Enqueue a paused job without spawning background downloads
        with patch.object(self.manager._executor, "submit"):
            enq = self.client.post(
                "/api/queue",
                json={"title": "Queued Song", "artist": "Tester", "add_to_cd": True},
            )
            self.assertEqual(enq.status_code, 201)

        resp = self.client.post("/api/reset")
        self.assertEqual(resp.status_code, 200)
        payload = resp.get_json()
        self.assertTrue(payload["ok"])
        self.assertEqual(payload["cleared_history"], 1)
        self.assertEqual(payload["cleared_cd_tracks"], 1)
        self.assertEqual(payload["cleared_jobs"], 1)
        self.assertEqual(payload["removed_covers"], 1)

        # Returned state is wiped and settings reset to factory defaults
        state = payload["state"]
        self.assertEqual(state["history"], [])
        self.assertEqual(state["jobs"], [])
        self.assertEqual(state["cd_project"]["tracks"], [])
        self.assertEqual(state["cd_project"]["track_count"], 0)
        self.assertEqual(state["settings"]["bitrate"], "320")
        self.assertEqual(state["settings"]["sample_rate"], 44100)
        self.assertEqual(state["settings"]["cd_max_filename_chars"], 64)
        self.assertEqual(state["settings"]["max_concurrent_downloads"], 2)
        self.assertEqual(state["settings"]["theme"], "system")
        self.assertEqual(state["settings"]["sidebar_collapsed"], False)
        self.assertEqual(self.manager._download_gate.limit, 2)

        # Persisted JSON files on disk are empty/default
        self.assertEqual(json.loads((self.data_dir / "history.json").read_text(encoding="utf-8")), [])
        self.assertEqual(json.loads((self.data_dir / "cd_project.json").read_text(encoding="utf-8")), [])
        persisted_settings = json.loads((self.data_dir / "settings.json").read_text(encoding="utf-8"))
        self.assertEqual(persisted_settings["bitrate"], "320")
        self.assertEqual(persisted_settings["cd_max_filename_chars"], 64)
        self.assertEqual(persisted_settings["theme"], "system")
        self.assertEqual(persisted_settings["sidebar_collapsed"], False)

        # Cover vault and in-memory metadata caches are empty
        remaining_covers = list((self.data_dir / "covers").iterdir())
        self.assertEqual(remaining_covers, [])
        self.assertEqual(len(ms_module._yt_resolve_cache._entries), 0)
        self.assertEqual(len(ms_module._cover_bytes_cache._entries), 0)

        # User's downloaded MP3 file on disk stays untouched
        self.assertTrue(self.mp3_file.is_file())
        self.assertEqual(self.mp3_file.read_bytes(), b"FAKE_MP3_CONTENT")

    def test_settings_and_ui_preferences_persist_across_restart(self) -> None:
        custom_out = self.tmp_dir / "custom_mp3"
        put_res = self.client.put(
            "/api/settings",
            json={
                "output_dir": str(custom_out),
                "bitrate": "256",
                "sample_rate": 48000,
                "cd_max_filename_chars": 52,
                "cd_split_folders": False,
                "max_concurrent_downloads": 3,
                "theme": "light",
                "sidebar_collapsed": True,
            },
        )
        self.assertEqual(put_res.status_code, 200)
        saved = put_res.get_json()
        self.assertEqual(saved["theme"], "light")
        self.assertTrue(saved["sidebar_collapsed"])

        # Simulate process restart: clear settings memory cache and instantiate fresh app
        config_module._settings_cache = None
        config_module._settings_cache_path = None
        config_module._settings_cache_mtime_ns = None
        fresh_app = app_module.create_app()
        fresh_client = fresh_app.test_client()
        try:
            state = fresh_client.get("/api/state").get_json()
            reloaded = state["settings"]
            self.assertEqual(reloaded["output_dir"], str(custom_out))
            self.assertEqual(reloaded["bitrate"], "256")
            self.assertEqual(reloaded["sample_rate"], 48000)
            self.assertEqual(reloaded["cd_max_filename_chars"], 52)
            self.assertFalse(reloaded["cd_split_folders"])
            self.assertEqual(reloaded["max_concurrent_downloads"], 3)
            self.assertEqual(reloaded["theme"], "light")
            self.assertTrue(reloaded["sidebar_collapsed"])
        finally:
            fresh_app.extensions["download_manager"].flush()

    def test_library_refresh_prunes_deleted_mp3_files(self) -> None:
        # Delete the seeded MP3 file from disk directly (simulating Windows Explorer deletion)
        self.assertTrue(self.mp3_file.is_file())
        self.mp3_file.unlink()

        res = self.client.post("/api/library/refresh")
        self.assertEqual(res.status_code, 200)
        data = res.get_json()
        self.assertEqual(data["removed_count"], 1)
        self.assertEqual(data["history"], [])

        state = self.client.get("/api/state").get_json()
        self.assertEqual(state["history"], [])
        self.assertFalse(state["cd_project"]["tracks"][0]["file_exists"])


if __name__ == "__main__":
    unittest.main()
