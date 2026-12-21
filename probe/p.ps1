$ErrorActionPreference='Continue'
Add-Type -AssemblyName System.Windows.Forms,System.Drawing,UIAutomationClient,UIAutomationTypes
New-Item -ItemType Directory -Force shots | Out-Null
$ps=(Get-Process -Id $PID).Path
[IO.File]::WriteAllText("$PWD\req.json",'{"project":"p","action":"act","trust":"edit","says":["edit files"],"signing_bytes":"AAAA"}')
[IO.File]::WriteAllText("$PWD\rules.json",'{"create":"ok","use":"deny","approve":"none"}')
$d=Start-Process $ps -ArgumentList "-NoProfile -ExecutionPolicy Bypass -File packages\runner\test\windows-native\driver.ps1 -Rules `"$PWD\rules.json`" -Log `"$PWD\hand.log`" -Stop `"$PWD\stop`"" -PassThru -NoNewWindow -RedirectStandardError d.err
$p=Start-Process $ps -ArgumentList '-NoProfile -ExecutionPolicy Bypass -File scripts\windows\juno-approve.ps1' -RedirectStandardInput req.json -RedirectStandardOutput a.out -RedirectStandardError a.err -NoNewWindow -PassThru
Start-Sleep 8
$b=[System.Windows.Forms.SystemInformation]::VirtualScreen; $m=New-Object System.Drawing.Bitmap $b.Width,$b.Height; $g=[System.Drawing.Graphics]::FromImage($m); $g.CopyFromScreen($b.Location,[System.Drawing.Point]::Empty,$b.Size); $m.Save("$PWD\shots\a.png")
"exited $($p.HasExited)"
Get-Content a.out,a.err,d.err
'--hand'; Get-Content hand.log | Select-Object -First 30
foreach($w in [System.Windows.Automation.AutomationElement]::RootElement.FindAll('Children',[System.Windows.Automation.Condition]::TrueCondition)){ "WINDOW '$($w.Current.Name)' class=$($w.Current.ClassName) pid=$($w.Current.ProcessId)"
 if($w.Current.Name -like 'JUNO*'){ foreach($e in $w.FindAll('Descendants',[System.Windows.Automation.Condition]::TrueCondition)){ "   $($e.Current.ControlType.ProgrammaticName) '$($e.Current.Name)' id=$($e.Current.AutomationId) h=$($e.Current.NativeWindowHandle) focus=$($e.Current.HasKeyboardFocus)" } } }
[IO.File]::WriteAllText("$PWD\stop",'')
if(-not $p.HasExited){$p.Kill()}
