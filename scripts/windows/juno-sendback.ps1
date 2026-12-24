# JUNO's commits in a project inside WSL, sent back to the folder on Windows it came from (Phase 1 Increment 1.12 item 4;
# D-575, D-596), as a new branch: his own branch, files and uncommitted work stay as they are. juno-lib.ps1 comes first.

$Today = Get-Setting 'JUNO_TODAY' (Get-Date -Format 'yyyy-MM-dd')

# What came of an action: done, cancelled or problem, its title and words, the project JUNO's window opens (none: it
# stays where it is), and the id a package's files arrived in JUNO under.
function New-Result([string]$status, [string]$title, [string]$text, [string]$project = '', [string]$upload = '') {
  return [pscustomobject]@{ Status = $status; Title = $title; Text = $text; Project = $project; Upload = $upload }
}

# A git step that must work; what it wrote. Its own words are the problem when it does not.
function Invoke-GitStep([string[]]$arguments, [string]$InputText = $null, [string]$OutputFile = '') {
  $ran = Invoke-Git $arguments -InputText $InputText -OutputFile $OutputFile
  if ($ran.Code -ne 0) { throw "git: $(Get-Said $ran)" }
  return $ran.Out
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
