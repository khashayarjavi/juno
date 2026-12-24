# Starts a program that goes on when the one that asked for it has ended (Phase 3A Increment 3A.7; D-731), and prints its
# number. Node.js on Windows ends every program it started when it ends itself, but not what those started in their turn:
# so this script stands between JUNO's window and JUNO's service. The program gets a console of its own, never shown, and
# none of this script's input or output, which would keep whoever reads that waiting.
#
#   juno-background.ps1 <program> [arguments]

$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot 'juno-start.ps1')

$start = New-Object System.Diagnostics.ProcessStartInfo
$start.FileName = [string]$args[0]
$start.Arguments = ConvertTo-WindowsCommandLine ([string[]]@($args | Select-Object -Skip 1))
$start.UseShellExecute = $true
$start.WindowStyle = [System.Diagnostics.ProcessWindowStyle]::Hidden
[Console]::Out.Write([System.Diagnostics.Process]::Start($start).Id)
