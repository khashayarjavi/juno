@echo off
rem JUNO from the public address, on a machine made clean, then points 2 and 3 in its real window.
set "JUNO_SETUP_ONLY=1"
set "PATH=%SystemRoot%\System32;%SystemRoot%;%SystemRoot%\System32\Wbem;%SystemRoot%\System32\WindowsPowerShell\v1.0"
if exist "%SystemRoot%\System32\docker.exe" ren "%SystemRoot%\System32\docker.exe" docker.gone
echo 127.0.0.1 api.anthropic.com console.anthropic.com platform.claude.com claude.ai>> "%SystemRoot%\System32\drivers\etc\hosts"
set "NODE=%PROOF_NODE%"
"%NODE%" "%PROOF_TRY%\patch.mjs" "%PROOF_REPO%" || exit /b 1
"%NODE%" "%PROOF_REPO%\scripts\clean-machine\drive.mjs" before || exit /b 1
(echo yes)| cmd /d /c "%PROOF_PACK%\juno-setup.cmd" || exit /b 1
"%NODE%" "%PROOF_REPO%\scripts\clean-machine\drive-proof.mjs" after "%PROOF_PACK%\certificate" || exit /b 1
