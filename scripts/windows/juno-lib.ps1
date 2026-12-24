# JUNO for Windows: what the JUNO app (juno-app.ps1) and JUNO Setup (juno-setup.ps1) share (Phase 1 Increment 1.12;
# D-573 to D-579). Dot-sourced, never run alone. Runs on Windows PowerShell 5.1 (the JUNO shortcut's) and 7.
#
#   - Invoke-Juno: JUNO's own command in WSL, as juno-runner (or root for Setup), with bytes in and out through wsl.exe's
#     standard input and output. WSL never mounts a Windows drive (D-178): files cross only this way.
#   - The windows the operator sees: a progress window, problems, a folder picker, the trust levels, a yes/no; each
#     opens in front of everything, with the focus (D-593).
#   - How the operator approves (approval.method, D-584): Windows Hello, or the device method (D-585).
#   - Windows Hello (D-573): a key Windows holds, made and used through Windows' KeyCredentialManager
#     (https://learn.microsoft.com/en-us/windows/apps/develop/security/windows-hello), turned into an OpenSSH SSHSIG
#     signature that JUNO's service (and ssh-keygen -Y verify) checks. The key never leaves Windows; only its public half
#     and each signature cross into WSL.
#   - The device method (D-585), for a PC without Windows Hello: an RSA key in Windows' own key store (CNG, Microsoft
#     Software Key Storage Provider), made for this Windows account, not exportable, and protected so that Windows itself
#     asks before a program uses it; behind JUNO's own approval window (juno-approve.ps1). Its public half and its
#     signatures cross into WSL, nothing else.
#
# For tests (CI runs these scripts under pwsh on Linux, D-579): JUNO_WSL, JUNO_GIT and JUNO_DISTRO name stand-ins for
# wsl.exe, git and the distribution; JUNO_UI_SCRIPT names a JSON file of the operator's answers and JUNO_UI_LOG a file
# that receives every window's words instead of the screen; JUNO_HELLO_FAKE names an RSA key (.NET XML) standing in for
# Windows Hello, JUNO_HELLO_FAKE_ANSWER (ok, cancel, or missing: this PC has no Windows Hello) the operator's gesture and
# JUNO_HELLO_FAKE_LOG a file that gets one line per gesture; JUNO_DEVICE_FAKE, JUNO_DEVICE_FAKE_ANSWER (ok or cancel) and
# JUNO_DEVICE_FAKE_LOG are the same for the device key and Windows' own question about it; JUNO_STATE_DIR is the folder of
# the app's own state (default %LOCALAPPDATA%\JUNO).

$ErrorActionPreference = 'Stop'

function Get-Setting([string]$name, [string]$default) {
  $value = [Environment]::GetEnvironmentVariable($name)
  if ([string]::IsNullOrEmpty($value)) { return $default }
  return $value
}

$script:Distro = Get-Setting 'JUNO_DISTRO' 'Ubuntu-24.04'
$script:Wsl = Get-Setting 'JUNO_WSL' 'wsl.exe'
$script:Git = Get-Setting 'JUNO_GIT' 'git'
$script:UiScript = Get-Setting 'JUNO_UI_SCRIPT' ''
$script:UiLog = Get-Setting 'JUNO_UI_LOG' ''
$script:StateDir = Get-Setting 'JUNO_STATE_DIR' $(if ($env:LOCALAPPDATA) { Join-Path $env:LOCALAPPDATA 'JUNO' } else { Join-Path $HOME '.juno-windows' })

# ---------------------------------------------------------------------------------------------------------------------
# Programs: started with an argument list, never a command line built from text (CLAUDE.md rule 8). The one way a list
# becomes a Windows command line is juno-start.ps1's (D-580): New-StartInfo, Invoke-Program, Invoke-Inherited.

. (Join-Path $PSScriptRoot 'juno-start.ps1')

# JUNO's own command in WSL as its service account, in the projects folder: the arguments every call starts with.
$script:JunoCall = @('-d', $script:Distro, '-u', 'juno-runner', '--cd', '/srv/juno-work', '--exec', '/usr/local/bin/juno')

# The same, as an account (juno-runner unless named).
function Invoke-Juno([string[]]$arguments, [string]$User = 'juno-runner', [string]$InputFile = '', [string]$InputText = $null, [string]$OutputFile = '') {
  $all = @('-d', $script:Distro, '-u', $User, '--cd', '/srv/juno-work', '--exec', '/usr/local/bin/juno') + $arguments
  return Invoke-Program $script:Wsl $all -InputFile $InputFile -InputText $InputText -OutputFile $OutputFile
}

# Any program in WSL as an account (Setup's steps as root).
function Invoke-InWsl([string]$User, [string[]]$arguments, [string]$InputFile = '', [string]$InputText = $null) {
  $all = @('-d', $script:Distro, '-u', $User, '--exec') + $arguments
  return Invoke-Program $script:Wsl $all -InputFile $InputFile -InputText $InputText
}

function Invoke-Git([string[]]$arguments, [string]$OutputFile = '', [string]$InputText = $null) {
  return Invoke-Program $script:Git (@('-c', 'core.hooksPath=NUL', '-c', 'commit.gpgsign=false') + $arguments) -OutputFile $OutputFile -InputText $InputText
}

