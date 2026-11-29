# Builds a full Wreckopolis release:
#   release/Wreckopolis.exe            portable single exe
#   release/win-unpacked/              unpacked app (faster start)
#   release/Wreckopolis.zip            Wreckopolis/ { Wreckopolis.exe, music/*.mp3, LAS_MIG.txt }  <- what gets shared
#   release/web/ + release/Wreckopolis-web.zip   browser/PWA build of the SAME commit + build number (iPhone etc.,
#                                      plays with the exe). Not published anywhere: host the folder over HTTPS, see
#                                      release/web/LAS_MIG_WEBB.txt and docs/handoff/FIX-WEB.md
# Music is taken from the repo's music/ folder (git-ignored; drop mp3s there before releasing).
# Usage (from repo root):  powershell -ExecutionPolicy Bypass -File scripts\release.ps1 [-NoSign]
#
# Peer-to-peer auto-update (docs/handoff/FIX-AUTOUPDATE.md):
#   - stamps electron/build-info.json {build = UTC yyyyMMddHHmm, version, electron, commit} (removed again afterwards)
#   - electron-builder's afterPack hook (scripts/afterpack-sign.cjs) hashes the files INSIDE the packed app.asar and signs
#     the manifest with the Ed25519 key at %APPDATA%\Wreckopolis-dev\update-signing-key.pem (override: $env:WRECK_UPDATE_KEY)
#     -> resources/update-manifest.json, inside the portable exe. Players running this build serve it to older peers.
#   - -NoSign builds without a manifest (emergency only: that build can download updates but never serves itself).
param([switch]$NoSign)
$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
Set-Location $root

$pkg = Get-Content (Join-Path $root 'package.json') -Raw | ConvertFrom-Json
$build = [int64](Get-Date).ToUniversalTime().ToString('yyyyMMddHHmm')
$commit = ''
try { $commit = (git rev-parse --short HEAD 2>$null) } catch {}
$buildInfo = Join-Path $root 'electron\build-info.json'

if (-not $NoSign) {
  if (-not $env:WRECK_UPDATE_KEY) { $env:WRECK_UPDATE_KEY = Join-Path $env:APPDATA 'Wreckopolis-dev\update-signing-key.pem' }
  Write-Host "== update signing key: $($env:WRECK_UPDATE_KEY)"
  node scripts/update-sign.cjs check --key "$($env:WRECK_UPDATE_KEY)"
  if ($LASTEXITCODE -ne 0) { throw 'update signing key missing or not the embedded one (see message above; -NoSign builds an unsigned release)' }
} else {
  Write-Warning 'building WITHOUT an update signature (-NoSign): this release cannot serve updates to other players'
  Remove-Item Env:WRECK_UPDATE_KEY -ErrorAction SilentlyContinue
}

try {
  Write-Host "== build-info: build $build (version $($pkg.version), electron $($pkg.build.electronVersion), commit $commit)"
  [IO.File]::WriteAllText($buildInfo, (@{ build = $build; version = $pkg.version; electron = $pkg.build.electronVersion; commit = "$commit" } | ConvertTo-Json -Compress))

  Write-Host '== bundle (prod)'
  # a dev build leaves dist/game.js.map (~9 MB) behind; the prod bundle has no sourcemap -> don't ship (or serve) a stale one
  Remove-Item -Force (Join-Path $root 'dist\game.js.map') -ErrorAction SilentlyContinue
  node build.mjs --prod
  if ($LASTEXITCODE -ne 0) { throw 'esbuild failed' }

  Write-Host '== electron-builder'
  $env:CSC_IDENTITY_AUTO_DISCOVERY = 'false'
  npx electron-builder --win dir portable '-c.afterPack=scripts/afterpack-sign.cjs'
  if ($LASTEXITCODE -ne 0) { throw 'electron-builder failed' }

  # browser/PWA build of the same sources, stamped with the same build number (lobby OLD/NEW tags match the exe)
  Write-Host "== web build (release\web, build $build)"
  node build.mjs --web --prod --out=release/web --build=$build --musicDir=music
  if ($LASTEXITCODE -ne 0) { throw 'web build failed' }
} finally {
  # back to a dev checkout: no build-info (= dev build 0) + the dev bundle (sourcemaps) so local runs keep working
  Remove-Item -Force $buildInfo -ErrorAction SilentlyContinue
  node build.mjs | Out-Null
}

if (-not $NoSign) {
  Write-Host '== verify update manifest against the packed app'
  node scripts/update-sign.cjs verify --manifest release\win-unpacked\resources\update-manifest.json --asar release\win-unpacked\resources\app.asar
  if ($LASTEXITCODE -ne 0) { throw 'update manifest does not match the packed app' }
}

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

Automatiska uppdateringar: spelar du (LAN eller internet) med nagon som har en nyare version av spelet
laddas den nya versionen ner fran den spelaren automatiskt. Det sker i menyn/lobbyn (mitt i ett lopp
gar det bara pa sparlaga), varje fil kontrolleras mot en digital signatur, och sedan startar spelet om
sig sjalv och gar tillbaka in i samma rum. Uppdateringarna sparas i %APPDATA%\Wreckopolis\updates.
Om en ny version inte vill starta gar spelet automatiskt tillbaka till den gamla.
Kraver den nya versionen en ny Electron-version star det "Ny version kraver ny nedladdning av spelet"
- da far du ladda ner zip-filen igen. Version (build): $build
"@ | Set-Content -Encoding utf8 (Join-Path $app 'LAS_MIG.txt')

Write-Host '== zip'
$zip = Join-Path $root 'release\Wreckopolis.zip'
if (Test-Path $zip) { Remove-Item -Force $zip }
Compress-Archive -Path $app -DestinationPath $zip -CompressionLevel Optimal
$mb = [math]::Round((Get-Item $zip).Length / 1MB, 1)

Write-Host '== web zip'
# site files at the zip root (unzip = the site folder; Cloudflare Pages / Netlify accept the folder or this zip)
$webZip = Join-Path $root 'release\Wreckopolis-web.zip'
if (Test-Path $webZip) { Remove-Item -Force $webZip }
# (Node zip writer: forward-slash paths; Compress-Archive in PowerShell 5.1 writes backslashes that web hosts misread)
node scripts/lib/zip.mjs release/web $webZip
if ($LASTEXITCODE -ne 0) { throw 'web zip failed' }
$webMb = [math]::Round((Get-Item $webZip).Length / 1MB, 1)
Write-Host "== web: release\web + $webZip ($webMb MB, build $build). NOT published - host it over HTTPS (release\web\LAS_MIG_WEBB.txt)"
Write-Host "== done: $zip ($mb MB, $($tracks.Count) music tracks, build $build$(if ($NoSign) { ', UNSIGNED' } else { ', update-signed' }))"
