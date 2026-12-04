@echo off
cd /d "%~dp0"
if not exist ".venv\Scripts\pythonw.exe" (
    echo Ambiente virtuale .venv non trovato. Esegui prima l'installazione delle dipendenze.
    pause
    exit /b 1
)
start "" ".venv\Scripts\pythonw.exe" "desktop.py"

