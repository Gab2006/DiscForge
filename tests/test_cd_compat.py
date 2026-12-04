"""Unit and API tests for CD track renaming (>64 chars Joliet) and 25-track subfolder export."""

from __future__ import annotations

import json
import shutil
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from backend import app as app_module
from backend import config as config_module
from backend import download_manager as dm_module


class CdCompatAndExportTests(unittest.TestCase):
    def setUp(self) -> None:
        self.tmp_dir = Path(tempfile.mkdtemp(prefix="discforge_cd_compat_"))
        self.data_dir = self.tmp_dir / "data"
        self.output_dir = self.tmp_dir / "output"
        self.export_dir = self.tmp_dir / "export"
        self.data_dir.mkdir(parents=True, exist_ok=True)
        self.output_dir.mkdir(parents=True, exist_ok=True)
        self.export_dir.mkdir(parents=True, exist_ok=True)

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

        # Seed 52 tracks (first one intentionally > 64 chars)
        tracks = []
        for idx in range(1, 53):
            if idx == 1:
                fn = "01 - Sean Paul featuring Keyshia Cole - (When You Gonna) Give It Up to Me [Radio Version].mp3"
                title = "(When You Gonna) Give It Up to Me [Radio Version]"
                artist = "Sean Paul featuring Keyshia Cole"
            else:
                fn = f"{idx:02d} - Artist {idx} - Song {idx}.mp3"
                title = f"Song {idx}"
                artist = f"Artist {idx}"
            fp = self.output_dir / fn
            fp.write_bytes(b"FAKE_MP3")
            tracks.append(
                {
                    "id": f"tr-{idx}",
                    "filepath": str(fp),
                    "filename": fn,
                    "title": title,
                    "artist": artist,
                    "album": "Test Album",
                    "album_artist": artist,
                    "track_number": str(idx),
                    "year": "2026",
                    "genre": "Pop",
                    "duration_sec": 180,
                    "size_bytes": 8,
                    "bitrate_kbps": 320,
                    "artwork_data_url": "",
                }
            )

        (self.data_dir / "cd_project.json").write_text(
            json.dumps(tracks, indent=2),
            encoding="utf-8",
        )
        config_module.save_settings({"output_dir": str(self.output_dir)})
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

    def test_settings_defaults_and_validation(self) -> None:
        res = self.client.get("/api/settings")
        self.assertEqual(res.status_code, 200)
        s = res.get_json()
        self.assertTrue(s["cd_warn_long_names"])
        self.assertEqual(s["cd_max_filename_chars"], 64)
        self.assertTrue(s["cd_split_folders"])
        self.assertEqual(s["cd_folder_size"], 25)
        self.assertEqual(s["language"], "en")

        upd = self.client.put(
            "/api/settings",
            json={
                "cd_warn_long_names": False,
                "cd_max_filename_chars": 60,
                "cd_split_folders": True,
                "cd_folder_size": 30,
                "language": "it",
            },
        )
        self.assertEqual(upd.status_code, 200)
        u = upd.get_json()
        self.assertFalse(u["cd_warn_long_names"])
        self.assertEqual(u["cd_max_filename_chars"], 60)
        self.assertEqual(u["cd_folder_size"], 30)
        self.assertEqual(u["language"], "it")

        bad = self.client.put("/api/settings", json={"language": "xx"})
        self.assertEqual(bad.status_code, 200)
        self.assertEqual(bad.get_json()["language"], "it")

    def test_rename_cd_track_and_export_25_per_folder(self) -> None:
        # Rename track 1 to stay <= 64 chars
        r_resp = self.client.post(
            "/api/cd-project/tr-1/rename",
            json={"name": "Sean Paul - Give It Up to Me"},
        )
        self.assertEqual(r_resp.status_code, 200)
        renamed = r_resp.get_json()["track"]
        self.assertEqual(renamed["custom_name"], "Sean Paul - Give It Up to Me")
        self.assertEqual(renamed["filename"], "01 - Sean Paul - Give It Up to Me.mp3")
        self.assertLessEqual(len(renamed["filename"]), 64)
        self.assertTrue(Path(renamed["filepath"]).is_file())

        with (
            patch.object(dm_module, "read_mp3_tags", return_value={"title": "T", "artist": "A"}),
            patch.object(dm_module, "write_mp3_tags", return_value=None),
        ):
            ex_resp = self.client.post(
                "/api/cd-project/export",
                json={
                    "destination_dir": str(self.export_dir),
                    "project_name": "MiTo CD",
                    "split_folders": True,
                    "folder_size": 25,
                },
            )
        self.assertEqual(ex_resp.status_code, 200)
        ex = ex_resp.get_json()
        self.assertEqual(ex["exported_count"], 52)
        self.assertEqual(ex["folder_count"], 3)
        self.assertEqual(
            ex["folders"],
            ["Parte 01 (01-25)", "Parte 02 (26-50)", "Parte 03 (51-52)"],
        )

        root = Path(ex["export_dir"])
        p1_files = sorted(f.name for f in (root / "Parte 01 (01-25)").glob("*.mp3"))
        p2_files = sorted(f.name for f in (root / "Parte 02 (26-50)").glob("*.mp3"))
        p3_files = sorted(f.name for f in (root / "Parte 03 (51-52)").glob("*.mp3"))
        self.assertEqual(len(p1_files), 25)
        self.assertEqual(len(p2_files), 25)
        self.assertEqual(len(p3_files), 2)
        self.assertEqual(p1_files[0], "01 - Sean Paul - Give It Up to Me.mp3")

        m3u_text = (root / "playlist.m3u").read_text(encoding="utf-8")
        self.assertIn("Parte 01 (01-25)/01 - Sean Paul - Give It Up to Me.mp3", m3u_text)
        self.assertIn("Parte 03 (51-52)/52 - Artist 52 - Song 52.mp3", m3u_text)

    def test_custom_folders_block_move_batch_remove_and_export(self) -> None:
        # 1. Create a folder from non-contiguous tracks (tr-2, tr-5)
        f_resp = self.client.post(
            "/api/cd-project/folder",
            json={"name": "Anni 90: Mix?", "track_ids": ["tr-2", "tr-5"]},
        )
        self.assertEqual(f_resp.status_code, 201)
        f_data = f_resp.get_json()
        self.assertEqual(f_data["folder_name"], "Anni 90 Mix")
        tracks = f_data["tracks"]
        # Grouped contiguously at earliest anchor (after tr-1): [tr-1, tr-2, tr-5, tr-3, tr-4, ...]
        self.assertEqual([t["id"] for t in tracks[:5]], ["tr-1", "tr-2", "tr-5", "tr-3", "tr-4"])
        self.assertEqual(tracks[1]["folder"], "Anni 90 Mix")
        self.assertEqual(tracks[2]["folder"], "Anni 90 Mix")

        # Duplicate folder name (case-insensitive) -> 409
        dup_resp = self.client.post(
            "/api/cd-project/folder",
            json={"name": "anni 90 mix", "track_ids": ["tr-3"]},
        )
        self.assertEqual(dup_resp.status_code, 409)

        # Invalid empty folder name -> 400
        bad_resp = self.client.post(
            "/api/cd-project/folder",
            json={"name": "???", "track_ids": ["tr-3"]},
        )
        self.assertEqual(bad_resp.status_code, 400)

        # 2. Move unassigned block [tr-3, tr-6] up -> groups & moves past folder "Anni 90 Mix"
        mv_up = self.client.post(
            "/api/cd-project/move-block",
            json={"track_ids": ["tr-3", "tr-6"], "direction": "up"},
        )
        self.assertEqual(mv_up.status_code, 200)
        mv_tracks = mv_up.get_json()["tracks"]
        # Unassigned units before tr-3 were [tr-1] and [Anni 90 Mix: tr-2, tr-5].
        # Moving up 1 unit puts [tr-3, tr-6] right after tr-1 and before "Anni 90 Mix"!
        self.assertEqual(
            [t["id"] for t in mv_tracks[:6]],
            ["tr-1", "tr-3", "tr-6", "tr-2", "tr-5", "tr-4"],
        )

        # 3. Move [tr-3, tr-6] to top and bottom
        mv_top = self.client.post(
            "/api/cd-project/move-block",
            json={"track_ids": ["tr-3", "tr-6"], "direction": "top"},
        )
        self.assertEqual(mv_top.status_code, 200)
        self.assertEqual([t["id"] for t in mv_top.get_json()["tracks"][:2]], ["tr-3", "tr-6"])

        mv_down = self.client.post(
            "/api/cd-project/move-block",
            json={"track_ids": ["tr-3", "tr-6"], "direction": "bottom"},
        )
        self.assertEqual(mv_down.status_code, 200)
        self.assertEqual([t["id"] for t in mv_down.get_json()["tracks"][-2:]], ["tr-3", "tr-6"])

        # 4. Move subset inside "Anni 90 Mix" (tr-5 up -> swaps before tr-2 within folder)
        mv_in = self.client.post(
            "/api/cd-project/move-block",
            json={"track_ids": ["tr-5"], "direction": "up"},
        )
        self.assertEqual(mv_in.status_code, 200)
        in_tracks = mv_in.get_json()["tracks"]
        folder_slice = [t for t in in_tracks if t.get("folder") == "Anni 90 Mix"]
        self.assertEqual([t["id"] for t in folder_slice], ["tr-5", "tr-2"])

        # 5. Assign tr-4 into "Anni 90 Mix" and rename folder -> "Rock 90"
        as_resp = self.client.post(
            "/api/cd-project/folder/assign",
            json={"name": "Anni 90 Mix", "track_ids": ["tr-4"]},
        )
        self.assertEqual(as_resp.status_code, 200)
        ren_resp = self.client.post(
            "/api/cd-project/folder/rename",
            json={"old_name": "Anni 90 Mix", "new_name": "Rock 90"},
        )
        self.assertEqual(ren_resp.status_code, 200)
        rock_tracks = [t for t in ren_resp.get_json()["tracks"] if t.get("folder") == "Rock 90"]
        self.assertEqual([t["id"] for t in rock_tracks], ["tr-5", "tr-2", "tr-4"])

        # 6. Batch remove tracks [tr-10, tr-11, tr-12] without deleting MP3 files from disk
        kept_mp3 = Path(next(t["filepath"] for t in rock_tracks if t["id"] == "tr-5"))
        del_mp3 = self.output_dir / "10 - Artist 10 - Song 10.mp3"
        self.assertTrue(del_mp3.is_file())
        rm_resp = self.client.post(
            "/api/cd-project/remove-batch",
            json={"track_ids": ["tr-10", "tr-11", "tr-12"]},
        )
        self.assertEqual(rm_resp.status_code, 200)
        rm_data = rm_resp.get_json()
        self.assertEqual(rm_data["removed_count"], 3)
        self.assertEqual(len(rm_data["tracks"]), 49)
        self.assertTrue(del_mp3.is_file())
        self.assertTrue(kept_mp3.is_file())

        # 7. Export with custom folder + unassigned tracks
        with (
            patch.object(dm_module, "read_mp3_tags", return_value={"title": "T", "artist": "A"}),
            patch.object(dm_module, "write_mp3_tags", return_value=None),
        ):
            ex_resp = self.client.post(
                "/api/cd-project/export",
                json={
                    "destination_dir": str(self.export_dir),
                    "project_name": "Custom CD",
                    "split_folders": True,
                    "folder_size": 25,
                },
            )
        self.assertEqual(ex_resp.status_code, 200)
        ex = ex_resp.get_json()
        self.assertEqual(ex["exported_count"], 49)
        root = Path(ex["export_dir"])
        self.assertTrue((root / "Rock 90").is_dir())
        self.assertEqual(len(list((root / "Rock 90").glob("*.mp3"))), 3)
        tracklist_txt = (root / "TRACKLIST.txt").read_text(encoding="utf-8")
        self.assertIn("[Rock 90]", tracklist_txt)
        m3u_txt = (root / "playlist.m3u").read_text(encoding="utf-8")
        self.assertIn("Rock 90/", m3u_txt)

        # 8. Dissolve custom folder -> keeps all 49 tracks in project
        dis_resp = self.client.post(
            "/api/cd-project/folder/dissolve",
            json={"name": "Rock 90"},
        )
        self.assertEqual(dis_resp.status_code, 200)
        dis_data = dis_resp.get_json()
        self.assertTrue(dis_data["dissolved"])
        self.assertEqual(len(dis_data["tracks"]), 49)
        self.assertFalse(any(t.get("folder") for t in dis_data["tracks"]))

    def test_folder_name_length_limit(self):
        # Default and clamping of cd_max_folder_chars (16..120)
        cfg = self.client.get("/api/settings").get_json()
        self.assertEqual(cfg["cd_max_folder_chars"], 64)

        clamped_low = self.client.put("/api/settings", json={"cd_max_folder_chars": 5}).get_json()
        self.assertEqual(clamped_low["cd_max_folder_chars"], 16)

        # Configure limit to 20 chars
        self.client.put("/api/settings", json={"cd_max_folder_chars": 20})
        long_folder = "Cartella con nome decisamente troppo lungo per autoradio"
        res = self.client.post(
            "/api/cd-project/folder",
            json={"name": long_folder, "track_ids": ["tr-1", "tr-2"]},
        )
        self.assertEqual(res.status_code, 201)
        created_name = res.get_json()["folder_name"]
        self.assertLessEqual(len(created_name), 20)
        self.assertEqual(created_name, long_folder[:20].rstrip(" ."))

        # Export also enforces cd_max_folder_chars on project_name root folder
        with (
            patch.object(dm_module, "read_mp3_tags", return_value={"title": "T", "artist": "A"}),
            patch.object(dm_module, "write_mp3_tags", return_value=None),
        ):
            ex_resp = self.client.post(
                "/api/cd-project/export",
                json={
                    "destination_dir": str(self.export_dir),
                    "project_name": "Progetto CD Molto Lungo Oltre Venti Caratteri",
                    "split_folders": False,
                },
            )
        self.assertEqual(ex_resp.status_code, 200)
        export_root = Path(ex_resp.get_json()["export_dir"])
        self.assertLessEqual(len(export_root.name), 20)
        self.assertTrue((export_root / created_name).is_dir())


if __name__ == "__main__":
    unittest.main(verbosity=2)

