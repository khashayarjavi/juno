# JUNO: keep JUNO up from Windows logon to logoff (Phase 1 Increment 1.11 item 2; D-569). Run it once:
#
#   .\juno-keepup.cmd
#
# What it does, in order:
#   1. sets instanceIdleTimeout=-1 in the [general] section of your %USERPROFILE%\.wslconfig, keeping everything else in
#      that file. Microsoft documents this setting (https://learn.microsoft.com/en-us/windows/wsl/wsl-config, ".wslconfig",
#      [general] instanceIdleTimeout): "Set to -1 to disable auto shutdown", so WSL no longer stops Ubuntu, and JUNO with
#      it, when no window is open;
#   2. registers a task in Windows' Task Scheduler, "JUNO keep up", that runs juno-up.ps1 hidden each time you log on to
#      Windows: it starts Ubuntu and JUNO's service, so JUNO is up before you open it. WSL ends when you log off;
#   3. offers to restart WSL now (wsl --shutdown) so the setting applies at once.
# It changes no network setting and nothing inside Ubuntu: JUNO's accounts stay as they are.
#
# For tests, JUNO_WSLCONFIG names the .wslconfig to change, JUNO_TASK_FILE a file that receives the task's program and
# arguments instead of Task Scheduler, JUNO_WSL a stand-in for wsl.exe, and JUNO_ANSWER answers the question.
# Runs on Windows PowerShell 5.1 and 7.

$ErrorActionPreference = 'Stop'

function Get-Setting([string]$name, [string]$default) {
  $value = [Environment]::GetEnvironmentVariable($name)
  if ([string]::IsNullOrEmpty($value)) { return $default }
  return $value
}

# Every program start and the logon task's command line: juno-start.ps1 (D-580).
. (Join-Path $PSScriptRoot 'juno-start.ps1')

$Home0 = if ($env:USERPROFILE) { $env:USERPROFILE } else { $HOME }
$WslConfig = Get-Setting 'JUNO_WSLCONFIG' (Join-Path $Home0 '.wslconfig')
$TaskFile = Get-Setting 'JUNO_TASK_FILE' ''
$Wsl = Get-Setting 'JUNO_WSL' 'wsl.exe'
$TaskName = 'JUNO keep up'
$Setting = 'instanceIdleTimeout=-1'

function Stop-With([string]$text, [int]$code) {
  [Console]::Error.WriteLine("juno-keepup: $text")
  exit $code
}

# --no-restart (JUNO Setup, D-579): step 3 is not asked; Setup restarts WSL itself once everything is in place.
$NoRestart = ($args.Count -eq 1 -and $args[0] -eq '--no-restart')
if ($args.Count -gt 0 -and -not $NoRestart) { Stop-With 'usage: juno-keepup.cmd [--no-restart]' 2 }

# 1. .wslconfig: instanceIdleTimeout=-1 in [general]; every other line kept as it was.
$lines = New-Object System.Collections.Generic.List[string]
if (Test-Path -LiteralPath $WslConfig) {
  foreach ($line in [IO.File]::ReadAllLines($WslConfig)) { $lines.Add($line) }
}
$section = ''
$general = -1
$done = $false
for ($i = 0; $i -lt $lines.Count; $i++) {
  $text = $lines[$i].Trim()
  if ($text -match '^\[(.+)\]$') {
    $section = $Matches[1].Trim().ToLowerInvariant()
    if ($section -eq 'general' -and $general -lt 0) { $general = $i }
    continue
  }
  if ($section -eq 'general' -and $text -match '^instanceIdleTimeout\s*=') {
    if ($done) { $lines[$i] = "# $($lines[$i])   (replaced by JUNO: $Setting above)" } else { $lines[$i] = $Setting; $done = $true }
  }
}
if (-not $done) {
  if ($general -ge 0) { $lines.Insert($general + 1, $Setting) }
  else {
    if ($lines.Count -gt 0 -and $lines[$lines.Count - 1].Trim() -ne '') { $lines.Add('') }
    $lines.Add('[general]')
    $lines.Add($Setting)
  }
}
[IO.File]::WriteAllLines($WslConfig, $lines.ToArray(), (New-Object System.Text.UTF8Encoding $false))
Write-Output "1. $WslConfig now has $Setting in [general]: WSL keeps Ubuntu running until you log off."

# 2. The logon task: juno-up.ps1, hidden, each time you log on.
$up = Join-Path $PSScriptRoot 'juno-up.ps1'
$program = 'powershell.exe'
$arguments = ConvertTo-WindowsCommandLine @('-NoProfile', '-WindowStyle', 'Hidden', '-ExecutionPolicy', 'Bypass', '-File', $up)
if ($TaskFile -ne '') {
  [IO.File]::WriteAllLines($TaskFile, [string[]]@($TaskName, $program, $arguments), (New-Object System.Text.UTF8Encoding $false))
} else {
  try {
    $action = New-ScheduledTaskAction -Execute $program -Argument $arguments
    $trigger = New-ScheduledTaskTrigger -AtLogOn -User "$env:USERDOMAIN\$env:USERNAME"
    $settings = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -ExecutionTimeLimit ([TimeSpan]::Zero)
    Register-ScheduledTask -TaskName $TaskName -Action $action -Trigger $trigger -Settings $settings -Force | Out-Null
  } catch {
    Stop-With "Windows did not register the task `"$TaskName`": $($_.Exception.Message). Step 1 is done; run this command again in a PowerShell window opened with `"Run as administrator`"." 1
  }
}
Write-Output "2. The task `"$TaskName`" starts JUNO each time you log on to Windows."

# 3. Apply now: WSL reads .wslconfig only when it starts.
if ($NoRestart) {
  Write-Output '3. WSL is restarted by JUNO Setup. Done.'
  exit 0
}
$answer = [Environment]::GetEnvironmentVariable('JUNO_ANSWER')
if ($null -eq $answer) { $answer = Read-Host '3. Restart WSL now so this applies at once? Any open JUNO window closes. (y/N)' }
if ($answer.Trim().ToLowerInvariant() -eq 'y') {
  $stopped = Invoke-Inherited $Wsl @('--shutdown')
  if ($stopped -ne 0) { Stop-With "wsl --shutdown failed (exit $stopped); log off and on again instead." 1 }
  $null = Invoke-Inherited 'powershell.exe' @('-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', $up)
  Write-Output '3. WSL restarted and JUNO started. Done.'
} else {
  Write-Output '3. Not restarted: it applies the next time you log on to Windows. Done.'
}
