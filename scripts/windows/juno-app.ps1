# JUNO: the app behind the JUNO shortcut (Phase 1 Increment 1.12; D-576, D-577, D-574, D-575). The Start menu's and
# the desktop's "JUNO" run it hidden, with Windows PowerShell:
#
#   powershell.exe -NoProfile -WindowStyle Hidden -ExecutionPolicy Bypass -File juno-app.ps1
#
# One click:
#   1. starts JUNO when it is down, in a progress window (not a terminal of text);
#   2. runs the health check (`juno doctor --problems`) and shows only problems, in plain words, with what to do;
#   3. opens JUNO's window (`juno app open`) on the last project, or on the project list;
#   4. while that window is open, does what the operator asks of Windows there and gives the result back to it, so the
#      window stays open, says what it waits for, and shows what came of it (D-591, D-592):
#        /add        a Windows folder picker, the trust levels in plain words, his approval, then the project comes in
#                    (a git repository as a bundle: every branch, its origin address with no login; a plain folder as
#                    its files), leaving out .env files and anything that is a secret, and saying which. When the
#                    history holds one, he is offered the current files without the history and without it (D-597);
#        /renew      a new grant at the same level, with his approval;
#        /trust L    a new grant at level L, with his approval;
#        /send-back  JUNO's commits into the Windows folder the project came from, as a new branch
#                    juno/<project>-<date>; his checked-out branch and uncommitted work are not touched;
#        /install    a Windows folder or file picker for a package, which is copied to JUNO as one zip file (Phase 2
#                    Increment 2.1). JUNO judges it, on its own side; nothing in it is opened or run here.
#
# Whether JUNO's window is open is asked of JUNO's own side (`juno app wait`), never of a terminal program: wt.exe hands
# the window to WindowsTerminal.exe and returns at once (D-591). This script never ends silently: any problem is shown in
# plain words, and written to juno.log in the app's own folder (Get-LogFile), which the message names.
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

# What came of an action: done, cancelled or problem, its title and words, the project JUNO's window opens (none: it
# stays where it is), and the id a package's files arrived in JUNO under.
function New-Result([string]$status, [string]$title, [string]$text, [string]$project = '', [string]$upload = '') {
  return [pscustomobject]@{ Status = $status; Title = $title; Text = $text; Project = $project; Upload = $upload }
}

# The result in a window of its own: one step run alone, or JUNO's window no longer there to show it.
function Show-Result($result) {
  if ($result.Status -eq 'problem') { Show-Problem $result.Title $result.Text }
  elseif ($result.Text -ne '') { Show-Info $result.Title $result.Text }
}

