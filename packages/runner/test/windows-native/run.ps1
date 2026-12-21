# The Windows scripts on a real Windows, under Windows PowerShell 5.1 (the field fix of 2026-12-21; D-581, D-582).
# CI's verify-windows job runs it on windows-latest with powershell.exe, the PowerShell "JUNO Setup.cmd" and the JUNO
# shortcut use. Each check names what it proves; the run fails if any check fails.
#
# What is real here: Windows PowerShell 5.1 and .NET Framework, Windows' command-line splitting, git for Windows,
# Windows' OpenSSH (ssh-agent, ssh-add, ssh-keygen), Task Scheduler, the Start menu and desktop shortcuts (WScript.Shell),
# Windows Forms and the WinRT projection (KeyCredentialManager). What is stood in for: wsl.exe (wsl-standin.cs, which
# reads its command line exactly as wsl.exe does), Windows Hello's gesture (an RSA key, JUNO_HELLO_FAKE), the windows'
# answers (JUNO_UI_SCRIPT) and GitHub (a local repository, JUNO_UPDATE_REPO).
#
# Hang guard: the job's timeout-minutes (10). Measured work: about 40 process starts of the stand-in (under 0.1 s each),
# 8 of powershell.exe (about 1 s each), about 30 of git (under 0.2 s each), one C# compile (about 3 s): about 25 s.

$ErrorActionPreference = 'Stop'
$Failures = New-Object System.Collections.Generic.List[string]
$Passed = 0

function Test-That([string]$proves, [bool]$ok, [string]$detail = '') {
  if ($ok) { $script:Passed++; Write-Output "ok   $proves" }
  else { $Failures.Add($proves); Write-Output "FAIL $proves"; if ($detail -ne '') { Write-Output "     $detail" } }
}

if ($PSVersionTable.PSVersion.Major -ne 5) { throw "run.ps1 must run under Windows PowerShell 5.1 (powershell.exe), not $($PSVersionTable.PSVersion)" }
Write-Output "Windows PowerShell $($PSVersionTable.PSVersion), .NET $([Environment]::Version), $([Environment]::OSVersion.VersionString)"

$Root = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..\..\..\..'))
$Utf8 = New-Object System.Text.UTF8Encoding $false
# A work folder whose path holds a space, as many Windows user folders do.
$Work = Join-Path ([IO.Path]::GetTempPath()) ("juno ps51 " + [Guid]::NewGuid().ToString('N').Substring(0, 8))
New-Item -ItemType Directory -Path $Work | Out-Null
$Bin = Join-Path $Work 'bin'
New-Item -ItemType Directory -Path $Bin | Out-Null
$Wsl = Join-Path $Bin 'wsl.exe'
Add-Type -TypeDefinition ([IO.File]::ReadAllText((Join-Path $PSScriptRoot 'wsl-standin.cs'))) -ReferencedAssemblies 'System.Web.Extensions' -OutputAssembly $Wsl -OutputType ConsoleApplication
$Log = Join-Path $Work 'wsl.log'
$Machine = Join-Path $Work 'machine.json'
$env:JUNO_STANDIN_LOG = $Log
$env:JUNO_STANDIN_MACHINE = $Machine
$Ps = (Get-Process -Id $PID).Path

