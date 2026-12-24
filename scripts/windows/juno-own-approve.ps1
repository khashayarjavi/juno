# The approval key Windows holds, for a JUNO installed for one person (Phase 3A Increment 3A.7; D-733). JUNO starts it;
# it is never run alone. JUNO's own window has shown what is approved and has his yes before `sign` is asked for; Windows
# then asks him itself (Windows Hello, or its own question about the device key).
#
#   key <approval.method>      the key, made when it is missing: one JSON object, { "method", "line" }
#   sign <hello|device> <file> the signature of the file's bytes
#   forget                     removes the keys from this PC
#
# Exit codes: 0 done; 11 he did not allow it; 1 a problem, in words on standard error.

. (Join-Path $PSScriptRoot 'juno-lib.ps1')

# The key for a setting: Windows Hello when the setting allows it and this PC has it; the device key otherwise (D-584).
function Get-OwnKey([string]$setting) {
  if ($setting -ne 'device') {
    $ready = $false
    try { $ready = Test-HelloReady } catch { if ($setting -eq 'hello') { throw } }
    if ($ready) { return @{ method = 'hello'; line = (Get-HelloPublicLine -Create) } }
  }
  $line = Get-DevicePublicLine -Create
  if ($null -eq $line) { return $null }
  return @{ method = 'device'; line = $line }
}

try {
  switch ($args[0]) {
    'key' {
      $key = Get-OwnKey ([string]$args[1])
      if ($null -eq $key) { exit 11 }
      [Console]::Out.Write(($key | ConvertTo-Json -Compress))
    }
    'sign' {
      $bytes = [IO.File]::ReadAllBytes([string]$args[2])
      $signature = if ($args[1] -eq 'hello') { New-HelloSignature $bytes } else { New-DeviceSignature $bytes }
      if ($null -eq $signature) { exit 11 }
      [Console]::Out.Write($signature)
    }
    'forget' {
      try { if (Test-HelloReady) { Wait-WinRtAction ([Windows.Security.Credentials.KeyCredentialManager]::DeleteAsync($script:HelloName)) } } catch { }
      Add-Type -AssemblyName System.Core
      $provider = [Security.Cryptography.CngProvider]::MicrosoftSoftwareKeyStorageProvider
      if ([Security.Cryptography.CngKey]::Exists($script:DeviceName, $provider)) { [Security.Cryptography.CngKey]::Open($script:DeviceName, $provider).Delete() }
    }
    default { throw 'usage: juno-own-approve.ps1 key|sign|forget' }
  }
  exit 0
} catch {
  [Console]::Error.WriteLine($_.Exception.Message)
  exit 1
}
