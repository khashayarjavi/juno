# JUNO: start JUNO now (Phase 1 Increment 1.11 item 2; D-569). The Windows logon task "JUNO keep up" (juno-keepup.cmd)
# runs it, hidden, each time you log on. It starts Ubuntu and, inside it, `juno up --logon` as juno-runner, which starts
# JUNO's service and records the time and the instanceIdleTimeout it read here, so `juno doctor` can check both.
# Because .wslconfig says instanceIdleTimeout=-1, WSL then keeps Ubuntu running until you log off.
#
# For tests, JUNO_WSLCONFIG names the .wslconfig to read, JUNO_WSL a stand-in for wsl.exe, JUNO_DISTRO the distribution.
# Runs on Windows PowerShell 5.1 and 7.

$ErrorActionPreference = 'Stop'

function Get-Setting([string]$name, [string]$default) {
  $value = [Environment]::GetEnvironmentVariable($name)
  if ([string]::IsNullOrEmpty($value)) { return $default }
  return $value
}

$Home0 = if ($env:USERPROFILE) { $env:USERPROFILE } else { $HOME }
$WslConfig = Get-Setting 'JUNO_WSLCONFIG' (Join-Path $Home0 '.wslconfig')
$Wsl = Get-Setting 'JUNO_WSL' 'wsl.exe'
$Distro = Get-Setting 'JUNO_DISTRO' 'Ubuntu-24.04'

# The instanceIdleTimeout in [general], as written, or (none).
$idle = '(none)'
if (Test-Path -LiteralPath $WslConfig) {
  $section = ''
  foreach ($line in [IO.File]::ReadAllLines($WslConfig)) {
    $text = $line.Trim()
    if ($text -match '^\[(.+)\]$') { $section = $Matches[1].Trim().ToLowerInvariant(); continue }
    if ($section -eq 'general' -and $text -match '^instanceIdleTimeout\s*=\s*(-?[0-9]{1,12})\s*$') { $idle = $Matches[1]; break }
  }
}

# wsl.exe's options bare, every argument whole: juno-start.ps1 (D-580).
. (Join-Path $PSScriptRoot 'juno-start.ps1')
exit (Invoke-Inherited $Wsl @('-d', $Distro, '-u', 'juno-runner', '--cd', '/srv/juno-work', '--exec', '/usr/local/bin/juno', 'up', '--logon', '--idle-timeout', $idle))
