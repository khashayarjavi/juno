@echo off
rem JUNO Setup (Phase 1 Increment 1.12 item 5, D-579): double-click it to install JUNO, or to upgrade it.
rem It opens windows, never a terminal of text, and ends by opening JUNO. It keeps everything you have.
powershell.exe -NoProfile -WindowStyle Hidden -ExecutionPolicy Bypass -File "%~dp0scripts\windows\juno-setup.ps1"
exit /b %ERRORLEVEL%
