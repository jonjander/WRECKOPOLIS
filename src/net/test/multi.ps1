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
  [int]$RestartPeerAt = 58,    # seconds after launch (0 = never); restarts the killed instance (same playerId -> reclaims its slot)
  [int]$Duration = 70,
  [string]$Event = 'race:downtown',
  [int]$Laps = 3,
  [switch]$Lan,                # joiners use --join=lan (default: the host's room code, so concurrent tests can't mix)
  [switch]$AnalyzeOnly         # only re-run the log analysis/verdict on the last run
)
$ErrorActionPreference = 'Stop'
$root = Resolve-Path (Join-Path $PSScriptRoot '..\..\..')
Set-Location $root
$exe = Join-Path $root 'node_modules\electron\dist\electron.exe'
New-Item -ItemType Directory -Force (Join-Path $root 'scratch') | Out-Null
if (-not $AnalyzeOnly) {
node build.mjs | Out-Null

$procs = @()
for ($i = 1; $i -le $Count; $i++) {
  $x = (($i - 1) % 3) * 650; $y = [math]::Floor(($i - 1) / 3) * 400
  $common = @('.', "--instance=$i", "--name=P$i", '--autodrive', '--width=640', '--height=360', "--x=$x", "--y=$y", "--timeout=$($Duration + 15)", '--noAttract', "--laps=$Laps")
  if ($i -eq 1) { $a = $common + @('--host', "--autostart=$AutoStart", "--autoevent=$Event") }
  else { $a = $common + @("--join=$joinArg") }
  $out = Join-Path $root "scratch\multi_$i.txt"; $err = Join-Path $root "scratch\multi_$i.err.txt"
  $p = Start-Process -FilePath $exe -ArgumentList $a -PassThru -RedirectStandardOutput $out -RedirectStandardError $err -WindowStyle Normal
  $procs += $p
  if ($i -eq 1) {
    $joinArg = 'lan'
    if (-not $Lan) {
      for ($w = 0; $w -lt 60; $w++) {
        Start-Sleep -Milliseconds 500
        $m = Select-String -Path $out -Pattern '\[net\] ROOM ([A-Z0-9]{5})' -ErrorAction SilentlyContinue | Select-Object -First 1
        if ($m) { $joinArg = $m.Matches[0].Groups[1].Value; break }
      }
      Write-Host "host room: $joinArg"
    } else { Start-Sleep -Seconds 2 }
  }
}
Write-Host "launched $Count instances: $($procs.Id -join ', ')"
$t0 = Get-Date
$killedLeader = $false; $killedPeer = $false; $restarted = $false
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
  if ($RestartPeerAt -gt 0 -and $killedPeer -and -not $restarted -and $t -ge $RestartPeerAt) {
    $i = $Count; $x = (($i - 1) % 3) * 650; $y = [math]::Floor(($i - 1) / 3) * 400
    $a = @('.', "--instance=$i", "--name=P$i", '--autodrive', '--width=640', '--height=360', "--x=$x", "--y=$y", "--timeout=$($Duration - [int]$t + 10)", '--noAttract', "--join=$joinArg")
    Write-Host "[$([int]$t)s] restarting instance $i (same playerId)"
    $p = Start-Process -FilePath $exe -ArgumentList $a -PassThru -RedirectStandardOutput (Join-Path $root "scratch\multi_$($i)b.txt") -RedirectStandardError (Join-Path $root "scratch\multi_$($i)b.err.txt")
    $procs += $p; $restarted = $true
  }
}
foreach ($p in $procs) { Stop-Process -Id $p.Id -Force -ErrorAction SilentlyContinue }
Start-Sleep -Seconds 1
} else { $restarted = Test-Path (Join-Path $root "scratch\multi_$($Count)b.txt"); $KillLeaderAt = 1 }

# ---- analysis
$names = @(1..$Count | ForEach-Object { "$_" }); if ($restarted) { $names += "$($Count)b" }
foreach ($i in $names) {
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

# ---- verdict
function Get-LastRep($name) { (Get-Content (Join-Path $root "scratch\multi_$name.txt") -ErrorAction SilentlyContinue | Select-String '\[rep\]' | Select-Object -Last 1).Line }
function Get-Seeds($name) { Get-Content (Join-Path $root "scratch\multi_$name.txt") -ErrorAction SilentlyContinue | Select-String 'load-event #0 \S+ seed=(\d+)' | ForEach-Object { $_.Matches[0].Groups[1].Value } | Select-Object -First 1 }
$ok = $true
function Check($cond, $msg) { if ($cond) { Write-Host "PASS $msg" } else { Write-Host "FAIL $msg"; $script:ok = $false } }
$seeds = @(1..$Count | ForEach-Object { Get-Seeds "$_" }) | Select-Object -Unique
Check ($seeds.Count -eq 1 -and $seeds[0]) "all $Count instances loaded the same event (seed $($seeds -join ','))"
$first = Get-LastRep '2'
Check ($first -match ':R\(' -and $first -match ':L\(') 'instance 2 simulates its own car and sees remote cars'
if ($KillLeaderAt -gt 0) {
  $survivors = @(2..($Count - 1))
  $leaders = $survivors | ForEach-Object { if ((Get-LastRep "$_") -match 'owner=(\S+)') { $Matches[1] } } | Select-Object -Unique
  Check ($leaders.Count -eq 1 -and -not ((Get-LastRep '1') -match "owner=$($leaders[0])")) "survivors agree on one new leader ($($leaders -join ','))"
  $newLeaderLine = $survivors | ForEach-Object { Get-LastRep "$_" } | Where-Object { $_ -match "owner=(\S+)" -and $_ -match "$($Matches[1]):L\(" } | Select-Object -First 1
  Check ($newLeaderLine -and $newLeaderLine -match 'ai0:L\(') 'new leader simulates the AI cars'
  if ((Get-LastRep '1') -match 'owner=(\S+)') { $old = $Matches[1]; Check ($newLeaderLine -match "${old}:L\(") 'new leader took over the old leader''s car' }
}
if ($restarted) {
  $rb = Get-LastRep "$($Count)b"
  Check ($rb -match '\[rep\]' -and ($rb -split ' ' | Where-Object { $_ -match ':L\(' }).Count -eq 1) "restarted instance $Count rejoined the running race and drives its own car again"
}
if ($ok) { Write-Host 'MULTI TEST: ALL PASS' } else { Write-Host 'MULTI TEST: FAILURES (see above)' }
