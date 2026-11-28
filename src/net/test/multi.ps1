# Multi-process LAN test: N local Electron instances, one host + (N-1) joiners via LAN discovery.
# Kills the leader (hard, no goodbye) mid-race, then a non-leader, and checks the survivors' logs.
#
#   powershell -ExecutionPolicy Bypass -File src\net\test\multi.ps1                 # defaults: 4 instances
#   powershell -ExecutionPolicy Bypass -File src\net\test\multi.ps1 -Count 3 -KillLeaderAt 0   # no kills
#
# Logs: scratch\multi_<i>.txt (stdout) / scratch\multi_<i>.err.txt (stderr)
param(
  [int]$Count = 4,
  [int]$AutoStart = 10,
  [int]$KillLeaderAt = 32,     # seconds after launch (0 = never)
  [int]$KillPeerAt = 48,       # seconds after launch (0 = never); kills the LAST instance
  [int]$Duration = 70,
  [string]$Event = 'race:downtown',
  [int]$Laps = 3
)
$ErrorActionPreference = 'Stop'
$root = Resolve-Path (Join-Path $PSScriptRoot '..\..\..')
Set-Location $root
$exe = Join-Path $root 'node_modules\electron\dist\electron.exe'
New-Item -ItemType Directory -Force (Join-Path $root 'scratch') | Out-Null
node build.mjs | Out-Null

$procs = @()
for ($i = 1; $i -le $Count; $i++) {
  $x = (($i - 1) % 3) * 650; $y = [math]::Floor(($i - 1) / 3) * 400
  $common = @('.', "--instance=$i", "--name=P$i", '--autodrive', '--width=640', '--height=360', "--x=$x", "--y=$y", "--timeout=$($Duration + 15)", '--noAttract', "--laps=$Laps")
  if ($i -eq 1) { $a = $common + @('--host', "--autostart=$AutoStart", "--autoevent=$Event") }
  else { $a = $common + @('--join=lan') }
  $out = Join-Path $root "scratch\multi_$i.txt"; $err = Join-Path $root "scratch\multi_$i.err.txt"
  $p = Start-Process -FilePath $exe -ArgumentList $a -PassThru -RedirectStandardOutput $out -RedirectStandardError $err -WindowStyle Normal
  $procs += $p
  if ($i -eq 1) { Start-Sleep -Seconds 2 }
}
Write-Host "launched $Count instances: $($procs.Id -join ', ')"
$t0 = Get-Date
$killedLeader = $false; $killedPeer = $false
while (((Get-Date) - $t0).TotalSeconds -lt $Duration) {
  Start-Sleep -Milliseconds 500
  $t = ((Get-Date) - $t0).TotalSeconds
  if ($KillLeaderAt -gt 0 -and -not $killedLeader -and $t -ge $KillLeaderAt) {
    Write-Host "[$([int]$t)s] killing leader (instance 1, pid $($procs[0].Id)) without goodbye"
    Stop-Process -Id $procs[0].Id -Force -ErrorAction SilentlyContinue; $killedLeader = $true
  }
  if ($KillPeerAt -gt 0 -and -not $killedPeer -and $t -ge $KillPeerAt -and $Count -ge 3) {
    Write-Host "[$([int]$t)s] killing non-leader (instance $Count, pid $($procs[$Count-1].Id))"
    Stop-Process -Id $procs[$Count - 1].Id -Force -ErrorAction SilentlyContinue; $killedPeer = $true
  }
}
foreach ($p in $procs) { Stop-Process -Id $p.Id -Force -ErrorAction SilentlyContinue }
Start-Sleep -Seconds 1

# ---- analysis
for ($i = 1; $i -le $Count; $i++) {
  $f = Join-Path $root "scratch\multi_$i.txt"
  $lines = Get-Content $f -ErrorAction SilentlyContinue
  $room = ($lines | Select-String '\[net\] (ROOM|join result)' | Select-Object -First 1).Line
  $reps = $lines | Select-String '\[rep\]'
  $owners = $reps | ForEach-Object { if ($_.Line -match 'owner=(\S+)') { $Matches[1] } } | Select-Object -Unique
  $msgs = $lines | Select-String 'session|leader|host now|left|AI takes' | Select-Object -Last 6
  Write-Host "=== instance $i : $room"
  Write-Host "    leaders seen in [rep] logs: $($owners -join ' -> ')"
  Write-Host "    last [rep]: $(($reps | Select-Object -Last 1).Line)"
  foreach ($m in $msgs) { Write-Host "    $($m.Line)" }
}
