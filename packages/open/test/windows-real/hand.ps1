# The operator's hand and eyes for the Windows end-to-end check (run.ps1 here; D-598). It types on the keyboard into
# whatever window Windows has in front, and reads what the windows say through Windows' own accessibility interface (UI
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
  public static IntPtr Front() { return GetForegroundWindow(); }
  // The window whose control has the keyboard, as Windows says of the thread in front.
  public static IntPtr Keyboard() { Info info = new Info(); info.size = Marshal.SizeOf(typeof(Info)); return GetGUIThreadInfo(0, ref info) && info.focus != IntPtr.Zero ? GetAncestor(info.focus, 2) : IntPtr.Zero; }
  public static string Class(IntPtr window) { StringBuilder text = new StringBuilder(256); GetClassName(window, text, 256); return text.ToString(); }
  public static string Title(IntPtr window) { StringBuilder text = new StringBuilder(512); GetWindowText(window, text, 512); return text.ToString(); }
}
'@
$Element = [System.Windows.Automation.AutomationElement]
$Everything = [System.Windows.Automation.Condition]::TrueCondition
$TerminalClass = 'CASCADIA_HOSTING_WINDOW_CLASS'

# Every step waits for what it needs to see, looking four times a second, and gives up after $StepSeconds with a picture
# of the screen. Measured on windows-latest: the slowest step but the install takes 9 s; the install and JUNO's start
# are given $InstallSeconds. These are hang guards, not checks of speed (D-471): each is over ten times what was measured.
$StepSeconds = 90
$InstallSeconds = 300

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

# A window of JUNO's (or Windows' own, for JUNO) that is in front and has the keyboard.
function Wait-Front([string]$title, [string]$says, [int]$seconds = $StepSeconds) {
  $window = Wait-Until ("in front, with the keyboard: '$title'" + (Get-Saying $says)) {
    $front = [Eyes]::Front()
    if ([Eyes]::Title($front) -cne $title -or [Eyes]::Keyboard() -ne $front) { return $null }
    $found = $Element::FromHandle($front)
    if ($says -and -not (Get-Words $found).Contains($says)) { return $null }
    return $found
  } $seconds
  return $window
}

function Send-Keys([string]$keys) { [System.Windows.Forms.SendKeys]::SendWait($keys) }

# A file name typed into Windows' own file picker. The picker has the keyboard before its file name field does, and keys
# typed in between are lost; so this waits for the field, and presses Enter only when the field holds the whole name (D-621).
function Send-FileName([string]$path) {
  Wait-Until "the picker's file name field has the keyboard" { $Element::FocusedElement.Current.ClassName -eq 'Edit' } | Out-Null
  Send-Keys $path
  Wait-Until 'the field holds the whole name' { $Element::FocusedElement.GetCurrentPattern([System.Windows.Automation.ValuePattern]::Pattern).Current.Value -eq $path } | Out-Null
  Send-Keys '{ENTER}'
}

# JUNO's window: the Windows Terminal window in front, titled JUNO, with the keyboard.
function Wait-Terminal([string]$says, [int]$seconds = $StepSeconds) {
  Wait-Until ("JUNO's window, in front" + (Get-Saying $says)) {
    $front = [Eyes]::Front()
    if ([Eyes]::Class($front) -ne $TerminalClass -or [Eyes]::Title($front) -notlike '*JUNO') { return $false }
    return (-not $says) -or (Read-Terminal).Contains($says)
  } $seconds | Out-Null
}
# Its text, each run of spaces and line ends as one space: a line the window wrapped reads as it was written.
function Read-Terminal {
  $text = ''
  foreach ($window in $Element::RootElement.FindAll('Children', $Everything)) {
    if ($window.Current.ClassName -ne $TerminalClass -or $window.Current.Name -notlike '*JUNO') { continue }
    $control = $window.FindFirst('Descendants', (New-Object System.Windows.Automation.PropertyCondition $Element::ClassNameProperty, 'TermControl'))
    $text += $control.GetCurrentPattern([System.Windows.Automation.TextPattern]::Pattern).DocumentRange.GetText(-1)
  }
  return ($text -replace '\s+', ' ')
}
function Send-Line([string]$line) {
  Wait-Terminal ''
  Send-Keys ($line + '{ENTER}')
}
function Test-Terminal {
  foreach ($window in $Element::RootElement.FindAll('Children', $Everything)) { if ($window.Current.ClassName -eq $TerminalClass -and $window.Current.Name -like '*JUNO') { return $true } }
  return $false
}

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
      if ($window.Current.ClassName -ne $TerminalClass -and $window.Current.Name -like '*JUNO*') { Write-Output "  $((Get-Words $window) -replace '\s+', ' ')" }
    } catch { }
  }
  try { Write-Output "JUNO's window says: $(Read-Terminal)" } catch { }
  try {
    $bounds = [System.Windows.Forms.Screen]::PrimaryScreen.Bounds
    $picture = New-Object System.Drawing.Bitmap $bounds.Width, $bounds.Height
    [System.Drawing.Graphics]::FromImage($picture).CopyFromScreen(0, 0, 0, 0, $bounds.Size)
    $picture.Save((Join-Path $folder 'screen.png'))
  } catch { }
}
