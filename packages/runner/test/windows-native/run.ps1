# The Windows scripts on a real Windows, under Windows PowerShell 5.1 (the field fix of 2026-12-21; D-581, D-582).
# CI's verify-windows job runs it on windows-latest with powershell.exe, the PowerShell JUNO itself starts there. Each
# check names what it proves; the run fails if any check fails.
#
# Nothing is stood in for: Windows PowerShell 5.1 and .NET Framework, Windows' command-line splitting, git for Windows,
# Windows' ssh-keygen, Windows Forms and the WinRT projection (KeyCredentialManager), this computer's lack of Windows
# Hello, the device key in Windows' own key store, and Windows' own windows about it, answered by driver.ps1. JUNO itself
# in a real window is scripts/clean-machine/window.ps1 (D-740).
#
# Hang guard: the job's timeout-minutes (10). Measured work: the approvals here were 5 of the 13 script runs that took
# about 20 s together on windows-latest (D-587), so the whole run takes well under a minute. A window driver.ps1 does not
# know would wait for the job's timeout; its log is printed by the failed check.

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
$Ps = (Get-Process -Id $PID).Path

# Whether real ssh-keygen accepts a signature of the bytes 'the grant' (base64, no armour) by an OpenSSH public key line.
function Test-Signature([string]$signature, [string]$publicLine) {
  $sigFile = Join-Path $Work 'grant.sig'
  [IO.File]::WriteAllText($sigFile, "-----BEGIN SSH SIGNATURE-----`n$signature`n-----END SSH SIGNATURE-----`n", $Utf8)
  $signers = Join-Path $Work 'allowed signers'
  [IO.File]::WriteAllText($signers, "juno " + $publicLine.Trim() + "`n", $Utf8)
  $message = Join-Path $Work 'grant.bytes'
  [IO.File]::WriteAllText($message, 'the grant', $Utf8)
  $check = Start-Process -FilePath 'ssh-keygen' -ArgumentList "-Y verify -n juno-grant -I juno -f `"$signers`" -s `"$sigFile`"" -RedirectStandardInput $message -NoNewWindow -Wait -PassThru
  return ($check.ExitCode -eq 0)
}

# ---------------------------------------------------------------------------------------------------------------------
# 1. ConvertTo-WindowsCommandLine (D-580): any argument reaches a program whole, through Windows' own splitting, as a
#    real program (git) reads it.