# He approves the draft with the method the service names, and the signature goes to the service. $null once signed; else
# the result that says why not. A draft for a tool server's tools, or for one call (Phase 2 Increment 2.4), is at no trust
# level, so none is named.
function Approve-Draft($draft, [string]$intro, [bool]$atLevel = $true) {
  $nothing = 'so nothing was approved and nothing changed.'
  if ([string]$draft.approval -eq 'device') {
    # The device method (D-585): JUNO's approval window and the signature, in a process of their own (juno-approve.ps1).
    $asked = @{ project = [string]$draft.project.id; action = $intro; trust = $(if ($atLevel) { [string]$draft.trust } else { '' }); says = @($draft.says); signing_bytes = [string]$draft.signing_bytes } | ConvertTo-Json -Depth 4 -Compress
    $ran = Invoke-Program $PowerShell @('-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', (Join-Path $PSScriptRoot 'juno-approve.ps1')) -InputText $asked
    if ($ran.Code -eq 10) { return (New-Result 'cancelled' 'JUNO' "You chose Cancel, $nothing") }
    if ($ran.Code -eq 11) { return (New-Result 'cancelled' 'JUNO' "You did not allow it in Windows' window, $nothing") }
    if ($ran.Code -ne 0) { return (New-Result 'problem' 'JUNO could not sign your approval' "$(Get-Said $ran)`n`nNothing was approved and nothing changed.") }
    $signature = $ran.Out.Trim()
  } else {
    # Windows Hello (D-573): the draft's plain words, the question, then his gesture.
    $level = if ($atLevel) { ", trust level `"$($draft.trust)`"" } else { '' }
    $title = if ($atLevel) { 'JUNO: approve this project''s trust level' } else { 'JUNO: do you approve this?' }
    $words = "$intro`n`nProject $($draft.project.id)$level. $(Get-ApprovalLead $level)`n" + (($draft.says | ForEach-Object { "  - $_" }) -join "`n") + "`n`nApprove with Windows Hello?"
    if (-not (Confirm-Step $title $words 'approve')) { return (New-Result 'cancelled' 'JUNO' "You chose No, $nothing") }
    $signature = New-HelloSignature ([Convert]::FromBase64String([string]$draft.signing_bytes))
    if ([string]::IsNullOrEmpty($signature)) { return (New-Result 'cancelled' 'JUNO' "Windows Hello was cancelled, $nothing") }
  }
  $signed = Invoke-Juno @('project', 'sign', [string]$draft.draft, $signature)
  if ($signed.Code -ne 0) { return (New-Result 'problem' 'JUNO did not accept the approval' (Get-Said $signed)) }
  return $null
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

# A git step that must work; what it wrote. Its own words are the problem when it does not.
function Invoke-GitStep([string[]]$arguments, [string]$InputText = $null, [string]$OutputFile = '') {
  $ran = Invoke-Git $arguments -InputText $InputText -OutputFile $OutputFile
  if ($ran.Code -ne 0) { throw "git: $(Get-Said $ran)" }
  return $ran.Out
}

# The changes `git log --raw -z` or `git diff-tree --raw -z` wrote into a file: the mode, oid and path of each file.
function Read-Changes([string]$file) {
  $parts = [IO.File]::ReadAllText($file, $script:Utf8).Split([char]0)
  for ($i = 0; $i + 1 -lt $parts.Length; $i += 2) {
    $change = $parts[$i].TrimStart("`n").Split(' ')
    [pscustomobject]@{ mode = $change[1]; oid = $change[3]; path = $parts[$i + 1] }
  }
}

# Which files of these changes are secrets (D-596): by name, or, for a template or a source file with such a name, by what
# is in it. Both rules are JUNO's own, in WSL (`juno project check` and `scan`). Named: paths; Held: the oids that hold one.
function Get-Secrets([string[]]$repository, [string[]]$changes, [string]$scratch) {
  $list = Join-Path $scratch 'changes'
  Invoke-GitStep ($repository + $changes) -OutputFile $list | Out-Null
  $checked = Invoke-WithProgress 'Looking for secrets in this project...' $script:Wsl ($script:JunoCall + @('project', 'check')) -InputFile $list
  $judged = Get-Json $checked
  if ($checked.Code -ne 0 -or $null -eq $judged) { throw "JUNO could not check the project's files: $(Get-Said $checked)" }
  $named = @($judged.named)
  $held = @()
  $read = @($judged.scan)
  if ($read.Count -gt 0) {
    $contents = Join-Path $scratch 'contents'
    $oids = @($read | ForEach-Object { [string]$_.oid } | Sort-Object -Unique)
    Invoke-GitStep ($repository + @('cat-file', '--batch')) -InputText (($oids -join "`n") + "`n") -OutputFile $contents | Out-Null
    $scanned = Invoke-WithProgress 'Looking for secrets in this project...' $script:Wsl ($script:JunoCall + @('project', 'scan')) -InputFile $contents
    Remove-Item -LiteralPath $contents -Force -ErrorAction SilentlyContinue
    if ($scanned.Code -ne 0) { throw "JUNO could not read the project's files: $(Get-Said $scanned)" }
    $held = @(Get-Json $scanned)
  }
  $paths = @($named) + @($read | Where-Object { $held -contains $_.oid } | ForEach-Object { $_.path })
  return [pscustomobject]@{ List = $list; Held = $held; Named = $named; Paths = @($paths | Sort-Object -Unique -CaseSensitive) }
}

# A list of paths for the operator, the first ones only.
function Get-PathWords([string[]]$paths) {
  $shown = @($paths | Select-Object -First 20)
  return "`n  " + ($shown -join "`n  ") + $(if ($paths.Count -gt $shown.Count) { "`n  and $($paths.Count - $shown.Count) more" } else { '' })
}

# A throwaway repository beside the operator's, reading his objects and writing only its own (git's alternates).
function New-SideRepository([string]$folder, [string]$scratch) {
  $side = Join-Path $scratch 'side.git'
  $format = (Invoke-GitStep @('-C', $folder, 'rev-parse', '--show-object-format')).Trim()
  Invoke-GitStep @('init', '-q', '--bare', "--object-format=$format", $side) | Out-Null
  $common = (Invoke-GitStep @('-C', $folder, 'rev-parse', '--git-common-dir')).Trim()
  $objects = [IO.Path]::GetFullPath([IO.Path]::Combine([IO.Path]::GetFullPath($folder), $common, 'objects')) -replace '\\', '/'
  [IO.File]::WriteAllText((Join-Path $side 'objects/info/alternates'), "$objects`n", $script:Utf8)
  return $side
}

$AsJuno = @('-c', 'user.name=JUNO', '-c', 'user.email=juno@localhost')

# The operator's last commit as one new commit with no history, without the files that are secrets (D-597): the throwaway
# repository it is in, the commit it starts JUNO's copy with, his own commit it stands for, and the entries left out.
function New-CurrentCopy([string]$folder, [string]$scratch) {
  $side = New-SideRepository $folder $scratch
  $repository = @("--git-dir=$side")
  $base = (Invoke-GitStep @('-C', $folder, 'rev-parse', '--verify', 'HEAD^{commit}')).Trim()
  $empty = (Invoke-GitStep ($repository + @('hash-object', '-t', 'tree', '-w', '--stdin')) -InputText '').Trim()
  $secrets = Get-Secrets $repository @('diff-tree', '-r', '--raw', '-z', '--no-abbrev', '--no-renames', $empty, $base) $scratch
  $leave = New-Object 'System.Collections.Generic.HashSet[string]' ([StringComparer]::Ordinal)
  foreach ($path in $secrets.Paths) { [void]$leave.Add($path) }
  $left = @(Read-Changes $secrets.List | Where-Object { $leave.Contains($_.path) })
  Invoke-GitStep ($repository + @('read-tree', $base)) | Out-Null
  if ($left.Count -gt 0) {
    $nothing = '0' * $base.Length
    Invoke-GitStep ($repository + @('update-index', '-z', '--index-info')) -InputText (($left | ForEach-Object { "0 $nothing`t$($_.path)" + [char]0 }) -join '') | Out-Null
  }
  $tree = (Invoke-GitStep ($repository + @('write-tree'))).Trim()
  $start = (Invoke-GitStep ($AsJuno + $repository + @('commit-tree', $tree, '-m', "The current files, as of $($base.Substring(0, 12))"))).Trim()
  $branch = (Invoke-Git @('-C', $folder, 'branch', '--show-current')).Out.Trim()
  if ($branch -eq '') { $branch = 'main' }
  Invoke-GitStep ($repository + @('update-ref', "refs/heads/$branch", $start)) | Out-Null
  Invoke-GitStep ($repository + @('symbolic-ref', 'HEAD', "refs/heads/$branch")) | Out-Null
  return [pscustomobject]@{ Repository = $repository; Start = $start; Base = $base; LeftOut = $left }
}

# A plain folder's files in a throwaway repository, which carries them into JUNO (D-574): those named like a secret, or
# holding one where the name alone does not say, stay behind (D-596).
function New-FolderCopy([string]$folder, [string]$scratch) {
  $root = [IO.Path]::GetFullPath($folder).TrimEnd('\', '/')
  $files = @(Get-ChildItem -LiteralPath $folder -Recurse -File -Force | ForEach-Object { $_.FullName.Substring($root.Length + 1) -replace '\\', '/' })
  $leftOut = @(Get-SecretNamed $files)
  $keep = @($files | Where-Object { $leftOut -cnotcontains $_ })
  $side = Join-Path $scratch 'side.git'
  $repository = @("--git-dir=$side", "--work-tree=$folder")
  $list = Join-Path $scratch 'files'
  [IO.File]::WriteAllText($list, (($keep | ForEach-Object { $_ + [char]0 }) -join ''), $script:Utf8)
  Invoke-GitStep @('init', '-q', '--bare', $side) | Out-Null
  Invoke-GitStep (@('--literal-pathspecs') + $repository + @('add', '-f', "--pathspec-from-file=$list", '--pathspec-file-nul')) | Out-Null
  $empty = (Invoke-GitStep ($repository + @('hash-object', '-t', 'tree', '-w', '--stdin')) -InputText '').Trim()
  $secrets = Get-Secrets $repository @('diff-index', '--cached', '--raw', '-z', '--no-abbrev', '--no-renames', $empty) $scratch
  if ($secrets.Paths.Count -gt 0) {
    Invoke-GitStep ($repository + @('update-index', '-z', '--index-info')) -InputText (($secrets.Paths | ForEach-Object { "0 $('0' * $empty.Length)`t$_" + [char]0 }) -join '') | Out-Null
  }
  Invoke-GitStep ($AsJuno + $repository + @('commit', '-q', '--allow-empty', '-m', "Files from $folder")) | Out-Null
  return [pscustomobject]@{ Repository = @("--git-dir=$side"); LeftOut = @($leftOut + $secrets.Paths) }
}

function Add-Project {
  $folder = Select-Folder 'Choose the project folder JUNO should work on. JUNO copies it into its own workspace; your folder stays as it is.'
  if ([string]::IsNullOrEmpty($folder)) { return (New-Result 'cancelled' 'JUNO' 'You chose no folder, so nothing was added.') }
  $refused = 'JUNO did not add this project'
  $scratch = New-ScratchFolder
  $name = ''
  $added = $false
  try {
    # What stays on Windows: secrets. A git repository with one in its history comes in without that history, if he agrees.
    $top = Invoke-Git @('-C', $folder, 'rev-parse', '--show-toplevel')
    $isGit = ($top.Code -eq 0) -and ([IO.Path]::GetFullPath($top.Out.Trim()).TrimEnd('\', '/') -eq [IO.Path]::GetFullPath($folder).TrimEnd('\', '/'))
    $copy = $null
    $leftOut = @()
    if ($isGit) {
      if ((Invoke-Git @('-C', $folder, 'rev-parse', '--verify', '--quiet', 'HEAD^{commit}')).Code -ne 0) { return (New-Result 'problem' $refused 'This git repository has no commits yet, so there is nothing for JUNO to bring in. Make a first commit, then add it again.') }
      # What the bundle below carries, and nothing else: every branch and every tag.
      $secrets = Get-Secrets @('-c', 'log.showRoot=true', '-C', $folder) @('log', 'HEAD', '--branches', '--tags', '-m', '-z', '--format=', '--raw', '--no-abbrev', '--no-renames') $scratch
      if ($secrets.Paths.Count -gt 0) {
        $offer = "This project's git history holds files that are, or look like, secrets:$(Get-PathWords $secrets.Paths)`n`nA secret must never reach the AI, so JUNO does not take that history.`n`nJUNO can bring in the current files instead, as of your last commit, without the history and without the secret files. Your folder stays as it is, and /send-back still works.`n`nBring in the current files?"
        if (-not (Confirm-Step 'JUNO: this project holds secrets' $offer 'current_files')) { return (New-Result 'cancelled' 'JUNO' 'You chose No, so the project was not added.') }
        $copy = New-CurrentCopy $folder $scratch
        $leftOut = @($copy.LeftOut | ForEach-Object { $_.path })
      }
      $untracked = @((Invoke-Git @('-C', $folder, 'ls-files', '--others', '-z')).Out -split [char]0 | Where-Object { $_ -ne '' })
      $leftOut += @(Get-SecretNamed $untracked)
    } else {
      $copy = New-FolderCopy $folder $scratch
      $leftOut = @($copy.LeftOut)
    }

    $levels = Get-Json (Invoke-Juno @('project', 'levels', '--json'))
    if ($null -eq $levels) { return (New-Result 'problem' $refused 'JUNO did not list its trust levels. Close JUNO and open it again.') }
    $trust = Select-Trust $levels $folder
    if ([string]::IsNullOrEmpty($trust)) { return (New-Result 'cancelled' 'JUNO' 'You chose no trust level, so nothing was added.') }

    $prepared = Invoke-Juno @('project', 'prepare', (Split-Path -Leaf ([IO.Path]::GetFullPath($folder).TrimEnd('\', '/'))))
    $place = Get-Json $prepared
    if ($prepared.Code -ne 0 -or $null -eq $place) { return (New-Result 'problem' $refused (Get-Said $prepared)) }
    $name = [string]$place.name
    $draftRan = Invoke-Juno @('project', 'draft', 'add', [string]$place.path, '--trust', $trust, '--name', $name)
    $draft = Get-Json $draftRan
    if ($draftRan.Code -ne 0 -or $null -eq $draft) { return (New-Result 'problem' $refused (Get-Said $draftRan)) }
    $declined = Approve-Draft $draft "Add $folder to JUNO"
    if ($null -ne $declined) { return $declined }

    # Approved: the project comes in, as one bundle through wsl.exe's standard input.
    $bundle = Join-Path $scratch 'project.bundle'
    $from = @(if ($null -ne $copy) { $copy.Repository } else { '-C'; $folder })
    Invoke-GitStep ($from + @('bundle', 'create', '-q', $bundle, 'HEAD', '--branches', '--tags')) | Out-Null
    $receive = @('project', 'receive', $name, '--kind', $(if ($isGit) { 'git' } else { 'folder' }))
    $origin = if ($isGit) { Get-CleanOrigin $folder } else { $null }
    if ($null -ne $origin) { $receive += @('--origin', $origin) }
    $received = Invoke-WithProgress "Copying $folder into JUNO..." $script:Wsl ($script:JunoCall + $receive) -InputFile $bundle
    if ($received.Code -ne 0) { return (New-Result 'problem' $refused (Get-Said $received)) }
    $added = $true
  } finally {
    Remove-Item -LiteralPath $scratch -Recurse -Force -ErrorAction SilentlyContinue
    if ($name -ne '' -and -not $added) { Invoke-Juno @('project', 'discard', $name) | Out-Null }
  }
  $map = Get-ProjectMap
  $entry = @{ windows = [IO.Path]::GetFullPath($folder); kind = $(if ($isGit) { 'git' } else { 'folder' }) }
  # Without its history: what /send-back needs to put JUNO's commits on top of his own (D-597).
  if ($isGit -and $null -ne $copy) { $entry.start = $copy.Start; $entry.base = $copy.Base; $entry.left_out = @($copy.LeftOut) }
  $map[$name] = $entry
  Save-ProjectMap $map
  $note = if ($isGit -and $null -ne $copy) { "`n`nIt holds the current files, as of your last commit, without the history." } else { '' }
  $note += if ($leftOut.Count -gt 0) { "`n`nLeft out, because they are, or look like, secrets (they stay only on Windows):$(Get-PathWords $leftOut)" } else { "`n`nNothing was left out." }
  return (New-Result 'done' 'JUNO: project added' ("Project $name is in JUNO, at trust level `"$trust`"." + $note) $name)
}

function Update-Grant([string]$project, [string]$level) {
  $arguments = if ($level -eq '') { @('project', 'draft', 'renew', $project) } else { @('project', 'draft', 'trust', $project, $level) }
  $ran = Invoke-Juno $arguments
  $draft = Get-Json $ran
  if ($ran.Code -ne 0 -or $null -eq $draft) { return (New-Result 'problem' 'JUNO' (Get-Said $ran)) }
  $intro = if ($level -eq '') { "Renew project $project's grant" } else { "Change project $project's trust level to `"$level`"" }
  $declined = Approve-Draft $draft $intro
  if ($null -ne $declined) { return $declined }
  return (New-Result 'done' 'JUNO' "Done: project $project is at trust level `"$($draft.trust)`"." $project)
}

# What JUNO's window asked him to approve (Phase 2 Increment 2.4): a tool server's tools, or one call that cannot be undone.
# The service holds the draft and its words; JUNO's window named only its id.
function Approve-Held([string]$id) {
  $ran = Invoke-Juno @('project', 'draft', 'held', $id)
  $draft = Get-Json $ran
  if ($ran.Code -ne 0 -or $null -eq $draft) { return (New-Result 'problem' 'JUNO' (Get-Said $ran)) }
  $declined = Approve-Draft $draft "Approve what JUNO's window asked for" $false
  if ($null -ne $declined) { return $declined }
  return (New-Result 'done' 'JUNO' 'You approved it.' ([string]$draft.project.id))
}

# JUNO's commits, made on a copy without the history, put on top of the operator's own commit (D-597): each commit after
# the copy's first one again, in order, with the files that were left out put back as they are in his commit, and with
# its words, author and dates unchanged. The commit the new branch starts at.
function Convert-Commits($from, [string[]]$repository, [string]$scratch) {
  $start = [string]$from.start
  if ((Invoke-Git ($repository + @('merge-base', '--is-ancestor', $start, 'refs/juno/back'))).Code -ne 0) { throw 'JUNO''s branch no longer starts from the files this project came in with, so its commits cannot be put on top of yours.' }
  $latin = [Text.Encoding]::GetEncoding(28591)
  $made = @{ $start = [string]$from.base }
  $last = [string]$from.base
  $left = @($from.left_out | Where-Object { $null -ne $_ })
  $object = Join-Path $scratch 'commit'
  foreach ($commit in @((Invoke-GitStep ($repository + @('rev-list', '--reverse', '--topo-order', "$start..refs/juno/back"))) -split "`n" | Where-Object { $_ -ne '' })) {
    Invoke-GitStep ($repository + @('read-tree', $commit)) | Out-Null
    foreach ($entry in $left) {
      # A file JUNO made itself at that place is JUNO's work, and stays.
      if ((Invoke-GitStep (@('--literal-pathspecs') + $repository + @('ls-files', '--cached', '-z', '--', [string]$entry.path))) -ne '') { continue }
      Invoke-GitStep ($repository + @('update-index', '-z', '--index-info')) -InputText ("$($entry.mode) $($entry.oid)`t$($entry.path)" + [char]0) | Out-Null
    }
    $tree = (Invoke-GitStep ($repository + @('write-tree'))).Trim()
    # The commit's own bytes, with only its tree and parents changed (and its signature, which no longer fits, dropped).
    Invoke-GitStep ($repository + @('cat-file', 'commit', $commit)) -OutputFile $object | Out-Null
    $whole = $latin.GetString([IO.File]::ReadAllBytes($object))
    $end = $whole.IndexOf("`n`n")
    $dropping = $false
    $head = foreach ($line in $whole.Substring(0, $end).Split("`n")) {
      if ($line.StartsWith(' ')) { if (-not $dropping) { $line }; continue }
      $dropping = $line -match '^(gpgsig|gpgsig-sha256|mergetag) '
      if ($dropping) { continue }
      if ($line.StartsWith('tree ')) { "tree $tree" }
      elseif ($line.StartsWith('parent ')) { "parent $($made[$line.Substring(7)])" }
      else { $line }
    }
    [IO.File]::WriteAllBytes($object, $latin.GetBytes(($head -join "`n") + $whole.Substring($end)))
    $last = (Invoke-GitStep ($repository + @('hash-object', '-t', 'commit', '-w', $object))).Trim()
    $made[$commit] = $last
  }
  return $last
}

function Send-Back([string]$project) {
  $title = 'JUNO could not send its commits back'
  $map = Get-ProjectMap
  $from = $map[$project]
  if ($null -eq $from -or $from.kind -ne 'git') { return (New-Result 'problem' $title "Project $project did not come from a git repository on this PC, so there is nowhere to send its commits.") }
  $windows = [string]$from.windows
  if (-not (Test-Path -LiteralPath $windows)) { return (New-Result 'problem' $title "The folder project $project came from, $windows, is no longer there.") }
  $scratch = New-ScratchFolder
  try {
    $bundle = Join-Path $scratch 'back.bundle'
    $ran = Invoke-Juno @('project', 'export', $project) -OutputFile $bundle
    if ($ran.Code -ne 0) { return (New-Result 'problem' $title (Get-Said $ran)) }
    $branch = "juno/$project-$Today"
    $n = 2
    while ((Invoke-Git @('-C', $windows, 'show-ref', '--verify', '--quiet', "refs/heads/$branch")).Code -eq 0) { $branch = "juno/$project-$Today-$n"; $n++ }
    $current = (Invoke-Git @('-C', $windows, 'branch', '--show-current')).Out.Trim()
    $source = $bundle
    $what = 'HEAD'
    if ($null -ne $from.PSObject.Properties['base'] -and [string]$from.base -ne '') {
      $side = New-SideRepository $windows $scratch
      $repository = @("--git-dir=$side")
      if ((Invoke-Git ($repository + @('cat-file', '-e', "$($from.base)^{commit}"))).Code -ne 0) { return (New-Result 'problem' $title "Your commit $($from.base), which this project came in from, is no longer in $windows.") }
      Invoke-GitStep ($repository + @('fetch', '--no-tags', '--quiet', $bundle, 'HEAD:refs/juno/back')) | Out-Null
      Invoke-GitStep ($repository + @('update-ref', 'refs/juno/out', (Convert-Commits $from $repository $scratch))) | Out-Null
      $source = $side
      $what = 'refs/juno/out'
    }
    # A fetch into a new branch: the checked-out branch, its files and any uncommitted work stay as they are.
    Invoke-GitStep @('-C', $windows, 'fetch', '--no-tags', '--quiet', $source, "${what}:refs/heads/$branch") | Out-Null
    return (New-Result 'done' 'JUNO: sent back' "JUNO's commits are in $windows, on the new branch $branch.`nYour branch ($current) and your uncommitted work were not touched.")
  } finally {
    Remove-Item -LiteralPath $scratch -Recurse -Force -ErrorAction SilentlyContinue
  }
}

# A folder's files as one zip file. A link goes in as a link, never as what it points to: JUNO judges where it leads. Its
# .git folder stays behind. More than $most bytes is refused before it is copied.
function New-PackageZip([string]$folder, [string]$file, [long]$most) {
  Add-Type -AssemblyName System.IO.Compression
  $root = [IO.Path]::GetFullPath($folder).TrimEnd('\', '/')
  $total = [long]0
  $waiting = New-Object 'System.Collections.Generic.Stack[string]'
  $waiting.Push([IO.Path]::GetFullPath($folder))
  $stream = [IO.File]::Create($file)
  $zip = New-Object System.IO.Compression.ZipArchive $stream, ([IO.Compression.ZipArchiveMode]::Create)
  try {
    while ($waiting.Count -gt 0) {
      foreach ($item in @(Get-ChildItem -LiteralPath $waiting.Pop() -Force)) {
        if ($item.Name -eq '.git') { continue }
        $name = $item.FullName.Substring($root.Length + 1) -replace '\\', '/'
        if (@('SymbolicLink', 'Junction') -contains [string]$item.LinkType) {
          $entry = $zip.CreateEntry($name)
          # The Unix mode of a link (0120777) in the upper half.
          $entry.ExternalAttributes = -1577123840
          $target = $script:Utf8.GetBytes((([string]@($item.Target)[0]) -replace '\\', '/'))
          $into = $entry.Open()
          try { $into.Write($target, 0, $target.Length) } finally { $into.Dispose() }
        } elseif ($item.PSIsContainer) {
          $waiting.Push($item.FullName)
        } else {
          $total += $item.Length
          if ($total -gt $most) { throw "This folder holds more than $most bytes, the most JUNO takes at once (the parameter extensions.max_source_bytes). Choose the package's own folder." }
          $into = $zip.CreateEntry($name).Open()
          $from = [IO.File]::OpenRead($item.FullName)
          try { $from.CopyTo($into) } finally { $from.Dispose(); $into.Dispose() }
        }
      }
    }
  } finally { $zip.Dispose(); $stream.Dispose() }
}

# /install: the folder or zip file he picks, copied to JUNO, which then judges and installs it (Phase 2 Increment 2.1).
function Send-Package([string]$kind) {
  $refused = 'JUNO did not install this package'
  $bounds = Invoke-Juno @('extensions', 'bounds')
  $most = Get-Json $bounds
  if ($bounds.Code -ne 0 -or $null -eq $most) { return (New-Result 'problem' $refused (Get-Said $bounds)) }
  if ($kind -eq 'zip') {
    $picked = Select-ZipFile 'JUNO: choose the zip file of the skill or package to install'
    if ([string]::IsNullOrEmpty($picked)) { return (New-Result 'cancelled' 'JUNO' 'You chose no file, so nothing was installed.') }
  } else {
    $picked = Select-Folder 'Choose the folder of the skill or package to install. JUNO copies and checks it; nothing in it is run, and your folder stays as it is.'
    if ([string]::IsNullOrEmpty($picked)) { return (New-Result 'cancelled' 'JUNO' 'You chose no folder, so nothing was installed.') }
  }
  $scratch = New-ScratchFolder
  try {
    $file = $picked
    if ($kind -ne 'zip') {
      $file = Join-Path $scratch 'package.zip'
      New-PackageZip $picked $file ([long]$most.source_bytes)
    }
    $sent = Invoke-WithProgress "Copying $picked into JUNO..." $script:Wsl ($script:JunoCall + @('extensions', 'receive', '--kind', $kind, '--place', $picked)) -InputFile $file
    $arrived = Get-Json $sent
    if ($sent.Code -ne 0 -or $null -eq $arrived) { return (New-Result 'problem' $refused (Get-Said $sent)) }
    return (New-Result 'done' 'JUNO' "JUNO has a copy of $picked." '' ([string]$arrived.upload))
  } finally {
    Remove-Item -LiteralPath $scratch -Recurse -Force -ErrorAction SilentlyContinue
  }
}

# JUNO's window, in Windows Terminal, or in a plain console window where there is none; it is not waited for (D-591).
function Open-App([string]$token) {
  $arguments = $script:JunoCall + @('app', 'open', '--window', $token)
  $terminal = Get-Command 'wt.exe' -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1
  if ($null -ne $terminal) {
    try {
      Start-Process -FilePath $terminal.Source -ArgumentList (ConvertTo-WindowsCommandLine (@('--window', 'new', 'new-tab', '--title', 'JUNO', $script:Wsl) + $arguments))
      return
    } catch { Write-JunoLog "Windows Terminal did not start, so JUNO opens in a plain window: $($_.Exception.Message)" }
  }
  Start-Process -FilePath $script:Wsl -ArgumentList (ConvertTo-WindowsCommandLine $arguments)
}

# One action, whatever happens in it: its result, and never an error that ends this script.
function Invoke-Request($request) {
  try {
    $made = @(switch ([string]$request.action) {
      'add' { Add-Project }
      'renew' { Update-Grant ([string]$request.project) '' }
      'trust' { Update-Grant ([string]$request.project) ([string]$request.level) }
      'sendback' { Send-Back ([string]$request.project) }
      'install' { Send-Package ([string]$request.kind) }
      'approve' { Approve-Held ([string]$request.draft) }
      default { New-Result 'problem' 'JUNO' 'JUNO asked Windows for something this version does not know. Run JUNO Setup again.' }
    })
    $result = $made[-1]
    if ($result.Status -eq 'problem') { Write-JunoLog "$($result.Title): $($result.Text)" }
    return $result
  } catch {
    Write-JunoLog "$($_.Exception.Message)`n$($_.ScriptStackTrace)"
    return (New-Result 'problem' 'JUNO met a problem' "$($_.Exception.Message)`n`nWhat happened is written in $(Get-LogFile).")
  }
}

# One step, for tests and support.
if ($args.Count -gt 0) {
  $request = switch ([string]$args[0]) {
    'add' { @{ action = 'add' } }
    'renew' { @{ action = 'renew'; project = [string]$args[1] } }
    'trust' { @{ action = 'trust'; project = [string]$args[1]; level = [string]$args[2] } }
    'send-back' { @{ action = 'sendback'; project = [string]$args[1] } }
    'install' { @{ action = 'install'; kind = [string]$args[1] } }
    'approve' { @{ action = 'approve'; draft = [string]$args[1] } }
    default { [Console]::Error.WriteLine('usage: juno-app.ps1 [add | renew <project> | trust <project> <level> | send-back <project> | install <folder|zip> | approve <draft>]'); exit 2 }
  }
  Show-Result (Invoke-Request ([pscustomobject]$request))
  exit 0
}

try {
  # 1. Start JUNO when it is down.
  $up = Invoke-WithProgress 'Starting JUNO...' $script:Wsl ($script:JunoCall + @('up'))
  if ($up.Code -ne 0) {
    Show-Problem 'JUNO did not start' ((Get-Said $up) + "`n`nWhat to do: close this window, wait a minute and click JUNO again. If it happens again, run JUNO Setup again.")
    exit 1
  }
  # 2. The health check, silently: only problems are shown.
  $health = Invoke-WithProgress 'Checking JUNO...' $script:Wsl ($script:JunoCall + @('doctor', '--problems'))
  $problems = @(Get-Json $health)
  if ($health.Code -ne 0 -and $problems.Count -gt 0) {
    $text = ($problems | ForEach-Object { "- $($_.check): $($_.problem).`n  What to do: $($_.fix)." }) -join "`n`n"
    Show-Problem 'JUNO: something needs your attention' ("JUNO opens anyway.`n`n" + $text)
  }
  # 3 and 4. JUNO's window, and what it asks of Windows, until JUNO's own side says that window is gone.
  $token = [Guid]::NewGuid().ToString('N')
  Open-App $token
  $opened = @()
  for (;;) {
    $waited = Invoke-Juno (@('app', 'wait', $token) + $opened)
    $news = Get-Json $waited
    if ($waited.Code -ne 0 -or $null -eq $news) {
      Show-Problem 'JUNO''s window lost its link to Windows' ("$(Get-Said $waited)`n`nJUNO's window may still work, but /add, /renew, /trust, /send-back, /install and approving tools will not. Close it and click JUNO again. If it happens again, run JUNO Setup again.")
      exit 1
    }
    if ($null -ne $news.PSObject.Properties['ended']) { exit 0 }
    if ($null -ne $news.PSObject.Properties['missing']) {
      Show-Problem 'JUNO''s window did not open' 'What to do: click JUNO again. If it happens again, run JUNO Setup again.'
      exit 1
    }
    $opened = @('--opened')
    $result = Invoke-Request $news
    $words = if ($result.Status -eq 'problem' -and $result.Title -ne 'JUNO') { "$($result.Title).`n$($result.Text)" } else { $result.Text }
    $answer = @{ status = $result.Status; text = $words; project = $(if ($result.Project -ne '') { $result.Project } else { $null }); upload = $(if ($result.Upload -ne '') { $result.Upload } else { $null }) } | ConvertTo-Json -Compress
    $told = Invoke-Juno @('app', 'answer', $token, [string]$news.id) -InputText $answer
    $heard = Get-Json $told
    # JUNO's window no longer waits for it (he left it, or stopped waiting): the result gets a window of its own.
    if ($told.Code -ne 0 -or $null -eq $heard -or $heard.heard -ne $true) { Show-Result $result }
  }
} catch {
  Write-JunoLog "$($_.Exception.Message)`n$($_.ScriptStackTrace)"
  Show-Problem 'JUNO met a problem' "$($_.Exception.Message)`n`nWhat to do: click JUNO again. If it happens again, run JUNO Setup again."
  exit 1
}
