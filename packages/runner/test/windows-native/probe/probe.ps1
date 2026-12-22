$ErrorActionPreference = 'Continue'
$env:WSL_UTF8 = '1'
$t = [Diagnostics.Stopwatch]::StartNew()
wsl.exe --version
wsl.exe --status
wsl.exe --list --online
wsl.exe --install Ubuntu-24.04 --no-launch
"install: exit $LASTEXITCODE, $($t.Elapsed.TotalSeconds) s"
wsl.exe --list --verbose
wsl.exe -d Ubuntu-24.04 -u root --exec /bin/uname -a
"first start: exit $LASTEXITCODE, $($t.Elapsed.TotalSeconds) s"
wsl.exe -d Ubuntu-24.04 -u root --exec /usr/bin/env
wsl.exe -d Ubuntu-24.04 -u root --exec /bin/bash -c 'which git node python3; git --version; id; df -h / | tail -1; cat /etc/wsl.conf; ls /mnt; ps -p 1 -o comm='
$node = Join-Path $env:TEMP 'node.tar.xz'
"node dist: "; wsl.exe -d Ubuntu-24.04 -u root --exec /usr/bin/curl -sI https://nodejs.org/dist/latest-v22.x/
"end: $($t.Elapsed.TotalSeconds) s"