function Set-Machine($rules) {
  [IO.File]::WriteAllText($Machine, (@{ distro = 'Ubuntu-24.04'; rules = @($rules) } | ConvertTo-Json -Depth 6), $Utf8)
  if (Test-Path -LiteralPath $Log) { Remove-Item -LiteralPath $Log }
}
function Get-Calls {
  if (-not (Test-Path -LiteralPath $Log)) { return @() }
  return @([IO.File]::ReadAllLines($Log, $Utf8) | Where-Object { $_ -ne '' } | ForEach-Object { $_ | ConvertFrom-Json })
}
function Find-Call([string[]]$words) {
  foreach ($call in Get-Calls) {
    $all = $true
    foreach ($word in $words) { if (@($call.argv) -notcontains $word) { $all = $false } }
    if ($all) { return $call }
  }
  return $null
}
function Rule([string[]]$has, [string]$out = '', [int]$code = 0, [switch]$Read) { return @{ has = $has; out = $out; code = $code; read = [bool]$Read } }
function Invoke-TestGit([string[]]$arguments) {
  # git's progress words go to its error stream; under 'Stop', 5.1 would end the run on them.
  $ErrorActionPreference = 'Continue'
  $output = & git.exe -c user.name=Operator -c user.email=op@example.com -c init.defaultBranch=main @arguments 2>&1
  if ($LASTEXITCODE -ne 0) { throw "git $($arguments -join ' '): $output" }
  return (($output | ForEach-Object { "$_" }) -join "`n")
}
# A script run as the operator's PC runs it: a new Windows PowerShell 5.1, its exit code.
function Invoke-Script([string]$script, [string[]]$arguments = @()) {
  & $Ps -NoProfile -NonInteractive -ExecutionPolicy Bypass -File $script @arguments | Out-Host
  return $LASTEXITCODE
}
function Clear-JunoSettings { Get-ChildItem env: | Where-Object { $_.Name -like 'JUNO_*' -and $_.Name -notlike 'JUNO_STANDIN_*' } | ForEach-Object { Remove-Item -LiteralPath "env:$($_.Name)" } }
# Every wsl.exe call reached wsl.exe's own options bare: none ran as a shell command.
function Test-NoShell([string]$what) {
  $bad = @(Get-Calls | Where-Object { $_.mode -ne 'exec' -and $_.mode -ne 'shutdown' })
  Test-That "${what}: every wsl.exe call has its options bare, none became a shell command (D-580)" ($bad.Count -eq 0) (($bad | ForEach-Object { "$($_.mode): $($_.raw)" }) -join "`n     ")
}

# The Windows Hello stand-in's key, in .NET's XML form (5.1 cannot read PEM).
$rsa = New-Object System.Security.Cryptography.RSACryptoServiceProvider 2048
$HelloXml = Join-Path $Work 'hello.xml'
[IO.File]::WriteAllText($HelloXml, $rsa.ToXmlString($true), $Utf8)
$HelloSecret = ([xml]$rsa.ToXmlString($true)).RSAKeyValue.D

# ---------------------------------------------------------------------------------------------------------------------
# 1. JUNO Setup, as "JUNO Setup.cmd" starts it: it updates the folder from "GitHub", then installs through wsl.exe.
#    The field failure of 2026-12-21 ("Ubuntu (Ubuntu-24.04) does not answer in WSL: /bin/bash: line 1: -d: command not
#    found") is this scenario's first wsl.exe call.

$GithubWork = Join-Path $Work 'github work'
New-Item -ItemType Directory -Path (Join-Path $GithubWork 'scripts') | Out-Null
Copy-Item -Recurse -LiteralPath (Join-Path $Root 'scripts\windows') -Destination (Join-Path $GithubWork 'scripts\windows')
Copy-Item -LiteralPath (Join-Path $Root 'JUNO Setup.cmd') -Destination $GithubWork
Invoke-TestGit @('-C', $GithubWork, 'init', '-q') | Out-Null
Invoke-TestGit @('-C', $GithubWork, 'add', '-A') | Out-Null
Invoke-TestGit @('-C', $GithubWork, 'commit', '-q', '-m', 'JUNO as the operator cloned it') | Out-Null
$Github = Join-Path $Work 'github.git'
Invoke-TestGit @('clone', '-q', '--bare', $GithubWork, $Github) | Out-Null
$Folder = Join-Path $Work 'JUNO folder'
Invoke-TestGit @('clone', '-q', $Github, $Folder) | Out-Null
[IO.File]::WriteAllText((Join-Path $GithubWork 'MERGED.txt'), "the latest merged main`n", $Utf8)
Invoke-TestGit @('-C', $GithubWork, 'add', '-A') | Out-Null
Invoke-TestGit @('-C', $GithubWork, 'commit', '-q', '-m', 'merged after the operator cloned') | Out-Null
Invoke-TestGit @('-C', $GithubWork, 'push', '-q', $Github, 'HEAD:refs/heads/main') | Out-Null
$Latest = (Invoke-TestGit @('-C', $GithubWork, 'rev-parse', 'HEAD')).Trim()

Set-Machine @(
  (Rule @('/usr/bin/true')),
  (Rule @('/usr/bin/test')),
  (Rule @('/usr/bin/dd') -Read),
  (Rule @('provider', 'add') -Read -out "juno provider: added`n"),
  (Rule @('doctor') -out "[]`n"),
  (Rule @('up') -out ''))
