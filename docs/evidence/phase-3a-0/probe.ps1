# What this Windows offers for each protection level (3A.0 item 4). Reads only; changes nothing.
param([Parameter(Mandatory)][string]$Wxc)
$v = Get-ItemProperty 'HKLM:\SOFTWARE\Microsoft\Windows NT\CurrentVersion'
"windows: $($v.ProductName) $($v.DisplayVersion) build $($v.CurrentBuildNumber).$($v.UBR) $env:PROCESSOR_ARCHITECTURE"
"administrator: $((New-Object Security.Principal.WindowsPrincipal([Security.Principal.WindowsIdentity]::GetCurrent())).IsInRole('Administrators'))"
"node: $(node -v) $(node -p process.arch)"
"wxc-exec: $((Get-Item $Wxc).VersionInfo.FileVersion)"
'--- help'; & $Wxc --help 2>&1 | Out-String
'--- probe'; & $Wxc --probe 2>&1 | Out-String
$config = Join-Path $env:TEMP 'juno-proof-hello.json'
$json = @{ version = '1.0.0'; containment = 'processcontainer'; process = @{ commandLine = "$env:SystemRoot\System32\cmd.exe /c echo hello from inside & whoami /groups"; timeout = 30000 } } | ConvertTo-Json -Depth 5
[IO.File]::WriteAllText($config, $json)
'--- hello'; & $Wxc $config 2>&1 | Out-String; "exit: $LASTEXITCODE"
Remove-Item $config
