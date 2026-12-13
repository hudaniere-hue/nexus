<#
  Facultatif : NEXUS s'ouvre tout seul avec Windows, sans fenetre (raccourci dans le dossier Demarrage).
    powershell -ExecutionPolicy Bypass -File installation\demarrage-auto.ps1            (ajouter)
    powershell -ExecutionPolicy Bypass -File installation\demarrage-auto.ps1 -Retirer   (enlever)
#>
param([switch]$Retirer, [string]$Dossier = [Environment]::GetFolderPath('Startup'))
$ErrorActionPreference = 'Stop'
$Racine = Split-Path -Parent (Split-Path -Parent $MyInvocation.MyCommand.Path)
$Raccourci = Join-Path $Dossier 'NEXUS (arriere-plan).lnk'
if ($Retirer) {
  if (Test-Path -LiteralPath $Raccourci) { Remove-Item -LiteralPath $Raccourci -Confirm:$false }
  Write-Host 'Demarrage automatique retire.'
  exit 0
}
$Script = Join-Path $Racine 'NEXUS-arriere-plan.ps1'
$s = (New-Object -ComObject WScript.Shell).CreateShortcut($Raccourci)
$s.TargetPath = Join-Path $env:SystemRoot 'System32\conhost.exe'
$s.Arguments = '--headless powershell.exe -NoProfile -ExecutionPolicy Bypass -File "' + $Script + '"'
$s.WorkingDirectory = $Racine
$s.Save()
Write-Host "NEXUS s'ouvrira avec Windows : $Raccourci"
