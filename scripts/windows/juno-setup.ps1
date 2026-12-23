# JUNO Setup (Phase 1 Increment 1.12 item 5; D-579). One double-click on "JUNO Setup.cmd", in your Windows JUNO folder,
# does everything on a PC that has WSL and Ubuntu 24.04, in windows, never a terminal of text:
#
#   0. brings this JUNO folder up to date: the latest merged main from GitHub, checked against the commit GitHub names
#      for it, then runs the new JUNO Setup (D-583). You never type git;
#   1. checks that Ubuntu answers in WSL;
#   2. how you approve (approval.method, D-584): makes JUNO's approval key the first time, a key Windows holds and never
#      lets out. With Windows Hello set up on this PC, a Windows Hello key (D-573); without it, or when the setting says
#      so, a key of your Windows account that Windows asks you about on each use (D-585). Setup never stops because
#      Windows Hello is missing. Only the key's public half goes into WSL;
#   3. Claude (optional): if Anthropic's Claude Agent SDK and Claude Code are not installed, asks whether to install them;
#   4. installs or upgrades JUNO from this folder (root's own copy, as `juno install` needs), with your approval key
#      added to JUNO's trust anchor and the engines you set up kept (D-578);
#   5. keep-up: JUNO stays up from Windows logon to logoff (juno-keepup.ps1), then restarts WSL so it applies, and starts
#      JUNO, recording the start for `juno doctor` (juno-up.ps1);
#   6. Claude's sign-in, when Claude is set up and not yet signed in: your browser opens; you only sign in;
#   7. the JUNO shortcut, in the Start menu and on the desktop, with its icon;
#   8. opens JUNO. AI model keys are never asked for here: they are added and managed inside JUNO, with /keys (D-594).
# Running it again upgrades JUNO and keeps everything: your journal, grants, projects, keys and engines.
#
# For tests (D-579), besides juno-lib.ps1's stand-ins: JUNO_REPO names the JUNO folder to install from, JUNO_SHORTCUT_DIR
# a folder that receives the shortcuts as JSON instead of Windows' Start menu and desktop, JUNO_TASK_FILE and
# JUNO_WSLCONFIG are passed to juno-keepup.ps1, JUNO_POWERSHELL names the PowerShell that runs juno-up.ps1 and the app, JUNO_UPDATE_REPO the repository that
# stands in for GitHub (step 0).

. (Join-Path $PSScriptRoot 'juno-lib.ps1')

$Repo = [IO.Path]::GetFullPath((Get-Setting 'JUNO_REPO' (Join-Path $PSScriptRoot '..\..')))
$Plan = (Get-Content -LiteralPath (Join-Path $PSScriptRoot 'juno-setup.json') -Raw) | ConvertFrom-Json
$PowerShell = Get-Setting 'JUNO_POWERSHELL' (Get-Process -Id $PID).Path
$ShortcutDir = Get-Setting 'JUNO_SHORTCUT_DIR' ''
$Title = 'JUNO Setup'
# --updated: this is the JUNO Setup that step 0 just brought in; it neither asks to start again nor updates again.
$Updated = ($args.Count -eq 1 -and $args[0] -eq '--updated')
if ($args.Count -gt 0 -and -not $Updated) { [Console]::Error.WriteLine('usage: juno-setup.ps1 [--updated]'); exit 2 }

function Stop-Setup([string]$text) {
  Show-Problem $Title ($text + "`n`nNothing of yours was deleted. Fix what it says, then double-click JUNO Setup again.")
  exit 1
}

# The last lines a program said, for a window (an install says a lot; its last lines say what stopped it).
function Get-LastLines($ran, [int]$count) {
  $lines = @((Get-Said $ran) -split "`r?`n" | Where-Object { $_.Trim() -ne '' })
  return (($lines | Select-Object -Last $count) -join "`n")
}

function Invoke-Root([string[]]$arguments, [string]$InputFile = '', [string]$InputText = $null) {
  return Invoke-InWsl 'root' $arguments -InputFile $InputFile -InputText $InputText
}

# A file from Windows into WSL, as root, through wsl.exe's standard input (WSL never mounts a Windows drive, D-178).
function Send-File([string]$from, [string]$to) {
  $sent = Invoke-Root @('/usr/bin/dd', "of=$to", 'status=none') -InputFile $from
  if ($sent.Code -ne 0) { Stop-Setup "JUNO Setup could not copy a file into Ubuntu: $(Get-Said $sent)" }
}