# THE words for a refusal from JUNO's side: its own words, else the exit code.
function Get-Said($ran) {
  $said = ($ran.Err + "`n" + $ran.Out).Trim()
  if ($said -eq '') { return "exit code $($ran.Code)" }
  return $said
}

# A program's output read as JSON; null when it is not JSON.
function Get-Json($ran) {
  try { return ($ran.Out.Trim() | ConvertFrom-Json) } catch { return $null }
}

function New-ScratchFolder {
  $folder = Join-Path ([IO.Path]::GetTempPath()) ('juno-' + [Guid]::NewGuid().ToString('N'))
  New-Item -ItemType Directory -Path $folder | Out-Null
  return $folder
}

# ---------------------------------------------------------------------------------------------------------------------
# The log: every problem, and what went wrong behind it, with its time. No key, password or login is ever written there.

function Get-LogFile { return (Join-Path $script:StateDir 'juno.log') }

function Write-JunoLog([string]$text) {
  try {
    if (-not (Test-Path -LiteralPath $script:StateDir)) { New-Item -ItemType Directory -Path $script:StateDir | Out-Null }
    $clean = $text -replace '://[^/\s@]+@', '://'
    [IO.File]::AppendAllText((Get-LogFile), "$(Get-Date -Format 'yyyy-MM-dd HH:mm:ss') $clean`r`n", $script:Utf8)
  } catch { }
}

# ---------------------------------------------------------------------------------------------------------------------
# The windows the operator sees. Under test (JUNO_UI_SCRIPT) the answers come from the script's file and every window's
# words go to JUNO_UI_LOG; otherwise Windows Forms.

$script:Answers = $null
if ($script:UiScript -ne '') { $script:Answers = (Get-Content -LiteralPath $script:UiScript -Raw) | ConvertFrom-Json }
else {
  Add-Type -AssemblyName System.Windows.Forms
  Add-Type -AssemblyName System.Drawing
  [System.Windows.Forms.Application]::EnableVisualStyles()
}

function Write-UiLog([string]$kind, [string]$text) {
  if ($script:UiLog -ne '') { [IO.File]::AppendAllText($script:UiLog, "${kind}: $text`n", $script:Utf8) }
}

function Get-Answer([string]$name) {
  if ($null -eq $script:Answers) { return $null }
  $property = $script:Answers.PSObject.Properties[$name]
  if ($null -eq $property) { return $null }
  return $property.Value
}

# THE way a window of JUNO's comes to the front with the focus (D-593). Windows lets only the program that received the
# last input take the foreground, and /add was typed into the terminal, another program: an empty mouse event of this
# program's own makes it that one (https://learn.microsoft.com/en-us/windows/win32/api/winuser/nf-winuser-setforegroundwindow).
function Set-Front($form) {
  if ($null -eq ('JunoFront' -as [type])) {
    Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
public static class JunoFront {
  [StructLayout(LayoutKind.Sequential)] struct MouseInput { public int dx, dy; public uint data, flags, time; public IntPtr extra; }
  [StructLayout(LayoutKind.Sequential)] struct Input { public uint type; public MouseInput mouse; }
  [DllImport("user32.dll", SetLastError = true)] static extern uint SendInput(uint count, Input[] inputs, int size);
  [DllImport("user32.dll")] static extern bool SetForegroundWindow(IntPtr window);
  public static void Take(IntPtr window) {
    SendInput(1, new Input[1], Marshal.SizeOf(typeof(Input)));
    SetForegroundWindow(window);
  }
  // Lets the next window that opens, whatever program's it is, take the front from this one (ASFW_ANY).
  [DllImport("user32.dll")] static extern bool AllowSetForegroundWindow(int process);
  public static void Give() { AllowSetForegroundWindow(-1); }
}
'@
  }
  [JunoFront]::Take($form.Handle)
  $form.Activate()
}

# The window every message, question and folder picker belongs to: in front of everything, nothing to see of its own.
function New-FrontOwner {
  $form = New-Object System.Windows.Forms.Form
  $form.Text = 'JUNO'; $form.FormBorderStyle = 'None'; $form.StartPosition = 'CenterScreen'
  $form.Width = 1; $form.Height = 1; $form.Opacity = 0; $form.TopMost = $true
  $form.Show()
  Set-Front $form
  [System.Windows.Forms.Application]::DoEvents()
  return $form
}

function Show-Message([string]$title, [string]$text, [string]$buttons, [string]$icon) {
  $owner = New-FrontOwner
  try { return [System.Windows.Forms.MessageBox]::Show($owner, $text, $title, $buttons, $icon) } finally { $owner.Dispose() }
}

function Show-Info([string]$title, [string]$text) {
  if ($null -ne $script:Answers) { Write-UiLog 'info' "$title | $text"; return }
  Show-Message $title $text 'OK' 'Information' | Out-Null
}

