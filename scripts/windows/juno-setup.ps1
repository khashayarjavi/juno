# Only for the JUNO Setup of an earlier JUNO, the one that put JUNO inside WSL (D-737, D-742). That Setup first brings its
# folder to the latest JUNO on GitHub and then starts this file there with --updated. The latest JUNO is another program,
# set up with one pasted line, and holds nothing the earlier one runs on. So this puts the folder back as it was, which the
# earlier JUNO's shortcut and its start at logon need, and says in a window how to get the new one. Nothing is installed.

$Repo = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..\..'.Replace('\', [IO.Path]::DirectorySeparatorChar)))
$Title = 'JUNO Setup'
$Git = if ($env:JUNO_GIT) { $env:JUNO_GIT } else { 'git' }
# The line of the guide, read before the folder goes back.
$Guide = [IO.File]::ReadAllText((Join-Path (Join-Path $Repo 'docs') 'using-juno.md'))
$Line = [regex]::Match($Guide, '(?m)^- \*\*Windows 11:\*\* `(.+)`').Groups[1].Value

function Show-Words([string]$text) {
  if (Get-Command Show-Info -ErrorAction SilentlyContinue) { Show-Info $Title $text; return }
  Add-Type -AssemblyName System.Windows.Forms
  [void][System.Windows.Forms.MessageBox]::Show($text, $Title)
}

# Where the folder was before that Setup moved it, if the earlier JUNO's app is there.
$Before = "$(& $Git -C $Repo rev-parse --verify --quiet 'HEAD@{1}^{commit}')".Trim()
$Back = $false
if ($Before -ne '') {
  & $Git -C $Repo cat-file -e "$($Before):scripts/windows/juno-app.ps1"
  if ($LASTEXITCODE -eq 0) {
    & $Git -C $Repo -c core.hooksPath=NUL checkout --quiet --detach $Before
    $Back = ($LASTEXITCODE -eq 0)
  }
}
# The earlier JUNO's own windows, as it is on the disk again.
if ($Back) { . (Join-Path $PSScriptRoot 'juno-lib.ps1') }

$Copied = $false
try { Set-Clipboard -Value $Line -ErrorAction Stop; $Copied = (((Get-Clipboard -ErrorAction Stop) -join '') -eq $Line) } catch { $Copied = $false }
$Paste = if ($Copied) { ' (JUNO Setup has copied it: paste it with Ctrl+V)' } else { '' }
$How = "Open Command Prompt from the Start menu, put this line in it$Paste, and press Enter:`n`n$Line"
$Now = if ($Back) { 'Nothing was changed: the JUNO you have works as before.' } else { "The JUNO you have could not be put back in its folder ($Repo), so it may not open until the new one is set up. Your projects, keys and history are safe inside WSL." }
Show-Words "There is a new JUNO that needs no WSL. It is set up in another way, and brings your projects, settings, keys and packages over.`n`n$How`n`n$Now"
if ($Back) { exit 0 } else { exit 1 }