if (-not $Updated -and -not (Confirm-Step $Title "JUNO Setup installs JUNO on this PC, or upgrades it, and keeps everything you have: your projects, their history, your AI model keys and your engines.`n`nIt takes a few minutes. It makes the key you approve JUNO's work with: with Windows Hello (your PIN, fingerprint or face) if this PC has it, or without it if not.`n`nStart?" 'setup')) { exit 0 }

# 0. This folder, brought up to date before anything is installed (D-583): GitHub names the commit its main branch is at
# (git ls-remote); git fetches main; the copy is used only when it is exactly that commit. The folder is moved to it,
# detached (no branch of the folder changes), and the new JUNO Setup runs from it, with --updated so it does not ask
# again. Offline, or with files changed in this folder, Setup says so and installs the JUNO already here.
function Update-JunoFolder {
  $from = Get-Setting 'JUNO_UPDATE_REPO' ([string]$Plan.update.repository)
  $branch = "refs/heads/$([string]$Plan.update.branch)"
  # Only https (and a local folder, for tests); no credential helper, no prompt: the repository is public.
  $git = @('-c', 'protocol.allow=never', '-c', 'protocol.https.allow=always', '-c', 'protocol.file.allow=always', '-c', 'credential.helper=', '-C', $Repo)
  $env:GIT_TERMINAL_PROMPT = '0'
  $keep = "`n`nJUNO Setup goes on with the JUNO already in this folder."
  $named = Invoke-Git ($git + @('ls-remote', '--exit-code', $from, $branch))
  $line = @($named.Out -split "`r?`n" | Where-Object { $_ -match "^([0-9a-f]{40}|[0-9a-f]{64})\t$([regex]::Escape($branch))$" })
  if ($named.Code -ne 0 -or $line.Count -ne 1) { Show-Info $Title "JUNO Setup could not reach GitHub to get the latest JUNO: $(Get-Said $named)$keep"; return $false }
  $commit = ($line[0] -split "`t")[0]
  $here = Invoke-Git ($git + @('rev-parse', '--verify', 'HEAD^{commit}'))
  if ($here.Code -ne 0) { Show-Info $Title "This JUNO folder ($Repo) is not a copy JUNO Setup can update: $(Get-Said $here)$keep"; return $false }
  if ($here.Out.Trim() -eq $commit) { return $false }
  $changed = Invoke-Git ($git + @('status', '--porcelain', '--untracked-files=no'))
  if ($changed.Code -ne 0 -or $changed.Out.Trim() -ne '') { Show-Info $Title "Files in this JUNO folder ($Repo) were changed, so JUNO Setup does not replace them with the latest JUNO.$keep"; return $false }
  $fetched = Invoke-Git ($git + @('fetch', '--quiet', '--no-tags', '--no-write-fetch-head', $from, "+$($branch):refs/juno-setup/latest"))
  if ($fetched.Code -ne 0) { Show-Info $Title "JUNO Setup could not download the latest JUNO: $(Get-Said $fetched)$keep"; return $false }
  $got = Invoke-Git ($git + @('rev-parse', '--verify', 'refs/juno-setup/latest^{commit}'))
  if ($got.Code -ne 0 -or $got.Out.Trim() -ne $commit) {
    Stop-Setup "The JUNO that JUNO Setup downloaded is not the one GitHub named (GitHub named $commit; the download is $($got.Out.Trim())). Nothing was changed or installed. If JUNO was just updated on GitHub, wait a minute."
  }
  $moved = Invoke-Git ($git + @('checkout', '--quiet', '--detach', $commit))
  if ($moved.Code -ne 0) { Stop-Setup "JUNO Setup could not switch this folder to the latest JUNO: $(Get-Said $moved)" }
  return $true
}

if (-not $Updated -and (Update-JunoFolder)) {
  # The new JUNO Setup does the rest, from the updated folder.
  exit (Invoke-Inherited $PowerShell @('-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', (Join-Path (Join-Path (Join-Path $Repo 'scripts') 'windows') 'juno-setup.ps1'), '--updated'))
}

# 1. Ubuntu in WSL.
$ubuntu = Invoke-Root @('/usr/bin/true')
if ($ubuntu.Code -ne 0) { Stop-Setup "Ubuntu ($script:Distro) does not answer in WSL: $(Get-Said $ubuntu)`n`nJUNO needs WSL with Ubuntu 24.04 (the technical guide, docs/operator-setup.md, Part A, sets it up)." }

