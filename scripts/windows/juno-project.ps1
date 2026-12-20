# JUNO: sign a project's grant on Windows, where your key lives (Phase 1 Increment 1.11 item 1; D-568).
#
#   .\juno-project.cmd add <folder> --trust <level> [--name <name>]   add a project under /srv/juno-work
#   .\juno-project.cmd trust <project> <level>                         a new grant at another trust level
#   .\juno-project.cmd renew <project>                                 a new grant at the same level
#   (any of them also takes --ssh-key <your key.pub>; the default is %USERPROFILE%\.ssh\juno_grant.pub)
#
# What it does, in order:
#   1. asks JUNO's service, through WSL as juno-runner, for the grant's draft and its plain words;
#   2. shows you the words and asks yes or no;
#   3. checks that Windows' OpenSSH agent holds your key, and refuses at once if not (it never waits for a passphrase,
#      D-271): load it from its backup first (docs/operator-setup.md Part B step 6);
#   4. signs exactly the draft's bytes with Windows' ssh-keygen, through the agent;
#   5. hands the signature back, through WSL, for the service to verify and install.
# Your key, its passphrase and the agent never enter WSL: only the signature, which is public, does.
#
# For tests, JUNO_WSL, JUNO_SSH_ADD, JUNO_SSH_KEYGEN and JUNO_DISTRO name stand-ins for wsl.exe, ssh-add, ssh-keygen and
# the distribution; JUNO_ANSWER answers the question instead of the keyboard. Runs on Windows PowerShell 5.1 and 7.

$ErrorActionPreference = 'Stop'

function Get-Setting([string]$name, [string]$default) {
  $value = [Environment]::GetEnvironmentVariable($name)
  if ([string]::IsNullOrEmpty($value)) { return $default }
  return $value
}

$Distro = Get-Setting 'JUNO_DISTRO' 'Ubuntu-24.04'
$Wsl = Get-Setting 'JUNO_WSL' 'wsl.exe'
$SshAdd = Get-Setting 'JUNO_SSH_ADD' 'ssh-add'
$SshKeygen = Get-Setting 'JUNO_SSH_KEYGEN' 'ssh-keygen'
$Home0 = if ($env:USERPROFILE) { $env:USERPROFILE } else { $HOME }
$Usage = 'usage: juno-project.cmd add <folder> --trust <level> [--name <name>] | trust <project> <level> | renew <project>   [--ssh-key <key.pub>]'
$LoadIt = 'Load the key from its backup with `ssh-add <backup path>` and type its passphrase there (docs/operator-setup.md, Part B step 6), then run this command again.'

# The service's words and JSON are UTF-8.
[Console]::OutputEncoding = New-Object System.Text.UTF8Encoding $false

function Stop-With([string]$text, [int]$code) {
  [Console]::Error.WriteLine("juno-project: $text")
  exit $code
}

# JUNO's own command in WSL, as juno-runner, in the projects folder. Arguments are passed one by one, never as a line.
function Invoke-Juno([string[]]$arguments) {
  $all = @('-d', $Distro, '-u', 'juno-runner', '--cd', '/srv/juno-work', '--exec', '/usr/local/bin/juno', 'project') + $arguments
  $output = & $Wsl @all
  return @{ Code = $LASTEXITCODE; Text = (($output | ForEach-Object { "$_" }) -join "`n") }
}

# The arguments: the command, its words, and the flags.
$words = New-Object System.Collections.Generic.List[string]
$flags = @{}
for ($i = 0; $i -lt $args.Count; $i++) {
  $arg = [string]$args[$i]
  if ($arg.StartsWith('--')) {
    if (@('--trust', '--name', '--ssh-key') -notcontains $arg -or $i + 1 -ge $args.Count -or $flags.ContainsKey($arg)) { Stop-With $Usage 2 }
    $flags[$arg] = [string]$args[$i + 1]
    $i++
  } else { $words.Add($arg) }
}
$shape = @{ add = 1; trust = 2; renew = 1 }
if ($words.Count -lt 1 -or -not $shape.ContainsKey($words[0]) -or $shape[$words[0]] -ne ($words.Count - 1)) { Stop-With $Usage 2 }
$command = $words[0]
if (($command -eq 'add') -ne $flags.ContainsKey('--trust')) { Stop-With $Usage 2 }
if ($command -ne 'add' -and $flags.ContainsKey('--name')) { Stop-With $Usage 2 }
$key = if ($flags.ContainsKey('--ssh-key')) { $flags['--ssh-key'] } else { Join-Path (Join-Path $Home0 '.ssh') 'juno_grant.pub' }
if (-not (Test-Path -LiteralPath $key -PathType Leaf)) { Stop-With "your public key $key is not there. Name it with --ssh-key <your key.pub> (docs/operator-setup.md, Part B step 5)." 2 }

