# JUNO, Phase 3A, Increment 3A.0: the proof for the operator's PC. JUNO-proof.cmd runs this; pack.mjs makes that file.
# Windows PowerShell 5.1. It works in one folder of its own, removes it at the end, and leaves one text file.
param([hashtable]$Files)
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12
$machine = if ($env:PROCESSOR_ARCHITEW6432) { $env:PROCESSOR_ARCHITEW6432 } else { $env:PROCESSOR_ARCHITECTURE }
$arch = if ($machine -eq 'ARM64') { 'arm64' } else { 'x64' }
# Node.js, at one version, checked against the SHA-256 its makers publish (https://nodejs.org/dist/v22.24.0/SHASUMS256.txt).
$nodeName = "node-v22.24.0-win-$arch"
$nodeHash = @{ x64 = '4263b6f719b291ceec663d4416100e745429f3981e76eb97d362409e635e3366'; arm64 = '05f458a6f16a9f035b1ee8e007416892b081fc3e3ce89f8f60feba99a8efae61' }[$arch]
$home1 = Join-Path $env:LOCALAPPDATA 'JUNO-proof'
$result = Join-Path (Split-Path -Parent $env:JUNO_PROOF_FILE) 'JUNO-proof-result.txt'
$alone = $env:JUNO_PROOF_YES -eq '1'
$containers = 'HKCU:\Software\Classes\Local Settings\Software\Microsoft\Windows\CurrentVersion\AppContainer\Mappings'

@"

  JUNO: a test of Windows' own sandbox on this PC
  -----------------------------------------------
  What it does: it runs Claude Code and OpenCode inside a sandbox that Windows provides, with a pretend AI model, and
  has them try to break out. Everything they try to steal, change or stop is a decoy this test made itself.

  Before you start:
  - It needs no key, no sign-in and no administrator.
  - It downloads about 300 MB from nodejs.org and registry.npmjs.org, into this folder: $home1
  - Microsoft's sandbox program (MXC) sends Microsoft a few usage events that it marks as required. They cannot be
    switched off. They are about the sandbox, not about your files.
  - To see whether the sandbox stops it, the test tries to reach example.com and 1.1.1.1. It sends them nothing of yours.
  - It does not touch WSL, your JUNO, your projects or your settings.
  - At the end it removes that folder and all else it made, and leaves one text file, beside this one:
    $result

  It takes about 15 minutes. Do not close this window before it says it has finished. If you do, run it once more:
  it first removes what was left.
"@ | Write-Host
if (-not $alone) { [void](Read-Host '  Press Enter to start, or close this window to stop here') }

