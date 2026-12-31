# What a hand does that a page cannot: the system's own file window, and its clipboard.
param([string]$Do, [string]$What = '')
$ErrorActionPreference = 'Stop'
$Clock = [Diagnostics.Stopwatch]::StartNew()
. (Join-Path $env:PROOF_REPO 'scripts\clean-machine\hand.ps1')
$shell = New-Object -ComObject WScript.Shell
function Juno-Front { $p = Get-CimInstance Win32_Process -Filter "Name = 'juno-window.exe'" | Where-Object { $_.CommandLine -like '* --page*' } | Select-Object -First 1; $shell.AppActivate([int]$p.ProcessId) | Out-Null; Start-Sleep -Milliseconds 500 }
if ($Do -eq 'choose') {
  Wait-Until "Windows' own file window, in front" { [Eyes]::Class([Eyes]::Front()) -eq '#32770' } | Out-Null
  Start-Sleep -Seconds 1
  [System.Windows.Forms.Clipboard]::SetText($What); Send-Keys '^v'; Start-Sleep -Milliseconds 500; Send-Keys '{ENTER}'
}
if ($Do -eq 'paste-file') { Set-Clipboard -Path $What; Juno-Front; Send-Keys '^v' }
if ($Do -eq 'paste-picture') {
  $picture = New-Object System.Drawing.Bitmap 40, 40
  [System.Drawing.Graphics]::FromImage($picture).Clear([System.Drawing.Color]::Red)
  [System.Windows.Forms.Clipboard]::SetImage($picture); Juno-Front; Send-Keys '^v'
}
if ($Do -eq 'screen') { Write-Screen $What; Move-Item -Force (Join-Path $What 'screen.png') (Join-Path $What ($env:PROOF_SHOT + '.png')) }
if ($Do -eq 'windows') {
  Get-CimInstance Win32_Process -Filter "Name = 'juno-window.exe'" | ForEach-Object { $g = Get-Process -Id $_.ProcessId; Write-Output ("{0}|{1}|{2}" -f $_.ProcessId, ($g.MainWindowHandle -ne [IntPtr]::Zero), $_.CommandLine) }
}
if ($Do -eq 'webview') { Get-CimInstance Win32_Process -Filter "Name = 'msedgewebview2.exe'" | ForEach-Object { Write-Output $_.CommandLine } }
if ($Do -eq 'words') {
  foreach ($window in $Element::RootElement.FindAll('Children', $Everything)) { if ($window.Current.ClassName -eq '#32770' -and $window.Current.Name -eq 'JUNO') { Write-Output ((Get-Words $window) -replace '\s+', ' ') } }
}