# The operator's setting approval.method (D-584), as JUNO reads it; auto when there is no JUNO here yet, or one from
# before the setting. A settings file JUNO refuses stops Setup, in JUNO's words (exit 3): JUNO would not start on it.
function Get-ApprovalSetting {
  $ran = Invoke-Juno @('approval', '--json')
  if ($ran.Code -eq 3) { Stop-Setup "Your JUNO settings cannot be used: $(Get-Said $ran)" }
  $state = if ($ran.Code -eq 0) { Get-Json $ran } else { $null }
  if ($null -eq $state) { return 'auto' }
  return [string]$state.setting
}

# The approval key for a setting: its method, its public line, and the plain words for the end. Windows Hello when the
# setting allows it and this PC has it set up; the device key otherwise. Never stops because Windows Hello is missing.
function New-ApprovalKey([string]$setting) {
  $why = 'Your JUNO settings ask for this way.'
  $switch = 'To use Windows Hello instead, set approval.method to auto (docs/operator-install.md, "How you approve"), then run JUNO Setup again.'
  if ($setting -ne 'device') {
    $switch = 'To switch to Windows Hello, set up a PIN in Windows Settings > Accounts > Sign-in options, then run JUNO Setup again.'
    $why = 'Windows Hello is not set up on this PC, and JUNO does not need it.'
    try {
      if (Test-HelloReady) {
        $line = Get-HelloPublicLine -Create
        return @{ Method = 'hello'; Line = $line; Says = "You approve JUNO's work with Windows Hello (your PIN, fingerprint or face).`nTo switch to JUNO's own approval window, set approval.method to device (docs/operator-install.md, `"How you approve`"), then run JUNO Setup again." }
      }
    } catch {
      $why = "Windows Hello was not used: $($_.Exception.Message)."
      $switch = 'To use Windows Hello, run JUNO Setup again.'
    }
  }
  if (-not (Test-DeviceKeyMade)) {
    Show-Info $Title "$why You will approve JUNO's work in JUNO's own window, with a key Windows keeps for you and never lets out.`n`nTo make the key, Windows now shows its own window, `"Windows Security: This app needs to create a cryptographic key`". Clear the box `"Require a password with this key`", then choose OK.`n`n(You may keep the box and choose a password instead: Windows then asks for it at every approval. JUNO never sees it.)"
  }
  for (;;) {
    $problem = 'its window was cancelled'
    $line = $null
    try { $line = Get-DevicePublicLine -Create } catch { $problem = $_.Exception.Message }
    if ($null -ne $line) { return @{ Method = 'device'; Line = $line; Says = "You approve JUNO's work in JUNO's own approval window; Windows then asks you once more, and you choose Allow.`n$switch" } }
    if (-not (Confirm-Step $Title "Windows did not make JUNO's approval key: $problem. JUNO needs the key to know that an approval is yours.`n`nTry again?" 'devicekey')) { Stop-Setup 'JUNO has no approval key yet, so nothing was installed.' }
  }
}

$scratch = New-ScratchFolder
try {
  # 2. The approval key: made the first time, opened after (nothing is asked to read its public half).
  $approval = New-ApprovalKey (Get-ApprovalSetting)
  $made = Invoke-Root @('/usr/bin/install', '-d', '-m', '0755', [string]$Plan.setup_folder)
  if ($made.Code -ne 0) { Stop-Setup "JUNO Setup could not make $($Plan.setup_folder): $(Get-Said $made)" }
  $publicFile = Join-Path $scratch 'approval.pub'
  [IO.File]::WriteAllText($publicFile, "$($approval.Line)`n", $script:Utf8)
  $anchor = "$($Plan.setup_folder)/$($approval.Method).pub"
  Send-File $publicFile $anchor

  # 3. Claude: kept when it is there; installed after a yes when it is not.
  $claude = $Plan.claude
  $hasClaude = ((Invoke-Root @('/usr/bin/test', '-f', [string]$claude.sdk_module)).Code -eq 0) -and ((Invoke-Root @('/usr/bin/test', '-x', [string]$claude.code_program)).Code -eq 0)
  if (-not $hasClaude) {
    $want = Confirm-Step $Title "Use Claude in JUNO?`n`nJUNO can run Claude on your own Claude plan, through Anthropic's Claude Agent SDK and Claude Code. They are Anthropic's, under Anthropic's own terms ($($claude.terms)). JUNO Setup installs them now (a few minutes) and then opens your browser for you to sign in to Claude.`n`nNo: JUNO uses the AI models you add inside JUNO, with /keys." 'claude'
    if ($want) {
      $path = "PATH=$($Plan.node_bin):/usr/bin:/bin"
      foreach ($install in @(@([string]$claude.sdk_prefix, [string]$claude.sdk_package), @([string]$claude.code_prefix, [string]$claude.code_package))) {
        $ran = Invoke-WithProgress "Installing $($install[1])..." $script:Wsl @('-d', $script:Distro, '-u', 'root', '--exec', '/usr/bin/env', $path, 'npm', 'install', '--global', '--no-audit', '--no-fund', '--prefix', $install[0], $install[1])
        if ($ran.Code -ne 0) { Stop-Setup "Claude did not install:`n$(Get-LastLines $ran 12)" }
        $locked = Invoke-Root @('/usr/bin/chmod', '-R', 'go-w', $install[0])
        if ($locked.Code -ne 0) { Stop-Setup "JUNO Setup could not protect $($install[0]): $(Get-Said $locked)" }
      }
      $hasClaude = $true
    }
  }

  # 4. JUNO itself, from this folder: one bundle in, root's own copy, then JUNO's installer.
  $bundle = Join-Path $scratch 'juno.bundle'
  $bundled = Invoke-Git @('-C', $Repo, 'bundle', 'create', $bundle, 'HEAD')
  if ($bundled.Code -ne 0) { Stop-Setup "JUNO Setup could not read JUNO from $($Repo): $(Get-Said $bundled)" }
  $inWsl = "$($Plan.setup_folder)/juno.bundle"
  Send-File $bundle $inWsl
  $next = [string]$Plan.next_folder
  foreach ($step in @(@('/usr/bin/chmod', '0444', $inWsl), @('/usr/bin/rm', '-rf', $next), @('/usr/bin/git', 'clone', '--quiet', $inWsl, $next))) {
    $ran = Invoke-Root $step
    if ($ran.Code -ne 0) { Stop-Setup "JUNO Setup could not prepare the new JUNO: $(Get-Said $ran)" }
  }
  $install = @('-d', $script:Distro, '-u', 'root', '--exec', '/usr/bin/bash', "$next/scripts/install/juno-install.sh", '--add-anchor', $anchor)
  if ($hasClaude) { $install += @('--claude-sdk', [string]$claude.sdk_module, '--claude', [string]$claude.code_program) }
  $installed = Invoke-WithProgress 'Installing JUNO (a few minutes; it ends with a check that JUNO works)...' $script:Wsl $install
  if ($installed.Code -ne 0) { Stop-Setup "JUNO did not install. It said:`n$(Get-LastLines $installed 15)" }

  # 5. Keep JUNO up from logon to logoff, then restart WSL so the setting applies, and start JUNO.
  $keepUp = & (Join-Path $PSScriptRoot 'juno-keepup.ps1') '--no-restart' 2>&1
  if ($LASTEXITCODE -ne 0) {
    # Some PCs let only an administrator add a logon task: ask Windows for that permission, for this one step.
    $elevated = $null
    if ($null -eq $script:Answers) {
      try { $elevated = Start-Process -FilePath $PowerShell -ArgumentList (ConvertTo-WindowsCommandLine @('-NoProfile', '-WindowStyle', 'Hidden', '-ExecutionPolicy', 'Bypass', '-File', (Join-Path $PSScriptRoot 'juno-keepup.ps1'), '--no-restart')) -Verb RunAs -Wait -PassThru } catch { $elevated = $null }
    }
    if ($null -eq $elevated -or $elevated.ExitCode -ne 0) { Show-Problem $Title "JUNO could not add its logon task, so JUNO may stop when no JUNO window is open (it starts again when you click JUNO):`n$(($keepUp | Out-String).Trim())" }
  }
  $stopped = Invoke-Program $script:Wsl @('--shutdown')
  if ($stopped.Code -ne 0) { Stop-Setup "WSL did not restart: $(Get-Said $stopped). Restart Windows, then double-click JUNO Setup again." }
  $up = Invoke-WithProgress 'Starting JUNO...' $PowerShell @('-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', (Join-Path $PSScriptRoot 'juno-up.ps1'))
  if ($up.Code -ne 0) { Stop-Setup "JUNO did not start: $(Get-LastLines $up 8)" }

  # 6. Claude's sign-in, when Claude is set up and JUNO's check says it is not signed in.
  if ($hasClaude) {
    $health = Get-Json (Invoke-Juno @('doctor', '--problems'))
    $signIn = @($health | Where-Object { $null -ne $_ -and $_.check -eq [string]$claude.signin_check })
    if ($signIn.Count -gt 0) {
      Show-Info $Title "Next, sign in to Claude.`n`nA window opens and then your browser: sign in to your Claude account there. If the browser shows a code, paste it into the window and press Enter. JUNO never sees your sign-in."
      $login = @('-d', $script:Distro, '-u', 'root', '--cd', '/srv/juno-work', '--exec', '/usr/local/bin/juno', 'claude-login')
      if ($null -ne $script:Answers) { Write-UiLog 'window' ($login -join ' '); Invoke-Program $script:Wsl $login | Out-Null }
      else { Start-Process -FilePath $script:Wsl -ArgumentList (ConvertTo-WindowsCommandLine $login) -Wait }
    }
  }

  # 6b. One real, small task on each engine that is set up: a file read, edited, and the edit undone, in a scratch folder
  # of JUNO's (D-667). A sign-in or a key alone proves nothing. It says what did not work, and stops nothing.
  $ran = Invoke-WithProgress 'Trying one small real task with each AI you have set up (a few minutes)...' $script:Wsl ($script:JunoCall + @('doctor', '--tasks'))
  $tasks = @(Get-Json $ran | ForEach-Object { $_ } | Where-Object { $null -ne $_ -and $null -ne $_.passed })
  if (-not $ran.Out.Trim().StartsWith('[')) {
    $worked = 'JUNO could not try a real task with your AIs.'
    Show-Problem $Title "$worked It said:`n$(Get-LastLines $ran 8)"
  } else {
    $failures = @($tasks | Where-Object { -not $_.passed })
    foreach ($failure in $failures) { Show-Problem $Title "JUNO is installed, but one of your AIs did not do a real task yet.`n`n$($failure.check): $($failure.says).`n`nWhat to do: $($failure.fix)." }
    $lines = @($tasks | Where-Object { $_.passed } | ForEach-Object { "Tried and working: $($_.says)." })
    if ($failures.Count -gt 0) { $lines += "Not working yet: $($failures.Count) of the $($tasks.Count) AIs JUNO tried, as shown before." }
    if ($tasks.Count -eq 0) { $lines += 'No AI is set up yet, so there was none to try.' }
    $worked = $lines -join "`n"
  }
} finally {
  Remove-Item -LiteralPath $scratch -Recurse -Force -ErrorAction SilentlyContinue
}

# 7. The JUNO shortcut, in the Start menu and on the desktop: one click opens JUNO (juno-app.ps1), with no terminal.
$app = Join-Path $PSScriptRoot 'juno-app.ps1'
$appArguments = @('-NoProfile', '-WindowStyle', 'Hidden', '-ExecutionPolicy', 'Bypass', '-File', $app)
$shortcut = @{
  target = $(if ($null -ne $script:Answers) { $PowerShell } else { Join-Path $env:SystemRoot 'System32\WindowsPowerShell\v1.0\powershell.exe' })
  arguments = ConvertTo-WindowsCommandLine $appArguments
  icon = Join-Path $PSScriptRoot 'juno.ico'
  folder = $Repo
}
$places = if ($ShortcutDir -ne '') { @((Join-Path $ShortcutDir 'Start menu'), (Join-Path $ShortcutDir 'Desktop')) } else { @([Environment]::GetFolderPath('Programs'), [Environment]::GetFolderPath('Desktop')) }
foreach ($place in $places) {
  $file = Join-Path $place "$($Plan.shortcut_name).lnk"
  if ($ShortcutDir -ne '') {
    New-Item -ItemType Directory -Force -Path $place | Out-Null
    [IO.File]::WriteAllText($file, ($shortcut | ConvertTo-Json), $script:Utf8)
  } else {
    $link = (New-Object -ComObject WScript.Shell).CreateShortcut($file)
    $link.TargetPath = $shortcut.target
    $link.Arguments = $shortcut.arguments
    $link.IconLocation = "$($shortcut.icon),0"
    $link.WorkingDirectory = $shortcut.folder
    $link.Description = 'JUNO: your AI mothership'
    $link.Save()
  }
}

# 8. Done: JUNO opens.
Show-Info $Title "JUNO is set up.`n`n$($approval.Says)`n`n$worked`n`nFrom now on, click JUNO (Start menu or desktop) and work. To add an AI model key, type /keys in JUNO; to bring a project in, type /add."
if ($null -ne $script:Answers) { Write-UiLog 'open' "$($shortcut.target) $($shortcut.arguments)" }
else { Start-Process -FilePath $shortcut.target -ArgumentList (ConvertTo-WindowsCommandLine $appArguments) -WorkingDirectory $shortcut.folder }
exit 0
