# The operator's hand and eyes for the check of JUNO in a real Windows window (window.ps1; D-598, D-740). It types on the
# keyboard into whatever window Windows has in front, and reads what the windows say through Windows' own accessibility interface (UI
# Automation). It never points at a window to answer it, so a window of JUNO's that opened behind another, or without
# the focus, is not answered and the check fails. The one exception is Windows' own key window, whose buttons are
# pressed through UI Automation: Windows does not take typed keys there from a program.
Add-Type -AssemblyName System.Windows.Forms, System.Drawing, UIAutomationClient, UIAutomationTypes
Add-Type -TypeDefinition @'
using System; using System.Runtime.InteropServices; using System.Text;
public static class Eyes {
  [StructLayout(LayoutKind.Sequential)] struct Rect { public int l, t, r, b; }
  [StructLayout(LayoutKind.Sequential)] struct Info { public int size, flags; public IntPtr active, focus, capture, menu, move, caret; public Rect rect; }
  [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] static extern bool GetGUIThreadInfo(uint thread, ref Info info);
  [DllImport("user32.dll")] static extern IntPtr GetAncestor(IntPtr window, uint which);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetClassName(IntPtr window, StringBuilder text, int size);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetWindowText(IntPtr window, StringBuilder text, int size);
  [DllImport("user32.dll")] public static extern bool IsWindow(IntPtr window);
  public static IntPtr Front() { return GetForegroundWindow(); }
  // The window whose control has the keyboard, as Windows says of the thread in front.
  public static IntPtr Keyboard() { Info info = new Info(); info.size = Marshal.SizeOf(typeof(Info)); return GetGUIThreadInfo(0, ref info) && info.focus != IntPtr.Zero ? GetAncestor(info.focus, 2) : IntPtr.Zero; }
  public static string Class(IntPtr window) { StringBuilder text = new StringBuilder(256); GetClassName(window, text, 256); return text.ToString(); }
  public static string Title(IntPtr window) { StringBuilder text = new StringBuilder(512); GetWindowText(window, text, 512); return text.ToString(); }
}
'@
$Element = [System.Windows.Automation.AutomationElement]
$Everything = [System.Windows.Automation.Condition]::TrueCondition
# Windows Terminal, and the older console window: Windows opens a command's window in the one the PC is set to.
$TerminalClasses = @('CASCADIA_HOSTING_WINDOW_CLASS', 'ConsoleWindowClass')

# Every step waits for what it needs to see, looking four times a second, and gives up after $StepSeconds with a picture
# of the screen. Measured on windows-latest: the slowest step but the install takes 9 s; the install, 2 min on GitHub's
# slowest Windows, is given $InstallSeconds. These are hang guards, not checks of speed (D-471).
$StepSeconds = 90
$InstallSeconds = 420

function Wait-Until([string]$what, [scriptblock]$look, [int]$seconds = $StepSeconds) {
  $watch = [Diagnostics.Stopwatch]::StartNew()
  while ($watch.Elapsed.TotalSeconds -lt $seconds) {
    # A window can close while it is being read; the next look sees what is there then.
    try { $seen = & $look } catch { $seen = $null }
    if ($seen) { Write-Output "     [$([int]$Clock.Elapsed.TotalSeconds) s] $what" | Out-Host; return $seen }
    Start-Sleep -Milliseconds 250
  }
  throw "not seen in $seconds s: $what"
}

function Get-Words($window) {
  $words = @($window.Current.Name)
  foreach ($part in $window.FindAll('Descendants', $Everything)) { if ($part.Current.Name -ne '') { $words += $part.Current.Name } }
  return ($words -join "`n")
}

function Get-Saying([string]$says) { if ($says) { return ", saying '$says'" }; return '' }

function Send-Keys([string]$keys) { [System.Windows.Forms.SendKeys]::SendWait($keys) }

# The handles of the terminal windows on the screen: a machine of GitHub's may have some of its own.
function Get-Terminals { return @($Element::RootElement.FindAll('Children', $Everything) | Where-Object { $TerminalClasses -contains $_.Current.ClassName } | ForEach-Object { $_.Current.NativeWindowHandle }) }

