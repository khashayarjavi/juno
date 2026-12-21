param([string]$name,[string]$level,[string]$mode)
Add-Type -AssemblyName System.Core
$ErrorActionPreference='Stop'
try {
if ($mode -eq 'create') {
  $p = New-Object System.Security.Cryptography.CngKeyCreationParameters
  $p.Provider = [System.Security.Cryptography.CngProvider]::MicrosoftSoftwareKeyStorageProvider
  $p.ExportPolicy = [System.Security.Cryptography.CngExportPolicies]::None
  $p.KeyUsage = [System.Security.Cryptography.CngKeyUsages]::Signing
  $p.Parameters.Add((New-Object System.Security.Cryptography.CngProperty 'Length',([BitConverter]::GetBytes(2048)),([System.Security.Cryptography.CngPropertyOptions]::None)))
  if ($level -ne 'None') { $p.UIPolicy = New-Object System.Security.Cryptography.CngUIPolicy ([System.Security.Cryptography.CngUIProtectionLevels]$level),'JUNO approvals','JUNO signs a permission you approved','a test','JUNO: make your approval key' }
  $k = [System.Security.Cryptography.CngKey]::Create([System.Security.Cryptography.CngAlgorithm]::Rsa,$name,$p)
  "created $($k.UIPolicy.ProtectionLevel) export=$($k.ExportPolicy)"
} else {
  $k = [System.Security.Cryptography.CngKey]::Open($name,[System.Security.Cryptography.CngProvider]::MicrosoftSoftwareKeyStorageProvider)
  "opened $($k.UIPolicy.ProtectionLevel) export=$($k.ExportPolicy)"
  try { $null=$k.Export([System.Security.Cryptography.CngKeyBlobFormat]::GenericPrivateBlob); 'EXPORTED' } catch { "export refused: $($_.Exception.InnerException.Message) $('{0:x}' -f $_.Exception.InnerException.HResult)" }
  $r = New-Object System.Security.Cryptography.RSACng $k
  "public $($r.ExportParameters($false).Modulus.Length)"
  if ($mode -eq 'public') { exit }
  $s = $r.SignData([byte[]](1,2,3),[System.Security.Cryptography.HashAlgorithmName]::SHA256,[System.Security.Cryptography.RSASignaturePadding]::Pkcs1)
  "signed $($s.Length)"
  $s = $r.SignData([byte[]](1,2,3),[System.Security.Cryptography.HashAlgorithmName]::SHA256,[System.Security.Cryptography.RSASignaturePadding]::Pkcs1)
  "signed again $($s.Length)"
}
} catch { $e=$_.Exception; while($e){ "ERR $($e.GetType().Name) $('{0:x}' -f $e.HResult) $($e.Message)"; $e=$e.InnerException } }
