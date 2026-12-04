# -*- mode: python ; coding: utf-8 -*-
"""PyInstaller spec for DiscForge Desktop (Windows x64)."""

from pathlib import Path
from PyInstaller.utils.hooks import collect_all, collect_submodules

SPEC_DIR = Path(SPECPATH).resolve()
ROOT_DIR = SPEC_DIR.parent

datas = [
    (str(ROOT_DIR / "frontend" / "dist"), "frontend/dist"),
    (str(ROOT_DIR / "assets"), "assets"),
]
binaries = []
hiddenimports = [
    "waitress",
    "orjson",
    "mutagen",
    "mutagen.id3",
    "mutagen.mp3",
    "PIL",
    "PIL.Image",
    "flask",
    "flask_cors",
    "requests",
    "certifi",
    "clr_loader",
    "pythonnet",
    "webview",
    "webview.platforms.edgechromium",
    "webview.platforms.winforms",
]

for pkg in ("webview", "yt_dlp", "certifi"):
    pkg_datas, pkg_binaries, pkg_hidden = collect_all(pkg)
    datas += pkg_datas
    binaries += pkg_binaries
    hiddenimports += pkg_hidden

hiddenimports += collect_submodules("backend")

a = Analysis(
    [str(ROOT_DIR / "desktop.py")],
    pathex=[str(ROOT_DIR)],
    binaries=binaries,
    datas=datas,
    hiddenimports=list(dict.fromkeys(hiddenimports)),
    hookspath=[],
    hooksconfig={},
    runtime_hooks=[],
    excludes=[
        "tkinter",
        "_tkinter",
        "matplotlib",
        "numpy",
        "pandas",
        "scipy",
        "IPython",
        "pytest",
    ],
    noarchive=False,
    optimize=0,
)

pyz = PYZ(a.pure)

exe = EXE(
    pyz,
    a.scripts,
    [],
    exclude_binaries=True,
    name="DiscForge",
    debug=False,
    bootloader_ignore_signals=False,
    strip=False,
    upx=False,
    console=False,
    disable_windowed_traceback=False,
    argv_emulation=False,
    target_arch=None,
    codesign_identity=None,
    entitlements_file=None,
    icon=str(ROOT_DIR / "assets" / "discforge.ico"),
    version=str(SPEC_DIR / "file_version_info.txt"),
)

coll = COLLECT(
    exe,
    a.binaries,
    a.datas,
    strip=False,
    upx=False,
    upx_exclude=[],
    name="DiscForge",
)

