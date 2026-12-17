@echo off
rem JUNO for Windows (Phase 1 Increment 1.8 item 3, D-552). Double-click it, or put a shortcut to it on your desktop.
rem It opens Windows Terminal into WSL running `juno` as JUNO's service account, in your projects folder.
rem Anything you type after juno.cmd is passed on to juno (for example: juno.cmd --help).
setlocal
set "JUNO_DISTRO=Ubuntu-24.04"
where wt.exe >nul 2>nul
if %ERRORLEVEL%==0 (
  start "" wt.exe new-tab --title JUNO wsl.exe -d %JUNO_DISTRO% -u juno-runner --cd /srv/juno-work --exec /usr/local/bin/juno %*
) else (
  wsl.exe -d %JUNO_DISTRO% -u juno-runner --cd /srv/juno-work --exec /usr/local/bin/juno %*
)
endlocal
