@echo off
rem JUNO command prompt (Phase 1 Increment 1.11 item 4, D-571). Double-click it, or put a shortcut to it on your desktop.
rem It opens Windows Terminal into WSL as juno-runner, JUNO's own account, in your projects folder (/srv/juno-work), at a
rem shell, where you type juno commands such as `juno doctor` or `juno provider add`. Nothing is passed on to it.
setlocal
set "JUNO_DISTRO=Ubuntu-24.04"
where wt.exe >nul 2>nul
if %ERRORLEVEL%==0 (
  start "" wt.exe new-tab --title "JUNO command prompt" wsl.exe -d %JUNO_DISTRO% -u juno-runner --cd /srv/juno-work --exec /bin/bash --login
) else (
  wsl.exe -d %JUNO_DISTRO% -u juno-runner --cd /srv/juno-work --exec /bin/bash --login
)
endlocal
