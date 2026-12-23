# JUNO on a real Windows, from end to end (the director's ruling of 2026-12-22, item 4; D-598). CI's verify-windows-app
# job runs it on windows-latest with powershell.exe 5.1. Nothing is answered by a script (no JUNO_UI_SCRIPT) and nothing
# of Windows' is stood in for: "JUNO Setup.cmd" is double-clicked, JUNO is opened from its shortcut in the real Windows
# Terminal, and hand.ps1 types into the windows that are really in front: the folder picker, the trust window, the
# approval window, JUNO's window; and answers Windows' own window about JUNO's key.
#
# wsl.exe is the real one, with a real Ubuntu 24.04 in WSL 2. Behind it runs JUNO's own code (its service, its journal,
# the terminal app, `juno project`, `juno app`), set up by far-install.sh; far-juno.ts names what is stood in for there:
# systemd, Docker, the anchors on GitHub, OpenCode, and the AI provider. GitHub is a local repository (JUNO_UPDATE_REPO).
#
# Each check names what it proves; the run ends at the first step that fails, since each builds on the one before.
$ErrorActionPreference = 'Stop'
if ($PSVersionTable.PSVersion.Major -ne 5) { throw "run.ps1 must run under Windows PowerShell 5.1 (powershell.exe), not $($PSVersionTable.PSVersion)" }
$Clock = [Diagnostics.Stopwatch]::StartNew()
. (Join-Path $PSScriptRoot 'hand.ps1')
$Root = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..\..\..\..'))
$Utf8 = New-Object System.Text.UTF8Encoding $false
$Distro = 'Ubuntu-24.04'
$env:WSL_UTF8 = '1'
$Work = Join-Path ([IO.Path]::GetTempPath()) ('juno real ' + [Guid]::NewGuid().ToString('N').Substring(0, 8))
New-Item -ItemType Directory -Path $Work | Out-Null
$JunoLog = Join-Path $env:LOCALAPPDATA 'JUNO\juno.log'
$Passed = 0

function Test-That([string]$proves, [bool]$ok, [string]$detail = '') {
  if (-not $ok) { throw "FAIL $proves`n     $detail" }
  $script:Passed++
  Write-Output "ok   $proves" | Out-Host
}
# A program's output; its error stream is only words, unless it failed.
function Invoke-Checked([string]$program, [string[]]$arguments) {
  $ErrorActionPreference = 'Continue'
  $output = @(& $program @arguments 2>&1 | ForEach-Object { "$_" }) -join "`n"
  if ($LASTEXITCODE -ne 0) { throw "$program $($arguments -join ' '): exit $LASTEXITCODE`n$output" }
  return $output
}
function Invoke-TestGit([string[]]$arguments) { return Invoke-Checked 'git.exe' (@('-c', 'user.name=Operator', '-c', 'user.email=op@example.com', '-c', 'init.defaultBranch=main', '-c', 'core.autocrlf=false', '-c', 'core.quotePath=false') + $arguments) }
function Invoke-Ubuntu([string]$user, [string[]]$arguments) { return Invoke-Checked 'wsl.exe' (@('-d', $Distro, '-u', $user, '--exec') + $arguments) }
function Get-Download([string]$url, [string]$sha256, [string]$to) {
  Invoke-Checked 'curl.exe' @('-sSfL', '--retry', '3', '-o', $to, $url) | Out-Null
  $got = (Get-FileHash -LiteralPath $to -Algorithm SHA256).Hash.ToLowerInvariant()
  if ($got -ne $sha256) { throw "$url is not the file expected (SHA-256 $got)" }
}
function Get-Helpers { return @(Get-CimInstance Win32_Process -Filter "Name = 'powershell.exe'" | Where-Object { $_.CommandLine -like '*juno-app.ps1*' }) }
function Wait-Gone([string]$what) {
  Wait-Until "$what is gone, and JUNO's Windows side has ended with it" { return (-not (Test-Terminal)) -and (Get-Helpers).Count -eq 0 } | Out-Null
}

