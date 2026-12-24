@echo off
rem JUNO Setup for Windows (docs/using-juno.md). It fetches JUNO for this PC, checks that what came is exactly what was
rem published, and has JUNO set itself up in your own account. It asks no administrator. `make pack` fills in the @...@.
setlocal
set "FROM=@FROM@"
if defined JUNO_SETUP_FROM set "FROM=%JUNO_SETUP_FROM%"
set "JUNO=%LOCALAPPDATA%\JUNO"
set "TOOLS=%SystemRoot%\System32"
set "ARCH=%PROCESSOR_ARCHITECTURE%"
if defined PROCESSOR_ARCHITEW6432 set "ARCH=%PROCESSOR_ARCHITEW6432%"
set "FILE="
if /i "%ARCH%"=="AMD64" set "FILE=@FILE-windows-x64@"
if /i "%ARCH%"=="AMD64" set "SUM=@SUM-windows-x64@"
if /i "%ARCH%"=="ARM64" set "FILE=@FILE-windows-arm64@"
if /i "%ARCH%"=="ARM64" set "SUM=@SUM-windows-arm64@"
if not defined FILE goto processor
if not exist "%TOOLS%\curl.exe" goto old
if not exist "%TOOLS%\tar.exe" goto old

if exist "%JUNO%\next" rmdir /s /q "%JUNO%\next"
if not exist "%JUNO%" mkdir "%JUNO%"
mkdir "%JUNO%\next" || goto failed
echo Fetching JUNO, about @SIZE@ MB...
"%TOOLS%\curl.exe" -fL --retry 3 --progress-bar -o "%JUNO%\next.tar.gz" "%FROM%/%FILE%" || goto unfetched
"%TOOLS%\certutil.exe" -hashfile "%JUNO%\next.tar.gz" SHA256 | "%TOOLS%\findstr.exe" /i /x "%SUM%" >nul || goto different
"%TOOLS%\tar.exe" -xzf "%JUNO%\next.tar.gz" -C "%JUNO%\next" || goto failed
del /q "%JUNO%\next.tar.gz"
"%JUNO%\next\node\node.exe" "%JUNO%\next\app\dist\runner\src\juno.js" setup
if errorlevel 1 goto failed
rmdir /s /q "%JUNO%\next"
if defined JUNO_SETUP_ONLY exit /b 0
rem JUNO opens in its window where this Windows can show it, and else here.
set "WINDOW=%JUNO%\app\dist\app\window\juno-window.exe"
if defined SSH_CONNECTION goto here
if not exist "%WINDOW%" goto here
start "" /wait "%WINDOW%" --check
rem A program that Windows cannot load ends with a number below 0.
if not "%ERRORLEVEL%"=="0" goto here
start "" "%WINDOW%"
exit /b 0
:here
"%JUNO%\bin\juno.cmd"
exit /b

:processor
echo JUNO runs on PCs with an x64 or ARM64 processor, and this one is %ARCH%. Nothing was changed.
goto stopped
:old
echo JUNO needs Windows 11, or Windows 10 of version 1809 or later. Nothing was changed.
goto stopped
:unfetched
echo JUNO could not be fetched. Check the internet connection and try again. Nothing was changed.
goto failed
:different
echo What was fetched is not the JUNO this Setup was made for. Fetch JUNO Setup again. Nothing was changed.
:failed
if exist "%JUNO%\next" rmdir /s /q "%JUNO%\next"
if exist "%JUNO%\next.tar.gz" del /q "%JUNO%\next.tar.gz"
rem Goes only when it is empty: what JUNO keeps for you stays.
rmdir "%JUNO%" 2>nul
:stopped
if not defined JUNO_SETUP_ONLY pause
exit /b 1
