# The Windows half of `juno move` (Phase 3A Increment 3A.7 item 5; D-736): what a JUNO inside WSL leaves to the one on
# Windows. JUNO starts it; it is never run alone.
#
#   send <project>    JUNO's commits go back to the Windows folder the project came from: one JSON object, { status, text }
#   journal <file>    that JUNO's journal, its anchors and their public key, into one archive
#   forget            what it set up on Windows itself: its task at logon, and its own list of projects and log
#
# Exit codes: 0 done; 1 a problem, in words on standard error.

. (Join-Path $PSScriptRoot 'juno-lib.ps1')
. (Join-Path $PSScriptRoot 'juno-sendback.ps1')

try {
  switch ($args[0]) {
    'send' {
      $result = Send-Back ([string]$args[1])
      [Console]::Out.Write((@{ status = $result.status; text = $result.text } | ConvertTo-Json -Compress))
    }
    'journal' {
      $ran = Invoke-Program $script:Wsl @('-d', $script:Distro, '-u', 'juno-runner', '--exec', '/usr/bin/tar', '-czf', '-', '--ignore-failed-read', '-C', '/var/lib/juno-runner', 'journal', 'juno-anchors') -OutputFile ([string]$args[1])
      # 1: a file grew while it was read, as a journal does.
      if ($ran.Code -gt 1) { throw (Get-Said $ran) }
    }
    'forget' {
      if ($null -ne (Get-ScheduledTask -TaskName 'JUNO keep up' -ErrorAction SilentlyContinue)) { Unregister-ScheduledTask -TaskName 'JUNO keep up' -Confirm:$false }
      foreach ($name in @('projects.json', 'juno.log')) {
        $file = Join-Path $script:StateDir $name
        if (Test-Path -LiteralPath $file) { Remove-Item -LiteralPath $file -Force }
      }
    }
    default { throw 'usage: juno-move.ps1 send|journal|forget' }
  }
  exit 0
} catch {
  [Console]::Error.WriteLine($_.Exception.Message)
  exit 1
}
