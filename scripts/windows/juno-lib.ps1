# JUNO for Windows: what the JUNO app (juno-app.ps1) and JUNO Setup (juno-setup.ps1) share (Phase 1 Increment 1.12;
# D-573 to D-579). Dot-sourced, never run alone. Runs on Windows PowerShell 5.1 (the JUNO shortcut's) and 7.
#
#   - Invoke-Juno: JUNO's own command in WSL, as juno-runner (or root for Setup), with bytes in and out through wsl.exe's
#     standard input and output. WSL never mounts a Windows drive (D-178): files cross only this way.
#   - The windows the operator sees: a progress window, problems, a folder picker, the trust levels, a yes/no, a text box.
#   - Windows Hello (D-573): a key Windows holds, made and used through Windows' KeyCredentialManager
#     (https://learn.microsoft.com/en-us/windows/apps/develop/security/windows-hello), turned into an OpenSSH SSHSIG
#     signature that JUNO's service (and ssh-keygen -Y verify) checks. The key never leaves Windows; only its public half
#     and each signature cross into WSL.
#
# For tests (CI runs these scripts under pwsh on Linux, D-579): JUNO_WSL, JUNO_GIT and JUNO_DISTRO name stand-ins for
# wsl.exe, git and the distribution; JUNO_UI_SCRIPT names a JSON file of the operator's answers and JUNO_UI_LOG a file
# that receives every window's words instead of the screen; JUNO_HELLO_FAKE names an RSA key (PEM) standing in for
# Windows Hello, JUNO_HELLO_FAKE_ANSWER (ok or cancel) the operator's gesture and JUNO_HELLO_FAKE_LOG a file that gets
# one line per gesture; JUNO_STATE_DIR the folder of the app's own state (default %LOCALAPPDATA%\JUNO).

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
$script:Utf8 = New-Object System.Text.UTF8Encoding $false

# ---------------------------------------------------------------------------------------------------------------------
# Programs: started with an argument list, never a command line built from text (CLAUDE.md rule 8).

function New-StartInfo([string]$program, [string[]]$arguments) {
  $start = New-Object System.Diagnostics.ProcessStartInfo
  $found = Get-Command $program -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1
  $start.FileName = if ($null -ne $found) { $found.Source } else { $program }
  $start.UseShellExecute = $false
  $start.CreateNoWindow = $true
  if ($null -ne $start.PSObject.Properties['ArgumentList'] -and $null -ne $start.ArgumentList) {
    foreach ($part in $arguments) { $start.ArgumentList.Add($part) }
  } else {
    # Windows PowerShell 5.1 hands a process one line: each argument is quoted whole; one holding a quote is refused.
    foreach ($part in $arguments) { if ($part.Contains('"')) { throw "the argument $part holds a quote, which Windows PowerShell 5.1 cannot pass whole" } }
    $start.Arguments = ($arguments | ForEach-Object { '"' + ($_ -replace '\\+$', '$0$0') + '"' }) -join ' '
  }
  return $start
}

# Runs a program; its exit code, its output as text (UTF-8) or into a file, its error stream. Input from a file or text.
function Invoke-Program([string]$program, [string[]]$arguments, [string]$InputFile = '', [string]$InputText = $null, [string]$OutputFile = '') {
  $start = New-StartInfo $program $arguments
  $start.RedirectStandardInput = $true
  $start.RedirectStandardOutput = $true
  $start.RedirectStandardError = $true
  if ($OutputFile -eq '') { $start.StandardOutputEncoding = $script:Utf8 }
  $start.StandardErrorEncoding = $script:Utf8
  $process = [Diagnostics.Process]::Start($start)
  $errors = $process.StandardError.ReadToEndAsync()
  $sink = $null
  if ($OutputFile -ne '') {
    $sink = [IO.File]::Create($OutputFile)
    $copied = $process.StandardOutput.BaseStream.CopyToAsync($sink)
  } else {
    $copied = $process.StandardOutput.ReadToEndAsync()
  }
  try {
    if ($InputFile -ne '') {
      $source = [IO.File]::OpenRead($InputFile)
      try { $source.CopyTo($process.StandardInput.BaseStream) } finally { $source.Dispose() }
    } elseif ($null -ne $InputText) {
      $bytes = $script:Utf8.GetBytes($InputText)
      $process.StandardInput.BaseStream.Write($bytes, 0, $bytes.Length)
    }
  } catch [System.IO.IOException] {
    # The program ended without reading all of it; its exit code and words say why.
  } finally {
    try { $process.StandardInput.Close() } catch { }
  }
  $process.WaitForExit()
  $copied.Wait()
  if ($null -ne $sink) { $sink.Dispose() }
  $out = if ($OutputFile -eq '') { $copied.Result } else { '' }
  return @{ Code = $process.ExitCode; Out = $out; Err = $errors.Result }
}

