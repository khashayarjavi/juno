# The programs that have a file open, one name a line, as Windows' own Restart Manager tells them (D-767):
#   juno-holders.ps1 <file>
# https://learn.microsoft.com/en-us/windows/win32/api/restartmanager/nf-restartmanager-rmgetlist
param([Parameter(Mandatory = $true)][string]$File)
$ErrorActionPreference = 'Stop'
# Only the one part of PowerShell this needs, by its place: looking for a command by its name, PowerShell first reads every
# module of the computer, which took 41 s on a Windows just started.
$PSModuleAutoLoadingPreference = 'None'
Import-Module "$PSHOME\Modules\Microsoft.PowerShell.Utility\Microsoft.PowerShell.Utility.psd1"
[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)

Add-Type -TypeDefinition @'
using System;
using System.Collections.Generic;
using System.Runtime.InteropServices;
using System.Text;
public static class JunoHolders {
  [StructLayout(LayoutKind.Sequential)] struct Unique { public int id; public System.Runtime.InteropServices.ComTypes.FILETIME started; }
  [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)] struct Info {
    public Unique process;
    [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 256)] public string name;
    [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 64)] public string service;
    public int type; public uint status; public uint session;
    [MarshalAs(UnmanagedType.Bool)] public bool restartable;
  }
  [DllImport("rstrtmgr.dll", CharSet = CharSet.Unicode)] static extern int RmStartSession(out uint session, int flags, StringBuilder key);
  [DllImport("rstrtmgr.dll", CharSet = CharSet.Unicode)] static extern int RmRegisterResources(uint session, uint files, string[] names, uint programs, IntPtr none, uint services, IntPtr nothing);
  [DllImport("rstrtmgr.dll", CharSet = CharSet.Unicode)] static extern int RmGetList(uint session, out uint needed, ref uint count, [In, Out] Info[] found, ref uint reasons);
  [DllImport("rstrtmgr.dll")] static extern int RmEndSession(uint session);
  static void Must(int code) { if (code != 0) throw new System.ComponentModel.Win32Exception(code); }
  public static List<string> Of(string file) {
    uint session;
    Must(RmStartSession(out session, 0, new StringBuilder(33)));
    try {
      Must(RmRegisterResources(session, 1, new[] { file }, 0, IntPtr.Zero, 0, IntPtr.Zero));
      // More than this many hold no file of a project; those beyond it are not named.
      uint needed, count = 64, reasons = 0;
      var found = new Info[count];
      Must(RmGetList(session, out needed, ref count, found, ref reasons));
      var names = new List<string>();
      for (int each = 0; each < count; each++) if (!String.IsNullOrEmpty(found[each].name)) if (!names.Contains(found[each].name)) names.Add(found[each].name);
      return names;
    } finally { RmEndSession(session); }
  }
}
'@
foreach ($name in [JunoHolders]::Of($File)) { [Console]::Out.WriteLine($name) }
