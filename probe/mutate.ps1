param([string]$name)
$ErrorActionPreference='Stop'
$lib='scripts\windows\juno-lib.ps1'; $m=@{
 none=@(); 
 enter=@($lib,'if ($key.KeyCode -eq [System.Windows.Forms.Keys]::Enter) { $key.IsInputKey = $true }','');
 default=@($lib,'$form.AcceptButton = $cancel; $form.CancelButton = $cancel; $form.ActiveControl = $cancel','$form.AcceptButton = $approve; $form.CancelButton = $cancel; $form.ActiveControl = $approve; $approve.TabIndex = 0');
 cancel=@('scripts\windows\juno-approve.ps1','{ exit 10 }','{ }');
 stop=@('scripts\windows\juno-setup.ps1','$why = ''Windows Hello is not set up on this PC, and JUNO does not need it.''','if (-not (Test-HelloReady)) { Stop-Setup ''Windows Hello is not set up on this PC'' }');
 unprotected=@($lib,'CngUIProtectionLevels]::ProtectKey)','CngUIProtectionLevels]::None)');
 planted=@($lib,'if ($key.UIPolicy.ProtectionLevel -ne ''None'' -and $key.ExportPolicy -eq ''None'' -and','if (');
 export=@($lib,'CngExportPolicies]::None','CngExportPolicies]::AllowExport');
 owner=@($lib,'if ($null -ne $owner) { $key.ParentWindowHandle = $owner.Handle }','');
 deny=@($lib,'try { return (New-Object Security.Cryptography.RSACng $key).SignData($data, $hash, $padding) }','try { throw ''x'' }')
}[$name]
if($m.Count){ $t=[IO.File]::ReadAllText("$PWD\"+$m[0]); if($t.IndexOf($m[1]) -lt 0){ throw "no match for $name" }; [IO.File]::WriteAllText("$PWD\"+$m[0],$t.Replace($m[1],$m[2])) }
"mutant $name applied"
