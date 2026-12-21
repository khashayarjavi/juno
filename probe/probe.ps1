$ErrorActionPreference='Continue'
Add-Type -AssemblyName System.Windows.Forms,System.Drawing,UIAutomationClient,UIAutomationTypes
New-Item -ItemType Directory -Force shots | Out-Null
"session $((Get-Process -Id $PID).SessionId) interactive $([Environment]::UserInteractive) user $env:USERNAME"
Add-Type @'
using System; using System.Runtime.InteropServices;
public static class N {
 [DllImport("ncrypt.dll",CharSet=CharSet.Unicode)] static extern int NCryptOpenStorageProvider(out IntPtr p,string n,int f);
 [DllImport("ncrypt.dll",CharSet=CharSet.Unicode)] static extern int NCryptCreatePersistedKey(IntPtr p,out IntPtr k,string a,string n,int s,int f);
 [DllImport("ncrypt.dll",CharSet=CharSet.Unicode)] static extern int NCryptOpenKey(IntPtr p,out IntPtr k,string n,int s,int f);
 [DllImport("ncrypt.dll",CharSet=CharSet.Unicode)] static extern int NCryptSetProperty(IntPtr h,string n,ref UI v,int c,int f);
 [DllImport("ncrypt.dll")] static extern int NCryptFinalizeKey(IntPtr k,int f);
 [DllImport("ncrypt.dll")] static extern int NCryptSignHash(IntPtr k,ref PAD p,byte[] h,int c,byte[] s,int cs,out int r,int f);
 [StructLayout(LayoutKind.Sequential,CharSet=CharSet.Unicode)] public struct UI { public int v,f; public string a,b,c; }
 [StructLayout(LayoutKind.Sequential,CharSet=CharSet.Unicode)] public struct PAD { public string a; }
 public static string Silent(string n,int flags){ IntPtr p,k; NCryptOpenStorageProvider(out p,"Microsoft Software Key Storage Provider",0);
  int c=NCryptCreatePersistedKey(p,out k,"RSA",n,0,0x80); var u=new UI{v=1,f=flags,a="t",b="JUNO",c="d"}; int s=NCryptSetProperty(k,"UI Policy",ref u,Marshal.SizeOf(u),0);
  int f=NCryptFinalizeKey(k,0x40); return String.Format("create {0:x} set {1:x} finalize-silent {2:x}",c,s,f)+" | "+Sign(n,0x40); }
 public static string Sign(string n,int fl){ IntPtr p,k; NCryptOpenStorageProvider(out p,"Microsoft Software Key Storage Provider",0); int o=NCryptOpenKey(p,out k,n,0,0); var pad=new PAD{a="SHA256"}; int r; int g=NCryptSignHash(k,ref pad,new byte[32],32,new byte[256],256,out r,2|fl); return String.Format("open {0:x} sign flags {1:x} -> {2:x}",o,fl,g); }
}
'@
"silent protect: " + [N]::Silent('probe-silent',1)
"silent none: " + [N]::Silent('probe-none',0)
$ps=(Get-Process -Id $PID).Path
function Shot($n){ try { $b=[System.Windows.Forms.SystemInformation]::VirtualScreen; $m=New-Object System.Drawing.Bitmap $b.Width,$b.Height; $g=[System.Drawing.Graphics]::FromImage($m); $g.CopyFromScreen($b.Location,[System.Drawing.Point]::Empty,$b.Size); $m.Save("$PWD\shots\$n.png"); "shot $n" } catch { "noshot $_" } }
function Dump {
  $root=[System.Windows.Automation.AutomationElement]::RootElement
  foreach($w in $root.FindAll('Children',[System.Windows.Automation.Condition]::TrueCondition)){ "WINDOW '$($w.Current.Name)' class=$($w.Current.ClassName) pid=$($w.Current.ProcessId) $((Get-Process -Id $w.Current.ProcessId).ProcessName)"
   if($w.Current.ClassName -notmatch 'Progman|Shell_TrayWnd|ConsoleWindow'){ foreach($e in $w.FindAll('Descendants',[System.Windows.Automation.Condition]::TrueCondition)){ "   $($e.Current.ControlType.ProgrammaticName) '$($e.Current.Name)' id=$($e.Current.AutomationId) focus=$($e.Current.HasKeyboardFocus) enabled=$($e.Current.IsEnabled)" } } }
}
function Step($tag,$a,$keys){ "=== $tag"
  $p=Start-Process $ps -ArgumentList (@('-NoProfile','-ExecutionPolicy','Bypass','-File','probe\create.ps1')+$a) -PassThru -NoNewWindow -RedirectStandardOutput "out-$tag.txt"
  Start-Sleep 6; Shot "$tag-0"; if(-not $p.HasExited){ Dump }
  $i=1; foreach($k in $keys){ if($p.HasExited){break}; "send $k"; [System.Windows.Forms.SendKeys]::SendWait($k); Start-Sleep 3; Shot "$tag-$i"; if(-not $p.HasExited){Dump}; $i++ }
  if(-not $p.WaitForExit(3000)){ "still waiting; killed"; $p.Kill(); Start-Sleep 1 }
  Get-Content "out-$tag.txt" }
Step 'c1' @('probe-ui','ProtectKey','create') @('{ENTER}')
"after c1 silent sign: " + [N]::Sign('probe-ui',0x40)
Step 's1' @('probe-ui','x','sign') @('{ESC}')
Step 's2' @('probe-ui','x','sign') @('{ENTER}','{ENTER}')
