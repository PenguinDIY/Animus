# Stop every Animus server started from this repository.
$ErrorActionPreference = "SilentlyContinue"
$root = Split-Path -Parent $PSScriptRoot
Set-Location $root

function Get-AnimusProcesses {
  Get-CimInstance Win32_Process -Filter "Name='node.exe'" |
    Where-Object { $_.CommandLine -match 'src[\\/]server\.js' }
}

$targets = @(Get-AnimusProcesses)

# Also include the node process currently holding the port, if it is ours.
$listener = Get-NetTCPConnection -LocalPort 50040 -State Listen -ErrorAction SilentlyContinue |
  Select-Object -First 1
if ($listener) {
  $owner = Get-CimInstance Win32_Process -Filter "ProcessId=$($listener.OwningProcess)" -ErrorAction SilentlyContinue
  if ($owner -and $owner.Name -eq "node.exe" -and $owner.CommandLine -match 'src[\\/]server\.js') {
    $targets += $owner
  }
}

$targets = @($targets | Sort-Object ProcessId -Unique)

if (-not $targets.Count) {
  Write-Host ""
  Write-Host " [Animus] Nothing is running on port 50040."
  Write-Host ""
  exit 0
}

Write-Host ""
Write-Host " [Animus] Found Animus process(es):"
$targets | ForEach-Object { Write-Host ("   PID {0}  {1}" -f $_.ProcessId, $_.CommandLine) }
Write-Host ""

if ($env:ANIMUS_YES -ne "1") {
  $answer = Read-Host "Stop Animus? [y/N]"
  if ($answer -notmatch '^[Yy]') {
    Write-Host " [Animus] Cancelled."
    exit 0
  }
}

foreach ($process in $targets) {
  Stop-Process -Id $process.ProcessId -Force
}

# Re-check; a lingering parent may have relaunched the server.
for ($attempt = 0; $attempt -lt 5; $attempt++) {
  Start-Sleep -Milliseconds 600
  $remaining = @(Get-AnimusProcesses)
  if (-not $remaining.Count) { break }
  foreach ($process in $remaining) { Stop-Process -Id $process.ProcessId -Force }
}

$still = @(Get-AnimusProcesses)
if ($still.Count) {
  Write-Host " [Animus] Some processes are still running:"
  $still | ForEach-Object { Write-Host ("   PID {0}  {1}" -f $_.ProcessId, $_.CommandLine) }
  exit 1
}

Write-Host " [Animus] Stopped."
Write-Host ""
exit 0
