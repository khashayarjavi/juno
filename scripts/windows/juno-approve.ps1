# JUNO's approval window, and the signature behind it (the director's ruling of 2026-12-22; D-585). juno-app.ps1 starts
# it once for each approval when the operator approves with the device method (approval.method, D-584); never run alone.
#
# On standard input, one JSON object: the project, the action, the trust level, the grant's plain words, and the exact
# bytes to sign. The window shows them, with Approve and Cancel; Cancel is the default, and Enter never approves. Only
# after Approve is the key Windows holds for this account used, and Windows itself then asks "Do you want to allow the
# app to access your private key?". On standard output, the signature. Exit codes: 0 signed; 10 he chose Cancel in
# JUNO's window; 11 he did not allow it in Windows' own; 1 a problem, in words on standard error. Nothing is signed
# unless it is 0.
#
# A process of its own for each approval: Windows asks the first time a process uses the key, so every approval is
# asked about (https://learn.microsoft.com/en-us/dotnet/api/system.security.cryptography.cnguiprotectionlevels).

. (Join-Path $PSScriptRoot 'juno-lib.ps1')

try {
  $reader = New-Object System.IO.StreamReader ([Console]::OpenStandardInput()), $script:Utf8
  $request = $reader.ReadToEnd() | ConvertFrom-Json
  $bytes = [Convert]::FromBase64String([string]$request.signing_bytes)
  if (-not (Show-Approval ([string]$request.project) ([string]$request.action) ([string]$request.trust) @($request.says))) { exit 10 }
  $signature = New-DeviceSignature $bytes
  if ($null -eq $signature) { exit 11 }
  [Console]::Out.Write($signature)
  exit 0
} catch {
  [Console]::Error.WriteLine($_.Exception.Message)
  exit 1
}