# Every problem shown is in the log too, and its window says where.
function Show-Problem([string]$title, [string]$text) {
  Write-JunoLog "${title}: $text"
  $words = if ($text.Contains((Get-LogFile))) { $text } else { "$text`n`nThis is also written in $(Get-LogFile)." }
  if ($null -ne $script:Answers) { Write-UiLog 'problem' "$title | $words"; return }
  Show-Message $title $words 'OK' 'Warning' | Out-Null
}

function Confirm-Step([string]$title, [string]$text, [string]$answerName) {
  if ($null -ne $script:Answers) {
    Write-UiLog 'confirm' "$title | $text"
    return ((Get-Answer $answerName) -eq $true)
  }
  return ((Show-Message $title $text 'YesNo' 'Question') -eq 'Yes')
}

# A Windows folder picker; the folder, or $null when he cancels.
function Select-Folder([string]$text) {
  if ($null -ne $script:Answers) { Write-UiLog 'folder' $text; return (Get-Answer 'folder') }
  $dialog = New-Object System.Windows.Forms.FolderBrowserDialog
  $dialog.Description = $text
  $dialog.ShowNewFolderButton = $false
  $owner = New-FrontOwner
  try { if ($dialog.ShowDialog($owner) -eq 'OK') { return $dialog.SelectedPath } } finally { $dialog.Dispose(); $owner.Dispose() }
  return $null
}

# A Windows file picker for one zip file; the file, or $null when he cancels.
function Select-ZipFile([string]$text) {
  if ($null -ne $script:Answers) { Write-UiLog 'zip' $text; return (Get-Answer 'zip') }
  $dialog = New-Object System.Windows.Forms.OpenFileDialog
  $dialog.Title = $text
  $dialog.Filter = 'Zip files (*.zip)|*.zip'
  $owner = New-FrontOwner
  try { if ($dialog.ShowDialog($owner) -eq 'OK') { return $dialog.FileName } } finally { $dialog.Dispose(); $owner.Dispose() }
  return $null
}

# The trust levels in plain words, one to choose; its name, or $null when he cancels.
function Select-Trust($levels, [string]$folder) {
  if ($null -ne $script:Answers) {
    foreach ($level in $levels) { Write-UiLog 'level' "$($level.name): $($level.says -join ' ')" }
    return (Get-Answer 'trust')
  }
  $form = New-Object System.Windows.Forms.Form
  $form.Text = 'JUNO: how much may JUNO do in this project?'
  $form.Width = 760; $form.Height = 560; $form.StartPosition = 'CenterScreen'; $form.TopMost = $true
  $panel = New-Object System.Windows.Forms.FlowLayoutPanel
  $panel.Dock = 'Fill'; $panel.FlowDirection = 'TopDown'; $panel.WrapContents = $false; $panel.AutoScroll = $true; $panel.Padding = 12
  $intro = New-Object System.Windows.Forms.Label
  $intro.Text = "$folder`n`nChoose a trust level. You approve it next; you can change it later (/trust in JUNO)."
  $intro.AutoSize = $true; $intro.MaximumSize = New-Object System.Drawing.Size 700, 0
  $panel.Controls.Add($intro)
  $buttons = @{}
  foreach ($level in $levels) {
    $radio = New-Object System.Windows.Forms.RadioButton
    $radio.Text = $level.name; $radio.AutoSize = $true
    $panel.Controls.Add($radio)
    # What it allows, in a label of its own: a radio button cuts long words off, a label shows every one (D-593).
    $says = New-Object System.Windows.Forms.Label
    $says.Text = ($level.says | ForEach-Object { "- $_" }) -join "`n"
    $says.UseMnemonic = $false; $says.AutoSize = $true; $says.MaximumSize = New-Object System.Drawing.Size 660, 0
    $says.Margin = New-Object System.Windows.Forms.Padding 20, 0, 0, 10
    $panel.Controls.Add($says)
    $buttons[$level.name] = $radio
    # The first level, the one that allows least, is chosen as the window opens and has the keyboard: the arrow keys
    # choose another, Enter is Next. (With none chosen, Enter would leave with no level at all.)
    if ($buttons.Count -eq 1) { $radio.Checked = $true; $first = $radio }
  }
  $ok = New-Object System.Windows.Forms.Button
  $ok.Text = 'Next'; $ok.DialogResult = 'OK'
  $panel.Controls.Add($ok)
  $form.Controls.Add($panel)
  $form.AcceptButton = $ok; $form.ActiveControl = $first
  $form.add_Shown({ param($sender) Set-Front $sender })
  if ($form.ShowDialog() -ne 'OK') { return $null }
  foreach ($name in $buttons.Keys) { if ($buttons[$name].Checked) { return $name } }
  return $null
}

# What stands before the words he approves: a grant at a trust level says what JUNO may do; any other says what it is.
function Get-ApprovalLead([string]$trust) { return $(if ($trust -ne '') { 'If you approve, JUNO may:' } else { 'What you approve:' }) }

