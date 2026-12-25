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
if "%FILE%"=="none" goto another
if not exist "%TOOLS%\curl.exe" goto old
if not exist "%TOOLS%\tar.exe" goto old

rem Room first, before anything is changed. `dir` ends with how many bytes are free; the last six digits off, it is in MB.
set "FREE="
for /f "tokens=3" %%F in ('dir /-c /a "%LOCALAPPDATA%" 2^>nul') do set "FREE=%%F"
echo(%FREE%| "%TOOLS%\findstr.exe" /r /x "[0-9][0-9]*" >nul || goto room
set "MB=%FREE:~0,-6%"
if not defined MB set "MB=0"
if %MB% LSS @ROOM@ goto full
:room
if exist "%JUNO%\next" rmdir /s /q "%JUNO%\next"
if not exist "%JUNO%" mkdir "%JUNO%"
mkdir "%JUNO%\next" || goto failed
set "FETCHING=%JUNO%\next.fetching"
if not exist "%FETCHING%" mkdir "%FETCHING%" || goto failed
for %%F in ("%FETCHING%\*") do if /i not "%%~nxF"=="%FILE%" if /i not "%%~nxF"=="%FILE%.part" del /q "%%F"
set "PART=%FETCHING%\%FILE%.part"
rem The whole JUNO lies beside this file when both came in one: then no network is asked.
if exist "%~dp0%FILE%" copy /b /y "%~dp0%FILE%" "%PART%" >nul
call :right && goto here
if exist "%~dp0%FILE%" goto broken

rem The proxy this Windows is set to, where nothing else names one (the same words as JUNO's own, DECISIONS.md D-755).
if defined HTTPS_PROXY goto fetch
if defined ALL_PROXY goto fetch
set "BY=none"
for /f "delims=" %%P in ('%TOOLS%\WindowsPowerShell\v1.0\powershell.exe -NoProfile -NonInteractive -Command "@PROXY@" "%FROM%" 2^>nul') do set "BY=%%P"
if /i "%BY:~0,4%"=="http" set "HTTPS_PROXY=%BY%"
if defined HTTPS_PROXY set "http_proxy=%HTTPS_PROXY%"
:fetch
echo Fetching JUNO, about @SIZE@ MB...
set "FAILED=0"
set "PAUSE_S=2"
set "SPOILED="
call :size
set "MOST=%HAS%"
:again
rem It goes on from what has come. A connection that brings nothing for @STALL@ s is dead. What came is judged by its sum
rem alone, so a company's or a country's wall before the lists of withdrawn certificates does not stop it.
set "ANSWER=000"
"%TOOLS%\curl.exe" -fL --ssl-no-revoke --progress-bar -C - --connect-timeout @STALL@ --speed-limit 1 --speed-time @STALL@ -w "%%{http_code}" -o "%PART%" "%FROM%/%FILE%" >"%FETCHING%\answer"
set "ENDED=%ERRORLEVEL%"
set /p ANSWER=<"%FETCHING%\answer"
del /q "%FETCHING%\answer"
call :right && goto here
call :size
if "%ENDED%"=="0" goto spoiled
if "%ENDED%"=="33" goto anew
if "%ANSWER%"=="416" goto spoiled
if "%ANSWER%"=="408" goto broke
if "%ANSWER%"=="429" goto broke
if "%ANSWER:~0,1%"=="4" goto refused
goto broke
:spoiled
del /q "%PART%" 2>nul
if defined SPOILED goto different
set "SPOILED=yes"
rem The way there knows no going on from the middle (33): it begins anew.
:anew
del /q "%PART%" 2>nul
set "HAS=0"
:broke
set /a FAILED+=1
if %HAS% GTR %MOST% set "FAILED=1"
if %HAS% GTR %MOST% set "PAUSE_S=2"
if %HAS% GTR %MOST% set "MOST=%HAS%"
set /a MB=HAS/1000000
if %FAILED% GEQ @TRIES@ goto unfetched
echo The connection broke with %MB% MB of @SIZE@ MB here. JUNO Setup goes on from there in %PAUSE_S% s.
rem `timeout` refuses to run when the answers come from a file. The first of these answers comes at once.
set /a PINGS=PAUSE_S+1
"%TOOLS%\ping.exe" -n %PINGS% 127.0.0.1 >nul
set /a PAUSE_S*=2
if %PAUSE_S% GTR @PAUSE@ set "PAUSE_S=@PAUSE@"
goto again

:here
"%TOOLS%\tar.exe" -xzf "%PART%" -C "%JUNO%\next" || goto failed
rem Until JUNO is set up, what was fetched stays: nobody fetches it twice.
"%JUNO%\next\node\node.exe" "%JUNO%\next\app\dist\runner\src\juno.js" setup
if errorlevel 1 goto failed
rmdir /s /q "%JUNO%\next"
rmdir /s /q "%FETCHING%"
if defined JUNO_SETUP_ONLY exit /b 0
rem JUNO opens in its window where this Windows can show it, and else here.
set "WINDOW=%JUNO%\app\dist\app\window\juno-window.exe"
if defined SSH_CONNECTION goto terminal
if not exist "%WINDOW%" goto terminal
start "" /wait "%WINDOW%" --check
rem A program that Windows cannot load ends with a number below 0.
if not "%ERRORLEVEL%"=="0" goto terminal
start "" "%WINDOW%"
exit /b 0
:terminal
"%JUNO%\bin\juno.cmd"
exit /b

:processor
echo JUNO runs on PCs with an x64 or ARM64 processor, and this one is %ARCH%. Nothing was changed.
goto stopped
:old
echo JUNO needs Windows 11, or Windows 10 of version 1809 or later. Nothing was changed.
goto stopped
:full
echo There is not enough free space: @ROOM@ MB must be free on drive %LOCALAPPDATA:~0,2%, and %MB% MB is. Nothing was changed.
echo Make room there, then open JUNO Setup again.
goto stopped
:another
echo This JUNO Setup is not the one for this PC (%ARCH%). Nothing was changed.
goto stopped
:unfetched
echo JUNO could not be fetched now. %MB% MB of @SIZE@ MB has come and is kept: check the internet connection and open
echo JUNO Setup again, and it goes on from there. Nothing else was changed.
goto failed
:refused
echo JUNO could not be fetched: the server answered %ANSWER%. Fetch JUNO Setup again. Nothing was changed.
goto failed
:broken
echo The JUNO beside this Setup did not come whole. Fetch it again. Nothing was changed.
del /q "%PART%"
goto failed
:different
echo What was fetched is not the JUNO this Setup was made for. Fetch JUNO Setup again. Nothing was changed.
:failed
if exist "%JUNO%\next" rmdir /s /q "%JUNO%\next"
rem These go only when they are empty: what has come of a download stays, and so does what JUNO keeps for you.
rmdir "%JUNO%\next.fetching" 2>nul
rmdir "%JUNO%" 2>nul
:stopped
if not defined JUNO_SETUP_ONLY pause
exit /b 1

rem How much has come.
:size
set "HAS=0"
if exist "%PART%" for %%A in ("%PART%") do set "HAS=%%~zA"
exit /b 0

rem Whether what has come is the JUNO this Setup was made for.
:right
if not exist "%PART%" exit /b 1
"%TOOLS%\certutil.exe" -hashfile "%PART%" SHA256 | "%TOOLS%\findstr.exe" /i /x "%SUM%" >nul
exit /b
