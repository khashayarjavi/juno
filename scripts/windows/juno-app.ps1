# JUNO: the app behind the JUNO shortcut (Phase 1 Increment 1.12; D-576, D-577, D-574, D-575). The Start menu's and
# the desktop's "JUNO" run it hidden, with Windows PowerShell:
#
#   powershell.exe -NoProfile -WindowStyle Hidden -ExecutionPolicy Bypass -File juno-app.ps1
#
# One click:
#   1. starts JUNO when it is down, in a progress window (not a terminal of text);
#   2. runs the health check (`juno doctor --problems`) and shows only problems, in plain words, with what to do;
#   3. opens the app (`juno app open`) on the last project, or on the project list;
#   4. does what the operator asked of Windows there, then opens the app again:
#        /add        a Windows folder picker, the trust levels in plain words, his approval, then the project comes in
#                    (a git repository as a bundle: every branch, its origin address with no login; a plain folder as
#                    its files), leaving out .env files and anything named like a secret, and saying which;
#        /renew      a new grant at the same level, with his approval;
#        /trust L    a new grant at level L, with his approval;
#        /send-back  JUNO's commits into the Windows folder the project came from, as a new branch
#                    juno/<project>-<date>; his checked-out branch and uncommitted work are not touched.
#
# He approves with the method JUNO Setup set up (approval.method, D-584): Windows Hello (D-573), or the device method,
# JUNO's own approval window and then Windows' own question (D-585). The service names the method with each draft.
#
# Also, for one step only (tests, and support): juno-app.ps1 add | renew <project> | trust <project> <level> |
# send-back <project>. juno-prompt.cmd stays, for support only: daily use never needs a command window.
# Everything crosses into WSL through wsl.exe's standard input and output; WSL never mounts a Windows drive (D-178), and
# no GitHub login, no key and no passphrase ever enter it: only the signature and the project's files do.

. (Join-Path $PSScriptRoot 'juno-lib.ps1')

$Today = Get-Setting 'JUNO_TODAY' (Get-Date -Format 'yyyy-MM-dd')

$PowerShell = Get-Setting 'JUNO_POWERSHELL' (Get-Process -Id $PID).Path

# The device method (D-585): JUNO's approval window and the signature, in a process of their own (juno-approve.ps1); the
# signature, or $null when nothing was approved (he is told).
function Request-DeviceSignature($draft, [string]$action) {
  $asked = @{ project = [string]$draft.project.id; action = $action; trust = [string]$draft.trust; says = @($draft.says); signing_bytes = [string]$draft.signing_bytes } | ConvertTo-Json -Depth 4 -Compress
  $ran = Invoke-Program $PowerShell @('-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', (Join-Path $PSScriptRoot 'juno-approve.ps1')) -InputText $asked
  if ($ran.Code -eq 0) { return $ran.Out.Trim() }
  if ($ran.Code -eq 10) { return $null }
  if ($ran.Code -eq 11) { Show-Info 'JUNO' 'You did not allow it in Windows'' window, so nothing was approved and nothing changed.' }
  else { Show-Problem 'JUNO could not sign your approval' "$(Get-Said $ran)`n`nNothing was approved and nothing changed." }
  return $null
}

