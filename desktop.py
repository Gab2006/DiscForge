"""Native desktop launcher for DiscForge using pywebview + Flask/Waitress."""

from __future__ import annotations

import ctypes
import multiprocessing
import os
import socket
import sys
import threading
import time
from pathlib import Path
from typing import Any

import webview

from backend.app import create_app
from backend.config import ASSETS_DIR, DATA_DIR, FRONTEND_DIST_DIR, IS_FROZEN, load_settings

PREFERRED_DESKTOP_PORT = 50573


def _configure_stdio_for_gui() -> None:
    """Ensure stdout/stderr are writable streams when launched without a console."""
    if sys.stdout is not None and sys.stderr is not None:
        return
    try:
        log_dir = DATA_DIR / "logs"
        log_dir.mkdir(parents=True, exist_ok=True)
        log_file = open(log_dir / "discforge.log", "a", encoding="utf-8", buffering=1)
        if sys.stdout is None:
            sys.stdout = log_file
        if sys.stderr is None:
            sys.stderr = log_file
    except Exception:
        devnull = open(os.devnull, "w", encoding="utf-8")
        if sys.stdout is None:
            sys.stdout = devnull
        if sys.stderr is None:
            sys.stderr = devnull


def _set_windows_app_id() -> None:
    """Set explicit AppUserModelID so Windows taskbar uses DiscForge's icon."""
    if sys.platform != "win32":
        return
    try:
        ctypes.windll.shell32.SetCurrentProcessExplicitAppUserModelID("DiscForge.MP3CDStudio.1")
    except Exception:
        pass


def _show_fatal_error(title: str, message: str) -> None:
    print(f"{title}: {message}")
    if sys.platform == "win32" and IS_FROZEN:
        try:
            ctypes.windll.user32.MessageBoxW(None, message, title, 0x10)
        except Exception:
            pass


def _find_free_port() -> int:
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as s:
        s.bind(("127.0.0.1", 0))
        return int(s.getsockname()[1])


def _select_desktop_port() -> int:
    """Use a stable local port when available so WebView2 keeps persistent origin storage."""
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as s:
        try:
            s.bind(("127.0.0.1", PREFERRED_DESKTOP_PORT))
            return PREFERRED_DESKTOP_PORT
        except OSError:
            pass
    return _find_free_port()


def _wait_for_port(host: str, port: int, timeout_sec: float = 5.0) -> None:
    deadline = time.monotonic() + timeout_sec
    while time.monotonic() < deadline:
        try:
            with socket.create_connection((host, port), timeout=0.15):
                return
        except OSError:
            time.sleep(0.02)


def _detect_windows_theme_bg() -> str:
    """Read saved app theme or Windows preference to avoid startup flash before HTML paint."""
    try:
        saved_theme = str(load_settings().get("theme") or "system").lower()
        if saved_theme == "light":
            return "#F5F5F7"
        if saved_theme == "dark":
            return "#141416"
    except Exception:
        pass

    try:
        import winreg

        with winreg.OpenKey(
            winreg.HKEY_CURRENT_USER,
            r"Software\Microsoft\Windows\CurrentVersion\Themes\Personalize",
        ) as key:
            value, _ = winreg.QueryValueEx(key, "AppsUseLightTheme")
            return "#F5F5F7" if int(value) == 1 else "#141416"
    except Exception:
        return "#141416"


def main() -> None:
    """Start local Flask server and open native Apple-styled desktop window."""
    _configure_stdio_for_gui()
    _set_windows_app_id()

    if not (FRONTEND_DIST_DIR / "index.html").is_file():
        _show_fatal_error(
            "DiscForge — Errore di avvio",
            "Bundle frontend (frontend/dist/index.html) non trovato. Compila prima il frontend.",
        )
        sys.exit(1)

    window_holder: dict[str, Any] = {"window": None}

    def dialog_handler(kind: str, initial_dir: str) -> Any:
        win = window_holder.get("window")
        if win is None:
            return None

        # Compatible across pywebview 5.x / 6.x enums
        folder_mode = getattr(getattr(webview, "FileDialog", None), "FOLDER", getattr(webview, "FOLDER_DIALOG", 20))
        open_mode = getattr(getattr(webview, "FileDialog", None), "OPEN", getattr(webview, "OPEN_DIALOG", 10))

        start_dir = initial_dir if Path(initial_dir).exists() else str(Path.home())

        if kind == "folder":
            res = win.create_file_dialog(folder_mode, directory=start_dir)
            return res[0] if res else None
        if kind == "mp3":
            res = win.create_file_dialog(
                open_mode,
                directory=start_dir,
                allow_multiple=True,
                file_types=("File MP3 (*.mp3)",),
            )
            return list(res) if res else []
        if kind == "image":
            res = win.create_file_dialog(
                open_mode,
                directory=start_dir,
                allow_multiple=False,
                file_types=("Immagini (*.jpg;*.jpeg;*.png;*.webp)",),
            )
            return res[0] if res else None
        return None

    port = _select_desktop_port()
    app = create_app(dialog_handler=dialog_handler)
    manager = app.extensions.get("download_manager")

    webview_storage_dir = DATA_DIR / "webview_profile"
    webview_storage_dir.mkdir(parents=True, exist_ok=True)

    def run_server() -> None:
        try:
            from waitress import serve

            serve(app, host="127.0.0.1", port=port, threads=12, channel_timeout=300, _quiet=True)
        except ImportError:
            app.run(host="127.0.0.1", port=port, debug=False, use_reloader=False, threaded=True)

    server_thread = threading.Thread(target=run_server, daemon=True)
    server_thread.start()

    _wait_for_port("127.0.0.1", port)
    base_url = f"http://127.0.0.1:{port}"

    window = webview.create_window(
        title="DiscForge — MP3 & CD Studio",
        url=base_url,
        width=1320,
        height=840,
        min_size=(1024, 680),
        background_color=_detect_windows_theme_bg(),
        text_select=True,
    )
    window_holder["window"] = window
    icon_path = ASSETS_DIR / "discforge.ico"
    start_kwargs: dict[str, Any] = {
        "debug": False,
        "private_mode": False,
        "storage_path": str(webview_storage_dir),
    }
    if icon_path.is_file():
        start_kwargs["icon"] = str(icon_path)
    try:
        webview.start(**start_kwargs)
    finally:
        if manager is not None and hasattr(manager, "flush"):
            manager.flush()


if __name__ == "__main__":
    multiprocessing.freeze_support()
    main()