. (Join-Path $Root 'scripts\windows\juno-start.ps1')
$hard = @('plain', 'two words', 'a "quoted" word', 'ends\', 'ends\\', 'mid\"dle', 'x\y', '', ' ', "tab`there", 'C:\Program Files\x\', 'unicode caf' + [char]0xE9, '-d', '--exec', '"', '\\server\share\')
$quoted = Invoke-Program 'git' (@('rev-parse', '--sq-quote') + $hard)
$expected = ' ' + (($hard | ForEach-Object { "'" + ($_ -replace "'", "'\''") + "'" }) -join ' ')
Test-That 'git for Windows reads the same arguments back (D-580)' ($quoted.Code -eq 0 -and $quoted.Out.TrimEnd("`n") -ceq $expected) "$($quoted.Out) | $($quoted.Err)"

# ---------------------------------------------------------------------------------------------------------------------
# 2. What no test could stand in for: Windows Forms and the WinRT projection of Windows Hello (KeyCredentialManager),
#    under 5.1. No window is shown.

$probe = Join-Path $Work 'probe.ps1'
[IO.File]::WriteAllText($probe, @"
`$ErrorActionPreference = 'Stop'
. '$(Join-Path $Root 'scripts\windows\juno-lib.ps1')'
Add-Type -AssemblyName System.Windows.Forms
(New-Object System.Windows.Forms.Form).Dispose()
'forms=ok'
Initialize-WinRt
`$supported = Wait-WinRt ([Windows.Security.Credentials.KeyCredentialManager]::IsSupportedAsync()) ([bool])
"supported=`$supported"
try { `$null = Get-HelloCredential; 'hello=opened' } catch { 'hello=' + `$_.Exception.Message }
"@, $Utf8)
$ErrorActionPreference = 'Continue'
$said = @(& $Ps -NoProfile -NonInteractive -ExecutionPolicy Bypass -File $probe 2>&1 | ForEach-Object { "$_" })
$ErrorActionPreference = 'Stop'
Write-Output ($said -join "`n")
Test-That 'Windows Forms loads and a window is made under 5.1' ($said -contains 'forms=ok') ($said -join ' | ')
Test-That "WinRT loads and KeyCredentialManager answers through juno-lib's AsTask under 5.1" (@($said | Where-Object { $_ -match '^supported=(True|False)$' }).Count -eq 1) ($said -join ' | ')
Test-That 'Without Windows Hello set up, JUNO says what to do instead of failing obscurely' (@($said | Where-Object { $_ -match '^hello=(Windows Hello is not set up on this PC|JUNO''s Windows Hello key is not on this PC)' }).Count -eq 1) ($said -join ' | ')

# ---------------------------------------------------------------------------------------------------------------------
# 3. Approvals without Windows Hello (the director's ruling of 2026-12-22; D-584 to D-587, D-733), on a computer that has
#    none: this runner. JUNO's own approver, Windows' key store, the key and Windows' own windows; driver.ps1 answers them.

Add-Type -AssemblyName System.Core
Add-Type -TypeDefinition @'
using System; using System.Runtime.InteropServices;
public static class SilentSign {
  [DllImport("ncrypt.dll", CharSet = CharSet.Unicode)] static extern int NCryptOpenStorageProvider(out IntPtr provider, string name, int flags);
  [DllImport("ncrypt.dll", CharSet = CharSet.Unicode)] static extern int NCryptOpenKey(IntPtr provider, out IntPtr key, string name, int spec, int flags);
  [DllImport("ncrypt.dll")] static extern int NCryptSignHash(IntPtr key, ref Padding padding, byte[] hash, int size, byte[] signature, int room, out int length, int flags);
  [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)] struct Padding { public string Algorithm; }
  // NCRYPT_PAD_PKCS1_FLAG with NCRYPT_SILENT_FLAG: what a program that wants no window would do.
  public static string Try(string name) {
    IntPtr provider, key; int length; Padding padding = new Padding { Algorithm = "SHA256" };
    NCryptOpenStorageProvider(out provider, "Microsoft Software Key Storage Provider", 0);
    int opened = NCryptOpenKey(provider, out key, name, 0, 0);
    if (opened != 0) return "not opened " + opened.ToString("X8");
    return NCryptSignHash(key, ref padding, new byte[32], 32, new byte[256], 256, out length, 2 | 0x40).ToString("X8");
  }
}
'@
$KeyName = 'JUNO approvals'
$Store = [Security.Cryptography.CngProvider]::MicrosoftSoftwareKeyStorageProvider
function Remove-DeviceKey { if ([Security.Cryptography.CngKey]::Exists($KeyName, $Store)) { [Security.Cryptography.CngKey]::Open($KeyName, $Store).Delete() } }
$HandRules = Join-Path $Work 'hand.json'
$HandLog = Join-Path $Work 'hand.log'
$HandStop = Join-Path $Work 'hand.stop'
function Set-Hand([string]$create, [string]$use) {
  [IO.File]::WriteAllText($HandRules, (@{ create = $create; use = $use } | ConvertTo-Json), $Utf8)
  [IO.File]::WriteAllText($HandLog, '', $Utf8)
}
function Get-Hand { return [IO.File]::ReadAllText($HandLog, $Utf8) }
Set-Hand 'cancel' 'deny'
$hand = Start-Process -FilePath $Ps -ArgumentList "-NoProfile -ExecutionPolicy Bypass -File `"$(Join-Path $PSScriptRoot 'driver.ps1')`" -Rules `"$HandRules`" -Log `"$HandLog`" -Stop `"$HandStop`"" -WindowStyle Hidden -PassThru
try {
  $own = Join-Path $Root 'scripts\windows\juno-own-approve.ps1'
  function Invoke-Own([string[]]$words) { return (Invoke-Program $Ps (@('-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', $own) + $words)) }
  $grant = Join-Path $Work 'grant.bin'
  [IO.File]::WriteAllBytes($grant, $Utf8.GetBytes('the grant'))

  # A key of JUNO's name that Windows would use without asking (planted by another program): never used to approve.
  Remove-DeviceKey
  $planted = New-Object Security.Cryptography.CngKeyCreationParameters
  $planted.Provider = $Store
  [Security.Cryptography.CngKey]::Create([Security.Cryptography.CngAlgorithm]::Rsa, $KeyName, $planted).Dispose()
  $ran = Invoke-Own @('sign', 'device', $grant)
  Test-That 'A key Windows would use without asking is never used to approve (D-585)' ($ran.Code -eq 1 -and $ran.Out -eq '' -and $ran.Err.Contains('not one Windows protects')) "exit $($ran.Code); $($ran.Err)"
  Remove-DeviceKey

  Set-Hand 'cancel' 'deny'
  $ran = Invoke-Own @('key', 'auto')
  Test-That "One person's JUNO, no Hello: cancelling Windows' key window gives no key (D-733)" ($ran.Code -eq 11 -and $ran.Out -eq '' -and (Get-Hand).Contains('create: cancel')) "exit $($ran.Code); $($ran.Err); hand: $(Get-Hand)"
  Set-Hand 'ok' 'deny'
  $ran = Invoke-Own @('key', 'auto')
  $made = if ($ran.Code -eq 0) { $ran.Out | ConvertFrom-Json } else { @{ method = ''; line = '' } }
  Test-That "One person's JUNO, no Hello: Windows makes the device key (D-733)" ($made.method -eq 'device' -and $made.line -match '^ssh-rsa [A-Za-z0-9+/=]+ JUNO device key') "exit $($ran.Code); $($ran.Out) $($ran.Err)"

  # The key itself: Windows neither exports it nor uses it silently.
  $key = [Security.Cryptography.CngKey]::Open($KeyName, $Store)
  $exported = 'exported'
  try { $null = $key.Export([Security.Cryptography.CngKeyBlobFormat]::GenericPrivateBlob) } catch { $exported = 'refused' }
  Test-That "The device key: Windows asks before each program's use, and refuses to export it (D-585)" ($exported -eq 'refused' -and $key.ExportPolicy -eq 'None' -and $key.UIPolicy.ProtectionLevel -eq 'ProtectKey') "$exported $($key.ExportPolicy) $($key.UIPolicy.ProtectionLevel)"
  $key.Dispose()
  $silent = [SilentSign]::Try($KeyName)
  Test-That 'The device key: a program that asks Windows to stay silent gets no signature (NTE_SILENT_CONTEXT)' ($silent -eq '80090022') $silent

  # Asked again: the key is kept, Windows asks nothing.
  Set-Hand 'cancel' 'deny'
  $ran = Invoke-Own @('key', 'auto')
  Test-That 'Asked for its key again, JUNO keeps the same one, and Windows asks nothing (D-586)' ($ran.Code -eq 0 -and ($ran.Out | ConvertFrom-Json).line -ceq $made.line -and -not (Get-Hand).Contains('create')) "exit $($ran.Code); hand: $(Get-Hand)"

  $ran = Invoke-Own @('sign', 'device', $grant)
  Test-That "One person's JUNO: Don't allow in Windows' window signs nothing (D-733)" ($ran.Code -eq 11 -and $ran.Out -eq '' -and (Get-Hand).Contains('use: deny')) "exit $($ran.Code); $($ran.Err); hand: $(Get-Hand)"
  Set-Hand 'cancel' 'allow'
  $ran = Invoke-Own @('sign', 'device', $grant)
  Test-That "One person's JUNO: after Allow, real ssh-keygen verifies the signature with the key it was given (D-733)" ($ran.Code -eq 0 -and (Test-Signature $ran.Out "$($made.line)`n")) "exit $($ran.Code); $($ran.Err); hand: $(Get-Hand)"
  Test-That "Windows' question opens in front of the operator" ((Get-Hand).Contains('use: allow, in front: Credential Dialog Xaml Host')) (Get-Hand)
  $ran = Invoke-Own @('forget')
  Test-That "One person's JUNO: its uninstall takes the key away (D-733)" ($ran.Code -eq 0 -and -not [Security.Cryptography.CngKey]::Exists($KeyName, $Store)) "exit $($ran.Code); $($ran.Err)"
} finally {
  [IO.File]::WriteAllText($HandStop, '', $Utf8)
  $hand.WaitForExit()
  Remove-DeviceKey
}

# ---------------------------------------------------------------------------------------------------------------------
Remove-Item -LiteralPath $Work -Recurse -Force -ErrorAction SilentlyContinue
Write-Output ''
Write-Output "$Passed passed, $($Failures.Count) failed"
if ($Failures.Count -gt 0) { exit 1 }
exit 0