# Does what opens JUNO's window, and waits until a new terminal window is in front.
$script:Terminal = [IntPtr]::Zero
function Open-Terminal([scriptblock]$open) {
  $before = Get-Terminals
  & $open
  $script:Terminal = Wait-Until 'a new terminal window, in front' {
    $front = [Eyes]::Front()
    if ($TerminalClasses -contains [Eyes]::Class($front) -and $before -notcontains [int]$front) { return $front }
    return $null
  }
}

# JUNO's window in front, once it says `$says`.
function Wait-Terminal([string]$says, [int]$seconds = $StepSeconds) {
  Wait-Until ("JUNO's window, in front" + (Get-Saying $says)) {
    if ([Eyes]::Front() -ne $script:Terminal) { return $false }
    return (-not $says) -or (Read-Terminal).Contains($says)
  } $seconds | Out-Null
}
# Its text, each run of spaces and line ends as one space: a line the window wrapped reads as it was written.
function Read-Terminal {
  $text = ''
  foreach ($part in $Element::FromHandle($script:Terminal).FindAll('Subtree', (New-Object System.Windows.Automation.PropertyCondition $Element::IsTextPatternAvailableProperty, $true))) {
    $text += $part.GetCurrentPattern([System.Windows.Automation.TextPattern]::Pattern).DocumentRange.GetText(-1)
  }
  return ($text -replace '\s+', ' ')
}
function Send-Line([string]$line) {
  Wait-Terminal ''
  Send-Keys ($line + '{ENTER}')
}
# A text put in from Windows' clipboard, as he pastes a path. Enter could overtake it (D-607), so it is seen first.
function Send-Pasted([string]$text) {
  Wait-Terminal ''
  [System.Windows.Forms.Clipboard]::SetText($text)
  Send-Keys '^v'
  Wait-Terminal $text
  Send-Keys '{ENTER}'
}
function Wait-Closed { Wait-Until "JUNO's window has closed" { -not [Eyes]::IsWindow($script:Terminal) } | Out-Null }

# Windows' own window about JUNO's key: `$words` tells which; its button is pressed through UI Automation.
function Wait-KeyWindow([string]$words) {
  return Wait-Until "Windows' own key window, in front, saying `"$words`"" {
    $front = [Eyes]::Front()
    if ([Eyes]::Class($front) -ne 'Credential Dialog Xaml Host') { return $null }
    $window = $Element::FromHandle($front)
    if (-not (Get-Words $window).Contains($words)) { return $null }
    return $window
  }
}
# A part of that window. Windows shows the window, and its words, before its buttons are there to press (D-607).
function Get-Part($window, [string]$id) {
  return Wait-Until "its part $id is there" {
    $part = $window.FindFirst('Descendants', (New-Object System.Windows.Automation.PropertyCondition $Element::AutomationIdProperty, $id))
    if ($null -eq $part -or -not $part.Current.IsEnabled) { return $null }
    return $part
  }
}
function Invoke-Part($window, [string]$id) { (Get-Part $window $id).GetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern).Invoke() }

# What is on the screen, for a step that failed.
function Write-Screen([string]$folder) {
  Write-Output "in front: `"$([Eyes]::Title([Eyes]::Front()))`" ($([Eyes]::Class([Eyes]::Front()))); the keyboard: `"$([Eyes]::Title([Eyes]::Keyboard()))`""
  foreach ($window in $Element::RootElement.FindAll('Children', $Everything)) {
    try {
      Write-Output "window `"$($window.Current.Name)`" ($($window.Current.ClassName))"
      if ($TerminalClasses -notcontains $window.Current.ClassName -and $window.Current.Name -like '*JUNO*') { Write-Output "  $((Get-Words $window) -replace '\s+', ' ')" }
    } catch { }
  }
  try { Write-Output "the terminal says: $(Read-Terminal)" } catch { }
  try {
    $bounds = [System.Windows.Forms.Screen]::PrimaryScreen.Bounds
    $picture = New-Object System.Drawing.Bitmap $bounds.Width, $bounds.Height
    [System.Drawing.Graphics]::FromImage($picture).CopyFromScreen(0, 0, 0, 0, $bounds.Size)
    $picture.Save((Join-Path $folder 'screen.png'))
  } catch { }
}
