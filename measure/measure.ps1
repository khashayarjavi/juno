param([string]$Pack, [string]$NewDist)
$ErrorActionPreference = 'Stop'
$juno = Join-Path $env:LOCALAPPDATA 'JUNO'
New-Item -ItemType Directory -Force "$juno\next" | Out-Null
$zip = Get-ChildItem $Pack -Filter "juno-windows-$(if ($env:PROCESSOR_ARCHITECTURE -eq 'ARM64') {'arm64'} else {'x64'})-*.tar.gz" | Select-Object -First 1
& "$env:SystemRoot\System32\tar.exe" -xzf $zip.FullName -C "$juno\next"
New-Item -ItemType Directory -Force "$juno\settings", shots | Out-Null
[IO.File]::WriteAllText("$juno\settings\operator.jsonc", '{"schema":1,"parameters":{"approval.method":"kept","update.automatic":false,"doctor.task_seconds":30}}')
"no" | & "$juno\next\node\node.exe" "$juno\next\app\dist\runner\src\juno.js" setup
Remove-Item -Recurse -Force "$juno\next"
$node = "$juno\node\node.exe"; $cli = "$juno\app\dist\runner\src\juno.js"
$window = "$juno\app\dist\app\window\juno-window.exe"
function Ms([scriptblock]$what) { $w = [Diagnostics.Stopwatch]::StartNew(); & $what | Out-Null; return $w.ElapsedMilliseconds }
function Shot($name) {
  Add-Type -AssemblyName System.Windows.Forms, System.Drawing
  $s = [System.Windows.Forms.Screen]::PrimaryScreen.Bounds; $b = New-Object System.Drawing.Bitmap $s.Width, $s.Height
  [System.Drawing.Graphics]::FromImage($b).CopyFromScreen(0, 0, 0, 0, $b.Size); $b.Save("$PWD\shots\$name.png")
}
function Shown { Get-Process juno-window -ErrorAction SilentlyContinue | Where-Object { $_.MainWindowHandle -ne [IntPtr]::Zero } | Select-Object -First 1 }
function Close-All {
  Get-Process juno-window -ErrorAction SilentlyContinue | Stop-Process -Force
  Start-Sleep -Seconds 2
  & $node $cli service stop | Out-Null
  Start-Sleep -Seconds 1
}
function Click($label, $wait) {
  $w = [Diagnostics.Stopwatch]::StartNew()
  Start-Process $window
  $seen = $null
  while ($w.ElapsedMilliseconds -lt 120000) { if (Shown) { $seen = $w.ElapsedMilliseconds; break }; Start-Sleep -Milliseconds 30 }
  "== $label : a window after $seen ms"
  Start-Sleep -Milliseconds 700; Shot "$label-early"
  Start-Sleep -Seconds $wait; Shot "$label-later"
  if (Test-Path "$juno\start.log") { "-- start.log"; Get-Content "$juno\start.log" }
  "-- service"; Get-Content "$juno\state\service.log" -ErrorAction SilentlyContinue | Where-Object { $_ -like '*start times*' -or $_ -like 'T *' }
  Close-All
}
function Waiting {
  New-Item -ItemType Directory -Force "$juno\next" | Out-Null
  Copy-Item -Recurse "$juno\app", "$juno\node" "$juno\next"
  New-Item -ItemType File "$juno\next\ready" | Out-Null
}
& $node $cli service stop | Out-Null
"#### before (published code)"
Click before-first 25
Waiting
Click before-update 45
"#### after"
Copy-Item -Recurse -Force "$NewDist\*" "$juno\app\dist"
Copy-Item -Force "packages\app\shell\target\release\juno-window.exe" $window
"node alone: $(Ms { & $node -e '0' }) ms"
"node loads JUNO: $(Ms { & $node $cli service status }) ms"
"juno up: $(Ms { & $node $cli up }) ms"
& $node $cli service stop | Out-Null
$env:NODE_COMPILE_CACHE = "$juno\state\compile-cache"
& $node $cli service status | Out-Null
"node loads JUNO with a compile cache: $(Ms { & $node $cli service status }) ms"
Remove-Item env:NODE_COMPILE_CACHE
$env:NODE_OPTIONS = "--cpu-prof --cpu-prof-dir=$($PWD.Path -replace '\\','/')/shots/prof"
& $node $cli up | Out-Null
Start-Sleep -Seconds 40
& $node $cli service stop | Out-Null
Start-Sleep -Seconds 3
Remove-Item env:NODE_OPTIONS
"-- service"; Get-Content "$juno\state\service.log" | Where-Object { $_ -like '*TIMING*' -or $_ -like '*start times*' }
Click after-first 25
Click after-second 25
Click after-third 25
Waiting
Click after-update 45
"-- two quick clicks"
Start-Process $window; Start-Sleep -Milliseconds 150; Start-Process $window
Start-Sleep -Seconds 15
"windows: $(@(Get-Process juno-window -ErrorAction SilentlyContinue | Where-Object { $_.MainWindowHandle -ne [IntPtr]::Zero }).Count), processes: $(@(Get-Process juno-window -ErrorAction SilentlyContinue).Count)"
Shot two-clicks
Close-All
"-- a failure"
Rename-Item "$juno\app\dist\runner\src\desktop-app.js" desktop-app.js.gone
Click after-failed 6
