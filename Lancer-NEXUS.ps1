[CmdletBinding(SupportsShouldProcess = $true)]
param(
    [ValidateRange(1024, 65535)]
    [int]$Port = 4242,

    [switch]$NoBrowser
)

<#
.SYNOPSIS
    Lance le poste de pilotage local NEXUS (Claude Code x Antigravity x SSH).
.DESCRIPTION
    Verifie la presence de Node.js, demarre le serveur HTTP local NEXUS si necessaire,
    attend qu'il reponde sur /api/health, puis ouvre l'interface web dans votre navigateur.
    Prend en charge le mode simulation (-WhatIf).
#>

$ErrorActionPreference = 'Stop'

# Dossier racine du projet NEXUS
$RootDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$ServerScript = Join-Path $RootDir 'server\index.mjs'
$Url = "http://127.0.0.1:$Port"

if (-not (Test-Path -LiteralPath $ServerScript)) {
    throw "Fichier serveur introuvable : $ServerScript"
}

# Verifier que Node.js est disponible dans le PATH
$NodeCmd = Get-Command 'node' -ErrorAction SilentlyContinue
if (-not $NodeCmd) {
    throw "Node.js est introuvable dans le PATH. Installez Node.js 22.16 ou plus recent avant de lancer NEXUS."
}

# Tester si un serveur NEXUS ecoute deja sur le port demande
$AlreadyRunning = $false
try {
    $HealthCheck = Invoke-WebRequest -Uri "$Url/api/health" -UseBasicParsing -TimeoutSec 2 -ErrorAction Stop
    if ($HealthCheck.StatusCode -eq 200) {
        $AlreadyRunning = $true
    }
} catch {
    $AlreadyRunning = $false
}

if ($AlreadyRunning) {
    Write-Host "[NEXUS] Serveur deja actif sur $Url" -ForegroundColor Cyan
    if (-not $NoBrowser -and $PSCmdlet.ShouldProcess($Url, "Ouvrir l'interface NEXUS dans le navigateur")) {
        Start-Process $Url
    }
    exit 0
}

# Demarrer le serveur Node.js puis ouvrir le navigateur des que /api/health repond
if ($PSCmdlet.ShouldProcess($ServerScript, "Demarrer le serveur local NEXUS sur $Url")) {
    $env:NEXUS_PORT = "$Port"
    Write-Host "==================================================" -ForegroundColor DarkCyan
    Write-Host "  NEXUS - Poste de Pilotage Claude x Antigravity" -ForegroundColor Cyan
    Write-Host "  Adresse locale : $Url" -ForegroundColor Green
    Write-Host "  Appuyez sur Ctrl+C dans cette fenetre pour arreter." -ForegroundColor DarkGray
    Write-Host "==================================================" -ForegroundColor DarkCyan

    if (-not $NoBrowser) {
        Start-Job -ScriptBlock {
            param($TargetUrl)
            for ($i = 0; $i -lt 12; $i++) {
                Start-Sleep -Milliseconds 250
                try {
                    $r = Invoke-WebRequest -Uri "$TargetUrl/api/health" -UseBasicParsing -TimeoutSec 1 -ErrorAction Stop
                    if ($r.StatusCode -eq 200) {
                        Start-Process $TargetUrl
                        break
                    }
                } catch {
                    # Serveur pas encore pret, nouvelle tentative
                }
            }
        } -ArgumentList $Url | Out-Null
    }

    & $NodeCmd.Source $ServerScript
}
