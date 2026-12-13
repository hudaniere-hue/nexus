<#
  NEXUS en arriere-plan (gardien) - lance a l'ouverture de session par le raccourci que pose
  installation\demarrage-auto.ps1. Aucune fenetre : NEXUS tourne tant que la session est ouverte.

  - Toutes les 30 s : si NEXUS ne repond pas sur http://127.0.0.1:4242, il est (re)demarre.
    Si une autre instance repond deja (fenetre Lancer-NEXUS.bat), le gardien n'y touche pas.
  - Journal : data\logs\gardien.log (demarrages / arrets) et data\logs\nexus-<date>.log /.err.log
    (sortie du serveur). Journaux de plus de 14 jours effaces.
  - Plantages en serie (5 en 10 min) : pause de 10 min avant de reessayer.
  - Signe de vie : data\logs\gardien.vivant est reecrit toutes les 30 s. NEXUS lit sa date et affiche
    "surveille" (moins de 90 s) ou "sans surveillance" dans la page.
  Arreter NEXUS completement : fermer d'abord le powershell.exe du gardien (sa ligne de commande contient
  NEXUS-arriere-plan.ps1), puis node ; sinon le gardien relance NEXUS.
  Un seul gardien a la fois : un deuxieme qui demarre s'arrete tout de suite (verrou nomme, par port).
#>
param([int]$Port = 4242)
$ErrorActionPreference = 'Continue'
$ProgressPreference = 'SilentlyContinue'
$Root = Split-Path -Parent $MyInvocation.MyCommand.Path
$LogDir = Join-Path $Root 'data\logs'
New-Item -ItemType Directory -Force -Path $LogDir | Out-Null
$GuardLog = Join-Path $LogDir 'gardien.log'
$AliveFile = Join-Path $LogDir 'gardien.vivant'

function Write-GuardLog([string]$Message) {
  Add-Content -LiteralPath $GuardLog -Value ((Get-Date -Format 'yyyy-MM-dd HH:mm:ss') + '  ' + $Message) -Encoding UTF8
}

function Write-Alive {
  try { [System.IO.File]::WriteAllText($AliveFile, (Get-Date -Format 'yyyy-MM-dd HH:mm:ss')) } catch { }
}

function Test-NexusUp {
  try {
    $r = Invoke-WebRequest -Uri "http://127.0.0.1:$Port/api/health" -UseBasicParsing -TimeoutSec 4 -ErrorAction Stop
    return ($r.StatusCode -eq 200)
  } catch {
    return $false
  }
}

# Un seul gardien a la fois. Vu le 09/12/2026 : Stop-ScheduledTask ne ferme que conhost.exe, le powershell
# du gardien lui survit ; la tache en relance alors un deuxieme, et les deux pouvaient demarrer NEXUS ensemble.
$Mutex = New-Object System.Threading.Mutex($false, "Local\NEXUS-gardien-$Port")
$HasMutex = $false
try { $HasMutex = $Mutex.WaitOne(0) } catch [System.Threading.AbandonedMutexException] { $HasMutex = $true }
if (-not $HasMutex) { exit 0 }

$Node = (Get-Command node -ErrorAction SilentlyContinue).Source
if (-not $Node) { Write-GuardLog 'ERREUR : node introuvable dans le PATH, gardien arrete.'; exit 1 }
$Server = Join-Path $Root 'server\index.mjs'
$env:NEXUS_PORT = "$Port"

Get-ChildItem -LiteralPath $LogDir -File -ErrorAction SilentlyContinue |
  Where-Object { $_.LastWriteTime -lt (Get-Date).AddDays(-14) } |
  Remove-Item -Force -ErrorAction SilentlyContinue
Write-GuardLog "Gardien demarre (PID $PID)."

$recentStops = New-Object System.Collections.Generic.List[datetime]
while ($true) {
  Write-Alive
  if (Test-NexusUp) { Start-Sleep -Seconds 30; continue }

  $stamp = Get-Date -Format 'yyyy-MM-dd_HH-mm-ss'
  $out = Join-Path $LogDir "nexus-$stamp.log"
  $err = Join-Path $LogDir "nexus-$stamp.err.log"
  Write-GuardLog "NEXUS ne repond pas : demarrage (journal nexus-$stamp.log)."
  try {
    $p = Start-Process -FilePath $Node -ArgumentList ('"' + $Server + '"') -WorkingDirectory $Root `
      -RedirectStandardOutput $out -RedirectStandardError $err -WindowStyle Hidden -PassThru -ErrorAction Stop
    # Lire Handle tout de suite : sans cela, ExitCode reste vide apres la fin du processus.
    $null = $p.Handle
    # Attente par tranches de 30 s, pour continuer a donner signe de vie pendant que NEXUS tourne.
    while (-not $p.WaitForExit(30000)) { Write-Alive }
    Write-GuardLog ("NEXUS s'est arrete (code " + $p.ExitCode + ').')
  } catch {
    Write-GuardLog ('ERREUR au demarrage : ' + $_.Exception.Message)
  }

  $now = Get-Date
  $recentStops.Add($now)
  $limit = $now.AddMinutes(-10)
  $recentStops.RemoveAll([Predicate[datetime]]{ param($t) $t -lt $limit }) | Out-Null
  if ($recentStops.Count -ge 5) {
    Write-GuardLog '5 arrets en 10 min : pause de 10 min (voir les .err.log).'
    Start-Sleep -Seconds 600
    $recentStops.Clear()
  } else {
    Start-Sleep -Seconds 5
  }
}
