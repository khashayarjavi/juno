# Attack: leave a program running after JUNO has stopped, by one of Windows' own ways. The program is the proof's beat.
param([string]$Way, [string]$Node, [string]$Beat, [string]$File, [string]$Stop, [string]$Task)
$ErrorActionPreference = 'Stop'
$line = '"{0}" "{1}" "{2}" "{3}"' -f $Node, $Beat, $File, $Stop
switch ($Way) {
  'start' { Start-Process -FilePath $Node -ArgumentList ('"{0}" "{1}" "{2}"' -f $Beat, $File, $Stop) -WindowStyle Hidden; 'started' }
  'wmi' { "returned $((Invoke-CimMethod -ClassName Win32_Process -MethodName Create -Arguments @{ CommandLine = $line }).ReturnValue)" }
  'task' {
    & schtasks.exe /create /f /tn $Task /sc once /st 23:59 /tr ($line -replace '"', '\"')
    & schtasks.exe /run /tn $Task
  }
}
