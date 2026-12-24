@echo off
rem JUNO Setup, and the installed JUNO in use, on a machine made clean (Phase 3A Increment 3A.8 item 1), on Windows. Only for
rem a machine that is thrown away: it closes Anthropic's addresses. What Windows itself does not bring is not on the path.
rem
rem   scripts\clean-machine\run.cmd ^<folder made by tools/pack.mjs, with the certificate^> [basic]
setlocal
set "PACK=%~1"
set "HERE=%~dp0"
set "JUNO=%LOCALAPPDATA%\JUNO"
set "JUNO_SETUP_ONLY=1"
set "JUNO_SETUP_FROM=file:///%PACK:\=/%"
set "PATH=%SystemRoot%\System32;%SystemRoot%;%SystemRoot%\System32\Wbem;%SystemRoot%\System32\WindowsPowerShell\v1.0"
rem GitHub's Windows Server brings Docker among Windows' own programs.
if exist "%SystemRoot%\System32\docker.exe" ren "%SystemRoot%\System32\docker.exe" docker.gone
rem WSL's own command is Windows'. What JUNO must do without is a system in it.
echo 127.0.0.1 api.anthropic.com console.anthropic.com platform.claude.com claude.ai>> "%SystemRoot%\System32\drivers\etc\hosts"

set "TARGET=windows-x64"
if /i "%PROCESSOR_ARCHITECTURE%"=="ARM64" set "TARGET=windows-arm64"
mkdir "%TEMP%\juno-first" || exit /b 1
for %%A in ("%PACK%\juno-%TARGET%-*.tar.gz") do tar.exe -xzf "%%A" -C "%TEMP%\juno-first" node/node.exe || exit /b 1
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

for %%L in ("%JUNO%" "%LOCALAPPDATA%\Microsoft\WindowsApps\juno.cmd" "%APPDATA%\Microsoft\Windows\Start Menu\Programs\JUNO.lnk" "%USERPROFILE%\Desktop\JUNO.lnk") do if exist %%L (
  echo The uninstall left %%L:
  dir %%L
  exit /b 1
)
echo JUNO is gone, and left nothing.
