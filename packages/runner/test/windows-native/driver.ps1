# The operator's hand on a real Windows, for run.ps1 (the director's ruling of 2026-12-22, item 5; D-587). It runs beside
# the scripts under test and answers the windows no stand-in answers, through Windows' own accessibility interface (UI
# Automation), as this file of rules says at that moment:
#
#   create   Windows' "This app needs to create a cryptographic key": ok (clears "Require a password", then OK) or cancel
#   use      Windows' "Do you want to allow the app to access your private key?": allow or deny
#
# Each answer is one line of the log. It ends when the stop file is there.
param([string]$Rules, [string]$Log, [string]$Stop)
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName UIAutomationClient, UIAutomationTypes
Add-Type -TypeDefinition @'
using System; using System.Runtime.InteropServices; using System.Text;
public static class Hand {
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetClassName(IntPtr window, StringBuilder name, int size);
  public static string Front() { var name = new StringBuilder(256); GetClassName(GetForegroundWindow(), name, 256); return name.ToString(); }
}
'@
$A = [System.Windows.Automation.AutomationElement]
$All = [System.Windows.Automation.Condition]::TrueCondition

function Write-Hand([string]$line) { [IO.File]::AppendAllText($Log, "$line`n") }

function Answer-Window($window, $rule) {
  $class = $window.Current.ClassName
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
  }
}

Write-Hand 'ready'
while (-not (Test-Path -LiteralPath $Stop)) {
  try {
    $rule = [IO.File]::ReadAllText($Rules) | ConvertFrom-Json
    foreach ($window in $A::RootElement.FindAll('Children', $All)) {
      # A window can close while it is being read; the next pass sees what is there then.
      try { Answer-Window $window $rule } catch { Write-Hand "passed over: $($_.Exception.Message)" }
    }
  } catch { }
  Start-Sleep -Milliseconds 300
}
