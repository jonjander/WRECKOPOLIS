# Builds a full Wreckopolis release:
#   release/Wreckopolis.exe            portable single exe
#   release/win-unpacked/              unpacked app (faster start)
#   release/Wreckopolis.zip            Wreckopolis/ { Wreckopolis.exe, music/*.mp3, LAS_MIG.txt }  <- what gets shared
# Music is taken from the repo's music/ folder (git-ignored; drop mp3s there before releasing).
# Usage (from repo root):  powershell -ExecutionPolicy Bypass -File scripts\release.ps1
$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
Set-Location $root

Write-Host '== bundle (prod)'
node build.mjs --prod
if ($LASTEXITCODE -ne 0) { throw 'esbuild failed' }

Write-Host '== electron-builder'
$env:CSC_IDENTITY_AUTO_DISCOVERY = 'false'
npx electron-builder --win dir portable
if ($LASTEXITCODE -ne 0) { throw 'electron-builder failed' }

# restore the dev bundle (sourcemaps) so local runs keep working as before
node build.mjs | Out-Null

Write-Host '== stage'
$stage = Join-Path $root 'release\stage'
$app = Join-Path $stage 'Wreckopolis'
if (Test-Path $stage) { Remove-Item -Recurse -Force $stage }
New-Item -ItemType Directory -Force (Join-Path $app 'music') | Out-Null
Copy-Item (Join-Path $root 'release\Wreckopolis.exe') $app
$exts = '*.mp3', '*.ogg', '*.wav', '*.m4a', '*.flac', '*.aac'
$tracks = Get-ChildItem (Join-Path $root 'music') -File -Include $exts -Recurse
foreach ($t in $tracks) { Copy-Item $t.FullName (Join-Path $app 'music') }
# the same tracks next to release\Wreckopolis.exe and release\win-unpacked\Wreckopolis.exe, so running either directly has music
# (the soundtrack is ALSO bundled inside the app via package.json build.extraResources -> resources\music, used as fallback)
foreach ($d in 'release\music', 'release\win-unpacked\music') {
  New-Item -ItemType Directory -Force (Join-Path $root $d) | Out-Null
  foreach ($t in $tracks) { Copy-Item $t.FullName (Join-Path $root $d) -Force }
}
if ($tracks.Count -eq 0) { Write-Warning 'music/ has no tracks - the release will only have the procedural radio' }

@"
WRECKOPOLIS
===========
Starta Wreckopolis.exe (forsta starten tar nagra sekunder, exe-filen packar upp sig).

Musik: alla mp3/ogg/wav/m4a/flac i mappen "music" bredvid exe-filen spelas i slumpad ordning.
Lagg till egna latar dar. Tom mapp = spelets egen genererade punkradio.

Kontroller: W/S gas/broms, A/D styr, Ctrl nitro, Space handbroms, R aterstall, C kamera,
E kasta ut foraren (stunts), Esc paus/meny, Tab resultattavla, F11 helskarm. Handkontroll stods.
Se HOW TO PLAY i huvudmenyn.

Multiplayer: Host Game ger en rumskod. Pa samma natverk syns spelet automatiskt i Join-listan.
Over internet: skriv in rumskoden. Windows-brandvaggen kan fraga forsta gangen - tillat for LAN-spel.
"@ | Set-Content -Encoding utf8 (Join-Path $app 'LAS_MIG.txt')

Write-Host '== zip'
$zip = Join-Path $root 'release\Wreckopolis.zip'
if (Test-Path $zip) { Remove-Item -Force $zip }
Compress-Archive -Path $app -DestinationPath $zip -CompressionLevel Optimal
$mb = [math]::Round((Get-Item $zip).Length / 1MB, 1)
Write-Host "== done: $zip ($mb MB, $($tracks.Count) music tracks)"
