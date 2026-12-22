# Puts Trident in the Start menu and on the desktop, with its own icon, so it opens like a program.
#   powershell -ExecutionPolicy Bypass -File scripts\Install-Shortcut.ps1           add the shortcuts
#   powershell -ExecutionPolicy Bypass -File scripts\Install-Shortcut.ps1 -Remove   take them away again
# The shortcuts open Trident from this folder (see Start-Trident.ps1). Nothing else on the computer changes.
# Run it in your main Trident folder, not in a temporary copy an agent made (-Force does it anyway).
# Written for Windows PowerShell 5.1, which every Windows 11 has.
param([switch]$Remove, [switch]$Force)
$ErrorActionPreference = 'Stop'
$root = [System.IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..'))
$programs = [Environment]::GetFolderPath('Programs')
$desktop = [Environment]::GetFolderPath('Desktop')
$links = @(
  @{ Path = (Join-Path $programs 'Trident.lnk'); Extra = ''; Description = 'Open Trident' },
  @{ Path = (Join-Path $programs 'Stop Trident.lnk'); Extra = ' -Stop'; Description = 'Stop Trident and its agents' },
  @{ Path = (Join-Path $desktop 'Trident.lnk'); Extra = ''; Description = 'Open Trident' }
)

if ($root -match '\\\.claude\\worktrees\\' -and -not $Force) {
  Write-Host "This is a temporary copy of Trident that an agent made:`n  $root`nRun this in your main Trident folder instead, so the shortcuts open your own workplaces. (Add -Force to use this copy anyway.)"
  exit 1
}

if ($Remove) {
  foreach ($l in $links) { Remove-Item -LiteralPath $l.Path -ErrorAction SilentlyContinue }
  Write-Host 'The Trident shortcuts are gone. Trident itself and its files are untouched.'
  exit 0
}

# One size of Trident's icon: a trident sign (the Greek letter psi) on Trident's ember orange.
function New-IconImage([int]$Size) {
  $bmp = New-Object System.Drawing.Bitmap $Size, $Size
  $g = [System.Drawing.Graphics]::FromImage($bmp)
  $g.SmoothingMode = [System.Drawing.Drawing2D.SmoothingMode]::AntiAlias
  $g.TextRenderingHint = [System.Drawing.Text.TextRenderingHint]::AntiAliasGridFit
  $g.Clear([System.Drawing.Color]::Transparent)
  $d = [Math]::Max(2, [int]($Size * 0.22))
  $e = $Size - 1
  $shape = New-Object System.Drawing.Drawing2D.GraphicsPath
  $shape.AddArc(0, 0, $d, $d, 180, 90)
  $shape.AddArc($e - $d, 0, $d, $d, 270, 90)
  $shape.AddArc($e - $d, $e - $d, $d, $d, 0, 90)
  $shape.AddArc(0, $e - $d, $d, $d, 90, 90)
  $shape.CloseFigure()
  $orange = New-Object System.Drawing.SolidBrush ([System.Drawing.Color]::FromArgb(255, 214, 92, 42))
  $g.FillPath($orange, $shape)
  $font = New-Object System.Drawing.Font 'Segoe UI', ([float]($Size * 0.62)), ([System.Drawing.FontStyle]::Bold), ([System.Drawing.GraphicsUnit]::Pixel)
  $layout = New-Object System.Drawing.StringFormat
  $layout.Alignment = [System.Drawing.StringAlignment]::Center
  $layout.LineAlignment = [System.Drawing.StringAlignment]::Center
  $area = New-Object System.Drawing.RectangleF 0, ([float]($Size * 0.03)), $Size, $Size
  $g.DrawString([string][char]0x03A8, $font, [System.Drawing.Brushes]::White, $area, $layout)
  $shape.Dispose(); $orange.Dispose(); $font.Dispose(); $layout.Dispose(); $g.Dispose()
  try {
    if ($Size -ge 256) {
      $stream = New-Object System.IO.MemoryStream
      $bmp.Save($stream, [System.Drawing.Imaging.ImageFormat]::Png)
      return ,$stream.ToArray()
    }
    return ,(ConvertTo-IconBitmap $bmp)
  } finally { $bmp.Dispose() }
}

# The classic icon picture format (a bitmap with see-through edges), which every part of Windows reads.
# Only the large 256-pixel size is kept as PNG, as in Windows' own icons.
function ConvertTo-IconBitmap($Bmp) {
  $size = $Bmp.Width
  $rect = New-Object System.Drawing.Rectangle 0, 0, $size, $size
  $bits = $Bmp.LockBits($rect, [System.Drawing.Imaging.ImageLockMode]::ReadOnly, [System.Drawing.Imaging.PixelFormat]::Format32bppArgb)
  $row = $size * 4
  $pixels = New-Object byte[] ($row * $size)
  for ($y = 0; $y -lt $size; $y++) {
    [System.Runtime.InteropServices.Marshal]::Copy([IntPtr]($bits.Scan0.ToInt64() + $y * $bits.Stride), $pixels, $y * $row, $row)
  }
  $Bmp.UnlockBits($bits)
  $maskBytes = [int]([Math]::Ceiling($size / 32.0) * 4) * $size # unused see-through mask: the alpha channel says it
  $stream = New-Object System.IO.MemoryStream
  $w = New-Object System.IO.BinaryWriter $stream
  $w.Write([UInt32]40); $w.Write([Int32]$size); $w.Write([Int32]($size * 2))
  $w.Write([UInt16]1); $w.Write([UInt16]32); $w.Write([UInt32]0)
  $w.Write([UInt32]($pixels.Length + $maskBytes))
  $w.Write([Int32]0); $w.Write([Int32]0); $w.Write([UInt32]0); $w.Write([UInt32]0)
  for ($y = $size - 1; $y -ge 0; $y--) { $w.Write($pixels, $y * $row, $row) } # bottom row first
  $w.Write((New-Object byte[] $maskBytes))
  $w.Flush()
  return ,$stream.ToArray()
}

# An .ico file holding Trident's icon in several sizes.
function New-TridentIcon([string]$Path) {
  Add-Type -AssemblyName System.Drawing
  $sizes = @(16, 24, 32, 48, 64, 256)
  $images = New-Object System.Collections.ArrayList
  foreach ($s in $sizes) { [void]$images.Add((New-IconImage $s)) }
  $file = [System.IO.File]::Create($Path)
  $w = New-Object System.IO.BinaryWriter $file
  try {
    $w.Write([UInt16]0); $w.Write([UInt16]1); $w.Write([UInt16]$sizes.Count)
    $offset = 6 + 16 * $sizes.Count
    for ($i = 0; $i -lt $sizes.Count; $i++) {
      $px = if ($sizes[$i] -ge 256) { 0 } else { $sizes[$i] } # 0 means 256
      $w.Write([byte]$px); $w.Write([byte]$px); $w.Write([byte]0); $w.Write([byte]0)
      $w.Write([UInt16]1); $w.Write([UInt16]32)
      $w.Write([UInt32]$images[$i].Length); $w.Write([UInt32]$offset)
      $offset += $images[$i].Length
    }
    foreach ($img in $images) { $w.Write([byte[]]$img) }
  } finally { $w.Close() }
}

$data = Join-Path $root 'data'
New-Item -ItemType Directory -Force -Path $data | Out-Null
$icon = Join-Path $data 'trident.ico'
New-TridentIcon $icon

# The shortcut runs PowerShell through Windows' console host with no window at all ("headless"), so no
# terminal shows up even when Windows Terminal is the default. If Trident's folder has moved, it says so.
$conhost = Join-Path $env:SystemRoot 'System32\conhost.exe'
$powershell = Join-Path $env:SystemRoot 'System32\WindowsPowerShell\v1.0\powershell.exe'
$launcher = Join-Path $root 'scripts\Start-Trident.ps1'
$q = { param($text) "'" + ($text -replace "'", "''") + "'" } # a PowerShell text in single quotes
$moved = "Trident's folder is no longer at $root. Run scripts\Install-Shortcut.ps1 again where Trident is now."
$shell = New-Object -ComObject WScript.Shell
foreach ($l in $links) {
  $command = "`$l = $(& $q $launcher); if (Test-Path -LiteralPath `$l) { & `$l$($l.Extra) } else { Add-Type -AssemblyName PresentationFramework; [void][System.Windows.MessageBox]::Show($(& $q $moved), 'Trident') }"
  $s = $shell.CreateShortcut($l.Path)
  $s.TargetPath = $conhost
  $s.Arguments = "--headless `"$powershell`" -NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -Command `"$command`""
  $s.WorkingDirectory = $root
  $s.WindowStyle = 7 # minimized as well, in case a window ever does appear
  $s.IconLocation = "$icon,0"
  $s.Description = $l.Description
  $s.Save()
}
Write-Host "Trident is in the Start menu and on the desktop. It opens Trident from $root"
