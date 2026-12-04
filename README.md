<p align="center">
  <img src="assets/discforge.png" alt="DiscForge Logo" width="120" />
</p>

# DiscForge — MP3 & CD Studio

**DiscForge** is a local Windows desktop application built for searching music, downloading and converting tracks into **high-compatibility MP3 CBR** files (up to `320 kbps`, `44.1 kHz` / `48 kHz`) with **ID3v2.3 (UTF-16) + ID3v1** tags and **baseline JPEG** album artwork, and organizing ready-to-burn **MP3 CD projects** optimized for car stereos and standalone MP3 CD players.

---

## Features

- **Smart Search & Link Extraction**: Search by title/artist across **iTunes** and **YouTube**, or paste public **Apple Music** (track, album, playlist) and **YouTube** (video or playlist) URLs.
- **Car-Stereo & CD Player Compatibility**: Converts audio via **FFmpeg** to constant-bitrate MP3 (`128`–`320 kbps`), writes dual **ID3v2.3 UTF-16 + ID3v1** metadata, and embeds baseline non-progressive JPEG covers (`<= 500×500 px`).
- **Multi-Threaded Download Queue**: Queue multiple tracks with live Server-Sent Events (SSE) progress, download speed, ETA, configurable concurrency (`1–4`), cancellation, and retry.
- **Duplicate Detection & Cleanup**: Automatically identifies and blocks duplicates already present in your **CD Project**, active **Download Queue**, or within the same playlist batch, with one-click duplicate removal.
- **CD Project Builder**:
  - Reorder tracks (`01`, `02`, ...) and monitor disc capacity (e.g., `700 MB / 80 min` gauge).
  - Import existing local `.mp3` files from your PC.
  - Detect filenames exceeding the **Joliet 64-character limit** and rename them safely without altering internal ID3 tags.
  - Sync track numbering (`TRCK`) and `01 - Artist - Title.mp3` filenames.
  - Export to a ready-to-burn CD folder (with optional automatic subfolder splitting, e.g. `25` tracks per folder) alongside `TRACKLIST.txt` and `playlist.m3u`.
- **Library, Audio Preview & ID3 Tag Editor**: Listen to downloaded or imported MP3s with the built-in player bar and edit full ID3 metadata and cover art on any local `.mp3` file.
- **Themes & Localization**: Supports **Light / Dark / System** themes and 5 UI languages (`en`, `it`, `de`, `es`, `fr`).

---

## Installation & Launch

### Option 1: Windows Installer (Recommended)

For end users who want a ready-to-use desktop app without installing Python, Node.js, or FFmpeg manually:

1. Download **`DiscForge-Setup-1.0.0.exe`** (from GitHub Releases, or build it locally with `build_installer.ps1`).
2. Double-click **`DiscForge-Setup-1.0.0.exe`** and follow the setup wizard (supports English, Italian, Spanish, French, and German).
   - Installs per-user by default (`%LOCALAPPDATA%\Programs\DiscForge`) without requiring administrator privileges.
   - Bundles the compiled frontend, Python runtime, `ffmpeg.exe`, and `node.exe` out of the box.
   - Stores your settings, history, and CD project in `%APPDATA%\DiscForge`.
   - *Note*: If Windows SmartScreen warns about an unrecognized publisher, click **More info** → **Run anyway**.

---

### Option 2: Manual Setup & Build from Source

#### Prerequisites

- **Windows** (native desktop shell via `pywebview`)
- **Python 3.10+** (recommended: Python 3.13)
- **Node.js** (required to build the frontend and used by `yt-dlp` as a JS runtime)
- **FFmpeg** installed and available in your system `PATH`

#### 1. Clone the repository

```powershell
git clone https://github.com/Gab2006/DiscForge.git
cd DiscForge
```

#### 2. Set up the Python virtual environment

```powershell
python -m venv .venv
.\.venv\Scripts\Activate.ps1
pip install -r requirements.txt
```

#### 3. Build the frontend

The desktop launcher serves the compiled static bundle from `frontend/dist/`, so you must build the frontend before launching:

```powershell
cd frontend
npm install
npm run build
cd ..
```

#### 4. Launch DiscForge

Double-click **`start.bat`**, or run from the project root:

```powershell
.\.venv\Scripts\python.exe desktop.py
```

#### 5. Build Standalone Windows Installer

To package DiscForge into a self-contained Windows installer (`DiscForge-Setup-<version>.exe`) with bundled Python runtime, `ffmpeg.exe`, and `node.exe` (requiring [Inno Setup 6](https://jrsoftware.org/isinfo.php)):

```powershell
powershell -ExecutionPolicy Bypass -File .\build_installer.ps1
```

The generated installer is written to `dist\installer\DiscForge-Setup-1.0.0.exe` (and the portable folder to `dist\DiscForge\`).

#### Development & Testing

- **Frontend dev server** (proxies `/api` to `http://127.0.0.1:5050`):
  ```powershell
  cd frontend
  npm run dev
  ```
- **Run unit tests** (offline tests in isolated temporary directories):
  ```powershell
  .\.venv\Scripts\python.exe -m unittest tests/test_duplicates.py tests/test_cd_compat.py tests/test_reset.py -v
  ```

---

## Project Structure

```text
DiscForge/
├── start.bat                        # Silent Windows launcher (.venv\Scripts\pythonw.exe)
├── desktop.py                       # pywebview desktop entry point + OS file dialogs + Waitress/Flask server
├── build_installer.ps1              # Automated frontend + PyInstaller + Inno Setup 6 build script
├── requirements.txt                 # Python backend & desktop dependencies
├── requirements-build.txt           # Packaging dependencies (PyInstaller)
├── assets/                          # Application icon files (.ico, .png)
├── installer/                       # PyInstaller spec, Windows version info, and Inno Setup script (.iss)
├── backend/
│   ├── __init__.py
│   ├── app.py                       # Flask REST API, SSE (/api/events), and SPA static server
│   ├── config.py                    # App paths, default settings, filename sanitization, JSON persistence
│   ├── cover_store.py               # Local artwork cache & MIME detection
│   ├── download_manager.py          # Multi-threaded queue, FFmpeg conversion pipeline, CD project & export
│   ├── duplicates.py                # Track normalization & duplicate matching logic
│   └── metadata_service.py          # iTunes/Apple Music/YouTube search, scoring, Pillow covers, Mutagen ID3
├── frontend/
│   ├── index.html
│   ├── package.json
│   ├── tsconfig.json
│   ├── vite.config.ts
│   ├── public/favicon.svg
│   └── src/
│       ├── App.tsx                  # Main layout, navigation, SSE subscription, toast & modal orchestration
│       ├── api.ts                   # Typed API client & formatting helpers
│       ├── types.ts                 # Shared TypeScript interfaces
│       ├── index.css / fonts.css    # Tailwind CSS v4 styles & bundled Inter/JetBrains Mono fonts
│       ├── components/              # UI views (Search, Queue, CD Project, Library, Settings) & reusable controls
│       ├── i18n/                    # Localization provider & locales (en, it, de, es, fr)
│       └── utils/                   # Duplicate detection mirror, CD selection, motion presets, theme helpers
└── tests/
    ├── test_cd_compat.py            # Filename length checks, non-destructive rename, folder-split export
    ├── test_duplicates.py           # Unit & API tests for duplicate detection & CD cleanup
    ├── test_e2e.py                  # Live end-to-end search -> download -> ID3v2.3 -> CD export test
    ├── test_optimization.py         # Performance & caching tests
    ├── test_optimizations.py        # Additional backend optimization tests
    └── test_reset.py                # Full app state reset tests
```