$Answers = Join-Path $Work 'answers.json'
$UiLog = Join-Path $Work 'ui.log'
$Key = 'a "free" key with spaces\'
[IO.File]::WriteAllText($Answers, (@{ setup = $true; freekey = $true; provider = 'groq'; model = 'llama-3.3-70b-versatile'; key = $Key } | ConvertTo-Json), $Utf8)
Clear-JunoSettings
$env:JUNO_WSL = $Wsl
$env:JUNO_REPO = $Folder
$env:JUNO_UPDATE_REPO = $Github
$env:JUNO_POWERSHELL = $Ps
$env:JUNO_HELLO_FAKE = $HelloXml
$env:JUNO_HELLO_FAKE_LOG = Join-Path $Work 'hello.log'
$env:JUNO_UI_SCRIPT = $Answers
$env:JUNO_UI_LOG = $UiLog
$env:JUNO_WSLCONFIG = Join-Path $Work '.wslconfig'
# No JUNO_SHORTCUT_DIR and no JUNO_TASK_FILE: the real Start menu, desktop and Task Scheduler of this runner.
$TaskName = 'JUNO keep up'
Unregister-ScheduledTask -TaskName $TaskName -Confirm:$false -ErrorAction SilentlyContinue
$code = Invoke-Script (Join-Path $Folder 'scripts\windows\juno-setup.ps1')
$ui = if (Test-Path -LiteralPath $UiLog) { [IO.File]::ReadAllText($UiLog, $Utf8) } else { '' }
Test-That 'Setup: ends with exit code 0 under Windows PowerShell 5.1' ($code -eq 0) "exit $code; windows said:`n$ui"
Test-NoShell 'Setup'
$first = @(Get-Calls) | Select-Object -First 1
Test-That 'Setup: its first wsl.exe call reaches Ubuntu-24.04 as root and runs /usr/bin/true (the field failure)' ($null -ne $first -and $first.distro -eq 'Ubuntu-24.04' -and $first.user -eq 'root' -and (@($first.argv) -join ' ') -eq '/usr/bin/true') "$($first.raw)"
# Step 0 (D-583): the folder is at the commit "GitHub" names, detached, and that commit is what was installed.
$head = (Invoke-TestGit @('-C', $Folder, 'rev-parse', 'HEAD')).Trim()
$ErrorActionPreference = 'Continue'
$detached = (& git.exe -C $Folder symbolic-ref -q HEAD 2>$null); $onBranch = ($LASTEXITCODE -eq 0)
$ErrorActionPreference = 'Stop'
Test-That 'Setup step 0: the JUNO folder is at the latest merged main, detached (D-583)' ($head -eq $Latest -and -not $onBranch) "HEAD $head, latest $Latest, branch $detached"
$bundleCall = Find-Call @('/usr/bin/dd', 'of=/opt/juno-setup/juno.bundle')
$heads = ''
if ($null -ne $bundleCall) {
  $bundle = Join-Path $Work 'sent.bundle'
  [IO.File]::WriteAllBytes($bundle, [Convert]::FromBase64String([string]$bundleCall.stdin))
  try { $heads = Invoke-TestGit @('bundle', 'list-heads', $bundle) } catch { $heads = $_.Exception.Message }
  $bytes = [IO.File]::ReadAllBytes($bundle)
  $heads += "`n     ($($bytes.Length) bytes, starting " + (($bytes | Select-Object -First 8 | ForEach-Object { $_.ToString('x2') }) -join ' ') + ')'
}
Test-That 'Setup step 4: the bundle sent into WSL holds the latest merged main (D-583)' ($heads -match [regex]::Escape($Latest)) $heads
$pub = Find-Call @('/usr/bin/dd', 'of=/opt/juno-setup/hello.pub')
$pubText = if ($null -ne $pub) { $Utf8.GetString([Convert]::FromBase64String([string]$pub.stdin)) } else { '' }
Test-That 'Setup step 2: the Hello stand-in key loads under 5.1 and its public line is the anchor sent (D-582)' ($pubText -match '^ssh-rsa [A-Za-z0-9+/=]+ JUNO Windows Hello\n$') $pubText
$leak = @(Get-Calls | Where-Object { ([string]$_.raw).Contains($HelloSecret.Substring(0, 40)) -or $Utf8.GetString([Convert]::FromBase64String([string]$_.stdin)).Contains($HelloSecret.Substring(0, 40)) })
Test-That "Setup: the Hello key's private half never reaches wsl.exe" ($leak.Count -eq 0)
$provider = Find-Call @('provider', 'add', 'groq')
$given = if ($null -ne $provider) { $Utf8.GetString([Convert]::FromBase64String([string]$provider.stdin)) } else { '' }
Test-That 'Setup step 5: the key reaches JUNO whole, through standard input only' ($given -eq "$Key`n" -and -not ([string]$provider.raw).Contains('free')) "given: $given"
$upCall = Find-Call @('/usr/local/bin/juno', 'up', '--logon')
Test-That 'Setup step 6: juno-up.ps1 (5.1) starts `juno up --logon --idle-timeout -1` as juno-runner' ($null -ne $upCall -and $upCall.user -eq 'juno-runner' -and $upCall.cd -eq '/srv/juno-work' -and (@($upCall.argv) -join ' ') -eq '/usr/local/bin/juno up --logon --idle-timeout -1') "$($upCall.raw)"
Test-That 'Setup step 6: wsl --shutdown reaches wsl.exe as its option' (@(Get-Calls | Where-Object { $_.mode -eq 'shutdown' }).Count -eq 1)
$task = Get-ScheduledTask -TaskName $TaskName -ErrorAction SilentlyContinue
$taskArgs = if ($null -ne $task) { [string]$task.Actions[0].Arguments } else { '' }
$taskRuns = if ($null -ne $task) { [string]$task.Actions[0].Execute } else { '(no task)' }
$upScript = Join-Path $Folder 'scripts\windows\juno-up.ps1'
Test-That 'Setup step 6: Task Scheduler holds the logon task, running juno-up.ps1 hidden (B-255)' ($null -ne $task -and $task.Actions[0].Execute -eq 'powershell.exe' -and $taskArgs -eq "-NoProfile -WindowStyle Hidden -ExecutionPolicy Bypass -File `"$upScript`"" -and @($task.Triggers)[0].CimClass.CimClassName -eq 'MSFT_TaskLogonTrigger') "$taskRuns $taskArgs"
Unregister-ScheduledTask -TaskName $TaskName -Confirm:$false -ErrorAction SilentlyContinue
$shell = New-Object -ComObject WScript.Shell
$app = Join-Path $Folder 'scripts\windows\juno-app.ps1'
foreach ($place in @([Environment]::GetFolderPath('Programs'), [Environment]::GetFolderPath('Desktop'))) {
  $file = Join-Path $place 'JUNO.lnk'
  $ok = $false; $said = "no $file"
  if (Test-Path -LiteralPath $file) {
    $link = $shell.CreateShortcut($file)
    $ok = ($link.TargetPath -eq $Ps -and $link.Arguments -eq "-NoProfile -WindowStyle Hidden -ExecutionPolicy Bypass -File `"$app`"" -and $link.IconLocation -eq "$(Join-Path $Folder 'scripts\windows\juno.ico'),0" -and $link.WorkingDirectory -eq $Folder)
    $said = "$($link.TargetPath) $($link.Arguments) | $($link.IconLocation) | $($link.WorkingDirectory)"
    Remove-Item -LiteralPath $file
  }
  Test-That "Setup step 8: the JUNO shortcut in $place opens juno-app.ps1, with its icon" $ok $said
}

