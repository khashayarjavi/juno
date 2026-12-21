# JUNO for Windows: how every Windows script starts a program (the field fix of 2026-12-21; D-580). Dot-sourced by
# juno-lib.ps1, juno-project.ps1, juno-keepup.ps1 and juno-up.ps1, never run alone. Runs on Windows PowerShell 5.1 and 7.
#
# A Windows program receives ONE command line, and splits it into its arguments itself. Almost every program (the C
# runtime, git, ssh-keygen, PowerShell, wt.exe) splits it by the same documented rules, the ones CommandLineToArgvW
# follows (https://learn.microsoft.com/en-us/cpp/c-language/parsing-c-command-line-arguments): spaces and tabs separate
# arguments; a double quote starts or ends a quoted part; backslashes are literal unless they come before a quote, where
# 2n of them give n and 2n+1 give n and a literal quote. wsl.exe is stricter: it recognises its own options (-d, -u,
# --cd, --exec) only when they are written bare, and hands anything else, quoted "-d" included, to the distribution's
# shell as a command. So an argument is quoted only when it needs it, and then escaped by those rules: the command line
# below splits back into exactly the arguments given, and wsl.exe's options reach it bare.
#
# ConvertTo-WindowsCommandLine is the one place a command line is made from arguments (D-413): every program start, every
# Start-Process, the logon task and the shortcut use it. Nothing here goes through a shell (CLAUDE.md rule 8).

$script:Utf8 = New-Object System.Text.UTF8Encoding $false

# Windows PowerShell 5.1's .NET Framework opens a program's redirected standard input with the console's input encoding
# and writes that encoding's byte-order mark first: with the console at code page 65001 (UTF-8), every file and key sent
# to a program would start with three stray bytes (D-582). The input encoding is set to UTF-8 without a mark, once.
# (.NET on PowerShell 7 drops the mark itself; with no console there is no code page, and nothing to change.)
try {
  if ([Console]::InputEncoding.GetPreamble().Length -gt 0) { [Console]::InputEncoding = $script:Utf8 }
} catch { }

# One argument, as the rules above read it back unchanged.
function ConvertTo-WindowsArgument([string]$argument) {
  if ($argument.IndexOf([char]0) -ge 0) { throw 'an argument holds a NUL character, which no Windows command line can carry' }
  if ($argument.Length -gt 0 -and $argument -notmatch '[\s"]') { return $argument }
  $out = New-Object System.Text.StringBuilder
  [void]$out.Append('"')
  $slashes = 0
  foreach ($c in $argument.ToCharArray()) {
    if ($c -eq [char]'\') { $slashes++; continue }
    if ($c -eq [char]'"') { [void]$out.Append([char]'\', 2 * $slashes + 1) }
    elseif ($slashes -gt 0) { [void]$out.Append([char]'\', $slashes) }
    [void]$out.Append($c)
    $slashes = 0
  }
  # Backslashes before the closing quote are doubled, so the quote still closes.
  [void]$out.Append([char]'\', 2 * $slashes)
  [void]$out.Append('"')
  return $out.ToString()
}

# The whole command line for a list of arguments.
function ConvertTo-WindowsCommandLine([string[]]$arguments) {
  if ($null -eq $arguments) { return '' }
  return (($arguments | ForEach-Object { ConvertTo-WindowsArgument $_ }) -join ' ')
}

# A program started with an argument list; the list becomes one command line by the rules above, on every PowerShell
# (on Linux, .NET splits the same line back by the same rules, so the tests there run this very path).
function New-StartInfo([string]$program, [string[]]$arguments) {
  $start = New-Object System.Diagnostics.ProcessStartInfo
  $found = Get-Command $program -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1
  $start.FileName = if ($null -ne $found) { $found.Source } else { $program }
  $start.UseShellExecute = $false
  $start.CreateNoWindow = $true
  $start.Arguments = ConvertTo-WindowsCommandLine $arguments
  return $start
}

# Runs a program; its exit code, its output as text (UTF-8) or into a file, its error stream. Input from a file or text.
function Invoke-Program([string]$program, [string[]]$arguments, [string]$InputFile = '', [string]$InputText = $null, [string]$OutputFile = '') {
  $start = New-StartInfo $program $arguments
  $start.RedirectStandardInput = $true
  $start.RedirectStandardOutput = $true
  $start.RedirectStandardError = $true
  if ($OutputFile -eq '') { $start.StandardOutputEncoding = $script:Utf8 }
  $start.StandardErrorEncoding = $script:Utf8
  $process = [Diagnostics.Process]::Start($start)
  $errors = $process.StandardError.ReadToEndAsync()
  $sink = $null
  if ($OutputFile -ne '') {
    $sink = [IO.File]::Create($OutputFile)
    $copied = $process.StandardOutput.BaseStream.CopyToAsync($sink)
  } else {
    $copied = $process.StandardOutput.ReadToEndAsync()
  }
  try {
    if ($InputFile -ne '') {
      $source = [IO.File]::OpenRead($InputFile)
      try { $source.CopyTo($process.StandardInput.BaseStream) } finally { $source.Dispose() }
    } elseif ($null -ne $InputText) {
      $bytes = $script:Utf8.GetBytes($InputText)
      $process.StandardInput.BaseStream.Write($bytes, 0, $bytes.Length)
    }
  } catch [System.IO.IOException] {
    # The program ended without reading all of it; its exit code and words say why.
  } finally {
    try { $process.StandardInput.Close() } catch { }
  }
  $process.WaitForExit()
  $copied.Wait()
  if ($null -ne $sink) { $sink.Dispose() }
  $out = if ($OutputFile -eq '') { $copied.Result } else { '' }
  return @{ Code = $process.ExitCode; Out = $out; Err = $errors.Result }
}

# Runs a program in this window (its input, output and errors are this script's own); its exit code.
function Invoke-Inherited([string]$program, [string[]]$arguments) {
  $start = New-StartInfo $program $arguments
  $start.CreateNoWindow = $false
  $process = [Diagnostics.Process]::Start($start)
  $process.WaitForExit()
  return $process.ExitCode
}
