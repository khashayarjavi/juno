$ErrorActionPreference = 'Continue'
"OS: $([Environment]::OSVersion.VersionString); PS $($PSVersionTable.PSVersion); interactive: $([Environment]::UserInteractive) session $((Get-Process -Id $PID).SessionId)"
"wt: " + ((Get-Command wt.exe -All -ErrorAction SilentlyContinue | ForEach-Object { $_.Source }) -join '; ')
Get-AppxPackage *WindowsTerminal* | Format-List Name, Version, InstallLocation, Status
Get-AppxPackage -AllUsers *WindowsTerminal* | Format-List Name, Version, InstallLocation, PackageUserInformation
Get-ChildItem "$env:LOCALAPPDATA\Microsoft\WindowsApps" -Filter *.exe -ErrorAction SilentlyContinue | Select-Object -ExpandProperty Name
if (-not (Get-Command wt.exe -ErrorAction SilentlyContinue)) {
  $m = Get-AppxPackage -AllUsers *WindowsTerminal* | Select-Object -First 1
  if ($m) { Add-AppxPackage -DisableDevelopmentMode -Register "$($m.InstallLocation)\AppxManifest.xml"; $env:PATH += ";$env:LOCALAPPDATA\Microsoft\WindowsApps" }
  "wt after register: " + ((Get-Command wt.exe -All -ErrorAction SilentlyContinue | ForEach-Object { $_.Source }) -join '; ')
}
$root = [IO.Path]::GetFullPath("$PSScriptRoot\..\..\..\..\..")
$work = 'C:\junoprobe'; New-Item -ItemType Directory -Force $work, "$work\shots" | Out-Null
Add-Type -TypeDefinition ([IO.File]::ReadAllText("$PSScriptRoot\far.cs")) -OutputAssembly "$work\wsl.exe" -OutputType ConsoleApplication
Add-Type -AssemblyName System.Windows.Forms, System.Drawing
Add-Type -AssemblyName UIAutomationClient, UIAutomationTypes
function Shot($n) { $b = [System.Windows.Forms.Screen]::PrimaryScreen.Bounds; $i = New-Object Drawing.Bitmap $b.Width, $b.Height; $g = [Drawing.Graphics]::FromImage($i); try { $g.CopyFromScreen(0, 0, 0, 0, $b.Size); $i.Save("$work\shots\$n.png") } catch { "shot $n : $_" } }
function Wins { [System.Windows.Automation.AutomationElement]::RootElement.FindAll('Children', [System.Windows.Automation.Condition]::TrueCondition) | ForEach-Object { "   window: '$($_.Current.Name)' class $($_.Current.ClassName) pid $($_.Current.ProcessId)" } }
$env:JUNO_WSL = "$work\wsl.exe"
$sh = New-Object -ComObject WScript.Shell
function Try-App($name) {
  "=== $name"
  Remove-Item "$work\far.log" -ErrorAction SilentlyContinue
  $t = Get-Date
  $p = Start-Process powershell.exe -ArgumentList "-NoProfile -WindowStyle Hidden -ExecutionPolicy Bypass -File `"$root\scripts\windows\juno-app.ps1`"" -PassThru
  Start-Sleep 12
  "after 12 s the helper has ended: $($p.HasExited) $(if ($p.HasExited) { ($p.ExitTime - $t).TotalSeconds })"
  Wins; Shot "$name-1"
  "activate: $($sh.AppActivate('JUNO'))"; Start-Sleep 1; $sh.SendKeys('/add{ENTER}'); Start-Sleep 6
  "after /add the helper has ended: $($p.HasExited)"
  Wins; Shot "$name-2"
  Get-Content "$work\far.log"
  if (-not $p.HasExited) { Stop-Process -Id $p.Id -Force }
  Get-Process | Where-Object { $_.ProcessName -match 'Terminal|^wt$|OpenConsole' } | Format-Table Id, ProcessName, StartTime
}
Try-App 'no-terminal-open'
Get-Process WindowsTerminal -ErrorAction SilentlyContinue | Stop-Process -Force
Start-Sleep 2
Start-Process wt.exe -ArgumentList 'new-tab --title other cmd.exe'
Start-Sleep 5
Try-App 'terminal-already-open'
