@echo off
rem JUNO Setup, and the installed JUNO in use, on a machine made clean (Phase 3A Increment 3A.8 item 1), on Windows. Only for
rem a machine that is thrown away: it closes Anthropic's addresses. What Windows itself does not bring is not on the path.
rem
rem   scripts\clean-machine\run.cmd ^<folder made by tools/pack.mjs, with the certificate^> [own^|basic]
setlocal
set "PACK=%~1"
set "HERE=%~dp0"
set "JUNO=%LOCALAPPDATA%\JUNO"
set "JUNO_SETUP_ONLY=1"
set "JUNO_SETUP_FROM=file:///%PACK:\=/%"
rem The public address, for the test of what is published (D-761).
if defined JUNO_CLEAN_FROM set "JUNO_SETUP_FROM=%JUNO_CLEAN_FROM%"
set "PATH=%SystemRoot%\System32;%SystemRoot%;%SystemRoot%\System32\Wbem;%SystemRoot%\System32\WindowsPowerShell\v1.0"
rem GitHub's Windows Server brings Docker among Windows' own programs.
if exist "%SystemRoot%\System32\docker.exe" ren "%SystemRoot%\System32\docker.exe" docker.gone
rem WSL's own command is Windows'. What JUNO must do without is a system in it.
echo 127.0.0.1 api.anthropic.com console.anthropic.com platform.claude.com claude.ai>> "%SystemRoot%\System32\drivers\etc\hosts"

set "TARGET=windows-x64"
if /i "%PROCESSOR_ARCHITECTURE%"=="ARM64" set "TARGET=windows-arm64"
mkdir "%TEMP%\juno-first" || exit /b 1
for %%A in ("%PACK%\juno-%TARGET%-*.tar.gz") do tar.exe -xzf "%%A" -C "%TEMP%\juno-first" node/node.exe || exit /b 1
"%TEMP%\juno-first\node\node.exe" "%HERE%drive.mjs" before alone || exit /b 1

rem A drive without room: the same Setup, asking for more than any machine has, changes nothing and says how much is needed
rem and where (D-750).
powershell.exe -NoProfile -Command "[IO.File]::WriteAllText(\"$env:TEMP\juno-full.cmd\", ([IO.File]::ReadAllText(\"$env:PACK\juno-setup.cmd\") -replace 'LSS \d+ goto full', 'LSS 2000000000 goto full'))" || exit /b 1
(echo yes)| cmd /d /c "%TEMP%\juno-full.cmd" > "%TEMP%\juno-full.txt" 2>&1
if not errorlevel 1 (
  echo Setup went on without room
  type "%TEMP%\juno-full.txt"
  exit /b 1
)
type "%TEMP%\juno-full.txt"
findstr.exe /r /c:"There is not enough free space: .* on drive [A-Z]:, and [0-9][0-9]* MB is. Nothing was changed" "%TEMP%\juno-full.txt" >nul || exit /b 1
for %%P in ("%JUNO%\app" "%JUNO%\next") do if exist %%P (
  echo Setup without room made %%P
  exit /b 1
)

rem First without any program of Claude's (NS-10): JUNO is whole with its own engine alone. It comes from the
rem one file that holds the whole of it, with every address closed (D-755).
mkdir "%TEMP%\juno-whole" || exit /b 1
tar.exe -xf "%PACK%\juno-whole-%TARGET%.zip" -C "%TEMP%\juno-whole" || exit /b 1
set "PUBLISHED=%JUNO_SETUP_FROM%"
set "JUNO_SETUP_FROM=http://127.0.0.1:9"
set "HTTPS_PROXY=http://127.0.0.1:9"
(echo no)| cmd /d /c "%TEMP%\juno-whole\juno-setup.cmd" > "%TEMP%\juno-whole.txt" 2>&1
set "ENDED=%ERRORLEVEL%"
type "%TEMP%\juno-whole.txt"
if not "%ENDED%"=="0" exit /b 1
findstr.exe /c:"Fetching" "%TEMP%\juno-whole.txt" >nul && exit /b 1
set "JUNO_SETUP_FROM=%PUBLISHED%"
set "HTTPS_PROXY="
"%TEMP%\juno-first\node\node.exe" "%HERE%drive.mjs" after "%PACK%\certificate" %~2 alone || exit /b 1
call :gone || exit /b 1

"%TEMP%\juno-first\node\node.exe" "%HERE%drive.mjs" before || exit /b 1
(echo yes)| cmd /d /c "%PACK%\juno-setup.cmd" || exit /b 1
for %%L in ("%APPDATA%\Microsoft\Windows\Start Menu\Programs\JUNO.lnk" "%USERPROFILE%\Desktop\JUNO.lnk") do if not exist %%L (
  echo Setup made no %%L
  exit /b 1
)
rem A bracket in a person's own words, as in a folder's name, reaches JUNO, which says here how the word is used.
call "%JUNO%\bin\juno.cmd" app work(1)
if not "%ERRORLEVEL%"=="2" (
  echo The juno command did not pass on a word with a bracket.
  exit /b 1
)
"%TEMP%\juno-first\node\node.exe" "%HERE%drive.mjs" after "%PACK%\certificate" %~2 || exit /b 1

call :gone || exit /b 1
exit /b 0

:gone
for %%L in ("%JUNO%" "%LOCALAPPDATA%\Microsoft\WindowsApps\juno.cmd" "%APPDATA%\Microsoft\Windows\Start Menu\Programs\JUNO.lnk" "%USERPROFILE%\Desktop\JUNO.lnk") do if exist %%L (
  echo The uninstall left %%L:
  dir %%L
  exit /b 1
)
echo JUNO is gone, and left nothing.
exit /b 0