# 1. The draft and its plain words, from the service.
$draftArgs = @('draft') + $words.ToArray()
foreach ($name in @('--trust', '--name')) { if ($flags.ContainsKey($name)) { $draftArgs += @($name, $flags[$name]) } }
$answer = Invoke-Juno $draftArgs
if ($answer.Code -ne 0) { Stop-With "JUNO's service did not draft the grant (it said so above), so nothing was signed." 1 }
try { $draft = $answer.Text | ConvertFrom-Json } catch { Stop-With "JUNO's answer was not a draft, so nothing was signed: $($answer.Text)" 1 }

# 2. The words, then the one question.
Write-Output "Project $($draft.project.id) ($($draft.project.path)), trust level `"$($draft.trust)`". If you sign, this grant allows:"
foreach ($line in $draft.says) { Write-Output "  - $line" }
Write-Output "This draft waits for your signature until $($draft.expires_at)."
$reply = Get-Setting 'JUNO_ANSWER' ''
if ($reply -eq '') { $reply = Read-Host 'Sign this grant with your key? [y/N]' }
if ($reply.Trim() -notmatch '^(y|yes)$') {
  Write-Output 'Nothing was signed and nothing changed.'
  exit 1
}

# 3. The key must be in the agent, or nothing is started (D-271).
$wanted = ((Get-Content -LiteralPath $key -Raw).Trim() -split '\s+')[0..1] -join ' '
# ssh-add writes to its error stream when the agent is not running; under 'Stop' Windows PowerShell 5.1 would end the
# script there with its own error, so this one call continues and the refusal below says what to do.
$ErrorActionPreference = 'Continue'
$listed = & $SshAdd -L 2>$null
$ErrorActionPreference = 'Stop'
$held = $false
if ($LASTEXITCODE -eq 0) {
  foreach ($line in @($listed)) { if (((([string]$line).Trim() -split '\s+')[0..1] -join ' ') -eq $wanted) { $held = $true } }
}
if (-not $held) { Stop-With "your signing key (the private half of $key) is not loaded in Windows' OpenSSH agent, so nothing was signed and ssh-keygen was not started. $LoadIt" 1 }

# 4. Sign the draft's exact bytes, through the agent, in a fresh folder that is removed afterwards. ssh-keygen gets its
# arguments one by one where PowerShell can (7 and later); Windows PowerShell 5.1 can only hand a process one line, so
# there each argument is quoted whole, and an argument holding a quote is refused rather than split (D-568).
$folder = Join-Path ([IO.Path]::GetTempPath()) ('juno-sign-' + [Guid]::NewGuid().ToString('N'))
New-Item -ItemType Directory -Path $folder | Out-Null
$failure = $null
$armoured = $null
try {
  $file = Join-Path $folder 'grant.bytes'
  [IO.File]::WriteAllBytes($file, [Convert]::FromBase64String([string]$draft.signing_bytes))
  $start = New-Object System.Diagnostics.ProcessStartInfo
  $start.FileName = (Get-Command $SshKeygen -CommandType Application | Select-Object -First 1).Source
  $start.UseShellExecute = $false
  $parts = @('-Y', 'sign', '-n', 'juno-grant', '-O', 'hashalg=sha512', '-f', $key, $file)
  if ($null -ne $start.PSObject.Properties['ArgumentList'] -and $null -ne $start.ArgumentList) {
    foreach ($part in $parts) { $start.ArgumentList.Add($part) }
  } else {
    foreach ($part in $parts) {
      if ($part.Contains('"')) { throw "the path $part holds a quote, which Windows PowerShell 5.1 cannot pass to ssh-keygen whole; move it to a path without one" }
    }
    $start.Arguments = ($parts | ForEach-Object { '"' + $_ + '"' }) -join ' '
  }
  $process = [Diagnostics.Process]::Start($start)
  if (-not $process.WaitForExit([int]$draft.sign_seconds * 1000)) {
    $process.Kill()
    $failure = "ssh-keygen did not finish signing within $($draft.sign_seconds) s, so it was stopped and nothing was signed (the key may have left the agent in between). $LoadIt"
  } elseif ($process.ExitCode -ne 0 -or -not (Test-Path -LiteralPath "$file.sig")) {
    $failure = "ssh-keygen -Y sign failed (exit $($process.ExitCode)), so nothing was signed. Check that ssh -V says 8.2 or later (docs/operator-setup.md, Part A step 2)."
  } else {
    $armoured = (Get-Content -LiteralPath "$file.sig" -Raw)
  }
} catch {
  $failure = "nothing was signed: $($_.Exception.Message)"
} finally {
  Remove-Item -LiteralPath $folder -Recurse -Force -ErrorAction SilentlyContinue
}
if ($null -ne $failure) { Stop-With $failure 1 }
$blob = (($armoured -split "`r?`n") | Where-Object { $_ -notmatch '^-----' }) -join ''

# 5. The signature back to the service, which verifies it over this draft's own bytes.
$signed = Invoke-Juno @('sign', [string]$draft.draft, $blob)
if ($signed.Text -ne '') { Write-Output $signed.Text }
if ($signed.Code -ne 0) { Stop-With 'the service did not accept the signature (it said why above), so nothing changed.' 1 }
exit 0