# The same, with GitHub unreachable: Setup says so and installs the JUNO already in the folder (D-583).
Set-Machine @((Rule @('/usr/bin/true')), (Rule @('/usr/bin/test')), (Rule @('/usr/bin/dd') -Read), (Rule @('doctor') -out "[]`n"))
[IO.File]::WriteAllText($Answers, (@{ setup = $true; freekey = $false } | ConvertTo-Json), $Utf8)
$env:JUNO_UPDATE_REPO = Join-Path $Work 'no such repository.git'
$env:JUNO_SHORTCUT_DIR = Join-Path $Work 'shortcuts'
$env:JUNO_TASK_FILE = Join-Path $Work 'task.txt'
Remove-Item -LiteralPath $UiLog -ErrorAction SilentlyContinue
$code = Invoke-Script (Join-Path $Folder 'scripts\windows\juno-setup.ps1')
$ui = if (Test-Path -LiteralPath $UiLog) { [IO.File]::ReadAllText($UiLog, $Utf8) } else { '' }
Test-That 'Setup step 0, offline: says it could not reach GitHub, installs what is here, ends with 0 (D-583)' ($code -eq 0 -and $ui.Contains('could not reach GitHub') -and (Invoke-TestGit @('-C', $Folder, 'rev-parse', 'HEAD')).Trim() -eq $Latest) "exit $code; $ui"
Test-NoShell 'Setup offline'

