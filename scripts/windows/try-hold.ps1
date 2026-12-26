$file = Join-Path $env:TEMP 'held.txt'; Set-Content $file 'x'
$held = [IO.File]::Open($file, 'Open', 'Read', 'None')
foreach ($round in 1..3) {
  foreach ($script in 'juno-holders.ps1', 'try-emit.ps1') {
    $clock = [Diagnostics.Stopwatch]::StartNew()
    & powershell.exe -NoProfile -NonInteractive -ExecutionPolicy Bypass -File (Join-Path $PSScriptRoot $script) $file
    "$script took $($clock.ElapsedMilliseconds) exit $LASTEXITCODE"
  }
}
$held.Close()
