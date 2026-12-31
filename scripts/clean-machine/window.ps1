# JUNO in a real Windows window, from the first line he pastes to its last word (Phase 3A Increment 3A.8; D-598, D-740).
# CI's verify-windows-app job runs it with powershell.exe 5.1. Nothing is answered by a script and nothing of Windows' is
# stood in for: JUNO Setup is started as he starts it, JUNO is opened from its place on the desktop, in its own window
# (Phase 3B, D-1021), and in a terminal by its command; hand.ps1 types into
# the windows that are really in front and answers Windows' own window about JUNO's key. What a real task needs (Claude,
# a model) is drive.mjs's; no AI is asked anything here.
#
#   window.ps1 <folder made by tools/pack.mjs>
#
# Each check names what it proves; the run ends at the first step that fails, since each builds on the one before.
param([string]$Pack)
$ErrorActionPreference = 'Stop'
if ($PSVersionTable.PSVersion.Major -ne 5) { throw "window.ps1 must run under Windows PowerShell 5.1 (powershell.exe), not $($PSVersionTable.PSVersion)" }
$Clock = [Diagnostics.Stopwatch]::StartNew()
. (Join-Path $PSScriptRoot 'hand.ps1')
$Utf8 = New-Object System.Text.UTF8Encoding $false
$Juno = Join-Path $env:LOCALAPPDATA 'JUNO'
$Desktop = [Environment]::GetFolderPath('Desktop')
$Passed = 0
function Test-That([string]$proves, [bool]$ok, [string]$detail = '') {
  if (-not $ok) { throw "FAIL $proves`n     $detail" }
  $script:Passed++
  Write-Output "ok   $proves" | Out-Host
}
# His yes in JUNO's window, then in Windows' own.
function Approve-Here {
  Wait-Terminal 'Type yes to approve it'
  Send-Line 'yes'
  Invoke-Part (Wait-KeyWindow 'access your private key') 'OkButton'
}

# JUNO's own windows on the screen, one for each program that shows one.
function Get-Apps { return @(Get-Process -Name 'juno-window' -ErrorAction SilentlyContinue | Where-Object { $_.MainWindowHandle -ne [IntPtr]::Zero }) }
# The window of a start stays over JUNO's own until that one has something to show (D-788): waited for until it has gone.
function Wait-App { return Wait-Until "JUNO's own window, alone and in front" { $apps = Get-Apps; if (@($apps).Count -eq 1) { $apps | Where-Object { $_.MainWindowHandle -eq [Eyes]::Front() -and (Get-CimInstance Win32_Process -Filter "ProcessId = $($_.Id)").CommandLine -like '* --page*' } } } }
function Close-App($app) {
  $app.CloseMainWindow() | Out-Null
  Wait-Until "JUNO's own window is gone" { @(Get-Process -Name 'juno-window' -ErrorAction SilentlyContinue).Count -eq 0 } | Out-Null
}
# JUNO in a terminal, by its command.
function Open-Juno { Open-Terminal { Start-Process -FilePath (Join-Path $Juno 'bin\juno.cmd') } }