# Windows Hello (D-573): the draft's plain words, the question, then his gesture; the signature, or $null.
function Request-HelloSignature($draft, [string]$intro) {
  $words = "$intro`n`nProject $($draft.project.id), trust level `"$($draft.trust)`". If you approve, JUNO may:`n" + (($draft.says | ForEach-Object { "  - $_" }) -join "`n") + "`n`nApprove with Windows Hello?"
  if (-not (Confirm-Step 'JUNO: approve this project''s trust level' $words 'approve')) { return $null }
  $signature = New-HelloSignature ([Convert]::FromBase64String([string]$draft.signing_bytes))
  if ($null -eq $signature) {
    Show-Info 'JUNO' 'Windows Hello was cancelled, so nothing was approved and nothing changed.'
  }
  return $signature
}

# He approves the draft with the method the service names, and the signature goes to the service. $true once signed.
function Approve-Draft($draft, [string]$intro) {
  $signature = if ([string]$draft.approval -eq 'device') { Request-DeviceSignature $draft $intro } else { Request-HelloSignature $draft $intro }
  if ([string]::IsNullOrEmpty($signature)) { return $false }
  $signed = Invoke-Juno @('project', 'sign', [string]$draft.draft, $signature)
  if ($signed.Code -ne 0) {
    Show-Problem 'JUNO did not accept the approval' (Get-Said $signed)
    return $false
  }
  return $true
}

# An origin address with any login taken out (https://user:token@host/... becomes https://host/...); $null when none.
function Get-CleanOrigin([string]$folder) {
  $ran = Invoke-Git @('-C', $folder, 'remote', 'get-url', 'origin')
  if ($ran.Code -ne 0) { return $null }
  $url = $ran.Out.Trim()
  if ($url -match '^https://') {
    $uri = [Uri]$url
    return $uri.GetComponents([UriComponents]::SchemeAndServer -bor [UriComponents]::Path, [UriFormat]::UriEscaped)
  }
  if ($url -match '^(ssh://)?git@[A-Za-z0-9.-]+[:/]') { return $url }
  return $null
}

# Which of these paths JUNO's rule names like a secret (the rule is JUNO's own, in WSL: project.import.secret_names).
function Get-SecretNamed([string[]]$paths) {
  if ($paths.Count -eq 0) { return @() }
  $ran = Invoke-Juno @('project', 'secrets') -InputText (($paths -join [char]0) + [char]0)
  if ($ran.Code -ne 0) { throw "JUNO could not check the file names: $(Get-Said $ran)" }
  return @(Get-Json $ran)
}

function Add-Project {
  $folder = Select-Folder 'Choose the project folder JUNO should work on. JUNO copies it into its own workspace; your folder stays as it is.'
  if ([string]::IsNullOrEmpty($folder)) { return $null }
  $levels = Get-Json (Invoke-Juno @('project', 'levels', '--json'))
  if ($null -eq $levels) { Show-Problem 'JUNO' 'JUNO did not list its trust levels. Close JUNO and open it again.'; return $null }
  $trust = Select-Trust $levels $folder
  if ([string]::IsNullOrEmpty($trust)) { return $null }

  # What stays on Windows: secret-named files. A git repository with one in any commit is not brought in at all.
  $top = Invoke-Git @('-C', $folder, 'rev-parse', '--show-toplevel')
  $isGit = ($top.Code -eq 0) -and ([IO.Path]::GetFullPath($top.Out.Trim()).TrimEnd('\', '/') -eq [IO.Path]::GetFullPath($folder).TrimEnd('\', '/'))
  $leftOut = @()
  $keep = @()
  if ($isGit) {
    $history = @((Invoke-Git @('-c', 'log.showRoot=true', '-C', $folder, 'log', '--all', '-m', '-z', '--format=', '--name-only', '--no-renames')).Out -split [char]0 | Where-Object { $_ -ne '' } | Sort-Object -Unique)
    $inHistory = Get-SecretNamed $history
    if ($inHistory.Count -gt 0) {
      Show-Problem 'JUNO did not add this project' ("Files named like a secret are in this repository's history, so JUNO does not bring it in (a secret must never reach the AI):`n  " + (($inHistory | Select-Object -First 10) -join "`n  ") + "`n`nRemove them from the history, or add a folder without them.")
      return $null
    }
    $untracked = @((Invoke-Git @('-C', $folder, 'ls-files', '--others', '-z')).Out -split [char]0 | Where-Object { $_ -ne '' })
    $leftOut = Get-SecretNamed $untracked
  } else {
    $root = [IO.Path]::GetFullPath($folder).TrimEnd('\', '/')
    $files = @(Get-ChildItem -LiteralPath $folder -Recurse -File -Force | ForEach-Object { $_.FullName.Substring($root.Length + 1) -replace '\\', '/' })
    $leftOut = Get-SecretNamed $files
    $keep = @($files | Where-Object { $leftOut -notcontains $_ })
  }

  $prepared = Invoke-Juno @('project', 'prepare', (Split-Path -Leaf ([IO.Path]::GetFullPath($folder).TrimEnd('\', '/'))))
  $place = Get-Json $prepared
  if ($prepared.Code -ne 0 -or $null -eq $place) { Show-Problem 'JUNO did not add this project' (Get-Said $prepared); return $null }
  $name = [string]$place.name
  $added = $false
  $scratch = New-ScratchFolder
  try {
    $draftRan = Invoke-Juno @('project', 'draft', 'add', [string]$place.path, '--trust', $trust, '--name', $name)
    $draft = Get-Json $draftRan
    if ($draftRan.Code -ne 0 -or $null -eq $draft) { Show-Problem 'JUNO did not add this project' (Get-Said $draftRan); return $null }
    if (-not (Approve-Draft $draft "Add $folder to JUNO")) { return $null }

    # Approved: the project comes in, as one bundle through wsl.exe's standard input.
    $bundle = Join-Path $scratch 'project.bundle'
    $receive = @('project', 'receive', $name, '--kind')
    if ($isGit) {
      $made = Invoke-Git @('-C', $folder, 'bundle', 'create', $bundle, 'HEAD', '--branches', '--tags')
      if ($made.Code -ne 0) { Show-Problem 'JUNO could not copy this repository' (Get-Said $made); return $null }
      $receive += 'git'
      $origin = Get-CleanOrigin $folder
      if ($null -ne $origin) { $receive += @('--origin', $origin) }
    } else {
      # A plain folder's files travel in a throwaway repository, made here and removed after (D-574).
      $list = Join-Path $scratch 'files'
      [IO.File]::WriteAllText($list, (($keep | ForEach-Object { $_ + [char]0 }) -join ''), $script:Utf8)
      $gitDir = Join-Path $scratch 'carry.git'
      foreach ($step in @(
          @('init', '-q', '--bare', $gitDir),
          @('--literal-pathspecs', "--git-dir=$gitDir", "--work-tree=$folder", 'add', '-f', "--pathspec-from-file=$list", '--pathspec-file-nul'),
          @("--git-dir=$gitDir", "--work-tree=$folder", '-c', 'user.name=JUNO', '-c', 'user.email=juno@localhost', 'commit', '-q', '--allow-empty', '-m', "Files from $folder"),
          @("--git-dir=$gitDir", 'bundle', 'create', $bundle, 'HEAD'))) {
        $made = Invoke-Git $step
        if ($made.Code -ne 0) { Show-Problem 'JUNO could not copy this folder' (Get-Said $made); return $null }
      }
      $receive += 'folder'
    }
    $received = Invoke-WithProgress "Copying $folder into JUNO..." $script:Wsl (@('-d', $script:Distro, '-u', 'juno-runner', '--cd', '/srv/juno-work', '--exec', '/usr/local/bin/juno') + $receive) -InputFile $bundle
    if ($received.Code -ne 0) { Show-Problem 'JUNO did not add this project' (Get-Said $received); return $null }
    $added = $true
  } finally {
    Remove-Item -LiteralPath $scratch -Recurse -Force -ErrorAction SilentlyContinue
    if (-not $added) { Invoke-Juno @('project', 'discard', $name) | Out-Null }
  }
  $map = Get-ProjectMap
  $map[$name] = @{ windows = [IO.Path]::GetFullPath($folder); kind = $(if ($isGit) { 'git' } else { 'folder' }) }
  Save-ProjectMap $map
  $note = if ($leftOut.Count -gt 0) { "`n`nLeft out, because they are named like a secret (they stay only on Windows):`n  " + (($leftOut | Select-Object -First 20) -join "`n  ") } else { "`n`nNothing was left out." }
  Show-Info 'JUNO: project added' ("Project $name is in JUNO, at trust level `"$trust`"." + $note)
  return $name
}

