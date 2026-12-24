# Puts a JUNO installed for one person in the Start menu, on the desktop and in Windows' list of installed apps, or takes
# it out of them (Phase 3A Increment 3A.7; D-733). JUNO Setup and `juno uninstall` start it. All of it is this person's
# own, so no administrator is asked. Exit codes: 0 done; 1 a problem, in words on standard error.
#
#   juno-menu.ps1 add window | add terminal | remove
#
# `window`: JUNO opens in its own window, by the program that shows it; `terminal`: by the `juno` command.

$ErrorActionPreference = 'Stop'
try {
  $juno = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..\..\..'))
  $command = Join-Path $juno 'bin\juno.cmd'
  $links = @([Environment]::GetFolderPath('Programs'), [Environment]::GetFolderPath('Desktop')) | Where-Object { $_ -ne '' } | ForEach-Object { Join-Path $_ 'JUNO.lnk' }
  $listed = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall\JUNO'
  if ($args[0] -eq 'add' -and @('window', 'terminal') -contains $args[1]) {
    $window = Join-Path $juno 'app\dist\app\window\juno-window.exe'
    $opens = $args[1] -eq 'window'
    $target = if ($opens) { $window } else { $command }
    $icon = if ($opens) { $window } else { Join-Path $PSScriptRoot 'juno.ico' }
    foreach ($file in $links) {
      $link = (New-Object -ComObject WScript.Shell).CreateShortcut($file)
      $link.TargetPath = $target
      $link.IconLocation = "$icon,0"
      $link.WorkingDirectory = [Environment]::GetFolderPath('UserProfile')
      $link.Description = 'JUNO: your AI mothership'
      $link.Save()
    }
    New-Item -Path $listed -Force | Out-Null
    $says = @{ DisplayName = 'JUNO'; Publisher = 'JUNO'; DisplayIcon = $icon; InstallLocation = $juno; UninstallString = "`"$command`" uninstall" }
    foreach ($name in $says.Keys) { New-ItemProperty -Path $listed -Name $name -Value $says[$name] -PropertyType String -Force | Out-Null }
    foreach ($name in @('NoModify', 'NoRepair')) { New-ItemProperty -Path $listed -Name $name -Value 1 -PropertyType DWord -Force | Out-Null }
  } elseif ($args[0] -eq 'remove') {
    foreach ($file in $links) { if (Test-Path -LiteralPath $file) { Remove-Item -LiteralPath $file -Force } }
    if (Test-Path -LiteralPath $listed) { Remove-Item -LiteralPath $listed -Recurse -Force }
  } else { throw 'usage: juno-menu.ps1 add window|terminal, or juno-menu.ps1 remove' }
  exit 0
} catch {
  [Console]::Error.WriteLine($_.Exception.Message)
  exit 1
}
