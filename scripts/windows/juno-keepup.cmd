@echo off
rem JUNO: keep JUNO up from Windows logon to logoff (Phase 1 Increment 1.11 item 2, D-569). Run it once, from PowerShell
rem in this folder: .\juno-keepup.cmd   It sets WSL's instanceIdleTimeout to -1 and adds a Windows logon task.
powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0juno-keepup.ps1" %*
exit /b %ERRORLEVEL%
