"""Flask HTTP & SSE API server for DiscForge."""

from __future__ import annotations

import gzip
import importlib.metadata
import queue
import os
import subprocess
from pathlib import Path
from typing import Any, Callable

from flask import Flask, Response, jsonify, request, send_file, send_from_directory
from flask_cors import CORS

from .config import FRONTEND_DIST_DIR, dumps_json_bytes, load_settings, save_settings
from .cover_store import detect_image_mime, get_cover_file_path, is_valid_cover_filename
from .download_manager import DownloadManager
from .metadata_service import (
    has_ffmpeg,
    has_node_runtime,
    read_mp3_tags,
    resolve_youtube_source,
    search_music,
)


def _yt_dlp_version() -> str:
    try:
        return importlib.metadata.version("yt-dlp")
    except Exception:
        import yt_dlp

        return getattr(yt_dlp.version, "__version__", "unknown")


def create_app(dialog_handler: Callable[..., Any] | None = None) -> Flask:
    """Create and configure the Flask application."""
    static_dir = str(FRONTEND_DIST_DIR) if FRONTEND_DIST_DIR.exists() else None
    app = Flask(__name__, static_folder=static_dir, static_url_path="")
    CORS(app)

    manager = DownloadManager()
    app.extensions["download_manager"] = manager

    @app.after_request
    def optimize_http_response(response: Response) -> Response:
        if request.path.startswith("/assets/") and response.status_code == 200:
            response.headers["Cache-Control"] = "public, max-age=31536000, immutable"
        if (
            not response.direct_passthrough
            and response.status_code == 200
            and response.mimetype == "application/json"
            and "Content-Encoding" not in response.headers
            and "gzip" in request.headers.get("Accept-Encoding", "")
        ):
            raw = response.get_data()
            if len(raw) > 1024:
                compressed = gzip.compress(raw, compresslevel=4)
                if len(compressed) < len(raw):
                    response.set_data(compressed)
                    response.headers["Content-Encoding"] = "gzip"
                    response.headers["Content-Length"] = str(len(compressed))
                    response.vary.add("Accept-Encoding")
        return response

    @app.get("/api/health")
    def health() -> Response:
        return jsonify(
            {
                "ok": True,
                "ffmpeg": has_ffmpeg(),
                "node": has_node_runtime(),
                "yt_dlp_version": _yt_dlp_version(),
                "desktop_mode": dialog_handler is not None,
            }
        )

    @app.get("/api/state")
    def get_state() -> Response:
        refresh = request.args.get("refresh") == "1"
        return jsonify(
            {
                "settings": load_settings(),
                **manager.get_state(refresh_files=refresh),
            }
        )

    @app.get("/api/events")
    def sse_events() -> Response:
        sub_q = manager.subscribe()

        def stream():
            try:
                initial = {
                    "type": "state",
                    "data": {"settings": load_settings(), **manager.get_state()},
                }
                yield f"data: {dumps_json_bytes(initial).decode('utf-8')}\n\n"
                while True:
                    try:
                        event = sub_q.get(timeout=15)
                        yield f"data: {dumps_json_bytes(event).decode('utf-8')}\n\n"
                    except queue.Empty:
                        yield ": keepalive\n\n"
            finally:
                manager.unsubscribe(sub_q)

        return Response(
            stream(),
            mimetype="text/event-stream",
            headers={
                "Cache-Control": "no-cache",
                "X-Accel-Buffering": "no",
            },
        )

    @app.get("/api/search")
    def api_search() -> Response:
        q = (request.args.get("q") or "").strip()
        mode = (request.args.get("mode") or "smart").strip().lower()
        if not q:
            return jsonify({"query": "", "is_url": False, "itunes": [], "youtube": []})
        try:
            data = search_music(q, mode=mode)
            return jsonify(data)
        except Exception as exc:
            return jsonify({"error": str(exc), "query": q, "itunes": [], "youtube": []}), 500

    @app.post("/api/resolve-source")
    def api_resolve_source() -> Response:
        body = request.get_json(silent=True) or {}
        title = (body.get("title") or "").strip()
        artist = (body.get("artist") or "").strip()
        duration_sec = int(body.get("duration_sec") or 0)
        if not title and not artist:
            return jsonify({"error": "Titolo o artista mancante."}), 400
        try:
            res = resolve_youtube_source(title=title, artist=artist, duration_sec=duration_sec)
            return jsonify(res)
        except Exception as exc:
            return jsonify({"error": str(exc)}), 500

    @app.post("/api/queue")
    def api_enqueue() -> Response:
        body = request.get_json(silent=True) or {}
        items = body.get("items")
        if items is None:
            items = [body]
        if not isinstance(items, list) or not items:
            return jsonify({"error": "Nessun brano specificato."}), 400
        result = manager.enqueue_checked(items)
        status_code = 201 if result["jobs"] else 200
        return jsonify(result), status_code

    @app.delete("/api/queue/<job_id>")
    def api_cancel_job(job_id: str) -> Response:
        ok = manager.cancel_job(job_id)
        return jsonify({"ok": ok}), (200 if ok else 404)

    @app.post("/api/queue/<job_id>/retry")
    def api_retry_job(job_id: str) -> Response:
        res = manager.retry_job_detailed(job_id)
        if not res["found"]:
            return jsonify({"error": "Job non trovato."}), 404
        if res["duplicate"]:
            return jsonify({"error": "Brano già presente in playlist o in coda."}), 409
        return jsonify({"job": res["job"]}), 201

    @app.post("/api/queue/clear")
    def api_clear_queue() -> Response:
        manager.clear_finished_jobs()
        return jsonify({"ok": True})

    # --- CD Project endpoints ---

    @app.post("/api/cd-project/add")
    def api_cd_add() -> Response:
        body = request.get_json(silent=True) or {}
        filepath = (body.get("filepath") or "").strip()
        filepaths = body.get("filepaths")
        if isinstance(filepaths, list):
            return jsonify(manager.add_files_to_cd_detailed(filepaths))
        if filepath:
            res = manager.add_history_item_to_cd_detailed(filepath)
            if not res:
                return jsonify({"error": "File MP3 non trovato."}), 404
            if not res["was_added"]:
                return jsonify(
                    {
                        "added": [],
                        "already_in_cd": True,
                        "skipped_count": 1,
                        "skipped_duplicates": [res["item"]],
                    }
                )
            return jsonify({"added": [res["item"]], "already_in_cd": False, "skipped_count": 0})
        return jsonify({"error": "Percorso file mancante."}), 400

    @app.post("/api/cd-project/reorder")
    def api_cd_reorder() -> Response:
        body = request.get_json(silent=True) or {}
        ordered_ids = body.get("ordered_ids") or []
        track_folders = body.get("track_folders")
        if not isinstance(ordered_ids, list):
            return jsonify({"error": "ordered_ids deve essere una lista."}), 400
        if track_folders is not None and not isinstance(track_folders, dict):
            return jsonify({"error": "track_folders deve essere un oggetto."}), 400
        tracks = manager.reorder_cd_tracks(ordered_ids, track_folders=track_folders)
        return jsonify({"tracks": tracks})

    @app.post("/api/cd-project/move-block")
    def api_cd_move_block() -> Response:
        body = request.get_json(silent=True) or {}
        track_ids = body.get("track_ids") or []
        direction = str(body.get("direction") or "").strip().lower()
        if not isinstance(track_ids, list) or not track_ids:
            return jsonify({"error": "track_ids deve essere una lista non vuota."}), 400
        try:
            result = manager.move_cd_tracks_block([str(x) for x in track_ids], direction)
            return jsonify(result)
        except ValueError as exc:
            return jsonify({"error": str(exc)}), 400

    @app.post("/api/cd-project/remove-batch")
    def api_cd_remove_batch() -> Response:
        body = request.get_json(silent=True) or {}
        track_ids = body.get("track_ids") or []
        if not isinstance(track_ids, list) or not track_ids:
            return jsonify({"error": "track_ids deve essere una lista non vuota."}), 400
        return jsonify(manager.remove_cd_tracks([str(x) for x in track_ids]))

    @app.post("/api/cd-project/folder")
    def api_cd_create_folder() -> Response:
        body = request.get_json(silent=True) or {}
        name = str(body.get("name") or "")
        track_ids = body.get("track_ids") or []
        if not isinstance(track_ids, list) or not track_ids:
            return jsonify({"error": "Seleziona almeno un brano per creare la cartella."}), 400
        try:
            result = manager.create_cd_folder(name, [str(x) for x in track_ids])
            return jsonify(result), 201
        except FileExistsError as exc:
            return jsonify({"error": str(exc)}), 409
        except ValueError as exc:
            return jsonify({"error": str(exc)}), 400

    @app.post("/api/cd-project/folder/assign")
    def api_cd_assign_folder() -> Response:
        body = request.get_json(silent=True) or {}
        name = str(body.get("name") or "")
        track_ids = body.get("track_ids") or []
        if not isinstance(track_ids, list) or not track_ids:
            return jsonify({"error": "Seleziona almeno un brano."}), 400
        try:
            result = manager.assign_cd_tracks_to_folder(name, [str(x) for x in track_ids])
            return jsonify(result)
        except ValueError as exc:
            return jsonify({"error": str(exc)}), 400

    @app.post("/api/cd-project/folder/rename")
    def api_cd_rename_folder() -> Response:
        body = request.get_json(silent=True) or {}
        old_name = str(body.get("old_name") or "")
        new_name = str(body.get("new_name") or "")
        try:
            result = manager.rename_cd_folder(old_name, new_name)
            return jsonify(result)
        except LookupError as exc:
            return jsonify({"error": str(exc)}), 404
        except FileExistsError as exc:
            return jsonify({"error": str(exc)}), 409
        except ValueError as exc:
            return jsonify({"error": str(exc)}), 400

    @app.post("/api/cd-project/folder/dissolve")
    def api_cd_dissolve_folder() -> Response:
        body = request.get_json(silent=True) or {}
        name = str(body.get("name") or "")
        try:
            return jsonify(manager.dissolve_cd_folder(name))
        except ValueError as exc:
            return jsonify({"error": str(exc)}), 400

    @app.delete("/api/cd-project/<track_id>")
    def api_cd_remove(track_id: str) -> Response:
        ok = manager.remove_cd_track(track_id)
        return jsonify({"ok": ok}), (200 if ok else 404)

    @app.post("/api/cd-project/clear")
    def api_cd_clear() -> Response:
        manager.clear_cd_project()
        return jsonify({"ok": True})

    @app.post("/api/cd-project/remove-duplicates")
    def api_cd_remove_duplicates() -> Response:
        return jsonify(manager.remove_cd_duplicates())

    @app.post("/api/cd-project/<track_id>/rename")
    def api_cd_rename(track_id: str) -> Response:
        body = request.get_json(silent=True) or {}
        name = str(body.get("name") or "")
        try:
            updated = manager.rename_cd_track(track_id, name)
        except ValueError as exc:
            return jsonify({"error": str(exc)}), 400
        except Exception as exc:
            return jsonify({"error": str(exc)}), 500
        if not updated:
            return jsonify({"error": "Traccia non trovata nel Progetto CD."}), 404
        return jsonify({"track": updated})

    @app.post("/api/cd-project/sync-tags")
    def api_cd_sync() -> Response:
        body = request.get_json(silent=True) or {}
        rename_files = bool(body.get("rename_files", True))
        result = manager.sync_cd_tags_and_filenames(rename_files=rename_files)
        return jsonify(result)

    @app.post("/api/cd-project/export")
    def api_cd_export() -> Response:
        body = request.get_json(silent=True) or {}
        settings = load_settings()
        dest_dir = (body.get("destination_dir") or settings["output_dir"]).strip()
        project_name = (body.get("project_name") or settings.get("cd_project_name") or "CD_MP3").strip()
        split_folders = body.get("split_folders")
        folder_size = body.get("folder_size")
        try:
            result = manager.export_cd_folder(
                destination_dir=dest_dir,
                project_name=project_name,
                split_folders=None if split_folders is None else bool(split_folders),
                folder_size=None if folder_size is None else int(folder_size),
            )
            return jsonify(result)
        except Exception as exc:
            return jsonify({"error": str(exc)}), 500

    # --- Tag editor & local playback ---

    @app.post("/api/tags/read")
    def api_tags_read() -> Response:
        body = request.get_json(silent=True) or {}
        filepath = (body.get("filepath") or "").strip()
        if not filepath:
            return jsonify({"error": "Percorso file mancante."}), 400
        try:
            return jsonify(read_mp3_tags(filepath))
        except Exception as exc:
            return jsonify({"error": str(exc)}), 404

    @app.post("/api/tags/update")
    def api_tags_update() -> Response:
        body = request.get_json(silent=True) or {}
        filepath = (body.get("filepath") or "").strip()
        metadata = body.get("metadata") or {}
        if not filepath:
            return jsonify({"error": "Percorso file mancante."}), 400
        try:
            inspected = manager.update_file_tags(filepath, metadata)
            return jsonify(inspected)
        except Exception as exc:
            return jsonify({"error": str(exc)}), 500

    @app.post("/api/library/refresh")
    def api_library_refresh() -> Response:
        try:
            return jsonify(manager.sync_library_with_disk(force=True, save=True, broadcast=True))
        except Exception as exc:
            return jsonify({"error": str(exc)}), 500

    @app.get("/api/local-audio")
    def api_local_audio() -> Response:
        filepath = (request.args.get("path") or "").strip()
        p = Path(filepath) if filepath else None
        if not p or not p.is_file() or p.suffix.lower() != ".mp3":
            return jsonify({"error": "File audio non trovato."}), 404
        return send_file(str(p), mimetype="audio/mpeg", conditional=True)

    @app.get("/api/local-image")
    def api_local_image() -> Response:
        filepath = (request.args.get("path") or "").strip()
        p = Path(filepath) if filepath else None
        if not p or not p.is_file() or p.suffix.lower() not in {".jpg", ".jpeg", ".png", ".webp"}:
            return jsonify({"error": "Immagine non trovata."}), 404
        return send_file(str(p))

    @app.get("/api/covers/<filename>")
    def api_cached_cover(filename: str) -> Response:
        if not is_valid_cover_filename(filename):
            return jsonify({"error": "Copertina non valida."}), 400
        cover_path = get_cover_file_path(filename)
        if cover_path is not None:
            with cover_path.open("rb") as f:
                head = f.read(16)
            resp = send_file(str(cover_path), mimetype=detect_image_mime(head), conditional=True)
            resp.headers["Cache-Control"] = "public, max-age=31536000, immutable"
            return resp
        cover_hash = filename.rsplit(".", 1)[0]
        recovered = manager.resolve_cover_fallback(cover_hash)
        if recovered:
            resp = Response(recovered, mimetype=detect_image_mime(recovered))
            resp.headers["Cache-Control"] = "public, max-age=31536000, immutable"
            return resp
        return jsonify({"error": "Copertina non trovata."}), 404

    # --- Settings & OS dialogs ---

    @app.get("/api/settings")
    def api_get_settings() -> Response:
        return jsonify(load_settings())

    @app.put("/api/settings")
    def api_put_settings() -> Response:
        body = request.get_json(silent=True) or {}
        try:
            updated = save_settings(body)
            manager.update_concurrency(int(updated.get("max_concurrent_downloads", 2)))
            manager._broadcast_event("settings_updated", {"settings": updated})
            return jsonify(updated)
        except Exception as exc:
            return jsonify({"error": str(exc)}), 400

    @app.post("/api/reset")
    def api_reset() -> Response:
        try:
            return jsonify(manager.reset_all())
        except Exception as exc:
            return jsonify({"error": str(exc)}), 500

    @app.post("/api/open-folder")
    def api_open_folder() -> Response:
        body = request.get_json(silent=True) or {}
        target = (body.get("path") or load_settings()["output_dir"]).strip()
        p = Path(target)
        try:
            if p.is_file():
                subprocess.Popen(["explorer", "/select,", str(p)])
            else:
                p.mkdir(parents=True, exist_ok=True)
                os.startfile(str(p))  # type: ignore[attr-defined]
            return jsonify({"ok": True})
        except Exception as exc:
            return jsonify({"error": str(exc)}), 500

    @app.post("/api/dialog/<kind>")
    def api_dialog(kind: str) -> Response:
        if kind not in {"folder", "mp3", "image"}:
            return jsonify({"error": "Tipo finestra non supportato."}), 400
        body = request.get_json(silent=True) or {}
        initial_dir = (body.get("initial_dir") or load_settings()["output_dir"]).strip()

        if dialog_handler is not None:
            result = dialog_handler(kind, initial_dir)
            return jsonify({"selection": result})

        # Fallback to tkinter when running in pure browser mode
        try:
            import tkinter as tk
            from tkinter import filedialog

            root = tk.Tk()
            root.withdraw()
            root.attributes("-topmost", True)
            selection: Any = None
            if kind == "folder":
                selection = filedialog.askdirectory(initialdir=initial_dir, title="Seleziona cartella")
            elif kind == "mp3":
                files = filedialog.askopenfilenames(
                    initialdir=initial_dir,
                    title="Seleziona file MP3",
                    filetypes=[("File MP3", "*.mp3")],
                )
                selection = list(files)
            elif kind == "image":
                selection = filedialog.askopenfilename(
                    initialdir=initial_dir,
                    title="Seleziona copertina album",
                    filetypes=[("Immagini", "*.jpg *.jpeg *.png *.webp")],
                )
            root.destroy()
            return jsonify({"selection": selection or None})
        except Exception as exc:
            return jsonify({"error": str(exc)}), 500

    # --- Serve React SPA ---

    @app.get("/")
    def serve_index() -> Response:
        if FRONTEND_DIST_DIR.exists() and (FRONTEND_DIST_DIR / "index.html").is_file():
            return send_from_directory(str(FRONTEND_DIST_DIR), "index.html")
        return jsonify(
            {
                "message": "Frontend non ancora compilato. Esegui 'npm run build' in frontend/.",
            }
        )

    @app.errorhandler(404)
    def fallback_spa(err: Any) -> Response:
        if request.path.startswith("/api/"):
            return jsonify({"error": "Endpoint non trovato"}), 404
        if FRONTEND_DIST_DIR.exists() and (FRONTEND_DIST_DIR / "index.html").is_file():
            return send_from_directory(str(FRONTEND_DIST_DIR), "index.html")
        return jsonify({"error": "Not found"}), 404

    return app
