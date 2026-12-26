param([Parameter(Mandatory = $true)][string]$File)
$ErrorActionPreference = 'Stop'
$clock = [Diagnostics.Stopwatch]::StartNew()
[Console]::Out.WriteLine("process started " + ((Get-Date) - (Get-Process -Id $PID).StartTime).TotalMilliseconds)
$assembly = [AppDomain]::CurrentDomain.DefineDynamicAssembly((New-Object Reflection.AssemblyName 'JunoHolders'), [Reflection.Emit.AssemblyBuilderAccess]::Run)
$type = $assembly.DefineDynamicModule('JunoHolders').DefineType('JunoHolders', 'Public,Class')
$number = [uint32].MakeByRefType()
foreach ($call in @(
  @('RmStartSession', @($number, [int], [Text.StringBuilder])),
  @('RmRegisterResources', @([uint32], [uint32], [string[]], [uint32], [IntPtr], [uint32], [IntPtr])),
  @('RmGetList', @([uint32], $number, $number, [byte[]], $number)),
  @('RmEndSession', @([uint32])))) {
  $made = $type.DefinePInvokeMethod($call[0], 'rstrtmgr.dll', 'Public,Static,PinvokeImpl', 'Standard', [int], [Type[]]$call[1], 'Winapi', 'Unicode')
  $made.SetImplementationFlags('PreserveSig')
}
$manager = $type.CreateType()
[Console]::Out.WriteLine("made " + $clock.ElapsedMilliseconds)
[uint32]$session = 0; [uint32]$needed = 0; [uint32]$count = 64; [uint32]$reasons = 0
$found = New-Object byte[] (64 * 668)
[Console]::Out.WriteLine("start " + $manager::RmStartSession([ref]$session, 0, (New-Object Text.StringBuilder 33)) + " " + $clock.ElapsedMilliseconds)
[Console]::Out.WriteLine("register " + $manager::RmRegisterResources($session, 1, [string[]]@($File), 0, [IntPtr]::Zero, 0, [IntPtr]::Zero) + " " + $clock.ElapsedMilliseconds)
[Console]::Out.WriteLine("list " + $manager::RmGetList($session, [ref]$needed, [ref]$count, $found, [ref]$reasons) + " " + $clock.ElapsedMilliseconds)
for ($each = 0; $each -lt $count; $each++) { [Console]::Out.WriteLine("name " + ([Text.Encoding]::Unicode.GetString($found, $each * 668 + 12, 512) -split "`0")[0]) }
[Console]::Out.WriteLine("end " + $manager::RmEndSession($session) + " " + $clock.ElapsedMilliseconds)
