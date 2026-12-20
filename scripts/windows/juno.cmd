@echo off
rem JUNO for Windows (Phase 1 Increment 1.8 item 3, D-552). Double-click it, or put a shortcut to it on your desktop.
rem It opens Windows Terminal into WSL running `juno` as JUNO's service account, in your projects folder.
rem Anything you type after juno.cmd is passed on to juno (for example: juno.cmd --help).
rem First it runs `juno up` (Increment 1.11 item 2, D-569): if JUNO's service is down, `juno up` starts it and shows
rem "starting JUNO... (N s)" until it answers, within the parameter service.cold_start_seconds, instead of failing.
setlocal
chcp 65001 >nul
set "JUNO_DISTRO=Ubuntu-24.04"
wsl.exe -d %JUNO_DISTRO% -u juno-runner --cd /srv/juno-work --exec /usr/local/bin/juno up
if not %ERRORLEVEL%==0 (
  echo JUNO did not start. The lines above say why.
  pause
  endlocal
  exit /b 1
)
where wt.exe >nul 2>nul
if %ERRORLEVEL%==0 (
  start "" wt.exe new-tab --title JUNO wsl.exe -d %JUNO_DISTRO% -u juno-runner --cd /srv/juno-work --exec /usr/local/bin/juno %*
) else (
  wsl.exe -d %JUNO_DISTRO% -u juno-runner --cd /srv/juno-work --exec /usr/local/bin/juno %*
)
endlocal