try {
  # Windows 11 opens a command in Windows Terminal; a Windows Server is told to.
  # https://learn.microsoft.com/en-us/windows/terminal/install#set-your-default-terminal-application
  $startup = 'HKCU:\Console\%%Startup'
  if (-not (Test-Path -LiteralPath $startup)) { New-Item -Path $startup -Force | Out-Null }
  New-ItemProperty -LiteralPath $startup -Name 'DelegationConsole' -Value '{2EACA947-7F5F-4CFA-BA87-8F7FBEEFBE69}' -Force | Out-Null
  New-ItemProperty -LiteralPath $startup -Name 'DelegationTerminal' -Value '{E12CFF52-A866-4C77-9A90-F570A7AA2C6B}' -Force | Out-Null

  # A project on the desktop, in a folder with a space and a Persian name.
  $Shop = Join-Path $Desktop ('My ' + (-join [char[]](0x0641, 0x0631, 0x0648, 0x0634, 0x06AF, 0x0627, 0x0647)) + ' shop')
  New-Item -ItemType Directory -Path $Shop | Out-Null
  [IO.File]::WriteAllText((Join-Path $Shop 'notes.txt'), "red`n", $Utf8)

  # -------------------------------------------------------------------------------------------------------------------
  # 1. JUNO Setup: one line, one yes, one answer to Windows; then JUNO is open in its own window, and no terminal is left.
  # An installed JUNO that is opened looks for another at the public address, and that one is not this run's: it would be
  # put in place at a later open here (drive.mjs turns it off the same way).
  New-Item -ItemType Directory -Force -Path (Join-Path $Juno 'settings') | Out-Null
  [IO.File]::WriteAllText((Join-Path $Juno 'settings\operator.jsonc'), '{"schema":1,"parameters":{"update.automatic":false}}', $Utf8)
  $env:JUNO_SETUP_FROM = 'file:///' + ($Pack -replace '\\', '/')
  $setup = Join-Path $env:TEMP 'juno.cmd'
  Copy-Item -LiteralPath (Join-Path $Pack 'juno-setup.cmd') -Destination $setup
  Open-Terminal { Start-Process -FilePath $setup }
  Wait-Terminal 'Type yes for JUNO with Claude, no for JUNO without it' $InstallSeconds
  $said = Read-Terminal
  Test-That "Setup says before it installs what Microsoft's sandbox sends, and that nobody can switch it off (the ruling on D-705)" ($said.Contains('It sends Microsoft four events about itself') -and $said.Contains('neither you nor JUNO can switch them off') -and -not (Test-Path -LiteralPath (Join-Path $Juno 'app'))) $said
  Send-Line 'no'
  $window = Wait-KeyWindow 'create a cryptographic key'
  $box = (Get-Part $window 'CheckBoxField_2').GetCurrentPattern([System.Windows.Automation.TogglePattern]::Pattern)
  if ($box.Current.ToggleState -eq 'On') { $box.Toggle() }
  Invoke-Part $window 'OkButton'
  Wait-Terminal 'JUNO is set up.' $InstallSeconds
  $app = Wait-App
  Wait-Closed
  $link = Join-Path $Desktop 'JUNO.lnk'
  Test-That "Setup asks one question and Windows one, then opens JUNO, which stands on the desktop (P3A-R3)" (Test-Path -LiteralPath $link)
  # Somewhere else in front, and then the same click again.
  Start-Process -FilePath 'notepad.exe'
  Wait-Until 'another program is in front' { [Eyes]::Front() -ne $app.MainWindowHandle } | Out-Null
  $terminals = Get-Terminals
  Invoke-Item -LiteralPath $link
  Wait-Until 'the window that was open, in front again' { [Eyes]::Front() -eq $app.MainWindowHandle } | Out-Null
  Test-That 'A click on the desktop brings the open window to the front, and opens no second one and no terminal (D-1021)' (@(Get-Apps).Count -eq 1 -and @(Compare-Object $terminals (Get-Terminals)).Count -eq 0)
  Close-App $app
  Invoke-Item -LiteralPath $link
  Close-App (Wait-App)
  Test-That 'JUNO opens again with one click (NS-9)' $true
  Open-Juno
  Wait-Terminal 'No projects yet. Type /add to add one'
  Test-That 'JUNO in a terminal opens with no model and points to /keys' (Read-Terminal).Contains('Type /keys to add') (Read-Terminal)
  Send-Line '/quit'
  Wait-Closed

  # -------------------------------------------------------------------------------------------------------------------
  # 2. In a terminal: a project is added where it lies, its path pasted, and approved in Windows' own window.
  Open-Juno
  Wait-Terminal 'No projects yet. Type /add to add one'
  Send-Line '/add'
  Wait-Terminal 'Which folder should JUNO work on?'
  Send-Line ''
  Wait-Terminal 'You named none, so nothing changed.'
  Test-That 'Enter goes back, and nothing is added' $true
  Send-Line '/add'
  Wait-Terminal 'Which folder should JUNO work on?'
  Send-Pasted $Shop
  Wait-Terminal 'without asking you?'
  Send-Line '2'
  Approve-Here
  Wait-Terminal 'at trust level "edit".'
  Wait-Terminal 'JUNO, project my-shop (edit) at'
  Test-That "/add with a pasted path, a number, a yes and Windows' own window opens the project where it lies (P3A-R3)" (Test-Path -LiteralPath (Join-Path $Shop 'notes.txt')) (Read-Terminal)

  # -------------------------------------------------------------------------------------------------------------------
  # 3. In the project: another trust level, and a skill from a folder.
  Send-Line '/trust read'
  Approve-Here
  Wait-Terminal 'project my-shop is at trust level "read".'
  Test-That '/trust is approved the same way (D-732)' $true
  Send-Line '/install'
  Wait-Terminal 'Which folder is the skill or package in?'
  Send-Pasted ([IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..\..\packages\runner\test\skills\count-words')))
  Wait-Terminal 'is installed, and turned off.'
  Send-Line '1'
  Wait-Terminal 'is on in this project.'
  Test-That '/install with a pasted path installs a skill, and a number turns it on (2.1 items 2, 3)' $true
  Send-Line '/quit'
  Wait-Closed

  # -------------------------------------------------------------------------------------------------------------------
  # 4. JUNO opens again on the project he worked in; then it goes, from the same window he would use.
  Open-Juno
  Wait-Terminal 'JUNO, project my-shop (read) at'
  Test-That 'JUNO opens on the last project (D-576)' $true
  Send-Line '/quit'
  Wait-Closed
  # Windows' list of apps starts exactly this.
  $listed = (Get-ItemProperty -LiteralPath 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall\JUNO').UninstallString
  Test-That "Windows' list of apps knows how to take JUNO away (D-733)" ($listed -eq "`"$(Join-Path $Juno 'bin\juno.cmd')`" uninstall") $listed
  Open-Terminal { Start-Process -FilePath (Join-Path $Juno 'bin\juno.cmd') -ArgumentList 'uninstall' }
  Wait-Terminal 'Type keep to keep your JUNO history'
  Send-Line 'all'
  Wait-Closed
  Wait-Until 'JUNO is gone' { -not (Test-Path -LiteralPath $Juno) } | Out-Null
  Test-That 'The uninstall leaves nothing of JUNO, and the project as it was' (-not (Test-Path -LiteralPath $link) -and [IO.File]::ReadAllText((Join-Path $Shop 'notes.txt')) -eq "red`n" -and @(Get-ChildItem -LiteralPath $Shop -Force).Count -eq 1)
  Write-Output "$Passed passed"
} catch {
  Write-Output $_.Exception.Message
  Write-Screen $env:TEMP
  $log = Join-Path $Juno 'state\service.log'
  if (Test-Path -LiteralPath $log) { Get-Content -LiteralPath $log -Tail 40 }
  exit 1
}
exit 0