try {
  # -------------------------------------------------------------------------------------------------------------------
  # The operator's PC as JUNO Setup finds it: WSL with Ubuntu 24.04, git and node 22 in it.
  $base = Join-Path $Work 'ubuntu.tar.gz'
  $node = Join-Path $Work 'node.tar.gz'
  Get-Download 'https://cdimage.ubuntu.com/ubuntu-base/releases/24.04/release/ubuntu-base-24.04.5-base-amd64.tar.gz' 'e77b6f10c2590cef872b33ee9f635a0e3fd1f57fb074c0e52b5c7f56147a0c86' $base
  Get-Download 'https://nodejs.org/dist/v22.13.0/node-v22.13.0-linux-x64.tar.gz' '9a33e89093a0d946c54781dcb3ccab4ccf7538a7135286528ca41ca055e9b38f' $node
  Invoke-Checked 'wsl.exe' @('--import', $Distro, (Join-Path $Work 'ubuntu'), $base, '--version', '2') | Out-Null
  Invoke-Ubuntu 'root' @('/usr/bin/env', 'DEBIAN_FRONTEND=noninteractive', '/usr/bin/apt-get', 'update', '-q') | Out-Null
  Invoke-Ubuntu 'root' @('/usr/bin/env', 'DEBIAN_FRONTEND=noninteractive', '/usr/bin/apt-get', 'install', '-yq', '--no-install-recommends', 'git', 'ca-certificates') | Out-Null
  $inUbuntu = (Invoke-Ubuntu 'root' @('/usr/bin/wslpath', '-u', $node)).Trim()
  Invoke-Ubuntu 'root' @('/usr/bin/install', '-d', '/opt/node22') | Out-Null
  Invoke-Ubuntu 'root' @('/usr/bin/tar', '-xzf', $inUbuntu, '-C', '/opt/node22', '--strip-components=1') | Out-Null
  Write-Output "     [$([int]$Clock.Elapsed.TotalSeconds) s] Ubuntu is ready"

  # JUNO's repository as GitHub holds it, one commit ahead of the operator's folder: this commit's files, with
  # far-install.sh in the place of the installer.
  $source = Join-Path $Work 'github.git'
  $env:GIT_INDEX_FILE = Join-Path $Work 'index'
  $tree = @('-C', $Root)
  Invoke-TestGit ($tree + @('read-tree', 'HEAD')) | Out-Null
  $farInstall = Invoke-TestGit ($tree + @('rev-parse', 'HEAD:packages/open/test/windows-real/far-install.sh'))
  Invoke-TestGit ($tree + @('update-index', '--cacheinfo', "100755,$farInstall,scripts/install/juno-install.sh")) | Out-Null
  $cloned = Invoke-TestGit ($tree + @('commit-tree', (Invoke-TestGit ($tree + @('write-tree'))), '-m', 'JUNO as the operator cloned it'))
  Invoke-TestGit ($tree + @('update-index', '--add', '--cacheinfo', "100644,$farInstall,MERGED.txt")) | Out-Null
  $merged = Invoke-TestGit ($tree + @('commit-tree', (Invoke-TestGit ($tree + @('write-tree'))), '-p', $cloned, '-m', 'merged after the operator cloned'))
  Remove-Item -LiteralPath 'env:GIT_INDEX_FILE'
  Invoke-TestGit @('init', '-q', '--bare', $source) | Out-Null
  Invoke-TestGit ($tree + @('push', '-q', $source, "${cloned}:refs/heads/main")) | Out-Null
  $Folder = Join-Path $Work 'JUNO folder'
  Invoke-TestGit @('clone', '-q', $source, $Folder) | Out-Null
  Invoke-TestGit ($tree + @('push', '-q', $source, "${merged}:refs/heads/main")) | Out-Null
  $env:JUNO_UPDATE_REPO = $source

  # A Next.js project on the desktop, with the names of item 3, Persian file names, and a real .env in an old commit.
  $Desktop = [Environment]::GetFolderPath('Desktop')
  $Shop = Join-Path $Desktop 'shop-site'
  $persian = 'content\' + (-join [char[]](0x0631, 0x0627, 0x0647, 0x0646, 0x0645, 0x0627)) + '.md'
  $files = @{ 'package.json' = '{ "name": "shop-site", "private": true }'; '.env.example' = "DATABASE_URL=`nNEXTAUTH_SECRET="; '.gitignore' = "node_modules`n.env*.local"; 'app\forgot-password\page.tsx' = 'export default function Page() { return null; }'; $persian = '# ' + (-join [char[]](0x0633, 0x0644, 0x0627, 0x0645)); '.env' = 'SESSION=an-old-secret-of-his'; '.claude\skills\count\SKILL.md' = "---`nname: count`ndescription: Counts words.`n---`nCount them." }
  foreach ($name in $files.Keys) {
    New-Item -ItemType Directory -Force -Path (Split-Path -Parent (Join-Path $Shop $name)) | Out-Null
    [IO.File]::WriteAllText((Join-Path $Shop $name), "$($files[$name])`n", $Utf8)
  }
  Invoke-TestGit @('-C', $Shop, 'init', '-q') | Out-Null
  Invoke-TestGit @('-C', $Shop, 'add', '-A') | Out-Null
  Invoke-TestGit @('-C', $Shop, 'commit', '-q', '-m', 'first') | Out-Null
  Invoke-TestGit @('-C', $Shop, 'rm', '-q', '.env') | Out-Null
  Invoke-TestGit @('-C', $Shop, 'commit', '-q', '-m', 'no .env in git') | Out-Null
  $ShopHead = Invoke-TestGit @('-C', $Shop, 'rev-parse', 'HEAD')

  # -------------------------------------------------------------------------------------------------------------------
  # 1. JUNO Setup, double-clicked. It never asks for an API key: its windows are these and no other.
  Start-Process -FilePath (Join-Path $Folder 'JUNO Setup.cmd') -WindowStyle Hidden
  Wait-Front 'JUNO Setup' 'Start?' | Out-Null
  Send-Keys '{ENTER}'
  Wait-Front 'JUNO Setup' 'To make the key, Windows now shows its own window' | Out-Null
  Send-Keys '{ENTER}'
  $window = Wait-KeyWindow 'create a cryptographic key'
  $box = (Get-Part $window 'CheckBoxField_2').GetCurrentPattern([System.Windows.Automation.TogglePattern]::Pattern)
  if ($box.Current.ToggleState -eq 'On') { $box.Toggle() }
  Invoke-Part $window 'OkButton'
  Wait-Front 'JUNO Setup' 'Use Claude in JUNO?' | Out-Null
  Send-Keys 'n'
  Wait-Front 'JUNO Setup' 'JUNO is set up.' $InstallSeconds | Out-Null
  $link = Join-Path $Desktop 'JUNO.lnk'
  Test-That 'JUNO Setup runs to its end with real windows, each in front, and asks for no key (items 1, 2)' ((Test-Path -LiteralPath $link) -and (Test-Path -LiteralPath (Join-Path $Folder 'MERGED.txt')))
  Send-Keys '{ENTER}'
  Wait-Terminal 'JUNO has no AI model it can use yet. Type /keys'
  Test-That 'Setup opens JUNO, which opens with no model and points to /keys (item 2)' $true
  Send-Line '/quit'
  Wait-Gone "JUNO's window"

  # -------------------------------------------------------------------------------------------------------------------
  # 2. From the shortcut: /add. JUNO's window stays, says what it waits for, and each window opens in front of it.
  Invoke-Item -LiteralPath $link
  Wait-Terminal 'Type /add to add one'
  Send-Line '/add'
  Wait-Front 'Browse For Folder' '' | Out-Null
  Test-That "JUNO's window stays open during /add and says how to stop waiting (item 1)" ((Read-Terminal).Contains('This window stays open. Ctrl+C stops waiting.')) (Read-Terminal)
  Send-Keys '{ESC}'
  Wait-Terminal 'You chose no folder, so nothing was added.'
  Test-That 'Cancel in the folder picker returns to the project list, in front (item 1)' $true

  Send-Line '/add'
  Wait-Front 'Browse For Folder' '' | Out-Null
  Send-Keys 'shop-site'
  Send-Keys '{ENTER}'
  Wait-Front 'JUNO: this project holds secrets' '.env' | Out-Null
  Send-Keys '{ENTER}'
  # The level that allows least is chosen as the window opens; the arrow key chooses the next one, edit.
  Wait-Front 'JUNO: how much may JUNO do in this project?' $Shop | Out-Null
  Send-Keys '{DOWN}'
  Send-Keys '{ENTER}'
  Wait-Front 'JUNO: do you approve this?' 'Trust level: edit' | Out-Null
  Send-Keys '{TAB}'
  Send-Keys ' '
  Invoke-Part (Wait-KeyWindow 'access your private key') 'OkButton'
  Wait-Terminal 'JUNO, project shop-site (edit)'
  $said = Read-Terminal
  Test-That '/add through the real folder picker, trust window, approval window and Windows'' own key window opens the project, in front (items 1, 4)' ($said.Contains('Project shop-site is in JUNO, at trust level "edit".') -and $said.Contains('without the history')) $said
  $inside = Invoke-Ubuntu 'juno-runner' @('/usr/bin/git', '-c', 'core.quotePath=false', '-C', '/srv/juno-work/shop-site', 'log', '--all', '--format=', '--name-only')
  Test-That 'The project in JUNO holds .env.example and forgot-password, and its history holds no .env (item 3)' ($inside.Contains('.env.example') -and $inside.Contains('app/forgot-password/page.tsx') -and @($inside -split "`n" | Where-Object { $_ -eq '.env' }).Count -eq 0) $inside

  # -------------------------------------------------------------------------------------------------------------------
  # 3. /keys, inside the project: a wrong key saves nothing; a good one takes effect at once and is seen nowhere.
  $Key = [regex]::Match([IO.File]::ReadAllText((Join-Path $PSScriptRoot 'fake-provider.ts')), 'FAKE_KEY = "([^"]+)"').Groups[1].Value
  # How much JUNO's window has read so far, by the kernel's own count for its process (none when it is not the only one).
  function Get-WindowRead {
    $counts = @((Invoke-Ubuntu 'root' @('/bin/sh', '-c', 'for p in /proc/[0-9]*; do if tr ''\000'' '' '' < $p/cmdline | grep -q ''far-juno.js ap[p] open --window''; then sed -n ''s/^rchar: //p'' $p/io; fi; done 2>/dev/null; true')) -split "`n" | Where-Object { $_ -match '^\d+$' })
    if ($counts.Count -ne 1) { return $null }
    return [long]$counts[0]
  }
  # Windows Terminal pastes in its own time, so Enter can overtake the key (D-607); a hidden key cannot be seen arriving.
  # So Enter waits until JUNO's window has read as much as was pasted.
  function Send-Key([string]$key) {
    $before = Wait-Until "JUNO's window is one process, waiting for the key" { return Get-WindowRead }
    [System.Windows.Forms.Clipboard]::SetText($key)
    Send-Keys '^v'
    Wait-Until "JUNO's window has read the pasted key" { $now = Get-WindowRead; return $null -ne $now -and $now -ge $before + $key.Length } | Out-Null
    Wait-Terminal ''
    Send-Keys '{ENTER}'
    [System.Windows.Forms.Clipboard]::Clear()
  }
  Send-Line '/keys'
  Wait-Terminal '2. Groq: no key yet'
  Send-Line '2'
  Wait-Terminal 'Paste your Groq API key'
  Send-Key 'stand-in-key-that-is-wrong'
  Wait-Terminal 'nothing was saved: Groq: it refused your key'
  Send-Line '2'
  Wait-Until "JUNO asks for the key again" { return ([regex]::Matches((Read-Terminal), 'Paste your Groq API key')).Count -eq 2 } | Out-Null
  Send-Key $Key
  Wait-Terminal 'Groq accepted the key. It offers 2 model(s)'
  Send-Line '1 2'
  Wait-Terminal 'Saved. JUNO can use Groq now: groq/model-a, groq/model-b.'
  Send-Line ''
  Send-Line '/model'
  Wait-Terminal '1. open groq/model-a: data up to internal'
  Wait-Terminal 'Type the number of the model to work on from now on'
  $said = Read-Terminal
  Test-That 'The screens name the model, and no word stands empty (2.9 item 7)' (-not ($said -match '(engine|model|profile) -[,.]')) $said
  Send-Line ''
  Test-That 'The pasted key is never shown (item 2)' (-not $said.Contains($Key) -and -not $said.Contains('stand-in-key')) $said
  $holding = Invoke-Ubuntu 'root' @('/bin/sh', '-c', "grep -rlaF -- '$Key' /var/lib/juno-runner /var/lib/juno-engines /srv/juno-work /home /etc /tmp || true")
  Test-That 'The key is in its own file and in nothing else JUNO wrote (item 2)' ($holding.Trim() -eq '/var/lib/juno-runner/providers/keys/groq.key') $holding
  # Read out and searched here, so the search itself is not a program that holds the key.
  $running = Invoke-Ubuntu 'root' @('/bin/sh', '-c', "cat /proc/[0-9]*/cmdline /proc/[0-9]*/environ 2>/dev/null | tr '\000' '\n' || true")
  Test-That 'No running program was given the key on its command line or in its environment (item 2)' ($running.Contains('far-service') -and -not $running.Contains($Key)) 'found'
  Test-That "The key is not in the Windows side's log" (-not (Test-Path -LiteralPath $JunoLog) -or -not [IO.File]::ReadAllText($JunoLog).Contains($Key))

  # -------------------------------------------------------------------------------------------------------------------
  # 4. /send-back: a commit made in JUNO arrives on top of the operator's own commit, on a new branch.
  Invoke-Ubuntu 'juno-runner' @('/bin/sh', '-c', 'cd /srv/juno-work/shop-site && echo done > made-in-juno.txt && git add -A && git -c user.name=JUNO -c user.email=juno@localhost commit -q -m work') | Out-Null
  Send-Line '/send-back'
  Wait-Terminal 'on the new branch juno/shop-site-'
  $branch = (Invoke-TestGit @('-C', $Shop, 'for-each-ref', '--format=%(refname:short)', 'refs/heads/juno')).Trim()
  $parent = Invoke-TestGit @('-C', $Shop, 'rev-parse', "$branch^")
  $changed = Invoke-TestGit @('-C', $Shop, 'diff', '--name-only', $ShopHead, $branch)
  Test-That "/send-back puts JUNO's commit on top of his own, and his branch stays (items 1, 3)" ($parent -eq $ShopHead -and $changed.Trim() -eq 'made-in-juno.txt' -and (Invoke-TestGit @('-C', $Shop, 'rev-parse', 'HEAD')) -eq $ShopHead) "$branch on $parent changes $changed"

  # A problem is said in JUNO's window, in plain words, and written to the log.
  Rename-Item -LiteralPath $Shop -NewName 'shop-moved'
  Send-Line '/send-back'
  Wait-Terminal 'is no longer there.'
  Rename-Item -LiteralPath (Join-Path $Desktop 'shop-moved') -NewName 'shop-site'
  Test-That "A Windows action that fails says why in JUNO's window and in juno.log (item 1)" ([IO.File]::ReadAllText($JunoLog).Contains('is no longer there.'))

  # -------------------------------------------------------------------------------------------------------------------
  # /install and /extensions (Phase 2 Increment 2.1), in the project: a skill's folder through the real folder picker, its
  # next version through the real file picker, every choice by a number, and nothing of it left after it is removed.
  function Get-Store { return Invoke-Ubuntu 'juno-runner' @('/usr/bin/find', '/var/lib/juno-extensions', '-printf', '%P %m %u\n') }
  $empty = Get-Store
  $Skill = Join-Path $Desktop 'tidy-notes'
  New-Item -ItemType Directory -Path (Join-Path $Skill 'reference') | Out-Null
  $linked = Join-Path $Desktop 'linked-notes'
  New-Item -ItemType Directory -Path $linked | Out-Null
  [IO.File]::WriteAllText((Join-Path $linked 'SKILL.md'), "---`nname: linked-notes`n---`nHello.`n", $Utf8)
  New-Item -ItemType Junction -Path (Join-Path $linked 'more') -Value $Shop | Out-Null
  Send-Line '/install'
  Wait-Front 'Browse For Folder' '' | Out-Null
  Send-Keys 'linked-notes'
  Send-Keys '{ENTER}'
  Wait-Terminal 'its link more leaves the package'
  Test-That 'A folder with a link to another place is refused, with the reason, and nothing of it is kept (2.1 item 4)' ((Get-Store) -eq $empty)
  $words = "---`nname: tidy-notes`ndescription: Puts rough notes in order.`nallowed-tools: Read`nmetadata:`n  version: `"1.0`"`n---`nOne line for each point.`n"
  [IO.File]::WriteAllText((Join-Path $Skill 'SKILL.md'), $words, $Utf8)
  [IO.File]::WriteAllText((Join-Path $Skill ('reference\' + (-join [char[]](0x0631, 0x0627, 0x0647, 0x0646, 0x0645, 0x0627)) + '.md')), "milk`n", $Utf8)
  Send-Line '/install'
  Wait-Front 'Browse For Folder' '' | Out-Null
  Send-Keys 'tidy-notes'
  Send-Keys '{ENTER}'
  Wait-Terminal 'tidy-notes 1.0.0 (skill) is installed, and turned off.'
  Send-Line '1'
  Wait-Terminal 'tidy-notes is on in this project.'
  $kept = Get-Store
  Test-That '/install through the real folder picker puts the skill in the store, and a number turns it on (2.1 items 2, 3, 7)' ($kept.Contains('files/SKILL.md 444 juno-runner') -and @($kept -split "`n" | Where-Object { $_ -like '*/reference/*.md 444 juno-runner' }).Count -eq 1) $kept

  # /skill (Phase 2 Increment 2.2): the skill in the project's own folder is offered and not used until he turns it on by
  # its number; then he names a skill by its number and says what to do, and sees the model read it.
  Send-Line '/skill'
  Wait-Terminal "2. count (count-in-shop-site): Counts words. (in this project's folder, not turned on)"
  Test-That "/skill lists the skill that is on, and offers the one in the project's folder without using it (2.2 items 3, 5)" ((Read-Terminal).Contains('1. tidy-notes: Puts rough notes in order.') -and (Get-Store) -eq $kept)
  Send-Line '2'
  Wait-Terminal 'count (count-in-shop-site) 0.0.0 (skill) is installed, and turned off.'
  Send-Line '1'
  Wait-Terminal 'count (count-in-shop-site) is on in this project.'
  Send-Line '/model'
  Send-Line '1'
  Wait-Terminal 'started: engine open, model groq/model-a, profile none.'
  Test-That '/model waits for its number, as /skill does (2.9 item 7)' $true
  Send-Line '/skill'
  Wait-Terminal '2. tidy-notes: Puts rough notes in order.'
  Send-Line '2'
  Wait-Terminal 'What should the model do with tidy-notes?'
  Send-Line 'Tidy my notes'
  Wait-Terminal 'Your notes are in order.'
  $said = Read-Terminal
  Test-That 'A skill named by its number: the screen says which skills the model may use, and that it reads this one (2.2 items 2, 3, 4)' ($said.Contains('Skills the model may use: count-in-shop-site, tidy-notes') -and $said.Contains('Skill tidy-notes 1.0.0: the model reads SKILL.md.')) $said

  $next = Join-Path $Desktop 'tidy-next.zip'
  [IO.File]::WriteAllText((Join-Path $Skill 'SKILL.md'), $words.Replace('allowed-tools: Read', 'allowed-tools: Read, Bash').Replace('"1.0"', '"1.1"'), $Utf8)
  Compress-Archive -LiteralPath (Join-Path $Skill 'SKILL.md') -DestinationPath $next
  Send-Line '/install zip'
  $picker = Wait-Front 'JUNO: choose the zip file of the skill or package to install' ''
  Send-FileName $picker $next
  Wait-Terminal 'tidy-notes 1.1.0 asks for more than you turned on, so it waits for you. Version 1.0.0 works on meanwhile.'
  Send-Line '1'
  Wait-Terminal 'tidy-notes is now version 1.1.0.'
  Test-That 'A new version that asks for more, through the real file picker, waits for his number (2.1 item 5)' $true

  Send-Line '/extensions'
  Wait-Terminal '1. count (count-in-shop-site) 0.0.0 (skill): on in shop-site'
  Send-Line '1'
  Wait-Terminal '4. remove it'
  Send-Line '4'
  Wait-Terminal 'Remove count (count-in-shop-site) from JUNO, with all of its files here?'
  Send-Line '1'
  Wait-Terminal '1. tidy-notes 1.1.0 (skill): on in shop-site'
  Send-Line '1'
  Wait-Terminal '5. remove it'
  Send-Line '5'
  Wait-Terminal 'Remove tidy-notes from JUNO, with all of its files here?'
  Send-Line '1'
  Wait-Terminal 'No packages are installed.'
  $left = Get-Store
  Test-That '/extensions lists it, where it is on, and removes it; the store is as it was before (2.1 items 6, 7)' ($left -eq $empty) "$empty`n-- now --`n$left"
  Test-That 'His own folder is as he left it' (Test-Path -LiteralPath (Join-Path $Skill 'SKILL.md'))

  # A tool server (Phase 2 Increment 2.4): its folder through the real folder picker; its key pasted; each tool with its
  # class, one corrected by its number; his approval in the real approval window; then one call that cannot be undone,
  # which waits until he approves that one call with /approve.
  $ToolKey = 'stand-in-tool-key-WINDOWS-5d2e'
  Copy-Item -LiteralPath (Join-Path $Root 'packages\runner\test\servers\notebook') -Destination (Join-Path $Desktop 'notebook') -Recurse
  Send-Line '/install'
  Wait-Front 'Browse For Folder' '' | Out-Null
  Send-Keys 'notebook'
  Send-Keys '{ENTER}'
  Wait-Terminal 'Notebook (notebook) 1.0.0 (mcp-server) is installed, and turned off.'
  Send-Line '1'
  Wait-Terminal 'It needs a key, NOTEBOOK_KEY.'
  Test-That 'Turning a tool server on says what JUNO does not control (2.4 item 7)' ((Read-Terminal).Contains('JUNO does NOT control what the program itself does'))
  Send-Key $ToolKey
  Wait-Terminal '5. approve these tools for this project, on Windows'
  $said = Read-Terminal
  Test-That 'Each tool is listed with its class in plain words, all off, and the key is not shown (2.4 items 3, 6)' ($said.Contains('1. read_note: only reads') -and $said.Contains('3. send_note: cannot be undone; each call waits for you.') -and $said.Contains('Not approved yet: it is off.') -and -not $said.Contains($ToolKey)) $said
  Send-Line '4'
  Wait-Terminal 'What is it? Type a number'
  Send-Line '4'
  Wait-Terminal '4. set_words: off: never used.'
  Send-Line '5'
  $window = Wait-Front 'JUNO: do you approve this?' 'The tools of Notebook'
  $said = Get-Words $window
  Test-That 'The approval window shows the tools he approves, at no trust level, and not the one he left off (2.4 item 3)' ($said.Contains('send_note: cannot be undone') -and -not $said.Contains('set_words') -and -not $said.Contains('Trust level')) $said
  Send-Keys '{TAB}'
  Send-Keys ' '
  Invoke-Part (Wait-KeyWindow 'access your private key') 'OkButton'
  Wait-Terminal 'The tools of Notebook are on in this project'
  Send-Line '/new'
  Send-Line 'Send my note to a friend'
  Wait-Terminal 'type /approve to look at this call and approve it once.'
  Test-That 'A call that cannot be undone waits for him (2.4 item 3)' (-not (Read-Terminal).Contains('Your note went to a friend.'))
  Send-Line '/approve'
  Wait-Front 'JUNO: do you approve this?' 'With exactly this input:' | Out-Null
  Send-Keys '{TAB}'
  Send-Keys ' '
  Invoke-Part (Wait-KeyWindow 'access your private key') 'OkButton'
  Wait-Terminal 'Your note went to a friend.'
  Test-That '/approve allows that one call, and the session goes on (2.4 item 3)' $true
  $holding = Invoke-Ubuntu 'root' @('/bin/sh', '-c', "grep -rlaF -- '$ToolKey' /var/lib/juno-runner /var/lib/juno-engines /var/lib/juno-extensions /srv/juno-work /home /etc /tmp || true")
  Test-That "The tool server's key is in its own file and in nothing else JUNO wrote (2.4 item 6)" (@($holding.Trim() -split "`n").Count -eq 1 -and $holding.StartsWith('/var/lib/juno-runner/tool-keys/')) $holding
  Send-Line '/extensions'
  Wait-Terminal '1. Notebook (notebook) 1.0.0 (mcp-server): on in shop-site'
  Send-Line '1'
  Send-Line '5'
  Wait-Terminal 'Remove Notebook (notebook) from JUNO, with all of its files here?'
  Send-Line '1'
  Wait-Terminal 'Removed: nothing of Notebook (notebook) is left in JUNO'
  $holding = Invoke-Ubuntu 'root' @('/bin/sh', '-c', "grep -rlaF -- '$ToolKey' /var/lib/juno-runner || true")
  Test-That 'Nothing of the tool server, nor its key, stays once it is removed (2.4 item 6)' ((Get-Store) -eq $empty -and $holding.Trim() -eq '') $holding

  # A plugin (Phase 2 Increment 2.5): its folder through the real folder picker, turned on by its number; it adds to the
  # model's instructions and denies a read that JUNO allows, and the screen names it; then it is removed.
  Copy-Item -LiteralPath (Join-Path $Root 'packages\runner\test\plugins\guard') -Destination (Join-Path $Desktop 'guard') -Recurse
  Invoke-Ubuntu 'juno-runner' @('/bin/sh', '-c', 'echo mine > /srv/juno-work/shop-site/private.txt') | Out-Null
  Send-Line '/install'
  Wait-Front 'Browse For Folder' '' | Out-Null
  Send-Keys 'guard'
  Send-Keys '{ENTER}'
  Wait-Terminal 'Guard (guard) 1.0.0 (plugin) is installed, and turned off.'
  $said = Read-Terminal
  Test-That 'A plugin says what it wants before it is on (2.5 item 1)' ($said.Contains('look at a tool call before it runs')) $said
  Send-Line '1'
  Wait-Terminal 'Guard (guard) is on in this project.'
  Send-Line '/new'
  Send-Line 'Read my private file'
  Wait-Terminal 'I may not read that file.'
  $said = Read-Terminal
  Test-That "A plugin's words and its denial are on the screen, with its name (2.5 items 2 to 4)" ($said.Contains("Plugin guard adds to the model's instructions:") -and $said.Contains('the plugin Guard (guard) denies it')) $said
  Test-That 'A denied call shows its file and the reason (2.9 item 7)' ($said -match 'read: \S*private\.txt\s+JUNO: denied \(') $said
  Send-Line '/extensions'
  Wait-Terminal '1. Guard (guard) 1.0.0 (plugin): on in shop-site'
  Send-Line '1'
  Wait-Terminal 'JUNO asks it as number 1 of 1 plugins'
  Send-Line '4'
  Wait-Terminal 'Remove Guard (guard) from JUNO, with all of its files here?'
  Send-Line '1'
  Wait-Terminal 'Removed: nothing of Guard (guard) is left in JUNO'
  Invoke-Ubuntu 'juno-runner' @('/usr/bin/rm', '/srv/juno-work/shop-site/private.txt') | Out-Null
  Test-That 'Nothing of the plugin stays once it is removed' ((Get-Store) -eq $empty)

  # A system (Phase 2 Increment 2.6): one folder with an agent, two skills and a document of over 24,000 words. It is
  # installed, turned on, upgraded and removed once, by numbers. The document does not fit the small model, and JUNO names
  # the one it fits; there the model gets the whole of it and goes on by itself.
  $Night = Join-Path $Desktop 'night-watch'
  Copy-Item -LiteralPath (Join-Path $Root 'packages\runner\test\systems\night-watch') -Destination $Night -Recurse
  $rules = 1..2000 | ForEach-Object { "Rule ${_}: at hour $($_ % 24) the keeper looks at the light again." }
  [IO.File]::WriteAllText((Join-Path $Night 'handbook.md'), (($rules -join "`n") + "`nThe last rule: the light never goes out.`n"), $Utf8)
  Send-Line '/install'
  Wait-Front 'Browse For Folder' '' | Out-Null
  Send-Keys 'night-watch'
  Send-Keys '{ENTER}'
  Wait-Terminal 'Night watch (night-watch) 1.0.0 (system) is installed, and turned off.'
  Wait-Terminal 'It brings Night keeper (night-keeper) 1.0.0 (agent).'
  Wait-Terminal "Not active yet: The keeper's memory."
  Test-That 'A system is installed as one: its parts, its document and what is not active yet are listed (2.6 items 1, 5)' $true
  Send-Line '1'
  Wait-Terminal 'Night watch (night-watch) is on in this project.'
  Send-Line '/new'
  Send-Line '/model 1'
  Send-Line 'What does the handbook say of the light?'
  Wait-Terminal 'I could not get the handbook.'
  $said = Read-Terminal
  Test-That 'A document that does not fit the model is not used, not even in part, and JUNO names the model it fits (2.6 item 2)' ($said.Contains("Reference document The keeper's handbook 2.0.0 is not used, not even in part") -and $said.Contains('It fits: open/groq/model-b.')) $said
  Send-Line '/model 2'
  Wait-Terminal 'This session now runs on '
  Send-Line 'Look in the handbook again'
  Wait-Terminal 'The handbook says: The last rule: the light never goes out.'
  Test-That 'On a model with room it is given whole, and the model goes on by itself (2.6 item 2)' ((Read-Terminal).Contains('JUNO gives open/groq/model-b the whole of it')) (Read-Terminal)
  $file = Join-Path $Night 'system.jsonc'
  [IO.File]::WriteAllText($file, [IO.File]::ReadAllText($file).Replace('"version": "2.0.0"', '"version": "2.1.0"'), $Utf8)
  $file = Join-Path $Night 'juno-package.jsonc'
  [IO.File]::WriteAllText($file, [IO.File]::ReadAllText($file).Replace('"version": "1.0.0"', '"version": "1.1.0"'), $Utf8)
  Send-Line '/install'
  Wait-Front 'Browse For Folder' '' | Out-Null
  Send-Keys 'night-watch'
  Send-Keys '{ENTER}'
  Wait-Terminal 'Night watch (night-watch) went from version 1.0.0 to 1.1.0.'
  Wait-Terminal "The keeper's handbook (handbook) (document): 2.0.0 to 2.1.0"
  Send-Line '/extensions'
  Wait-Terminal '1. Night watch (night-watch) 1.1.0 (system): on in shop-site'
  Test-That 'A new version of a system says what changed and stays on where it was on (2.6 item 4)' $true
  Send-Line '1'
  Wait-Terminal '5. remove it'
  Send-Line '5'
  Wait-Terminal 'Remove Night watch (night-watch) from JUNO, with all of its files here?'
  Send-Line '1'
  Wait-Terminal 'Removed: nothing of Night watch (night-watch) is left in JUNO'
  Test-That 'Nothing of the system stays once it is removed' ((Get-Store) -eq $empty)

  # /agent (Phase 2 Increment 2.3): an agent's folder through the real folder picker, then a session as it, by numbers.
  $Agent = Join-Path $Desktop 'note-keeper'
  New-Item -ItemType Directory -Path $Agent | Out-Null
  [IO.File]::WriteAllText((Join-Path $Agent 'juno-package.jsonc'), '{ "format": 1, "name": "note-keeper", "title": "Note keeper", "kind": "agent", "version": "1.0.0" }', $Utf8)
  [IO.File]::WriteAllText((Join-Path $Agent 'agent.jsonc'), '{ "role": "Keeps your notes", "tools": ["Read"] }', $Utf8)
  [IO.File]::WriteAllText((Join-Path $Agent 'agent.md'), "Read the notes, then answer.`n", $Utf8)
  Send-Line '/agent'
  Wait-Terminal 'No agent is on in this project.'
  Send-Line '/install'
  Wait-Front 'Browse For Folder' '' | Out-Null
  Send-Keys 'note-keeper'
  Send-Keys '{ENTER}'
  Wait-Terminal 'Note keeper (note-keeper) 1.0.0 (agent) is installed, and turned off.'
  Wait-Terminal 'It wants to: use the tool Read'
  Test-That 'An agent says what it wants before it is on (2.3 item 1)' $true
  # He does not turn on 1.0.0. A newer version takes its place and he turns that one on, so going back later must not run
  # 1.0.0 (Increment 2.8 item 1, D-653).
  Send-Line ''
  $file = Join-Path $Agent 'juno-package.jsonc'
  [IO.File]::WriteAllText($file, [IO.File]::ReadAllText($file).Replace('"version": "1.0.0"', '"version": "1.1.0"'), $Utf8)
  Send-Line '/install'
  Wait-Front 'Browse For Folder' '' | Out-Null
  Send-Keys 'note-keeper'
  Send-Keys '{ENTER}'
  Wait-Terminal 'Note keeper (note-keeper) went from version 1.0.0 to 1.1.0.'
  Send-Line '1'
  Wait-Terminal 'Note keeper (note-keeper) is on in this project.'
  Send-Line '/agent'
  Wait-Terminal '1. Note keeper (note-keeper): Keeps your notes'
  Send-Line '1'
  Wait-Terminal 'It works as the agent Note keeper (note-keeper) 1.1.0.'
  Test-That '/agent starts a session as the agent he picks by its number (2.3 item 2)' $true
  Send-Line '/extensions'
  Wait-Terminal '1. Note keeper (note-keeper) 1.1.0 (agent): on in shop-site'
  Send-Line '1'
  Wait-Terminal '4. go back to version 1.0.0, which you never turned on: it will be off until you do'
  Send-Line '4'
  Wait-Terminal 'You never turned that version on, so it is off and nothing of it runs.'
  Wait-Terminal 'Note keeper (note-keeper) 1.0.0 (agent): off'
  Wait-Terminal '2. turn it on in every project Type a number, or press Enter to go back.'
  $said = Read-Terminal
  Test-That 'Going back to a version he never turned on leaves it off, shows what it is and offers to turn it on (2.8 item 1)' ($said.LastIndexOf('1. turn it on in this project') -gt $said.IndexOf('Note keeper (note-keeper) 1.0.0 (agent): off')) $said
  Send-Line ''
  Wait-Terminal '1. Note keeper (note-keeper) 1.0.0 (agent): off'
  Send-Line '1'
  Wait-Terminal '3. remove it'
  Send-Line '3'
  Wait-Terminal 'Remove Note keeper (note-keeper) from JUNO, with all of its files here?'
  Send-Line '1'
  Wait-Terminal 'Removed: nothing of Note keeper (note-keeper) is left in JUNO'
  Test-That 'Nothing of the agent stays once it is removed' ((Get-Store) -eq $empty)
  Send-Line '/quit'
  Wait-Gone "JUNO's window"
  Test-That "/quit closes JUNO's window, and its Windows side ends (item 1)" $true

  # -------------------------------------------------------------------------------------------------------------------
  # 5. The shortcut again: the last project opens; /renew cancelled changes nothing; /trust gives another level.
  Invoke-Item -LiteralPath (Join-Path ([Environment]::GetFolderPath('Programs')) 'JUNO.lnk')
  Wait-Terminal 'JUNO, project shop-site (edit)'
  Send-Line '/renew'
  Wait-Front 'JUNO: do you approve this?' "Renew project shop-site's grant" | Out-Null
  Send-Keys '{ENTER}'
  Wait-Terminal 'You chose Cancel, so nothing was approved and nothing changed.'
  Test-That "/renew: Enter in the approval window never approves, and JUNO's window says so (item 1)" $true
  Send-Line '/trust read'
  Wait-Front 'JUNO: do you approve this?' 'Trust level: read' | Out-Null
  Send-Keys '{TAB}'
  Send-Keys ' '
  Invoke-Part (Wait-KeyWindow 'access your private key') 'OkButton'
  Wait-Terminal 'Done: project shop-site is at trust level "read".'
  Test-That '/trust with his approval changes the level (item 1)' $true
  Send-Line '/quit'
  Wait-Gone "JUNO's window"

  # -------------------------------------------------------------------------------------------------------------------
  # 6. JUNO cannot start: the shortcut says so in a window in front, which names the log, and never ends silently.
  Invoke-Ubuntu 'root' @('/usr/bin/mv', '/usr/local/bin/juno', '/usr/local/bin/juno.away') | Out-Null
  Invoke-Item -LiteralPath $link
  Wait-Front 'JUNO did not start' $JunoLog | Out-Null
  Send-Keys '{ENTER}'
  Wait-Until "JUNO's Windows side has ended" { return (Get-Helpers).Count -eq 0 } | Out-Null
  Invoke-Ubuntu 'root' @('/usr/bin/mv', '/usr/local/bin/juno.away', '/usr/local/bin/juno') | Out-Null
  Test-That 'When JUNO cannot start, a window in front says so in plain words and names the log, which holds it (item 1)' ([IO.File]::ReadAllText($JunoLog).Contains('JUNO did not start'))
  Write-Output "$Passed checks passed in $([int]$Clock.Elapsed.TotalSeconds) s: JUNO works on Windows from end to end."
  exit 0
} catch {
  Write-Output "$($_.Exception.Message)" "$($_.ScriptStackTrace)"
  Write-Screen $Work
  if (Test-Path -LiteralPath $JunoLog) { Write-Output 'juno.log:' ([IO.File]::ReadAllText($JunoLog)) }
  Get-Helpers | ForEach-Object { Write-Output "running: $($_.CommandLine)" }
  try { Write-Output "the service's log:" (Invoke-Ubuntu 'root' @('/usr/bin/tail', '-n', '40', '/var/lib/juno-runner/service.log')) } catch { }
  if ($env:JUNO_E2E_SHOTS) { Copy-Item -LiteralPath (Join-Path $Work 'screen.png') -Destination $env:JUNO_E2E_SHOTS -ErrorAction SilentlyContinue }
  Write-Output "$Passed checks passed before the one that failed."
  exit 1
}