# ---------------------------------------------------------------------------------------------------------------------
# 2. The JUNO app (juno-app.ps1): the shortcut's start, check and open; then /add of a git project whose folder name
#    holds a space and an apostrophe.

Clear-JunoSettings
$env:JUNO_WSL = $Wsl
$env:JUNO_HELLO_FAKE = $HelloXml
$env:JUNO_HELLO_FAKE_LOG = Join-Path $Work 'hello-app.log'
$env:JUNO_UI_SCRIPT = $Answers
$env:JUNO_UI_LOG = $UiLog
$env:JUNO_STATE_DIR = Join-Path $Work 'app state'
Set-Machine @((Rule @('up')), (Rule @('doctor') -out "[]`n"), (Rule @('app', 'open')), (Rule @('app', 'request') -out "{}`n"))
Remove-Item -LiteralPath $UiLog -ErrorAction SilentlyContinue
$code = Invoke-Script (Join-Path $Root 'scripts\windows\juno-app.ps1')
$opened = Find-Call @('/usr/local/bin/juno', 'app', 'open')
Test-That 'App: starts JUNO, checks it, opens the app, ends with 0' ($code -eq 0 -and $null -ne (Find-Call @('/usr/local/bin/juno', 'up')) -and $null -ne (Find-Call @('doctor', '--problems')) -and $null -ne $opened -and $opened.user -eq 'juno-runner') "exit $code"
Test-NoShell 'App'