function Update-Grant([string]$project, [string]$level) {
  $arguments = if ($level -eq '') { @('project', 'draft', 'renew', $project) } else { @('project', 'draft', 'trust', $project, $level) }
  $ran = Invoke-Juno $arguments
  $draft = Get-Json $ran
  if ($ran.Code -ne 0 -or $null -eq $draft) { Show-Problem 'JUNO' (Get-Said $ran); return }
  $intro = if ($level -eq '') { "Renew project $project's grant" } else { "Change project $project's trust level to `"$level`"" }
  if (Approve-Draft $draft $intro) { Show-Info 'JUNO' "Done: project $project is at trust level `"$($draft.trust)`"." }
}

function Send-Back([string]$project) {
  $map = Get-ProjectMap
  $from = $map[$project]
  if ($null -eq $from -or $from.kind -ne 'git') { Show-Problem 'JUNO: send back' "Project $project did not come from a git repository on this PC, so there is nowhere to send its commits."; return }
  $windows = [string]$from.windows
  $scratch = New-ScratchFolder
  try {
    $bundle = Join-Path $scratch 'back.bundle'
    $ran = Invoke-Juno @('project', 'export', $project) -OutputFile $bundle
    if ($ran.Code -ne 0) { Show-Problem 'JUNO: send back' (Get-Said $ran); return }
    $branch = "juno/$project-$Today"
    $n = 2
    while ((Invoke-Git @('-C', $windows, 'show-ref', '--verify', '--quiet', "refs/heads/$branch")).Code -eq 0) { $branch = "juno/$project-$Today-$n"; $n++ }
    $current = (Invoke-Git @('-C', $windows, 'branch', '--show-current')).Out.Trim()
    # A fetch into a new branch: the checked-out branch, its files and any uncommitted work stay as they are.
    $fetched = Invoke-Git @('-C', $windows, 'fetch', '--no-tags', '--quiet', $bundle, "HEAD:refs/heads/$branch")
    if ($fetched.Code -ne 0) { Show-Problem 'JUNO: send back' (Get-Said $fetched); return }
    Show-Info 'JUNO: sent back' "JUNO's commits are in $windows, on the new branch $branch.`nYour branch ($current) and your uncommitted work were not touched."
  } finally {
    Remove-Item -LiteralPath $scratch -Recurse -Force -ErrorAction SilentlyContinue
  }
}

# The app itself, in its own window; it returns when the operator leaves it or asks Windows for something.
function Open-App([string]$project, [switch]$List) {
  $arguments = @('-d', $script:Distro, '-u', 'juno-runner', '--cd', '/srv/juno-work', '--exec', '/usr/local/bin/juno', 'app', 'open')
  if ($List) { $arguments += '--list' } elseif ($project -ne '') { $arguments += @('--project', $project) }
  if ($null -ne $script:Answers) {
    Write-UiLog 'app' ($arguments -join ' ')
    Invoke-Program $script:Wsl $arguments | Out-Null
    return
  }
  $terminal = Get-Command 'wt.exe' -CommandType Application -ErrorAction SilentlyContinue
  if ($null -ne $terminal) {
    Start-Process -FilePath $terminal.Source -ArgumentList (ConvertTo-WindowsCommandLine (@('--window', 'new', 'new-tab', '--title', 'JUNO', $script:Wsl) + $arguments)) -Wait
  } else {
    Start-Process -FilePath $script:Wsl -ArgumentList (ConvertTo-WindowsCommandLine $arguments) -Wait
  }
}

function Invoke-Request($request) {
  switch ([string]$request.action) {
    'add' { return (Add-Project) }
    'renew' { Update-Grant ([string]$request.project) ''; return [string]$request.project }
    'trust' { Update-Grant ([string]$request.project) ([string]$request.level); return [string]$request.project }
    'sendback' { Send-Back ([string]$request.project); return [string]$request.project }
  }
  return $null
}

# One step, for tests and support.
if ($args.Count -gt 0) {
  $request = switch ([string]$args[0]) {
    'add' { @{ action = 'add' } }
    'renew' { @{ action = 'renew'; project = [string]$args[1] } }
    'trust' { @{ action = 'trust'; project = [string]$args[1]; level = [string]$args[2] } }
    'send-back' { @{ action = 'sendback'; project = [string]$args[1] } }
    default { [Console]::Error.WriteLine('usage: juno-app.ps1 [add | renew <project> | trust <project> <level> | send-back <project>]'); exit 2 }
  }
  Invoke-Request ([pscustomobject]$request) | Out-Null
  exit 0
}

# 1. Start JUNO when it is down.
$up = Invoke-WithProgress 'Starting JUNO...' $script:Wsl @('-d', $script:Distro, '-u', 'juno-runner', '--cd', '/srv/juno-work', '--exec', '/usr/local/bin/juno', 'up')
if ($up.Code -ne 0) {
  Show-Problem 'JUNO did not start' ((Get-Said $up) + "`n`nWhat to do: close this window, wait a minute and click JUNO again. If it happens again, run JUNO Setup again.")
  exit 1
}
# 2. The health check, silently: only problems are shown.
$health = Invoke-WithProgress 'Checking JUNO...' $script:Wsl @('-d', $script:Distro, '-u', 'juno-runner', '--cd', '/srv/juno-work', '--exec', '/usr/local/bin/juno', 'doctor', '--problems')
$problems = @(Get-Json $health)
if ($health.Code -ne 0 -and $problems.Count -gt 0) {
  $text = ($problems | ForEach-Object { "- $($_.check): $($_.problem).`n  What to do: $($_.fix)." }) -join "`n`n"
  Show-Problem 'JUNO: something needs your attention' ("JUNO opens anyway.`n`n" + $text)
}
# 3 and 4. The app, and what it asks of Windows, until he leaves it.
$project = ''
$list = $false
for (;;) {
  Open-App $project -List:$list
  $list = $false
  $request = Get-Json (Invoke-Juno @('app', 'request'))
  if ($null -eq $request -or $null -eq $request.PSObject.Properties['action']) { break }
  # /projects: back to the project list, where he picks another project or adds one.
  if ([string]$request.action -eq 'projects') { $project = ''; $list = $true; continue }
  $next = Invoke-Request $request
  if (-not [string]::IsNullOrEmpty($next)) { $project = $next }
}
exit 0