# JUNO's approval window (D-585): the project, the action and the grant's plain words, Approve and Cancel. $true only when
# he chooses Approve. Cancel is the default and has the focus; Enter never approves, not even on the Approve button.
function New-ApprovalForm([string]$project, [string]$action, [string]$trust, [string[]]$says) {
  $form = New-Object System.Windows.Forms.Form
  $form.Text = 'JUNO: do you approve this?'
  $form.Width = 720; $form.Height = 560; $form.StartPosition = 'CenterScreen'; $form.TopMost = $true
  $form.MinimizeBox = $false; $form.MaximizeBox = $false
  $panel = New-Object System.Windows.Forms.FlowLayoutPanel
  $panel.Dock = 'Fill'; $panel.FlowDirection = 'TopDown'; $panel.WrapContents = $false; $panel.AutoScroll = $true; $panel.Padding = 16
  $lines = @("Project: $project", "Action: $action")
  if ($trust -ne '') { $lines += "Trust level: $trust" }
  $lines += "$(Get-ApprovalLead $trust)`n" + (($says | ForEach-Object { "  - $_" }) -join "`n")
  $lines += 'After Approve, Windows asks once more whether JUNO may use your key: choose Allow there. Cancel changes nothing.'
  foreach ($text in $lines) {
    $label = New-Object System.Windows.Forms.Label
    $label.Text = $text; $label.UseMnemonic = $false; $label.AutoSize = $true
    $label.MaximumSize = New-Object System.Drawing.Size 650, 0
    $label.Margin = New-Object System.Windows.Forms.Padding 0, 0, 0, 12
    $panel.Controls.Add($label)
  }
  $bar = New-Object System.Windows.Forms.FlowLayoutPanel
  $bar.Dock = 'Bottom'; $bar.FlowDirection = 'RightToLeft'; $bar.Height = 52; $bar.Padding = 8
  $cancel = New-Object System.Windows.Forms.Button
  $cancel.Name = 'Cancel'; $cancel.Text = 'Cancel'; $cancel.Width = 110; $cancel.Height = 32; $cancel.DialogResult = 'Cancel'; $cancel.TabIndex = 0
  $approve = New-Object System.Windows.Forms.Button
  $approve.Name = 'Approve'; $approve.Text = 'Approve'; $approve.Width = 110; $approve.Height = 32; $approve.DialogResult = 'OK'; $approve.TabIndex = 1
  # A focused button takes Enter as a click; here Enter is made an ordinary key for it, which a button ignores.
  $approve.add_PreviewKeyDown({ param($sender, $key) if ($key.KeyCode -eq [System.Windows.Forms.Keys]::Enter) { $key.IsInputKey = $true } })
  $bar.Controls.Add($cancel); $bar.Controls.Add($approve)
  $form.Controls.Add($panel); $form.Controls.Add($bar)
  $form.AcceptButton = $cancel; $form.CancelButton = $cancel; $form.ActiveControl = $cancel
  return $form
}
function Show-Approval([string]$project, [string]$action, [string]$trust, [string[]]$says) {
  if ($null -ne $script:Answers) {
    Write-UiLog 'approve' "Project: $project | Action: $action | $(if ($trust -ne '') { "Trust level: $trust | " })$($says -join ' ')"
    return ((Get-Answer 'approve') -eq $true)
  }
  $form = New-ApprovalForm $project $action $trust $says
  $form.add_Shown({ param($sender) Set-Front $sender })
  try { return ($form.ShowDialog() -eq 'OK') } finally { $form.Dispose() }
}

# A progress window (not a terminal of text) while a program runs, its seconds counting up; the program's result.
function Invoke-WithProgress([string]$title, [string]$program, [string[]]$arguments, [string]$InputFile = '') {
  if ($null -ne $script:Answers) {
    Write-UiLog 'progress' $title
    return (Invoke-Program $program $arguments -InputFile $InputFile)
  }
  $form = New-Object System.Windows.Forms.Form
  $form.Text = 'JUNO'; $form.Width = 460; $form.Height = 150; $form.StartPosition = 'CenterScreen'
  $form.FormBorderStyle = 'FixedDialog'; $form.ControlBox = $false; $form.TopMost = $true
  $label = New-Object System.Windows.Forms.Label
  $label.Text = $title; $label.Left = 16; $label.Top = 16; $label.Width = 410; $label.Height = 40
  $bar = New-Object System.Windows.Forms.ProgressBar
  $bar.Style = 'Marquee'; $bar.Left = 16; $bar.Top = 64; $bar.Width = 410
  $form.Controls.AddRange(@($label, $bar))
  $form.Show()
  Set-Front $form
  $start = New-StartInfo $program $arguments
  $start.RedirectStandardInput = $true
  $start.RedirectStandardOutput = $true
  $start.RedirectStandardError = $true
  $start.StandardOutputEncoding = $script:Utf8
  $start.StandardErrorEncoding = $script:Utf8
  $process = [Diagnostics.Process]::Start($start)
  $out = $process.StandardOutput.ReadToEndAsync()
  $errors = $process.StandardError.ReadToEndAsync()
  $source = $null
  $feeding = $null
  if ($InputFile -ne '') {
    $source = [IO.File]::OpenRead($InputFile)
    $feeding = $source.CopyToAsync($process.StandardInput.BaseStream)
  } else { $process.StandardInput.Close() }
  $watch = [Diagnostics.Stopwatch]::StartNew()
  # The window stays alive while the program runs: it is redrawn ten times a second.
  while (-not $process.WaitForExit(100)) {
    if ($null -ne $feeding -and $feeding.IsCompleted) {
      try { $process.StandardInput.Close() } catch { }
      $source.Dispose()
      $feeding = $null
    }
    $label.Text = "$title ($([int]$watch.Elapsed.TotalSeconds) s)"
    [System.Windows.Forms.Application]::DoEvents()
  }
  if ($null -ne $source) { $source.Dispose() }
  $process.WaitForExit()
  $form.Close()
  return @{ Code = $process.ExitCode; Out = $out.Result; Err = $errors.Result }
}