$Project = Join-Path $Work "my project's code"
New-Item -ItemType Directory -Path $Project | Out-Null
Invoke-TestGit @('-C', $Project, 'init', '-q') | Out-Null
[IO.File]::WriteAllText((Join-Path $Project 'README.md'), "hello`n", $Utf8)
Invoke-TestGit @('-C', $Project, 'add', '-A') | Out-Null
Invoke-TestGit @('-C', $Project, 'commit', '-q', '-m', 'first') | Out-Null
$draft = @{ draft = 'draft-1'; project = @{ id = 'my-project' }; trust = 'edit'; says = @('edit files'); signing_bytes = [Convert]::ToBase64String($Utf8.GetBytes('the grant')) } | ConvertTo-Json -Depth 4 -Compress
$levels = @(@{ name = 'edit'; says = @('edit files') }) | ConvertTo-Json -Depth 4 -Compress
Set-Machine @(
  (Rule @('project', 'levels') -out "[$levels]`n"),
  (Rule @('project', 'secrets') -Read -out "[]`n"),
  (Rule @('project', 'prepare') -out "{`"name`":`"my-project`",`"path`":`"/srv/juno-work/my-project`"}`n"),
  (Rule @('project', 'draft') -out "$draft`n"),
  (Rule @('project', 'sign')),
  (Rule @('project', 'receive') -Read))
[IO.File]::WriteAllText($Answers, (@{ folder = $Project; trust = 'edit'; approve = $true } | ConvertTo-Json), $Utf8)
$code = Invoke-Script (Join-Path $Root 'scripts\windows\juno-app.ps1') @('add')
$sign = Find-Call @('project', 'sign', 'draft-1')
$signature = if ($null -ne $sign) { [Convert]::FromBase64String([string]@($sign.argv)[-1]) } else { [byte[]]@() }
Test-That 'App /add: the Hello stand-in signs under 5.1 and the SSHSIG reaches `juno project sign` (D-573)' ($code -eq 0 -and $signature.Length -gt 6 -and $Utf8.GetString($signature, 0, 6) -eq 'SSHSIG') "exit $code"
$receive = Find-Call @('project', 'receive', 'my-project', 'git')
$sent = if ($null -ne $receive) { $Utf8.GetString([Convert]::FromBase64String([string]$receive.stdin)) } else { '' }
Test-That 'App /add: the repository arrives as a git bundle through standard input' ($sent.StartsWith('# v2 git bundle') -or $sent.StartsWith('# v3 git bundle'))
$map = Get-Content -LiteralPath (Join-Path $Work 'app state\projects.json') -Raw | ConvertFrom-Json
Test-That 'App /add: the project is remembered with its Windows folder (for send back)' ($map.'my-project'.windows -eq $Project) "$($map | ConvertTo-Json)"
Test-NoShell 'App /add'

# ---------------------------------------------------------------------------------------------------------------------
# 3. juno-project.ps1 (the support path): Windows' real ssh-agent, ssh-add and ssh-keygen, with a key in a folder whose
#    name holds a space.

Clear-JunoSettings
$env:JUNO_WSL = $Wsl
$env:JUNO_ANSWER = 'y'
Set-Service -Name ssh-agent -StartupType Manual
Start-Service -Name ssh-agent
$Keys = Join-Path $Work 'my keys'
New-Item -ItemType Directory -Path $Keys | Out-Null
$KeyFile = Join-Path $Keys 'juno_grant'
$made = Start-Process -FilePath 'ssh-keygen' -ArgumentList "-q -t ed25519 -N `"`" -C juno -f `"$KeyFile`"" -NoNewWindow -Wait -PassThru
$added = Start-Process -FilePath 'ssh-add' -ArgumentList "`"$KeyFile`"" -NoNewWindow -Wait -PassThru
Test-That "Windows' OpenSSH agent holds the test key" ($made.ExitCode -eq 0 -and $added.ExitCode -eq 0)
$draft = @{ draft = 'draft-2'; project = @{ id = 'demo'; path = '/srv/juno-work/demo' }; trust = 'edit'; says = @('edit files'); expires_at = '2026-12-31T00:00:00Z'; sign_seconds = 60; signing_bytes = [Convert]::ToBase64String($Utf8.GetBytes('the grant')) } | ConvertTo-Json -Depth 4 -Compress
Set-Machine @((Rule @('project', 'draft') -out "$draft`n"), (Rule @('project', 'sign') -out "signed`n"))
$code = Invoke-Script (Join-Path $Root 'scripts\windows\juno-project.ps1') @('renew', 'demo', '--ssh-key', "$KeyFile.pub")
$sign = Find-Call @('project', 'sign', 'draft-2')
$armour = if ($null -ne $sign) { [string]@($sign.argv)[-1] } else { '' }
$verified = $false
if ($armour -ne '') {
  $sigFile = Join-Path $Work 'grant.sig'
  [IO.File]::WriteAllText($sigFile, "-----BEGIN SSH SIGNATURE-----`n$armour`n-----END SSH SIGNATURE-----`n", $Utf8)
  $signers = Join-Path $Work 'allowed signers'
  [IO.File]::WriteAllText($signers, "juno " + [IO.File]::ReadAllText("$KeyFile.pub").Trim() + "`n", $Utf8)
  $message = Join-Path $Work 'grant.bytes'
  [IO.File]::WriteAllText($message, 'the grant', $Utf8)
  $check = Start-Process -FilePath 'ssh-keygen' -ArgumentList "-Y verify -n juno-grant -I juno -f `"$signers`" -s `"$sigFile`"" -RedirectStandardInput $message -NoNewWindow -Wait -PassThru
  $verified = ($check.ExitCode -eq 0)
}
Test-That 'juno-project.ps1: real ssh-keygen signs through the agent, with a key path holding a space; the signature verifies (D-568)' ($code -eq 0 -and $verified) "exit $code"
Test-NoShell 'juno-project.ps1'

# ---------------------------------------------------------------------------------------------------------------------
# 4. ConvertTo-WindowsCommandLine (D-580): any argument reaches a program whole, through Windows' own splitting, and
#    a real program (git) agrees.

