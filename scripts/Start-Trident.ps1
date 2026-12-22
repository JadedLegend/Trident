# Opens Trident in its own window, like a program. Starts Trident first, hidden, if it isn't running.
# The Trident shortcut runs this (Install-Shortcut.ps1 makes the shortcut).
#   -Stop      stop this folder's Trident and the agents it is running
#   -Port      use another port (default: the PORT setting if there is one, else 4317)
#   -NoWindow  start Trident (if needed) but don't open its window
#   -Quiet     no pop-up messages: problems are printed instead, and the exit code is 1
# Written for Windows PowerShell 5.1, which every Windows 11 has.
param(
  [switch]$Stop,
  [int]$Port = 0,
  [switch]$NoWindow,
  [switch]$Quiet
)
$ErrorActionPreference = 'Stop'

# A message the person sees: a box in front of other windows, or a printed line with -Quiet.
function Show-Message([string]$Text, [string]$Buttons = 'OK', [string]$Icon = 'Warning') {
  if ($Quiet) { [Console]::Error.WriteLine($Text); return 'No' }
  Add-Type -AssemblyName PresentationFramework # loaded only when needed: it takes a couple of seconds
  $front = [System.Windows.MessageBoxOptions]::DefaultDesktopOnly # in front, even though no window of ours is
  return [System.Windows.MessageBox]::Show($Text, 'Trident', $Buttons, $Icon, [System.Windows.MessageBoxResult]::None, $front)
}

# Whether anything is listening on the port. A quick knock: asking Windows for the owner takes seconds.
function Test-PortOpen {
  $client = New-Object System.Net.Sockets.TcpClient
  try {
    $attempt = $client.BeginConnect('127.0.0.1', $Port, $null, $null)
    return ($attempt.AsyncWaitHandle.WaitOne(300) -and $client.Connected)
  } catch { return $false } finally { $client.Close() }
}

# The folder of the Trident answering on the port; $null when nothing answers, or something that isn't Trident.
# A busy Trident can be slow to answer, so it is asked up to $Tries times.
function Get-RunningRoot([int]$Tries = 1) {
  if (-not (Test-PortOpen)) { return $null }
  for ($i = 0; $i -lt $Tries; $i++) {
    try {
      $reply = Invoke-WebRequest -Uri "$url/about" -Headers @{ 'X-Trident-Local' = '1' } -TimeoutSec 5 -UseBasicParsing
      $about = [System.Text.Encoding]::UTF8.GetString($reply.RawContentStream.ToArray()) | ConvertFrom-Json # the folder may have any letters
      if ($about.app -eq 'trident') { return [string]$about.root }
      return $null
    } catch {}
  }
  return $null
}

