"""Unit and integration tests for duplicate detection, queue protection, and CD playlist deduplication."""

from __future__ import annotations

import shutil
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from backend import app as app_module
from backend import config as config_module
from backend import download_manager as dm_module
from backend.duplicates import are_songs_duplicate, find_duplicate_match, normalize_title


class DuplicateMatchingTests(unittest.TestCase):
    def test_normalization_and_variants(self) -> None:
        self.assertEqual(normalize_title("Praise The Lord (Da Shine) [feat. Skepta]"), "praise the lord da shine")
        self.assertEqual(normalize_title("Get Lucky (Official Audio) ft. Pharrell Williams"), "get lucky")
        self.assertEqual(normalize_title("Bohemian Rhapsody (Remastered 2011)"), "bohemian rhapsody")
        self.assertEqual(normalize_title("Bohemian Rhapsody (Live at Wembley)"), "bohemian rhapsody live at wembley")

    def test_matches_feat_mojibake_and_youtube_variants(self) -> None:
        cd_track = {
            "title": "Praise The Lord (Da Shine) [feat. Skepta]",
            "artist": "A$AP Rocky",
            "filepath": r"C:\Music\02 - A$AP Rocky - Praise The Lord.mp3",
        }
        yt_cand = {
            "source": "youtube",
            "title": "Praise The Lord (Da Shine) ft. Skepta",
            "artist": "A$AP Rocky",
            "raw_title": "A$AP Rocky - Praise The Lord (Da Shine) (Official Video) ft. Skepta",
            "channel": "ASAPRockyVEVO",
            "youtube_url": "https://www.youtube.com/watch?v=Kbj2Zss-5GY",
        }
        self.assertTrue(are_songs_duplicate(cd_track, yt_cand))

        # Mojibake stored in legacy JSON vs clean UTF-8 search result
        mojibake_track = {"title": "Ora che non ho piÃ¹ te", "artist": "Cesare Cremonini"}
        clean_cand = {"title": "Ora che non ho più te", "artist": "Cesare Cremonini"}
        self.assertTrue(are_songs_duplicate(mojibake_track, clean_cand))

        # Guè mojibake & Tyler, The Creator comma safety
        self.assertTrue(
            are_songs_duplicate(
                {"title": "Cookies N' Cream", "artist": "GuÃ¨, ANNA & Sfera Ebbasta"},
                {"title": "Cookies N' Cream", "artist": "Guè"},
            )
        )
        self.assertFalse(
            are_songs_duplicate(
                {"title": "See You Again (feat. Kali Uchis)", "artist": "Tyler, The Creator"},
                {"title": "See You Again", "artist": "Wiz Khalifa & Charlie Puth"},
            )
        )

    def test_different_artists_same_title_not_duplicate(self) -> None:
        self.assertFalse(
            are_songs_duplicate(
                {"title": "Deja Vu (feat. Bob Taylor)", "artist": "Inna & Bob Taylor"},
                {"title": "deja vu", "artist": "Olivia Rodrigo"},
            )
        )
        self.assertFalse(
            are_songs_duplicate(
                {"title": "Fame", "artist": "Irene Cara"},
                {"title": "Fame", "artist": "David Bowie"},
            )
        )

    def test_youtube_id_and_remix_distinction(self) -> None:
        self.assertTrue(
            are_songs_duplicate(
                {"title": "A", "artist": "X", "youtube_url": "https://youtu.be/dQw4w9WgXcQ"},
                {"title": "B", "artist": "Y", "youtube_url": "https://www.youtube.com/watch?v=dQw4w9WgXcQ"},
            )
        )
        self.assertFalse(
            are_songs_duplicate(
                {"title": "Passionfruit", "artist": "Drake"},
                {"title": "Passionfruit (Remix)", "artist": "Drake"},
            )
        )

    def test_find_duplicate_match_checks_playlist_and_queue(self) -> None:
        cd = [{"id": "t1", "title": "Passionfruit", "artist": "Drake", "filepath": "a.mp3"}]
        jobs = [
            {
                "id": "j1",
                "status": "downloading",
                "youtube_url": "",
                "metadata": {"title": "Get Lucky", "artist": "Daft Punk"},
            },
            {
                "id": "j2",
                "status": "error",
                "youtube_url": "",
                "metadata": {"title": "Yellow", "artist": "Coldplay"},
            },
        ]
        m1 = find_duplicate_match({"title": "Passionfruit", "artist": "Drake"}, cd, jobs)
        self.assertIsNotNone(m1)
        self.assertEqual(m1["reason"], "in_playlist")

        m2 = find_duplicate_match({"title": "Get Lucky (feat. Pharrell)", "artist": "Daft Punk"}, cd, jobs)
        self.assertIsNotNone(m2)
        self.assertEqual(m2["reason"], "in_queue")

        # Errored jobs do not block re-downloading
        m3 = find_duplicate_match({"title": "Yellow", "artist": "Coldplay"}, cd, jobs)
        self.assertIsNone(m3)


