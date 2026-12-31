param([string]$File)
Add-Type -AssemblyName System.Windows.Forms, System.Drawing
$form = New-Object System.Windows.Forms.Form
$form.StartPosition = 'Manual'; $form.Location = New-Object System.Drawing.Point 40, 40; $form.Size = New-Object System.Drawing.Size 140, 140; $form.TopMost = $true
$form.Add_MouseDown({ $data = New-Object System.Windows.Forms.DataObject([System.Windows.Forms.DataFormats]::FileDrop, [string[]]@($File)); $form.DoDragDrop($data, 'Copy') | Out-Null })
[System.Windows.Forms.Application]::Run($form)