# JUNO's own command in WSL, as an account (juno-runner unless named), in the projects folder.
function Invoke-Juno([string[]]$arguments, [string]$User = 'juno-runner', [string]$InputFile = '', [string]$InputText = $null, [string]$OutputFile = '') {
  $all = @('-d', $script:Distro, '-u', $User, '--cd', '/srv/juno-work', '--exec', '/usr/local/bin/juno') + $arguments
  return Invoke-Program $script:Wsl $all -InputFile $InputFile -InputText $InputText -OutputFile $OutputFile
}

# Any program in WSL as an account (Setup's steps as root).
function Invoke-InWsl([string]$User, [string[]]$arguments, [string]$InputFile = '', [string]$InputText = $null) {
  $all = @('-d', $script:Distro, '-u', $User, '--exec') + $arguments
  return Invoke-Program $script:Wsl $all -InputFile $InputFile -InputText $InputText
}

function Invoke-Git([string[]]$arguments, [string]$OutputFile = '') {
  return Invoke-Program $script:Git (@('-c', 'core.hooksPath=NUL', '-c', 'commit.gpgsign=false') + $arguments) -OutputFile $OutputFile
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

function Show-Info([string]$title, [string]$text) {
  if ($null -ne $script:Answers) { Write-UiLog 'info' "$title | $text"; return }
  [System.Windows.Forms.MessageBox]::Show($text, $title, 'OK', 'Information') | Out-Null
}

function Show-Problem([string]$title, [string]$text) {
  if ($null -ne $script:Answers) { Write-UiLog 'problem' "$title | $text"; return }
  [System.Windows.Forms.MessageBox]::Show($text, $title, 'OK', 'Warning') | Out-Null
}

function Confirm-Step([string]$title, [string]$text, [string]$answerName) {
  if ($null -ne $script:Answers) {
    Write-UiLog 'confirm' "$title | $text"
    return ((Get-Answer $answerName) -eq $true)
  }
  return ([System.Windows.Forms.MessageBox]::Show($text, $title, 'YesNo', 'Question') -eq 'Yes')
}

# A Windows folder picker; the folder, or $null when he cancels.
function Select-Folder([string]$text) {
  if ($null -ne $script:Answers) { Write-UiLog 'folder' $text; return (Get-Answer 'folder') }
  $dialog = New-Object System.Windows.Forms.FolderBrowserDialog
  $dialog.Description = $text
  $dialog.ShowNewFolderButton = $false
  if ($dialog.ShowDialog() -eq 'OK') { return $dialog.SelectedPath }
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
  $intro.Text = "$folder`n`nChoose a trust level. You approve it with Windows Hello next; you can change it later (/trust in JUNO)."
  $intro.AutoSize = $true; $intro.MaximumSize = New-Object System.Drawing.Size 700, 0
  $panel.Controls.Add($intro)
  $buttons = @{}
  foreach ($level in $levels) {
    $radio = New-Object System.Windows.Forms.RadioButton
    $radio.Text = "$($level.name)`n" + (($level.says | ForEach-Object { "  - $_" }) -join "`n")
    $radio.AutoSize = $true; $radio.MaximumSize = New-Object System.Drawing.Size 700, 0
    $panel.Controls.Add($radio)
    $buttons[$level.name] = $radio
  }
  $ok = New-Object System.Windows.Forms.Button
  $ok.Text = 'Next'; $ok.DialogResult = 'OK'
  $panel.Controls.Add($ok)
  $form.Controls.Add($panel)
  $form.AcceptButton = $ok
  if ($form.ShowDialog() -ne 'OK') { return $null }
  foreach ($name in $buttons.Keys) { if ($buttons[$name].Checked) { return $name } }
  return $null
}

# A box to type or paste into (a key is not shown); the text, or $null when he cancels.
function Read-Text([string]$title, [string]$text, [string]$answerName, [switch]$Secret) {
  if ($null -ne $script:Answers) { Write-UiLog 'ask' "$title | $text"; return (Get-Answer $answerName) }
  $form = New-Object System.Windows.Forms.Form
  $form.Text = $title; $form.Width = 620; $form.Height = 220; $form.StartPosition = 'CenterScreen'; $form.TopMost = $true
  $label = New-Object System.Windows.Forms.Label
  $label.Text = $text; $label.Left = 12; $label.Top = 12; $label.Width = 580; $label.Height = 60
  $box = New-Object System.Windows.Forms.TextBox
  $box.Left = 12; $box.Top = 80; $box.Width = 580; $box.UseSystemPasswordChar = [bool]$Secret
  $ok = New-Object System.Windows.Forms.Button
  $ok.Text = 'OK'; $ok.Left = 420; $ok.Top = 120; $ok.DialogResult = 'OK'
  $cancel = New-Object System.Windows.Forms.Button
  $cancel.Text = 'Skip'; $cancel.Left = 510; $cancel.Top = 120; $cancel.DialogResult = 'Cancel'
  $form.Controls.AddRange(@($label, $box, $ok, $cancel))
  $form.AcceptButton = $ok; $form.CancelButton = $cancel
  if ($form.ShowDialog() -ne 'OK') { return $null }
  return $box.Text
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

# The key Windows holds for JUNO: opened, or made when -Create is given and there is none. Each making and each
# signature asks for the operator's Windows Hello (PIN, fingerprint or face).
function Get-HelloCredential([switch]$Create) {
  Initialize-WinRt
  if (-not (Wait-WinRt ([Windows.Security.Credentials.KeyCredentialManager]::IsSupportedAsync()) ([bool]))) {
    throw 'Windows Hello is not set up on this PC: in Windows Settings, Accounts, Sign-in options, set up a PIN (Windows Hello), then run JUNO Setup again'
  }
  $opened = Wait-WinRt ([Windows.Security.Credentials.KeyCredentialManager]::OpenAsync($script:HelloName)) ([Windows.Security.Credentials.KeyCredentialRetrievalResult])
  if ($opened.Status -eq 'Success') { return $opened.Credential }
  if (-not $Create) { throw "JUNO's Windows Hello key is not on this PC ($($opened.Status)): run JUNO Setup again" }
  $made = Wait-WinRt ([Windows.Security.Credentials.KeyCredentialManager]::RequestCreateAsync($script:HelloName, [Windows.Security.Credentials.KeyCredentialCreationOption]::FailIfExists)) ([Windows.Security.Credentials.KeyCredentialRetrievalResult])
  if ($made.Status -ne 'Success') { throw "Windows Hello did not make JUNO's key ($($made.Status))" }
  return $made.Credential
}

# The key's public half as Windows gives it: a BCRYPT_RSAKEY_BLOB (magic, bit length, exponent and modulus sizes, then
# the exponent and the modulus, big-endian).
function Get-HelloPublicBcrypt([switch]$Create) {
  if ($script:HelloFake -ne '') {
    $rsa = Get-FakeHelloKey
    if ($Create) {
      $answer = Get-Setting 'JUNO_HELLO_FAKE_ANSWER' 'ok'
      Write-HelloGesture "create:$answer"
      if ($answer -ne 'ok') { throw "Windows Hello did not make JUNO's key (UserCanceled)" }
    }
    $parameters = $rsa.ExportParameters($false)
    $header = New-Object byte[] 24
    [BitConverter]::GetBytes([uint32]0x31415352).CopyTo($header, 0)
    [BitConverter]::GetBytes([uint32]($parameters.Modulus.Length * 8)).CopyTo($header, 4)
    [BitConverter]::GetBytes([uint32]$parameters.Exponent.Length).CopyTo($header, 8)
    [BitConverter]::GetBytes([uint32]$parameters.Modulus.Length).CopyTo($header, 12)
    return [byte[]]($header + $parameters.Exponent + $parameters.Modulus)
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

function Get-FakeHelloKey {
  $rsa = [Security.Cryptography.RSA]::Create()
  $rsa.ImportFromPem((Get-Content -LiteralPath $script:HelloFake -Raw))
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

# An SSHSIG signature (namespace juno-grant, SHA-512, rsa-sha2-256) of $message by the Hello key, as base64; $null when
# the operator cancels. The format is OpenSSH's PROTOCOL.sshsig; JUNO's service verifies it (packages/enforcement).
function New-HelloSignature([byte[]]$message) {
  $publicBlob = ConvertFrom-BcryptRsa (Get-HelloPublicBcrypt)
  $sha = [Security.Cryptography.SHA512]::Create()
  $hash = $sha.ComputeHash($message)
  $magic = $script:Utf8.GetBytes('SSHSIG')
  [byte[]]$signedData = $magic + (ConvertTo-SshText 'juno-grant') + (ConvertTo-SshText '') + (ConvertTo-SshText 'sha512') + (ConvertTo-SshString $hash)
  $signature = Invoke-HelloSign $signedData
  if ($null -eq $signature) { return $null }
  $version = [byte[]](0, 0, 0, 1)
  [byte[]]$blob = $magic + $version + (ConvertTo-SshString $publicBlob) + (ConvertTo-SshText 'juno-grant') + (ConvertTo-SshText '') + (ConvertTo-SshText 'sha512') + (ConvertTo-SshString ([byte[]]((ConvertTo-SshText 'rsa-sha2-256') + (ConvertTo-SshString $signature))))
  return [Convert]::ToBase64String($blob)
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
  [IO.File]::WriteAllText((Join-Path $script:StateDir 'projects.json'), ($map | ConvertTo-Json -Depth 4), $script:Utf8)
}
