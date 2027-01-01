# What a hand does that a page cannot: the system's own file window, and its clipboard.
param([string]$Do, [string]$What = '')
$ErrorActionPreference = 'Stop'
$Clock = [Diagnostics.Stopwatch]::StartNew()
. (Join-Path $env:PROOF_REPO 'scripts\clean-machine\hand.ps1')
$shell = New-Object -ComObject WScript.Shell
function Juno-Front { $p = Get-CimInstance Win32_Process -Filter "Name = 'juno-window.exe'" | Where-Object { $_.CommandLine -like '* --page*' } | Select-Object -First 1; $shell.AppActivate([int]$p.ProcessId) | Out-Null; Start-Sleep -Milliseconds 500 }

function Page { $p = Get-CimInstance Win32_Process -Filter "Name = 'juno-window.exe'" | Where-Object { $_.CommandLine -like '* --page*' } | Select-Object -First 1; return $Element::FromHandle((Get-Process -Id $p.ProcessId).MainWindowHandle) }
function All { return @((Page).FindAll('Descendants', $Everything)) }
function Button([string]$name) { return Wait-Until "button $name" { All | Where-Object { $_.Current.ControlType.ProgrammaticName -eq 'ControlType.Button' -and $_.Current.Name -like $name -and $_.Current.IsEnabled } | Select-Object -First 1 } 60 }
function Field { return Wait-Until 'the field he writes in' { All | Where-Object { $_.Current.ControlType.ProgrammaticName -eq 'ControlType.Edit' } | Select-Object -Last 1 } 60 }
function Focus-Field { Juno-Front; (Field).SetFocus(); Start-Sleep -Milliseconds 500 }
if ($Do -eq 'click') { Juno-Front; $b = Button $What; $b.GetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern).Invoke() }
if ($Do -eq 'see') { Juno-Front; $wanted = $What; Wait-Until "on the page: $wanted" { All | Where-Object { $_.Current.Name -like $wanted } | Select-Object -First 1 } 60 | Out-Null }
if ($Do -eq 'page') { Write-Output ((Get-Words (Page)) -replace '\s+', ' ') }
if ($Do -eq 'type') { Focus-Field; Send-Keys $What }
if ($Do -eq 'paste') { Focus-Field; Send-Keys '^v' }
if ($Do -eq 'drag') {
  # A real drag of a real file, as from a folder: a small window that holds it, and the mouse.
  Add-Type -TypeDefinition 'using System.Runtime.InteropServices; public static class Mouse { [DllImport("user32.dll")] public static extern bool SetCursorPos(int x, int y); [DllImport("user32.dll")] public static extern void mouse_event(int flags, int x, int y, int data, int extra); }'
  $r = (Field).Current.BoundingRectangle
  $source = Start-Process -FilePath 'powershell.exe' -PassThru -ArgumentList '-NoProfile', '-STA', '-ExecutionPolicy', 'Bypass', '-File', (Join-Path $PSScriptRoot 'drag-source.ps1'), "`"$What`""
  Start-Sleep -Seconds 4
  [Mouse]::SetCursorPos(100, 100) | Out-Null; [Mouse]::mouse_event(2, 0, 0, 0, 0); Start-Sleep -Milliseconds 500
  $x = [int]($r.X + 20); $y = [int]($r.Y + 10)
  foreach ($i in 1..30) { [Mouse]::SetCursorPos([int](100 + ($x - 100) * $i / 30), [int](100 + ($y - 100) * $i / 30)) | Out-Null; [Mouse]::mouse_event(1, 0, 0, 0, 0); Start-Sleep -Milliseconds 60 }
  Start-Sleep -Seconds 1; [Mouse]::mouse_event(4, 0, 0, 0, 0); Start-Sleep -Seconds 2
  Stop-Process -Id $source.Id -Force -ErrorAction SilentlyContinue
}
if ($Do -eq 'fill') {
  $label, $text = $What -split '\|', 2
  Juno-Front
  $edit = Wait-Until "the field $label" { All | Where-Object { $_.Current.ControlType.ProgrammaticName -eq 'ControlType.Edit' -and $_.Current.Name -like "$label*" } | Select-Object -First 1 } 60
  $edit.SetFocus(); Start-Sleep -Milliseconds 300; [System.Windows.Forms.Clipboard]::SetText($text); Send-Keys '^v'; Start-Sleep -Milliseconds 300
}
if ($Do -eq 'front') { $p = Get-CimInstance Win32_Process -Filter "Name = 'juno-window.exe'" | Where-Object { $_.CommandLine -like '* --page*' } | Select-Object -First 1; Write-Output ((Get-Process -Id $p.ProcessId).MainWindowHandle -eq [Eyes]::Front()) }
if ($Do -eq 'other') { Start-Process notepad; Start-Sleep -Seconds 3; (New-Object -ComObject WScript.Shell).AppActivate('Untitled - Notepad') | Out-Null; Start-Sleep -Seconds 1 }
if ($Do -eq 'tick') {
  Juno-Front
  $wanted = $What
  $box = Wait-Until "the box $wanted" { All | Where-Object { $_.Current.ControlType.ProgrammaticName -eq 'ControlType.CheckBox' } | Select-Object -First 1 } 60
  $box.GetCurrentPattern([System.Windows.Automation.TogglePattern]::Pattern).Toggle()
}
if ($Do -eq 'choose') {
  Wait-Until "Windows' own file window, in front" { [Eyes]::Class([Eyes]::Front()) -eq '#32770' } | Out-Null
  Start-Sleep -Seconds 1
  [System.Windows.Forms.Clipboard]::SetText($What); Send-Keys '^v'; Start-Sleep -Milliseconds 500; Send-Keys '{ENTER}'
}
if ($Do -eq 'paste-file') { Set-Clipboard -Path $What; Focus-Field; Send-Keys '^v' }
if ($Do -eq 'paste-picture') {
  $picture = New-Object System.Drawing.Bitmap 40, 40
  [System.Drawing.Graphics]::FromImage($picture).Clear([System.Drawing.Color]::Red)
  [System.Windows.Forms.Clipboard]::SetImage($picture); Focus-Field; Send-Keys '^v'
}
if ($Do -eq 'screen') { Write-Screen $What; Move-Item -Force (Join-Path $What 'screen.png') (Join-Path $What ($env:PROOF_SHOT + '.png')) }
if ($Do -eq 'windows') {
  Get-CimInstance Win32_Process -Filter "Name = 'juno-window.exe'" | ForEach-Object { $g = Get-Process -Id $_.ProcessId; Write-Output ("{0}|{1}|{2}" -f $_.ProcessId, ($g.MainWindowHandle -ne [IntPtr]::Zero), $_.CommandLine) }
}
if ($Do -eq 'webview') { Get-CimInstance Win32_Process -Filter "Name = 'msedgewebview2.exe'" | ForEach-Object { Write-Output $_.CommandLine } }
if ($Do -eq 'words') {
  foreach ($window in $Element::RootElement.FindAll('Children', $Everything)) { if ($window.Current.ClassName -eq '#32770' -and $window.Current.Name -eq 'JUNO') { Write-Output ((Get-Words $window) -replace '\s+', ' ') } }
}
if ($Do -eq 'clipboard') { Write-Output ([System.Windows.Forms.Clipboard]::GetText()) }
if ($Do -eq 'clear-clipboard') { [System.Windows.Forms.Clipboard]::SetText('-') }
if ($Do -eq 'rect') {
  Juno-Front
  $r = (Page).Current.BoundingRectangle; $w = [System.Windows.Forms.Screen]::PrimaryScreen.WorkingArea
  Write-Output ("window {0},{1} {2}x{3}; screen free {4}x{5}; inside {6}" -f $r.X, $r.Y, $r.Width, $r.Height, $w.Width, $w.Height, ($r.Bottom -le $w.Bottom -and $r.Right -le $w.Right -and $r.Y -ge 0))
}
if ($Do -eq 'feet') {
  Juno-Front
  $w = [System.Windows.Forms.Screen]::PrimaryScreen.WorkingArea
  foreach ($name in 'Attach files', 'Send') {
    $r = (All | Where-Object { $_.Current.ControlType.ProgrammaticName -eq 'ControlType.Button' -and $_.Current.Name -eq $name } | Select-Object -First 1).Current.BoundingRectangle
    Write-Output ("{0} {1},{2} {3}x{4}; on {5}" -f $name, $r.X, $r.Y, $r.Width, $r.Height, ($r.Width -gt 0 -and $r.Bottom -le $w.Bottom -and $r.Right -le $w.Right))
  }
}
