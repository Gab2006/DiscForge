<#
.SYNOPSIS
    Build DiscForge standalone desktop bundle and Windows installer (.exe).
#>
[CmdletBinding()]
param(
    [string]$Version = "1.0.0",
    [switch]$SkipFrontend,
    [switch]$SkipInstaller
)

$ErrorActionPreference = "Stop"
$RootDir = Split-Path -Parent $MyInvocation.MyCommand.Path
Set-Location $RootDir

function Write-Step([string]$Message) {
    Write-Host ""
    Write-Host "==> $Message" -ForegroundColor Cyan
}

function Find-Binary([string]$Name, [string[]]$Fallbacks) {
    $cmd = Get-Command $Name -ErrorAction SilentlyContinue
    if ($cmd -and (Test-Path $cmd.Source)) {
        return $cmd.Source
    }
    foreach ($candidate in $Fallbacks) {
        if ($candidate -and (Test-Path $candidate)) {
            return $candidate
        }
    }
    return $null
}

$PythonExe = Join-Path $RootDir ".venv\Scripts\python.exe"
$PyInstallerExe = Join-Path $RootDir ".venv\Scripts\pyinstaller.exe"

if (-not (Test-Path $PythonExe)) {
    throw "Python virtualenv non trovato in '$PythonExe'. Crea .venv e installa requirements.txt."
}

if (-not (Test-Path $PyInstallerExe)) {
    Write-Step "Installazione PyInstaller in .venv"
    & $PythonExe -m pip install -r (Join-Path $RootDir "requirements-build.txt")
    if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
}

if (-not $SkipFrontend) {
    Write-Step "Compilazione frontend (npm run build)"
    Push-Location (Join-Path $RootDir "frontend")
    try {
        if (-not (Test-Path "node_modules")) {
            npm install
            if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
        }
        npm run build
        if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
    }
    finally {
        Pop-Location
    }
}

$DistIndex = Join-Path $RootDir "frontend\dist\index.html"
if (-not (Test-Path $DistIndex)) {
    throw "frontend/dist/index.html non trovato. Esegui senza -SkipFrontend."
}

Write-Step "Generazione pacchetto eseguibile con PyInstaller"
& $PyInstallerExe --noconfirm --clean (Join-Path $RootDir "installer\DiscForge.spec")
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }

$BundleDir = Join-Path $RootDir "dist\DiscForge"
$BinDir = Join-Path $BundleDir "bin"
New-Item -ItemType Directory -Force -Path $BinDir | Out-Null

Write-Step "Copia runtime esterni (ffmpeg.exe, node.exe) in dist\DiscForge\bin"
$FfmpegPath = Find-Binary "ffmpeg.exe" @(
    "C:\ffmpeg\bin\ffmpeg.exe",
    "$env:LOCALAPPDATA\Microsoft\WinGet\Links\ffmpeg.exe"
)
if (-not $FfmpegPath) {
    throw "ffmpeg.exe non trovato nel PATH. Installalo prima di creare l'installer."
}
Copy-Item $FfmpegPath (Join-Path $BinDir "ffmpeg.exe") -Force
Write-Host "  + ffmpeg.exe <- $FfmpegPath"

$NodePath = Find-Binary "node.exe" @(
    "C:\Program Files\nodejs\node.exe",
    "${env:ProgramFiles(x86)}\nodejs\node.exe"
)
if ($NodePath) {
    Copy-Item $NodePath (Join-Path $BinDir "node.exe") -Force
    Write-Host "  + node.exe   <- $NodePath"
} else {
    Write-Warning "node.exe non trovato: yt-dlp funzionera senza JS runtime locale."
}

if ($SkipInstaller) {
    Write-Step "Build completata (senza installer)"
    Write-Host "Cartella portatile: $BundleDir" -ForegroundColor Green
    exit 0
}

$IsccPath = Find-Binary "ISCC.exe" @(
    "$env:LOCALAPPDATA\Programs\Inno Setup 6\ISCC.exe",
    "${env:ProgramFiles(x86)}\Inno Setup 6\ISCC.exe",
    "$env:ProgramFiles\Inno Setup 6\ISCC.exe"
)
if (-not $IsccPath) {
    throw "Inno Setup 6 (ISCC.exe) non trovato. Installalo con: winget install JRSoftware.InnoSetup"
}

Write-Step "Compilazione installer Windows (Inno Setup 6)"
& $IsccPath "/DAppVersion=$Version" "/DSourceDir=$BundleDir" (Join-Path $RootDir "installer\DiscForge.iss")
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }

$SetupExe = Join-Path $RootDir "dist\installer\DiscForge-Setup-$Version.exe"
if (-not (Test-Path $SetupExe)) {
    throw "Installer atteso non trovato: $SetupExe"
}

$SetupInfo = Get-Item $SetupExe
$SizeMb = [math]::Round($SetupInfo.Length / 1MB, 1)
Write-Step "Installer pronto!"
Write-Host "File: $($SetupInfo.FullName) ($SizeMb MB)" -ForegroundColor Green

