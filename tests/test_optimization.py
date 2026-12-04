"""Unit and integration tests for DiscForge performance optimizations."""

from __future__ import annotations

import base64
import gzip
import io
import json
import shutil
import tempfile
import threading
import unittest
import urllib.request
from pathlib import Path

from PIL import Image
from waitress import create_server

from backend import app as app_module
from backend import config as config_module
from backend import download_manager as dm_module
from backend.duplicates import SongDuplicateIndex, are_songs_duplicate
from backend.metadata_service import extract_mp3_cover_bytes, read_mp3_tags, write_mp3_tags


def _make_sample_jpeg_data_url() -> tuple[bytes, str]:
    buf = io.BytesIO()
    img = Image.new("RGB", (64, 64), (62, 207, 142))
    img.save(buf, format="JPEG", quality=85, progressive=False)
    raw = buf.getvalue()
    b64 = base64.b64encode(raw).decode("ascii")
    return raw, f"data:image/jpeg;base64,{b64}"


def _make_minimal_mp3_bytes() -> bytes:
    # Valid MPEG1 Layer3 128kbps 44100Hz frame header (417 bytes per frame)
    frame = b"\xff\xfb\x90\x00" + (b"\x00" * 413)
    return frame * 4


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
        config_module.save_settings({"output_dir": str(self.output_dir)})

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

    def test_cover_vault_migration_dedup_and_caching(self) -> None:
        raw_jpeg, data_url = _make_sample_jpeg_data_url()
        mp3_path = self.output_dir / "01 - Test - Song.mp3"
        mp3_path.write_bytes(_make_minimal_mp3_bytes())

        (self.data_dir / "cd_project.json").write_text(
            json.dumps(
                [
                    {
                        "id": "cd-1",
                        "filepath": str(mp3_path),
                        "filename": mp3_path.name,
                        "title": "Song",
                        "artist": "Test",
                        "track_number": "1",
                        "duration_sec": 180,
                        "size_bytes": len(_make_minimal_mp3_bytes()),
                        "artwork_data_url": data_url,
                    }
                ]
            ),
            encoding="utf-8",
        )
        (self.data_dir / "history.json").write_text(
            json.dumps(
                [
                    {
                        "id": "h-1",
                        "filepath": str(mp3_path),
                        "filename": mp3_path.name,
                        "title": "Song",
                        "artist": "Test",
                        "track_number": "1",
                        "track_total": "1",
                        "disc_number": "1",
                        "year": "2026",
                        "genre": "Pop",
                        "duration_sec": 180,
                        "size_bytes": len(_make_minimal_mp3_bytes()),
                        "bitrate_kbps": 128,
                        "id3_version": "ID3v2.3",
                        "artwork_data_url": data_url,
                        "youtube_url": "",
                        "downloaded_at": 1.0,
                    }
                ]
            ),
            encoding="utf-8",
        )

        app = app_module.create_app()
        client = app.test_client()

        # Cover Vault deduplicated 2 identical inline covers into 1 disk file
        covers = list((self.data_dir / "covers").glob("*.jpg"))
        self.assertEqual(len(covers), 1)
        self.assertEqual(covers[0].read_bytes(), raw_jpeg)

        # Inline base64 removed from persisted JSON
        cd_text = (self.data_dir / "cd_project.json").read_text(encoding="utf-8")
        hist_text = (self.data_dir / "history.json").read_text(encoding="utf-8")
        self.assertNotIn("data:image/jpeg;base64,", cd_text)
        self.assertNotIn("data:image/jpeg;base64,", hist_text)

        # /api/state serves lightweight cache URLs and supports gzip
        state_resp = client.get("/api/state", headers={"Accept-Encoding": "gzip"})
        self.assertEqual(state_resp.status_code, 200)
        raw_body = state_resp.data
        if state_resp.headers.get("Content-Encoding") == "gzip":
            raw_body = gzip.decompress(raw_body)
        state = json.loads(raw_body.decode("utf-8"))
        cache_url = state["cd_project"]["tracks"][0]["artwork_cache_url"]
        self.assertTrue(cache_url.startswith("/api/covers/"))
        self.assertNotIn("artwork_data_url", state["cd_project"]["tracks"][0])

        # /api/covers/<hash>.jpg returns immutable cached JPEG
        img_resp = client.get(cache_url)
        self.assertEqual(img_resp.status_code, 200)
        self.assertEqual(img_resp.data, raw_jpeg)
        self.assertIn("immutable", img_resp.headers.get("Cache-Control", ""))

        # Invalid cover filename is rejected
        bad_resp = client.get("/api/covers/not-valid-name.jpg")
        self.assertEqual(bad_resp.status_code, 400)

    def test_delta_sse_job_progress_payload_is_tiny(self) -> None:
        app = app_module.create_app()
        manager = app.extensions["download_manager"]
        sub_q = manager.subscribe()
        try:
            manager._jobs["job-1"] = {
                "id": "job-1",
                "status": "queued",
                "stage_label": "In coda",
                "progress": 0.0,
                "speed": "",
                "eta": "",
                "error": "",
                "youtube_url": "",
                "output_dir": str(self.output_dir),
                "add_to_cd": True,
                "filepath": "",
                "filename": "",
                "size_bytes": 0,
                "created_at": 1.0,
                "metadata": {"title": "Song", "artist": "Artist"},
            }
            manager._job_order.append("job-1")
            manager._update_job(
                "job-1",
                broadcast_mode="job_progress",
                status="downloading",
                stage_label="Download audio...",
                progress=55.5,
                speed="2.5MiB/s",
                eta="00:03",
            )
            event = sub_q.get_nowait()
            self.assertEqual(event["type"], "job_progress")
            serialized = config_module.dumps_json_bytes(event)
            self.assertLess(len(serialized), 256)
            self.assertNotIn("cd_project", event["data"])
            self.assertNotIn("history", event["data"])
        finally:
            manager.unsubscribe(sub_q)

    def test_deferred_flush_writes_atomically(self) -> None:
        manager = dm_module.DownloadManager()
        manager._history.append({"id": "h-flush", "title": "Flush Test", "artist": "Tester"})
        manager._save_history(immediate=False)
        manager.flush()
        loaded = json.loads((self.data_dir / "history.json").read_text(encoding="utf-8"))
        self.assertEqual(len(loaded), 1)
        self.assertEqual(loaded[0]["id"], "h-flush")
        tmp_leftovers = list(self.data_dir.glob("*.tmp"))
        self.assertEqual(tmp_leftovers, [])

    def test_indexed_duplicate_equivalence(self) -> None:
        tracks = [
            {"id": "1", "title": "Ora che non ho piÃ¹ te", "artist": "Cesare Cremonini", "filepath": "C:\\a.mp3"},
            {"id": "2", "title": "Cookies N' Cream", "artist": "GuÃ¨, ANNA & Sfera Ebbasta"},
            {"id": "3", "title": "See You Again (feat. Kali Uchis)", "artist": "Tyler, The Creator"},
            {"id": "4", "title": "Passionfruit", "artist": "Drake", "youtube_url": "https://youtu.be/abc123def45"},
            {"id": "5", "title": "Artist Reversed", "artist": "Title Reversed", "source": "youtube"},
            {"id": "6", "source": "youtube", "title": "Daft Punk Get Lucky", "artist": "DaftPunkVEVO", "raw_title": "Daft Punk Get Lucky Official Audio", "channel": "DaftPunkVEVO"},
        ]
        probes = [
            {"title": "Ora che non ho più te", "artist": "Cesare Cremonini"},
            {"title": "Cookies N' Cream", "artist": "Guè"},
            {"title": "See You Again", "artist": "Wiz Khalifa & Charlie Puth"},
            {"title": "Other", "artist": "Other", "youtube_url": "https://www.youtube.com/watch?v=abc123def45"},
            {"title": "Passionfruit (Remix)", "artist": "Drake"},
            {"title": "Title Reversed", "artist": "Artist Reversed", "source": "youtube"},
            {"title": "Get Lucky", "artist": "Daft Punk"},
            {"title": "Get Lucky (Remix)", "artist": "Daft Punk"},
            {"title": "Completely New", "artist": "New Artist"},
        ]

        idx = SongDuplicateIndex(tracks)
        for probe in probes:
            linear = next((t for t in tracks if are_songs_duplicate(probe, t)), None)
            indexed = idx.find_match(probe)
            self.assertEqual(
                indexed["id"] if indexed else None,
                linear["id"] if linear else None,
                msg=f"Mismatch for probe: {probe}",
            )

    def test_fast_path_write_preserves_apic_and_read_can_skip_artwork(self) -> None:
        raw_jpeg, data_url = _make_sample_jpeg_data_url()
        mp3_file = self.output_dir / "fastpath.mp3"
        mp3_file.write_bytes(_make_minimal_mp3_bytes())

        write_mp3_tags(
            mp3_file,
            {
                "title": "Initial Title",
                "artist": "Initial Artist",
                "track_number": "1",
                "artwork_data_url": data_url,
            },
            id3v23=True,
            embed_cover=True,
            preserve_existing_cover=False,
        )

        # Light read skips base64 encoding
        light = read_mp3_tags(mp3_file, include_artwork=False)
        self.assertEqual(light["title"], "Initial Title")
        self.assertEqual(light["artwork_data_url"], "")

        # Updating text tags without passing cover preserves existing APIC cover intact
        write_mp3_tags(
            mp3_file,
            {
                "title": "Updated Title",
                "artist": "Initial Artist",
                "track_number": "2",
                "track_total": "10",
            },
            id3v23=True,
            embed_cover=True,
            preserve_existing_cover=True,
        )
        full = read_mp3_tags(mp3_file, include_artwork=True)
        self.assertEqual(full["title"], "Updated Title")
        self.assertEqual(full["track_number"], "2")
        self.assertEqual(full["track_total"], "10")
        self.assertTrue(full["artwork_data_url"].startswith("data:image/jpeg;base64,"))
        self.assertIsNotNone(extract_mp3_cover_bytes(mp3_file))

    def test_waitress_serves_sse_and_health_pep3333(self) -> None:
        app = app_module.create_app()
        server = create_server(app, host="127.0.0.1", port=0, threads=4)
        port = server.effective_port
        thread = threading.Thread(target=server.run, daemon=True)
        thread.start()
        try:
            with urllib.request.urlopen(f"http://127.0.0.1:{port}/api/health", timeout=2) as h:
                self.assertEqual(h.status, 200)
            with urllib.request.urlopen(f"http://127.0.0.1:{port}/api/events", timeout=2) as sse:
                self.assertEqual(sse.status, 200)
                first_line = sse.readline().decode("utf-8")
                self.assertTrue(first_line.startswith("data: "))
                payload = json.loads(first_line[6:])
                self.assertEqual(payload["type"], "state")
        finally:
            server.close()


if __name__ == "__main__":
    unittest.main(verbosity=2)
