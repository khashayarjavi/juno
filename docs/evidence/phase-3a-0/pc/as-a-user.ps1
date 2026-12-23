# For CI only: runs JUNO-proof.cmd as a new, ordinary Windows user, as it will run on the operator's PC, and shows what
# it left. The user and its password exist for this one throwaway machine.
$ErrorActionPreference = 'Stop'
$bytes = New-Object byte[] 24
[Security.Cryptography.RandomNumberGenerator]::Create().GetBytes($bytes)
$password = ConvertTo-SecureString "aA1!$([Convert]::ToBase64String($bytes))" -AsPlainText -Force
[void](New-LocalUser -Name 'operator' -Password $password)
Add-LocalGroupMember -SID 'S-1-5-32-545' -Member 'operator'
$folder = "$env:SystemDrive\a folder of the operator"
[void](New-Item -ItemType Directory -Path $folder)
Copy-Item (Join-Path $PSScriptRoot 'JUNO-proof.cmd') $folder
[IO.File]::WriteAllText("$folder\go.cmd", "@echo off`r`nset JUNO_PROOF_YES=1`r`ncall `"$folder\JUNO-proof.cmd`" > `"$folder\window.txt`" 2>&1`r`n")
& icacls.exe $folder /grant 'operator:(OI)(CI)M' | Out-Null
$credential = New-Object Management.Automation.PSCredential 'operator', $password
$ran = Start-Process -FilePath "$env:SystemRoot\System32\cmd.exe" -ArgumentList '/d', '/c', "`"$folder\go.cmd`"" -WorkingDirectory $folder -Credential $credential -LoadUserProfile -PassThru
if (-not $ran.WaitForExit(1500000)) { Write-Output 'IT DID NOT END in 25 minutes' }
'=== the window'; Get-Content "$folder\window.txt"
'=== the result'; Get-Content "$folder\JUNO-proof-result.txt"
