$d = Split-Path -Parent (Split-Path -Parent $MyInvocation.MyCommand.Path)
$s = New-Object -ComObject WScript.Shell
foreach ($p in @([Environment]::GetFolderPath('Desktop'), [Environment]::GetFolderPath('Programs'))) {
  $l = $s.CreateShortcut((Join-Path $p 'Alload.lnk'))
  $l.TargetPath = 'wscript.exe'
  $l.Arguments = '"' + (Join-Path $d 'Alload.vbs') + '"'
  $l.WorkingDirectory = $d
  $l.IconLocation = (Join-Path $d 'assets\alload.ico')
  $l.Description = 'Alload game library'
  $l.Save()
}
