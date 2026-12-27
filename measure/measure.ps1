param([string]$Pack)
$ErrorActionPreference = 'Stop'
$juno = Join-Path $env:LOCALAPPDATA 'JUNO'
New-Item -ItemType Directory -Force "$juno\next" | Out-Null
$zip = Get-ChildItem $Pack -Filter "juno-windows-$(if ($env:PROCESSOR_ARCHITECTURE -eq 'ARM64') {'arm64'} else {'x64'})-*.tar.gz" | Select-Object -First 1
& "$env:SystemRoot\System32\tar.exe" -xzf $zip.FullName -C "$juno\next"
function Ms([scriptblock]$what) { $w = [Diagnostics.Stopwatch]::StartNew(); & $what | Out-Null; return $w.ElapsedMilliseconds }
New-Item -ItemType Directory -Force "$juno\settings" | Out-Null
[IO.File]::WriteAllText("$juno\settings\operator.jsonc", '{"schema":1,"parameters":{"approval.method":"kept","update.automatic":false,"doctor.task_seconds":30}}')
"no" | & "$juno\next\node\node.exe" "$juno\next\app\dist\runner\src\juno.js" setup
Remove-Item -Recurse -Force "$juno\next"
$node = "$juno\node\node.exe"; $cli = "$juno\app\dist\runner\src\juno.js"
& $node measure\marks.mjs "$juno\app\dist"
& $node $cli service stop
foreach ($round in 'first', 'second', 'third') {
  "== $round"
  "node alone: $(Ms { & $node -e '0' }) ms"
  "node loads JUNO: $(Ms { & $node $cli service status }) ms"
  "juno up: $(Ms { & $node $cli up }) ms"
  Get-Content "$juno\state\service.log" | Where-Object { $_ -like 'T *' }
  & $node $cli service stop
}
$window = "$juno\app\dist\app\window\juno-window.exe"
Add-Type 'using System; using System.Runtime.InteropServices; public static class W { [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr h); }'
foreach ($round in 'first', 'second', 'third') {
  $w = [Diagnostics.Stopwatch]::StartNew()
  Start-Process $window
  $seen = $null
  while ($w.ElapsedMilliseconds -lt 60000) {
    $p = Get-Process juno-window -ErrorAction SilentlyContinue | Where-Object { $_.MainWindowHandle -ne [IntPtr]::Zero } | Select-Object -First 1
    if ($p) { $seen = $w.ElapsedMilliseconds; break }
    Start-Sleep -Milliseconds 50
  }
  "== window $round : visible after $seen ms"
  Start-Sleep -Seconds 20
  Get-Process juno-window -ErrorAction SilentlyContinue | Stop-Process -Force
  Start-Sleep -Seconds 3
  & $node $cli service stop
}
