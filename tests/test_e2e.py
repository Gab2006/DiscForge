"""End-to-end verification tests for DiscForge backend, ID3v2.3 tagging, and CD export."""

from __future__ import annotations

import shutil
import tempfile
import time
import unittest
from pathlib import Path

import mutagen.id3
import mutagen.mp3

from backend import app as app_module
from backend import config as config_module
from backend import download_manager as dm_module


class DiscForgeE2ETests(unittest.TestCase):
    def setUp(self) -> None:
        self.tmp_dir = Path(tempfile.mkdtemp(prefix="discforge_test_"))
        self.data_dir = self.tmp_dir / "data"
        self.output_dir = self.tmp_dir / "output"
        self.export_dir = self.tmp_dir / "cd_export"
        self.data_dir.mkdir(parents=True, exist_ok=True)
        self.output_dir.mkdir(parents=True, exist_ok=True)
        self.export_dir.mkdir(parents=True, exist_ok=True)

        # Isolate config & persistence files to temp directory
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

        config_module.save_settings({"output_dir": str(self.output_dir), "bitrate": "320"})
        self.flask_app = app_module.create_app()
        self.client = self.flask_app.test_client()

    def tearDown(self) -> None:
        (
            config_module.DATA_DIR,
            config_module.SETTINGS_FILE,
            config_module.HISTORY_FILE,
            config_module.CD_PROJECT_FILE,
            dm_module.HISTORY_FILE,
            dm_module.CD_PROJECT_FILE,
        ) = self._orig_paths
        shutil.rmtree(self.tmp_dir, ignore_errors=True)

    def test_full_search_download_id3_and_cd_export(self) -> None:
        # 1. Health & built frontend serving
        health = self.client.get("/api/health")
        self.assertEqual(health.status_code, 200)
        hdata = health.get_json()
        self.assertTrue(hdata["ok"])
        self.assertTrue(hdata["ffmpeg"])
        self.assertTrue(hdata["node"])

        index_resp = self.client.get("/")
        self.assertEqual(index_resp.status_code, 200)
        self.assertIn(b"DiscForge", index_resp.data)

        # 2. Search song by title & artist
        search_resp = self.client.get("/api/search?q=Daft+Punk+Get+Lucky&mode=smart")
        self.assertEqual(search_resp.status_code, 200)
        sdata = search_resp.get_json()
        self.assertGreater(len(sdata["itunes"]), 0)
        self.assertGreater(len(sdata["youtube"]), 0)
        song = sdata["itunes"][0]

        # 3. Enqueue download with iTunes metadata (auto-resolving YouTube audio)
        enqueue_resp = self.client.post(
            "/api/queue",
            json={
                "items": [
                    {
                        "title": song["title"],
                        "artist": song["artist"],
                        "album": song["album"],
                        "album_artist": song["album_artist"],
                        "track_number": "1",
                        "track_total": "13",
                        "year": song["year"],
                        "genre": song["genre"],
                        "artwork_url": song["artwork_url"],
                        "duration_sec": song["duration_sec"],
                        "add_to_cd": True,
                    }
                ]
            },
        )
        self.assertEqual(enqueue_resp.status_code, 201)
        job_id = enqueue_resp.get_json()["jobs"][0]["id"]

        # 4. Wait for background download, FFmpeg conversion & ID3v2.3 tagging
        final_job = None
        for _ in range(120):
            state = self.client.get("/api/state").get_json()
            matches = [j for j in state["jobs"] if j["id"] == job_id]
            if matches and matches[0]["status"] in ("completed", "error", "cancelled"):
                final_job = matches[0]
                break
            time.sleep(0.5)

        self.assertIsNotNone(final_job, "Download job timed out")
        self.assertEqual(final_job["status"], "completed", msg=final_job.get("error"))
        mp3_path = Path(final_job["filepath"])
        self.assertTrue(mp3_path.is_file())

        # 5. Verify raw ID3v2.3 tags, audio properties & embedded cover art
        audio = mutagen.mp3.MP3(str(mp3_path))
        self.assertEqual(audio.info.sample_rate, 44100)
        self.assertGreaterEqual(round(audio.info.bitrate / 1000), 300)

        id3 = mutagen.id3.ID3(str(mp3_path), translate=False)
        self.assertEqual(id3.version, (2, 3, 0))
        self.assertEqual(str(id3["TIT2"]), song["title"])
        self.assertEqual(str(id3["TPE1"]), song["artist"])
        self.assertEqual(str(id3["TALB"]), song["album"])
        self.assertEqual(str(id3["TYER"]), song["year"])
        self.assertGreater(len(id3.getall("APIC")), 0, "Expected embedded cover art")
        # Also verify ID3v1 footer for legacy car stereos
        raw_tail = mp3_path.read_bytes()[-128:]
        self.assertTrue(raw_tail.startswith(b"TAG"), "Expected ID3v1 TAG block")

        # 6. Edit ID3 tags on saved MP3
        upd_resp = self.client.post(
            "/api/tags/update",
            json={
                "filepath": str(mp3_path),
                "metadata": {
                    "title": song["title"],
                    "artist": song["artist"],
                    "album": "CD Compilation 2026",
                    "album_artist": "Various Artists",
                    "track_number": "1",
                    "year": "2026",
                    "genre": "Disco",
                    "comment": "Masterizzato con DiscForge",
                },
            },
        )
        self.assertEqual(upd_resp.status_code, 200)
        upd_data = upd_resp.get_json()
        self.assertEqual(upd_data["album"], "CD Compilation 2026")
        self.assertTrue(upd_data["artwork_data_url"].startswith("data:image/jpeg;base64,"))

        # 7. Sync CD tags & Export CD folder
        sync_resp = self.client.post("/api/cd-project/sync-tags", json={"rename_files": True})
        self.assertEqual(sync_resp.status_code, 200)
        self.assertEqual(sync_resp.get_json()["updated"], 1)

        export_resp = self.client.post(
            "/api/cd-project/export",
            json={"destination_dir": str(self.export_dir), "project_name": "Estate 2026"},
        )
        self.assertEqual(export_resp.status_code, 200)
        ex_data = export_resp.get_json()
        self.assertEqual(ex_data["exported_count"], 1)
        exported_folder = Path(ex_data["export_dir"])
        self.assertTrue((exported_folder / "TRACKLIST.txt").is_file())
        self.assertTrue((exported_folder / "playlist.m3u").is_file())
        self.assertEqual(len(list(exported_folder.glob("01 - *.mp3"))), 1)


if __name__ == "__main__":
    unittest.main(verbosity=2)