# ---------------------------------------------------------------------------------------------------------------------
# Windows Hello (D-573).

$script:HelloName = 'JUNO grant signing'
$script:HelloFake = Get-Setting 'JUNO_HELLO_FAKE' ''

function Write-HelloGesture([string]$what) {
  $log = Get-Setting 'JUNO_HELLO_FAKE_LOG' ''
  if ($log -ne '') { [IO.File]::AppendAllText($log, "$what`n", $script:Utf8) }
}

# The WinRT calls, through Windows PowerShell 5.1's WinRT support.
function Initialize-WinRt {
  if ($null -ne $script:AsTask) { return }
  Add-Type -AssemblyName System.Runtime.WindowsRuntime
  $null = [Windows.Security.Credentials.KeyCredentialManager, Windows.Security.Credentials, ContentType = WindowsRuntime]
  $null = [Windows.Security.Cryptography.Core.CryptographicPublicKeyBlobType, Windows.Security.Cryptography.Core, ContentType = WindowsRuntime]
  $script:AsTask = [System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object { $_.Name -eq 'AsTask' -and $_.GetParameters().Count -eq 1 -and $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation`1' } | Select-Object -First 1
}

function Wait-WinRt($operation, [Type]$type) {
  $task = $script:AsTask.MakeGenericMethod($type).Invoke($null, @($operation))
  $task.Wait(-1) | Out-Null
  return $task.Result
}

# The same for one that answers nothing.
function Wait-WinRtAction($action) {
  $asTask = [System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object { $_.Name -eq 'AsTask' -and $_.GetParameters().Count -eq 1 -and $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncAction' } | Select-Object -First 1
  $asTask.Invoke($null, @($action)).Wait(-1) | Out-Null
}

# Whether this PC has Windows Hello set up (D-584).
function Test-HelloReady {
  if ($script:HelloFake -ne '') { return ((Get-Setting 'JUNO_HELLO_FAKE_ANSWER' 'ok') -ne 'missing') }
  Initialize-WinRt
  return (Wait-WinRt ([Windows.Security.Credentials.KeyCredentialManager]::IsSupportedAsync()) ([bool]))
}

# The key Windows holds for JUNO: opened, or made when -Create is given and there is none. Each making and each
# signature asks for the operator's Windows Hello (PIN, fingerprint or face).
function Get-HelloCredential([switch]$Create) {
  if (-not (Test-HelloReady)) {
    throw 'Windows Hello is not set up on this PC: in Windows Settings, Accounts, Sign-in options, set up a PIN (Windows Hello), then run JUNO Setup again'
  }
  $opened = Wait-WinRt ([Windows.Security.Credentials.KeyCredentialManager]::OpenAsync($script:HelloName)) ([Windows.Security.Credentials.KeyCredentialRetrievalResult])
  if ($opened.Status -eq 'Success') { return $opened.Credential }
  if (-not $Create) { throw "JUNO's Windows Hello key is not on this PC ($($opened.Status)): run JUNO Setup again" }
  $made = Wait-WinRt ([Windows.Security.Credentials.KeyCredentialManager]::RequestCreateAsync($script:HelloName, [Windows.Security.Credentials.KeyCredentialCreationOption]::FailIfExists)) ([Windows.Security.Credentials.KeyCredentialRetrievalResult])
  if ($made.Status -ne 'Success') { throw "Windows Hello did not make JUNO's key ($($made.Status))" }
  return $made.Credential
}

# A public key as a BCRYPT_RSAKEY_BLOB: magic, bit length, exponent and modulus sizes, two zero sizes, then the exponent
# and the modulus, big-endian.
function ConvertTo-BcryptRsa($parameters) {
  $header = New-Object byte[] 24
  [BitConverter]::GetBytes([uint32]0x31415352).CopyTo($header, 0)
  [BitConverter]::GetBytes([uint32]($parameters.Modulus.Length * 8)).CopyTo($header, 4)
  [BitConverter]::GetBytes([uint32]$parameters.Exponent.Length).CopyTo($header, 8)
  [BitConverter]::GetBytes([uint32]$parameters.Modulus.Length).CopyTo($header, 12)
  return [byte[]]($header + $parameters.Exponent + $parameters.Modulus)
}

# The Hello key's public half as Windows gives it, a BCRYPT_RSAKEY_BLOB.
function Get-HelloPublicBcrypt([switch]$Create) {
  if ($script:HelloFake -ne '') {
    $rsa = Get-FakeHelloKey
    if ($Create) {
      $answer = Get-Setting 'JUNO_HELLO_FAKE_ANSWER' 'ok'
      Write-HelloGesture "create:$answer"
      if ($answer -ne 'ok') { throw "Windows Hello did not make JUNO's key (UserCanceled)" }
    }
    return ConvertTo-BcryptRsa $rsa.ExportParameters($false)
  }
  $credential = Get-HelloCredential -Create:$Create
  $buffer = $credential.RetrievePublicKey([Windows.Security.Cryptography.Core.CryptographicPublicKeyBlobType]::BCryptPublicKey)
  return [System.Runtime.InteropServices.WindowsRuntime.WindowsRuntimeBufferExtensions]::ToArray($buffer)
}

# RSASSA-PKCS1-v1_5 over SHA-256 by the Hello key, after the operator's gesture; $null when he cancels.
function Invoke-HelloSign([byte[]]$data) {
  if ($script:HelloFake -ne '') {
    $answer = Get-Setting 'JUNO_HELLO_FAKE_ANSWER' 'ok'
    Write-HelloGesture "sign:$answer"
    if ($answer -ne 'ok') { return $null }
    return (Get-FakeHelloKey).SignData($data, [Security.Cryptography.HashAlgorithmName]::SHA256, [Security.Cryptography.RSASignaturePadding]::Pkcs1)
  }
  $credential = Get-HelloCredential
  $buffer = [System.Runtime.InteropServices.WindowsRuntime.WindowsRuntimeBufferExtensions]::AsBuffer($data)
  $signed = Wait-WinRt ($credential.RequestSignAsync($buffer)) ([Windows.Security.Credentials.KeyCredentialOperationResult])
  if ($signed.Status -eq 'UserCanceled') { return $null }
  if ($signed.Status -ne 'Success') { throw "Windows Hello did not sign ($($signed.Status))" }
  return [System.Runtime.InteropServices.WindowsRuntime.WindowsRuntimeBufferExtensions]::ToArray($signed.Result)
}

# The stand-in key is RSA in .NET's XML form, which Windows PowerShell 5.1 (.NET Framework) and 7 both read (PEM is
# 7's only, D-580).
function Get-FakeHelloKey {
  return Read-FakeKey $script:HelloFake
}
function Read-FakeKey([string]$file) {
  $rsa = [Security.Cryptography.RSA]::Create()
  $rsa.FromXmlString((Get-Content -LiteralPath $file -Raw))
  return $rsa
}

# SSH wire encoding.
function ConvertTo-SshString([byte[]]$bytes) {
  $length = [BitConverter]::GetBytes([uint32]$bytes.Length)
  [Array]::Reverse($length)
  return [byte[]]($length + $bytes)
}
function ConvertTo-SshText([string]$text) { return ConvertTo-SshString $script:Utf8.GetBytes($text) }
function ConvertTo-SshMpint([byte[]]$bytes) {
  $start = 0
  while ($start -lt $bytes.Length - 1 -and $bytes[$start] -eq 0) { $start++ }
  [byte[]]$trimmed = $bytes[$start..($bytes.Length - 1)]
  if (($trimmed[0] -band 0x80) -ne 0) { $trimmed = [byte[]](@([byte]0) + $trimmed) }
  return ConvertTo-SshString $trimmed
}

# The ssh-rsa public key blob from a BCRYPT_RSAKEY_BLOB.
function ConvertFrom-BcryptRsa([byte[]]$blob) {
  if ([BitConverter]::ToUInt32($blob, 0) -ne 0x31415352) { throw 'Windows gave a public key that is not RSA' }
  $exponentLength = [BitConverter]::ToUInt32($blob, 8)
  $modulusLength = [BitConverter]::ToUInt32($blob, 12)
  [byte[]]$exponent = $blob[24..(24 + $exponentLength - 1)]
  [byte[]]$modulus = $blob[(24 + $exponentLength)..(24 + $exponentLength + $modulusLength - 1)]
  return [byte[]]((ConvertTo-SshText 'ssh-rsa') + (ConvertTo-SshMpint $exponent) + (ConvertTo-SshMpint $modulus))
}

# The OpenSSH public key line of the Hello key (Setup makes the key the first time, with one Hello gesture).
function Get-HelloPublicLine([switch]$Create) {
  $blob = ConvertFrom-BcryptRsa (Get-HelloPublicBcrypt -Create:$Create)
  return 'ssh-rsa ' + [Convert]::ToBase64String($blob) + ' JUNO Windows Hello'
}

# An SSHSIG signature (namespace juno-grant, SHA-512, rsa-sha2-256) of $message, as base64; $null when the operator
# cancels. $method (hello or device) names the key, whose public half is $publicBcrypt. The format is OpenSSH's
# PROTOCOL.sshsig; JUNO's service verifies it (packages/enforcement).
function New-Sshsig([byte[]]$message, [byte[]]$publicBcrypt, [string]$method) {
  $publicBlob = ConvertFrom-BcryptRsa $publicBcrypt
  $sha = [Security.Cryptography.SHA512]::Create()
  $hash = $sha.ComputeHash($message)
  $magic = $script:Utf8.GetBytes('SSHSIG')
  [byte[]]$signedData = $magic + (ConvertTo-SshText 'juno-grant') + (ConvertTo-SshText '') + (ConvertTo-SshText 'sha512') + (ConvertTo-SshString $hash)
  $signature = if ($method -eq 'device') { Invoke-DeviceSign $signedData } else { Invoke-HelloSign $signedData }
  if ($null -eq $signature) { return $null }
  $version = [byte[]](0, 0, 0, 1)
  [byte[]]$blob = $magic + $version + (ConvertTo-SshString $publicBlob) + (ConvertTo-SshText 'juno-grant') + (ConvertTo-SshText '') + (ConvertTo-SshText 'sha512') + (ConvertTo-SshString ([byte[]]((ConvertTo-SshText 'rsa-sha2-256') + (ConvertTo-SshString $signature))))
  return [Convert]::ToBase64String($blob)
}

# The Hello key's signature of $message; $null when the operator cancels.
function New-HelloSignature([byte[]]$message) {
  return New-Sshsig $message (Get-HelloPublicBcrypt) 'hello'
}

# ---------------------------------------------------------------------------------------------------------------------
# The device method (D-585): a key Windows holds for this account. Windows' own mechanism, with Windows Hello or without:
#   - the key lives in Windows' key store and is used in Windows' own protected process, never in this one
#     (https://learn.microsoft.com/en-us/windows/win32/seccng/key-storage-and-retrieval);
#   - CngExportPolicies.None: Windows refuses to export it
#     (https://learn.microsoft.com/en-us/dotnet/api/system.security.cryptography.cngexportpolicies);
#   - CngUIProtectionLevels.ProtectKey: Windows asks the operator the first time a process uses it, and a program that
#     asks Windows to stay silent is refused
#     (https://learn.microsoft.com/en-us/dotnet/api/system.security.cryptography.cnguiprotectionlevels).

$script:DeviceName = 'JUNO approvals'
$script:DeviceFake = Get-Setting 'JUNO_DEVICE_FAKE' ''

function Write-DeviceGesture([string]$what) {
  $log = Get-Setting 'JUNO_DEVICE_FAKE_LOG' ''
  if ($log -ne '') { [IO.File]::AppendAllText($log, "$what`n", $script:Utf8) }
}

# Whether JUNO's device key is already on this PC (Setup then has nothing to ask).
function Test-DeviceKeyMade {
  if ($script:DeviceFake -ne '') {
    $log = Get-Setting 'JUNO_DEVICE_FAKE_LOG' ''
    return ($log -ne '' -and (Test-Path -LiteralPath $log) -and @(Get-Content -LiteralPath $log) -contains 'create:ok')
  }
  try { $key = Get-DeviceKey; $key.Dispose(); return $true } catch { return $false }
}

# A small window of JUNO's that Windows' own question belongs to, so that it opens in front of the operator
# (https://learn.microsoft.com/en-us/windows/win32/seccng/key-storage-property-identifiers, NCRYPT_WINDOW_HANDLE_PROPERTY).
function Show-DeviceOwner {
  if ($null -ne $script:Answers) { return $null }
  $form = New-Object System.Windows.Forms.Form
  $form.Text = 'JUNO'; $form.Width = 420; $form.Height = 110; $form.ControlBox = $false
  # At the top of the screen and never "always on top": Windows' own window opens in the middle, and must be the one in
  # front, with nothing of JUNO's over it (D-593; seen on a real Windows by the end-to-end check, D-598).
  $area = [System.Windows.Forms.Screen]::PrimaryScreen.WorkingArea
  $form.StartPosition = 'Manual'
  $form.Location = New-Object System.Drawing.Point ($area.Left + [int](($area.Width - $form.Width) / 2)), $area.Top
  $label = New-Object System.Windows.Forms.Label
  $label.Text = 'Windows is asking you about JUNO''s key, in its own window.'; $label.Left = 16; $label.Top = 20; $label.Width = 380
  $form.Controls.Add($label)
  $form.Show(); Set-Front $form
  [System.Windows.Forms.Application]::DoEvents()
  # Windows' own window comes from another program, which may take the front only if the program in front lets it
  # (https://learn.microsoft.com/en-us/windows/win32/api/winuser/nf-winuser-allowsetforegroundwindow).
  [JunoFront]::Give()
  return $form
}

# Whether an error from Windows' key store is the operator's own no: "Access denied" (NTE_PERM), which is what Windows
# gives when he closes or cancels its window, or one of its two "cancelled" codes.
function Test-Declined($problem) {
  for ($e = $problem; $null -ne $e; $e = $e.InnerException) {
    if (@('80090010', '80090036', '800704C7') -contains ('{0:X8}' -f $e.HResult)) { return $true }
  }
  return $false
}

# JUNO's device key, opened, or made when -Create is given and there is none; $null when he cancels Windows' window. A
# key of that name that Windows would use without asking, or would export, is not JUNO's: it is never used, and Setup
# replaces it.
function Get-DeviceKey([switch]$Create) {
  Add-Type -AssemblyName System.Core
  $provider = [Security.Cryptography.CngProvider]::MicrosoftSoftwareKeyStorageProvider
  if ([Security.Cryptography.CngKey]::Exists($script:DeviceName, $provider)) {
    $key = [Security.Cryptography.CngKey]::Open($script:DeviceName, $provider)
    if ($key.UIPolicy.ProtectionLevel -ne 'None' -and $key.ExportPolicy -eq 'None' -and $key.Algorithm.Algorithm -eq 'RSA') { return $key }
    if (-not $Create) { $key.Dispose(); throw "the approval key on this PC is not one Windows protects, so JUNO does not use it: run JUNO Setup again" }
    $key.Delete()
  } elseif (-not $Create) { throw "JUNO's approval key is not on this PC: run JUNO Setup again" }
  $made = New-Object Security.Cryptography.CngKeyCreationParameters
  $made.Provider = $provider
  $made.ExportPolicy = [Security.Cryptography.CngExportPolicies]::None
  $made.KeyUsage = [Security.Cryptography.CngKeyUsages]::Signing
  $made.Parameters.Add((New-Object Security.Cryptography.CngProperty 'Length', ([BitConverter]::GetBytes(2048)), ([Security.Cryptography.CngPropertyOptions]::None)))
  $made.UIPolicy = New-Object Security.Cryptography.CngUIPolicy ([Security.Cryptography.CngUIProtectionLevels]::ProtectKey), $script:DeviceName, 'JUNO signs what you approved in its window'
  $owner = Show-DeviceOwner
  if ($null -ne $owner) { $made.ParentWindowHandle = $owner.Handle }
  try { return [Security.Cryptography.CngKey]::Create([Security.Cryptography.CngAlgorithm]::Rsa, $script:DeviceName, $made) }
  catch { if (Test-Declined $_.Exception) { return $null }; throw }
  finally { if ($null -ne $owner) { $owner.Dispose() } }
}

# Its public half; $null when he cancels the making. Reading it asks nothing of him.
function Get-DevicePublicBcrypt([switch]$Create) {
  if ($script:DeviceFake -ne '') {
    if ($Create -and -not (Test-DeviceKeyMade)) {
      $answer = Get-Setting 'JUNO_DEVICE_FAKE_ANSWER' 'ok'
      Write-DeviceGesture "create:$answer"
      if ($answer -ne 'ok') { return $null }
    }
    return ConvertTo-BcryptRsa (Read-FakeKey $script:DeviceFake).ExportParameters($false)
  }
  $key = Get-DeviceKey -Create:$Create
  if ($null -eq $key) { return $null }
  return ConvertTo-BcryptRsa (New-Object Security.Cryptography.RSACng $key).ExportParameters($false)
}

# RSASSA-PKCS1-v1_5 over SHA-256 by the device key, once he allows it in Windows' window; $null when he does not.
function Invoke-DeviceSign([byte[]]$data) {
  $hash = [Security.Cryptography.HashAlgorithmName]::SHA256
  $padding = [Security.Cryptography.RSASignaturePadding]::Pkcs1
  if ($script:DeviceFake -ne '') {
    $answer = Get-Setting 'JUNO_DEVICE_FAKE_ANSWER' 'ok'
    Write-DeviceGesture "sign:$answer"
    if ($answer -ne 'ok') { return $null }
    return (Read-FakeKey $script:DeviceFake).SignData($data, $hash, $padding)
  }
  $key = Get-DeviceKey
  $owner = Show-DeviceOwner
  if ($null -ne $owner) { $key.ParentWindowHandle = $owner.Handle }
  try { return (New-Object Security.Cryptography.RSACng $key).SignData($data, $hash, $padding) }
  catch { if (Test-Declined $_.Exception) { return $null }; throw }
  finally { if ($null -ne $owner) { $owner.Dispose() } }
}

# The OpenSSH public key line of the device key; $null when he cancels its making. Its name tells JUNO's service the
# method (packages/service/src/approval.ts).
function Get-DevicePublicLine([switch]$Create) {
  $public = Get-DevicePublicBcrypt -Create:$Create
  if ($null -eq $public) { return $null }
  return 'ssh-rsa ' + [Convert]::ToBase64String((ConvertFrom-BcryptRsa $public)) + ' JUNO device key'
}

# The device key's signature of $message; $null when he does not allow it. Only juno-approve.ps1 calls it, after JUNO's
# approval window.
function New-DeviceSignature([byte[]]$message) {
  return New-Sshsig $message (Get-DevicePublicBcrypt) 'device'
}

# ---------------------------------------------------------------------------------------------------------------------
# The app's own state: which Windows folder each project came from (for send back).

function Get-ProjectMap {
  $file = Join-Path $script:StateDir 'projects.json'
  if (-not (Test-Path -LiteralPath $file)) { return @{} }
  $map = @{}
  $read = (Get-Content -LiteralPath $file -Raw) | ConvertFrom-Json
  foreach ($property in $read.PSObject.Properties) { $map[$property.Name] = $property.Value }
  return $map
}

function Save-ProjectMap($map) {
  if (-not (Test-Path -LiteralPath $script:StateDir)) { New-Item -ItemType Directory -Path $script:StateDir | Out-Null }
  [IO.File]::WriteAllText((Join-Path $script:StateDir 'projects.json'), ($map | ConvertTo-Json -Depth 6), $script:Utf8)
}