function Test-SameFolder([string]$A, [string]$B) {
  return $A.TrimEnd('\').ToLowerInvariant() -eq $B.TrimEnd('\').ToLowerInvariant()
}

# The process listening on the port, from netstat (instant; Get-NetTCPConnection takes seconds). A listening
# line is the one whose far end is 0.0.0.0:0, so this works whatever language Windows speaks.
function Get-PortOwner {
  foreach ($line in (& "$env:SystemRoot\System32\netstat.exe" -ano -p TCP)) {
    $f = -split $line
    if ($f.Count -ge 5 -and $f[1] -eq "127.0.0.1:$Port" -and $f[2] -eq '0.0.0.0:0' -and $f[4] -match '^\d+$') { return [int]$f[4] }
  }
  return $null
}

# Stops a process and every process it started (Codex, Claude, git), then waits until the port is free.
function Stop-Tree([int]$ProcessId) {
  & "$env:SystemRoot\System32\taskkill.exe" /PID $ProcessId /T /F 2>&1 | Out-Null
  for ($i = 0; $i -lt 20; $i++) {
    if (-not (Test-PortOpen)) { return $true }
    Start-Sleep -Milliseconds 250
  }
  return $false
}

# Trident's own window: Microsoft Edge in app mode (no tabs or address bar). Any browser if Edge is missing.
function Open-Window {
  if ($NoWindow) { return }
  try { Start-Process -FilePath 'msedge' -ArgumentList "--app=$url" }
  catch { Start-Process $url }
}

# The useful part of a crash report, in plain words where Trident knows the problem.
function Get-StartProblem([string]$LogFile) {
  $lines = @(Get-Content -LiteralPath $LogFile -Encoding UTF8 -ErrorAction SilentlyContinue)
  $text = $lines -join "`n"
  if ($text -match 'ERR_MODULE_NOT_FOUND|Cannot find (package|module)') { return "Some of Trident's parts are missing or out of date. In a terminal, in Trident's folder, run: npm install" }
  if ($text -match 'EADDRINUSE') { return "Port $Port is already in use by another program." }
  if ($text -match "node:sqlite|No such built-in module") { return 'This Node.js is too old for Trident. It needs Node.js 26 or newer.' }
  $at = -1
  for ($i = 0; $i -lt $lines.Count; $i++) { if ($lines[$i] -match '(^|\s)(\w*Error|Error):') { $at = $i; break } }
  if ($at -ge 0) { return (($lines[$at..([Math]::Min($at + 3, $lines.Count - 1))]) -join "`n") }
  $tail = ($lines | Select-Object -Last 6) -join "`n"
  if ($tail) { return $tail }
  return 'It printed no reason.'
}

try {
  if (-not $Port) {
    $Port = 4317
    if ($env:PORT) {
      $n = 0
      if (-not [int]::TryParse($env:PORT, [ref]$n) -or $n -lt 1 -or $n -gt 65535) { Show-Message "The PORT setting on this computer is `"$env:PORT`", which isn't a port number. Remove it, or set it to a number like 4317." | Out-Null; exit 1 }
      $Port = $n
    }
  }
  $root = [System.IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..'))
  $url = "http://127.0.0.1:$Port"
  $data = Join-Path $root 'data'
  $pidFile = Join-Path $data 'server.pid' # the Trident this launcher started, so Stop knows it even when it's frozen

  if ($Stop) {
    $running = Get-RunningRoot -Tries 3
    $owner = Get-PortOwner
    $ours = $false
    if ($running) {
      if (-not (Test-SameFolder $running $root)) {
        Show-Message "The Trident that's running comes from another folder, so it was left running:`n$running" | Out-Null
        exit 1
      }
      $ours = $true
    } elseif ($owner -and (Test-Path -LiteralPath $pidFile) -and ((Get-Content -LiteralPath $pidFile -ErrorAction SilentlyContinue) -eq "$owner")) {
      $ours = $true # it's the one this launcher started, but it isn't answering (frozen or very busy)
    }
    if (-not $ours) {
      if (Test-PortOpen) { Show-Message "Something is using port $Port but isn't answering like Trident, so nothing was stopped.`n`nIf it's a Trident started another way, close its window, or end node.exe in Task Manager." | Out-Null; exit 1 }
      Show-Message "Trident isn't running." 'OK' 'Information' | Out-Null
      exit 0
    }
    if (-not $owner -or -not (Stop-Tree $owner)) { Show-Message "Trident couldn't be stopped. End node.exe in Task Manager (process $owner)." | Out-Null; exit 1 }
    Remove-Item -LiteralPath $pidFile -ErrorAction SilentlyContinue
    Show-Message 'Trident has stopped.' 'OK' 'Information' | Out-Null
    exit 0
  }

  # One launcher at a time per port: a second click waits here, then finds Trident running and just opens it.
  $lock = New-Object System.Threading.Mutex($false, "Local\Trident-$Port")
  try { [void]$lock.WaitOne(120000) } catch [System.Threading.AbandonedMutexException] {}

  $running = Get-RunningRoot -Tries 2
  if ($running) {
    if (-not (Test-SameFolder $running $root)) {
      $answer = Show-Message "Another copy of Trident is using port $Port, from:`n$running`n`nIt has its own workplaces, not the ones in $root. Open it anyway?" 'YesNo' 'Question'
      if ("$answer" -ne 'Yes') {
        Show-Message "Your Trident can't start until that copy stops. It was started from:`n$running" | Out-Null
        exit 1
      }
    }
    Open-Window
    exit 0
  }

  if (Test-PortOpen) {
    Show-Message "Something else is using port $Port, so Trident can't start.`n`nIf it's a Trident from before this update, or a busy one, close its window (or try again in a minute)." | Out-Null
    exit 1
  }

  # What Trident needs before it can start.
  $node = Get-Command node -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1
  if (-not $node) { Show-Message "Trident needs Node.js 26 or newer, and Node.js isn't installed.`n`nGet it from https://nodejs.org" | Out-Null; exit 1 }
  $version = "$(& $node.Source -v)".Trim()
  if ([int](($version -replace '^v', '').Split('.')[0]) -lt 26) {
    Show-Message "Trident needs Node.js 26 or newer. This computer has $version.`n`nGet a newer one from https://nodejs.org" | Out-Null
    exit 1
  }
  if (-not (Test-Path -LiteralPath (Join-Path $root 'node_modules'))) {
    Show-Message "Trident's parts aren't installed yet. In a terminal, in this folder, run: npm install`n`n$root" | Out-Null
    exit 1
  }

  # Start Trident with no window. What it prints goes to data\server.log and data\server-errors.log;
  # the previous run's logs are kept as server.previous.log and server-errors.previous.log.
  New-Item -ItemType Directory -Force -Path $data | Out-Null
  $out = Join-Path $data 'server.log'
  $err = Join-Path $data 'server-errors.log'
  foreach ($log in @($out, $err)) {
    if (Test-Path -LiteralPath $log) { Move-Item -LiteralPath $log -Destination ($log -replace '\.log$', '.previous.log') -Force -ErrorAction SilentlyContinue }
  }
  $env:PORT = "$Port"
  $proc = Start-Process -FilePath $node.Source -ArgumentList 'src/server.mjs' -WorkingDirectory $root -WindowStyle Hidden -RedirectStandardOutput $out -RedirectStandardError $err -PassThru
  Set-Content -LiteralPath $pidFile -Value $proc.Id -Encoding ASCII

  # Wait until it answers: usually several seconds.
  for ($i = 0; $i -lt 180; $i++) {
    if ($proc.HasExited) { break }
    if (Get-RunningRoot) { Open-Window; exit 0 }
    Start-Sleep -Milliseconds 500
  }
  if (Get-RunningRoot) { Open-Window; exit 0 } # another click got there first
  if (-not $proc.HasExited) {
    Show-Message "Trident is taking longer than usual to start. It's still starting: click Trident again in a minute.`n`nIf it never opens, the reason is in $err" | Out-Null
    exit 1
  }
  Remove-Item -LiteralPath $pidFile -ErrorAction SilentlyContinue
  Show-Message "Trident didn't start.`n`n$(Get-StartProblem $err)`n`nThe full report is in $err" | Out-Null
  exit 1
} catch {
  Show-Message "Trident's launcher hit a problem: $($_.Exception.Message)" | Out-Null
  exit 1
} finally {
  if ($lock) { try { $lock.ReleaseMutex() } catch {} }
}