. (Join-Path $Root 'scripts\windows\juno-start.ps1')
$hard = @('plain', 'two words', 'a "quoted" word', 'ends\', 'ends\\', 'mid\"dle', 'x\y', '', ' ', "tab`there", 'C:\Program Files\x\', 'unicode caf' + [char]0xE9, '-d', '--exec', '"', '\\server\share\')
Set-Machine @((Rule @('echo')))
$ran = Invoke-Program $Wsl (@('-d', 'Ubuntu-24.04', '-u', 'root', '--exec', 'echo') + $hard)
$call = @(Get-Calls)[0]
$got = @($call.argv | Select-Object -Skip 1)
$same = ($got.Count -eq $hard.Count)
for ($i = 0; $same -and $i -lt $hard.Count; $i++) { if ($got[$i] -cne $hard[$i]) { $same = $false } }
Test-That 'Every argument reaches the program whole, by Windows CommandLineToArgvW (D-580)' ($ran.Code -eq 0 -and $call.mode -eq 'exec' -and $same) "$($call.raw)"
$quoted = Invoke-Program 'git' (@('rev-parse', '--sq-quote') + $hard)
$expected = ' ' + (($hard | ForEach-Object { "'" + ($_ -replace "'", "'\''") + "'" }) -join ' ')
Test-That 'git for Windows reads the same arguments back (D-580)' ($quoted.Code -eq 0 -and $quoted.Out.TrimEnd("`n") -ceq $expected) "$($quoted.Out) | $($quoted.Err)"
Test-That "wsl.exe's options are written bare (D-580)" ((ConvertTo-WindowsCommandLine @('-d', 'Ubuntu-24.04', '-u', 'juno-runner', '--cd', '/srv/juno-work', '--exec', '/usr/local/bin/juno')) -ceq '-d Ubuntu-24.04 -u juno-runner --cd /srv/juno-work --exec /usr/local/bin/juno')

# ---------------------------------------------------------------------------------------------------------------------
# 5. What the operator's PC loads that no test could stand in for: Windows Forms (the windows, the folder picker) and
#    the WinRT projection of Windows Hello (KeyCredentialManager), under 5.1. No window is shown.

Clear-JunoSettings
$probe = Join-Path $Work 'probe.ps1'
[IO.File]::WriteAllText($probe, @"
`$ErrorActionPreference = 'Stop'
. '$(Join-Path $Root 'scripts\windows\juno-lib.ps1')'
`$picker = New-Object System.Windows.Forms.FolderBrowserDialog
`$picker.Description = 'probe'
`$form = New-Object System.Windows.Forms.Form
`$bar = New-Object System.Windows.Forms.ProgressBar
`$bar.Style = 'Marquee'
`$form.Controls.Add(`$bar)
`$form.Dispose()
'forms=ok'
"input=`$([Console]::InputEncoding.WebName) preamble=`$([Console]::InputEncoding.GetPreamble().Length)"
Initialize-WinRt
`$supported = Wait-WinRt ([Windows.Security.Credentials.KeyCredentialManager]::IsSupportedAsync()) ([bool])
"supported=`$supported"
try { `$null = Get-HelloCredential; 'hello=opened' } catch { 'hello=' + `$_.Exception.Message }
"@, $Utf8)
$ErrorActionPreference = 'Continue'
$said = @(& $Ps -NoProfile -NonInteractive -ExecutionPolicy Bypass -File $probe 2>&1 | ForEach-Object { "$_" })
$ErrorActionPreference = 'Stop'
Write-Output ($said -join "`n")
Test-That 'Windows Forms loads and the folder picker, window and progress bar are made under 5.1' ($said -contains 'forms=ok') ($said -join ' | ')
Test-That "WinRT loads and KeyCredentialManager answers through juno-lib's AsTask under 5.1" (@($said | Where-Object { $_ -match '^supported=(True|False)$' }).Count -eq 1) ($said -join ' | ')
Test-That 'Without Windows Hello set up, JUNO says what to do instead of failing obscurely' (@($said | Where-Object { $_ -match '^hello=(Windows Hello is not set up on this PC|JUNO''s Windows Hello key is not on this PC)' }).Count -eq 1) ($said -join ' | ')

# ---------------------------------------------------------------------------------------------------------------------
Remove-Item -LiteralPath $Work -Recurse -Force -ErrorAction SilentlyContinue
Write-Output ''
Write-Output "$Passed passed, $($Failures.Count) failed"
if ($Failures.Count -gt 0) { exit 1 }
exit 0