class QueueAndCdDeduplicationApiTests(unittest.TestCase):
    def setUp(self) -> None:
        self.tmp_dir = Path(tempfile.mkdtemp(prefix="discforge_dup_test_"))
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

        # Seed CD project with an existing song AND an existing duplicate to test cleanup
        (self.data_dir / "cd_project.json").write_text(
            """[
  {
    "id": "cd-1",
    "filepath": "C:\\\\fake\\\\01 - Drake - Passionfruit.mp3",
    "filename": "01 - Drake - Passionfruit.mp3",
    "title": "Passionfruit",
    "artist": "Drake",
    "track_number": "1",
    "duration_sec": 299,
    "size_bytes": 1000
  },
  {
    "id": "cd-2",
    "filepath": "C:\\\\fake\\\\02 - Daft Punk - Get Lucky.mp3",
    "filename": "02 - Daft Punk - Get Lucky.mp3",
    "title": "Get Lucky",
    "artist": "Daft Punk",
    "track_number": "2",
    "duration_sec": 248,
    "size_bytes": 1000
  },
  {
    "id": "cd-3",
    "filepath": "C:\\\\fake\\\\03 - Drake - Passionfruit (2).mp3",
    "filename": "03 - Drake - Passionfruit (2).mp3",
    "title": "Passionfruit (Official Audio)",
    "artist": "Drake",
    "track_number": "3",
    "duration_sec": 299,
    "size_bytes": 1000
  }
]""",
            encoding="utf-8",
        )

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

    def test_enqueue_skips_playlist_and_batch_duplicates(self) -> None:
        with patch.object(dm_module.DownloadManager, "_process_job", return_value=None):
            # 1. Single song already in playlist -> skipped
            resp1 = self.client.post(
                "/api/queue",
                json={"items": [{"title": "Passionfruit", "artist": "Drake"}]},
            )
            self.assertEqual(resp1.status_code, 200)
            data1 = resp1.get_json()
            self.assertEqual(len(data1["jobs"]), 0)
            self.assertEqual(data1["skipped_count"], 1)
            self.assertEqual(data1["skipped_duplicates"][0]["reason"], "in_playlist")

            # 2. Playlist batch containing: 1 existing in playlist, 2 identical new tracks, 1 distinct new track
            resp2 = self.client.post(
                "/api/queue",
                json={
                    "items": [
                        {"title": "Get Lucky (feat. Pharrell)", "artist": "Daft Punk"},
                        {"title": "Yellow", "artist": "Coldplay"},
                        {"title": "Yellow (Official Video)", "artist": "Coldplay"},
                        {"title": "Numb", "artist": "Linkin Park"},
                    ]
                },
            )
            self.assertEqual(resp2.status_code, 201)
            data2 = resp2.get_json()
            self.assertEqual(len(data2["jobs"]), 2)
            self.assertEqual(data2["skipped_count"], 2)
            reasons = {s["reason"] for s in data2["skipped_duplicates"]}
            self.assertEqual(reasons, {"in_playlist", "duplicate_in_batch"})

            # 3. Re-submitting Yellow while it is active in queue -> skipped as in_queue
            resp3 = self.client.post(
                "/api/queue",
                json={"items": [{"title": "Yellow", "artist": "Coldplay"}]},
            )
            self.assertEqual(resp3.status_code, 200)
            data3 = resp3.get_json()
            self.assertEqual(len(data3["jobs"]), 0)
            self.assertEqual(data3["skipped_duplicates"][0]["reason"], "in_queue")

    def test_remove_cd_duplicates_endpoint(self) -> None:
        resp = self.client.post("/api/cd-project/remove-duplicates")
        self.assertEqual(resp.status_code, 200)
        data = resp.get_json()
        self.assertEqual(data["removed_count"], 1)
        self.assertEqual(data["removed_ids"], ["cd-3"])
        self.assertEqual([t["id"] for t in data["tracks"]], ["cd-1", "cd-2"])
        self.assertEqual([t["track_number"] for t in data["tracks"]], ["1", "2"])

    def test_cd_add_single_blocks_duplicate_track(self) -> None:
        fake_mp3 = self.output_dir / "Passionfruit.mp3"
        fake_mp3.write_bytes(b"")
        with patch.object(
            dm_module,
            "read_mp3_tags",
            return_value={
                "filepath": str(fake_mp3),
                "filename": fake_mp3.name,
                "title": "Passionfruit",
                "artist": "Drake",
                "album": "More Life",
                "album_artist": "Drake",
                "year": "2017",
                "genre": "Hip-Hop/Rap",
                "duration_sec": 299,
                "size_bytes": 1234,
                "bitrate_kbps": 320,
                "artwork_data_url": "",
            },
        ):
            resp = self.client.post("/api/cd-project/add", json={"filepath": str(fake_mp3)})
            self.assertEqual(resp.status_code, 200)
            data = resp.get_json()
            self.assertTrue(data["already_in_cd"])
            self.assertEqual(data["added"], [])
            self.assertEqual(data["skipped_count"], 1)

            resp_batch = self.client.post("/api/cd-project/add", json={"filepaths": [str(fake_mp3)]})
            self.assertEqual(resp_batch.status_code, 200)
            bdata = resp_batch.get_json()
            self.assertEqual(bdata["added"], [])
            self.assertEqual(bdata["skipped_count"], 1)


if __name__ == "__main__":
    unittest.main(verbosity=2)
