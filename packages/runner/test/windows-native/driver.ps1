# The operator's hand on a real Windows, for run.ps1 (the director's ruling of 2026-12-22, item 5; D-587). It runs beside
# the scripts under test and answers the windows no stand-in answers, through Windows' own accessibility interface (UI
# Automation) and window messages, as this file of rules says at that moment:
#
#   create   Windows' "This app needs to create a cryptographic key": ok (clears "Require a password", then OK) or cancel
#   use      Windows' "Do you want to allow the app to access your private key?": allow or deny
#   approve  JUNO's approval window: approve, cancel, enter (Enter as the window opens), or enter-approve (Tab to the
#            Approve button, Enter on it, then a click on Cancel: the messages are handled in that order, so an Enter
#            that approved would show)
#
# A message box of JUNO's is closed. Each answer is one line of the log. It ends when the stop file is there.
param([string]$Rules, [string]$Log, [string]$Stop)
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName UIAutomationClient, UIAutomationTypes
Add-Type -TypeDefinition @'
using System; using System.Runtime.InteropServices; using System.Text;
public static class Hand {
  [DllImport("user32.dll")] public static extern bool PostMessage(IntPtr window, uint message, IntPtr w, IntPtr l);
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetClassName(IntPtr window, StringBuilder name, int size);
  public static string Front() { var name = new StringBuilder(256); GetClassName(GetForegroundWindow(), name, 256); return name.ToString(); }
}
'@
$A = [System.Windows.Automation.AutomationElement]
$All = [System.Windows.Automation.Condition]::TrueCondition
$IsWindow = New-Object System.Windows.Automation.PropertyCondition ($A::ControlTypeProperty), ([System.Windows.Automation.ControlType]::Window)
$KeyDown = 0x100; $KeyUp = 0x101; $Click = 0xF5; $Tab = 9; $Enter = 13

function Write-Hand([string]$line) { [IO.File]::AppendAllText($Log, "$line`n") }
function Send-Key([IntPtr]$to, [int]$key) {
  [void][Hand]::PostMessage($to, $KeyDown, [IntPtr]$key, [IntPtr]1)
  [void][Hand]::PostMessage($to, $KeyUp, [IntPtr]$key, [IntPtr]0xC0000001L)
}
function Send-Click([IntPtr]$to) { [void][Hand]::PostMessage($to, $Click, [IntPtr]::Zero, [IntPtr]::Zero) }

function Answer-Window($window, $rule) {
  $class = $window.Current.ClassName
  $title = $window.Current.Name
  if ($class -eq 'Credential Dialog Xaml Host') {
    $parts = @{}; $words = ''
    foreach ($part in $window.FindAll('Descendants', $All)) { $words += " $($part.Current.Name)"; $parts[$part.Current.AutomationId] = $part }
    $front = "in front: $([Hand]::Front())"
    $press = [System.Windows.Automation.InvokePattern]::Pattern
    if ($words -match 'create a cryptographic key') {
      if ($rule.create -eq 'ok') {
        $box = $parts['CheckBoxField_2'].GetCurrentPattern([System.Windows.Automation.TogglePattern]::Pattern)
        if ($box.Current.ToggleState -eq 'On') { $box.Toggle(); Write-Hand 'create: password box cleared'; return }
        $parts['OkButton'].GetCurrentPattern($press).Invoke(); Write-Hand "create: ok, $front"
      } else { $parts['CancelButton'].GetCurrentPattern($press).Invoke(); Write-Hand 'create: cancel' }
    } elseif ($words -match 'access your private key') {
      if ($rule.use -eq 'allow') { $parts['OkButton'].GetCurrentPattern($press).Invoke(); Write-Hand "use: allow, $front" }
      else { $parts['CancelButton'].GetCurrentPattern($press).Invoke(); Write-Hand 'use: deny' }
    }
  } elseif ($title -eq 'JUNO: do you approve this?') {
    $buttons = @{}; $words = @()
    foreach ($part in $window.FindAll('Descendants', $All)) {
      # UI Automation calls every Windows Forms control here a pane: the buttons are known by their names.
      if (@('Approve', 'Cancel') -ccontains $part.Current.Name -and $part.Current.NativeWindowHandle -ne 0) { $buttons[$part.Current.Name] = [IntPtr]$part.Current.NativeWindowHandle } elseif ($part.Current.Name -ne '') { $words += $part.Current.Name }
    }
    if (-not $buttons.ContainsKey('Approve') -or -not $buttons.ContainsKey('Cancel')) { return }
    switch ($rule.approve) {
      'approve' { Send-Click $buttons['Approve'] }
      'enter' { Send-Key $buttons['Cancel'] $Enter }
      'enter-approve' { Send-Key $buttons['Cancel'] $Tab; Send-Key $buttons['Approve'] $Enter; Send-Click $buttons['Cancel'] }
      default { Send-Click $buttons['Cancel'] }
    }
    Write-Hand "approve: $($rule.approve), it says: $(($words -join ' | ') -replace '\s+', ' ')"
  } elseif ($class -eq '#32770' -and $title -like 'JUNO*') {
    foreach ($part in $window.FindAll('Children', $All)) {
      if ($part.Current.Name -ceq 'OK') { Send-Click ([IntPtr]$part.Current.NativeWindowHandle) } elseif ($part.Current.Name -ne '') { Write-Hand "box: $($part.Current.Name -replace '\s+', ' ')" }
    }
  }
}

Write-Hand 'ready'
while (-not (Test-Path -LiteralPath $Stop)) {
  try {
    $rule = [IO.File]::ReadAllText($Rules) | ConvertFrom-Json
    foreach ($window in $A::RootElement.FindAll('Children', $All)) {
      # A window can close while it is being read; the next pass sees what is there then.
      # UI Automation gives a window that another one owns as that one's child: JUNO's message boxes have an owner (D-593).
      try {
        Answer-Window $window $rule
        foreach ($owned in $window.FindAll('Children', $IsWindow)) { Answer-Window $owned $rule }
      } catch { Write-Hand "passed over: $($_.Exception.Message)" }
    }
  } catch { }
  Start-Sleep -Milliseconds 300
}
