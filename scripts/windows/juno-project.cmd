@echo off
rem JUNO for Windows: sign a project's grant where your key lives (Phase 1 Increment 1.11 item 1, D-568).
rem In PowerShell, in this folder: .\juno-project.cmd add <folder> --trust <level>  (or: trust <project> <level>, renew <project>)
rem It runs juno-project.ps1 beside it with Windows PowerShell; everything you type after it is passed on unchanged.
powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0juno-project.ps1" %*
exit /b %ERRORLEVEL%