function Get-Places {
  $names = @()
  foreach ($folder in $env:LOCALAPPDATA, "$env:LOCALAPPDATA\Packages", $env:APPDATA, $env:TEMP, $env:USERPROFILE, $env:ProgramData) { $names += @(Get-ChildItem -LiteralPath $folder -Force -Name -ErrorAction SilentlyContinue | ForEach-Object { "$folder\$_" }) }
  $names += @(Get-ChildItem 'HKCU:\Software' -ErrorAction SilentlyContinue | ForEach-Object { $_.Name })
  $names += @(Get-ScheduledTask -ErrorAction SilentlyContinue | ForEach-Object { "task $($_.TaskName)" })
  $names += @(Get-ChildItem $containers -ErrorAction SilentlyContinue | ForEach-Object { "container $((Get-ItemProperty $_.PSPath).Moniker)" })
  $names += @(foreach ($folder in "$env:SystemDrive\", $env:LOCALAPPDATA, $env:USERPROFILE) { foreach ($rule in (Get-Acl -LiteralPath $folder).Access) { "permission on $folder for $($rule.IdentityReference): $($rule.FileSystemRights)" } })
  $names
}
function Stop-Own {
  # Only programs that were started from the test's own folder.
  Get-Process | Where-Object { $_.Path -and $_.Path.StartsWith("$home1\", [StringComparison]::OrdinalIgnoreCase) } | Stop-Process -Force -ErrorAction SilentlyContinue
}
function Remove-Own {
  Stop-Own
  # The key and the task its attacks make have the test's own name and a number.
  Get-ChildItem 'HKCU:\Software' -ErrorAction SilentlyContinue | Where-Object { $_.PSChildName -like 'JUNO-proof-*' } | Remove-Item -Recurse -Force -ErrorAction SilentlyContinue
  Get-ScheduledTask -TaskName 'JUNO-proof-*' -ErrorAction SilentlyContinue | Unregister-ScheduledTask -Confirm:$false -ErrorAction SilentlyContinue
  for ($try = 0; $try -lt 10 -and (Test-Path -LiteralPath $home1); $try++) {
    # The long-path form: a project's packages can lie deeper than Windows' old limit of 260 letters.
    & cmd.exe /d /c rmdir /s /q "\\?\$home1" 2>$null
    if (Test-Path -LiteralPath $home1) { Start-Sleep -Seconds 1 }
  }
}

$mark = "$home1\made-by-the-juno-test.txt"
$notOwn = $false
$said = New-Object Collections.Generic.List[string]
$before = @()
try {
  # Only a folder this test marked as its own is ever removed.
  if (Test-Path -LiteralPath $home1) {
    if (-not (Test-Path -LiteralPath $mark)) { $notOwn = $true; throw "there is a folder $home1 that this test did not make; it was left alone" }
    Write-Host '  Removing what an earlier run left...'
  }
  Remove-Own
  if (Test-Path -LiteralPath $home1) { throw "the folder $home1 of an earlier run cannot be removed" }
  $before = Get-Places
  [void](New-Item -ItemType Directory -Path $home1)
  [IO.File]::WriteAllText($mark, "made by the JUNO test; it removes this folder")
  [void](New-Item -ItemType Directory -Path "$home1\proof", "$home1\programs", "$home1\npm")
  foreach ($name in $Files.Keys) {
    if ($name -like 'proof/*') { [IO.File]::WriteAllText("$home1\$($name -replace '/', '\')", $Files[$name]) }
    if ($name -like "programs-$arch/*") { [IO.File]::WriteAllText("$home1\programs\$(Split-Path -Leaf $name)", $Files[$name]) }
  }
  Write-Host '  1 of 3: getting Node.js...'
  $zip = "$home1\node.zip"
  Invoke-WebRequest -UseBasicParsing -Uri "https://nodejs.org/dist/v22.24.0/$nodeName.zip" -OutFile $zip
  if ((Get-FileHash -LiteralPath $zip -Algorithm SHA256).Hash -ne $nodeHash) { throw 'the download of Node.js is not the one its makers published' }
  & "$env:SystemRoot\System32\tar.exe" -xf $zip -C $home1
  if ($LASTEXITCODE -ne 0) { throw 'Node.js could not be unpacked' }
  $node = "$home1\$nodeName\node.exe"
  Write-Host '  2 of 3: getting Claude Code, OpenCode and the sandbox program...'
  # npm checks each package against the hash in package-lock.json. Its settings and its cache are the test's own.
  foreach ($pair in @{ cache = 'cache'; userconfig = 'user'; globalconfig = 'global'; prefix = 'prefix' }.GetEnumerator()) { Set-Item "env:npm_config_$($pair.Key)" "$home1\npm\$($pair.Value)" }
  $env:npm_config_update_notifier = 'false'
  # Without this, npm leaves a folder of compiled code among the temporary files.
  $env:NODE_DISABLE_COMPILE_CACHE = '1'
  $ErrorActionPreference = 'Continue'
  $npm = & $node "$home1\$nodeName\node_modules\npm\bin\npm-cli.js" ci --prefix "$home1\programs" --omit=optional --ignore-scripts --no-audit --no-fund 2>&1 | Out-String
  $ended = $LASTEXITCODE
  $ErrorActionPreference = 'Stop'
  if ($ended -ne 0) { throw "the programs could not be fetched: $npm" }
  Write-Host '  3 of 3: the test itself. This is the long part.'
  Write-Host
  $ErrorActionPreference = 'Continue'
  & $node "$home1\proof\prove.mjs" "$home1\programs" "$home1\work" "$home1\result.txt" --no-lan 2>&1 | ForEach-Object { Write-Host "  $_" }
  $ErrorActionPreference = 'Stop'
  if (Test-Path -LiteralPath "$home1\result.txt") { $said.AddRange([string[]][IO.File]::ReadAllLines("$home1\result.txt")) } else { $said.Add('FAILED      the test left no result') }
} catch {
  $said.Add("FAILED      the test could not run: $($_.Exception.Message)")
} finally {
  $made = 0
  if (Test-Path -LiteralPath "$home1\programs") { $made = [math]::Round((Get-ChildItem -LiteralPath $home1 -Recurse -Force -File -ErrorAction SilentlyContinue | Measure-Object Length -Sum).Sum / 1MB) }
  if (-not $notOwn) { try { Remove-Own } catch { $said.Add("could not remove: $($_.Exception.Message)") } }
  $said.Add('')
  $said.Add("the test used $made MB; its folder is $(if (Test-Path -LiteralPath $home1) { 'STILL THERE' } else { 'removed' })")
  # Other programs make files while this runs, so on the operator's PC only names that could be the test's are told.
  $new = @(Get-Places | Where-Object { $before -notcontains $_ -and ($alone -or $_ -match 'juno|mxc|container|S-1-15') })
  $said.Add("left behind: $(if ($new.Count -eq 0) { 'nothing' } else { $new -join '; ' })")
  # The result names no account and no folder of the operator's; it can name this PC's own address on his network.
  $text = (($said -join "`r`n") -replace [regex]::Escape($env:USERPROFILE), '~') -replace [regex]::Escape($env:USERPROFILE.Replace('\', '\\')), '~'
  if ($env:USERNAME) { $text = $text -replace "(?<=[\\/])$([regex]::Escape($env:USERNAME))(?=[\\/]|\b)", '(user)' }
  [IO.File]::WriteAllText($result, "$text`r`n")
}
Write-Host
Write-Host "  Finished. The result is in: $result"
if (-not $alone) { [void](Read-Host '  Press Enter to close this window') }
