import crypto from 'node:crypto';
import { ATTACH_DIR_PLACEHOLDER } from './attachments.mjs';
import { ARTIFACT_MAX_FILES, ARTIFACT_MAX_FILE_BYTES, ARTIFACT_MAX_TOTAL_BYTES, ARTIFACT_TEXT_EXTS } from './artifacts.mjs';

/**
 * Lancement de `agy` sur un PC Windows distant DANS LA SESSION OUVERTE de l'utilisateur.
 *
 * Pourquoi : sous Windows, une session SSH ouverte par clé n'a pas accès au coffre
 * d'identifiants de l'utilisateur (DPAPI). `agy -p` lancé directement par SSH redemande
 * donc la connexion Google et échoue au bout de 60 s. Une tâche planifiée « Interactive »
 * s'exécute, elle, dans la session ouverte et retrouve la connexion Google.
 *
 * Déroulé (un seul appel SSH) :
 *  1. Le script complet et la question (Base64) sont d'abord déposés par scp dans le dossier
 *     personnel du PC distant. La commande SSH n'est qu'une courte amorce qui lit ce fichier et
 *     le supprime aussitôt. Pourquoi pas l'entrée standard ni une longue commande (vérifié le 04/12/2026) :
 *     une longue commande SSH est tronquée sous Windows, et ssh.exe lancé par Node bloque sur
 *     l'entrée standard (données au-delà de ~64 Ko, fin jamais transmise).
 *  2. Le script distant écrit question.txt + params.json + lancer.ps1 dans %LOCALAPPDATA%\nexus-agy\<id>,
 *     crée une tâche planifiée Interactive pour l'utilisateur connecté et la démarre.
 *  3. lancer.ps1 (dans la session) lance agy et écrit la réponse au fil de l'eau dans sortie.txt.
 *  4. Le script SSH relit sortie.txt en continu (streaming vers NEXUS), puis supprime la tâche et le dossier.
 */

/** Limite de la ligne de commande Windows (32 767) moins la marge des options. */
export const MAX_REMOTE_AGY_PROMPT_CHARS = 30000;

// Script exécuté DANS la session de l'utilisateur (ASCII uniquement : écrit sans BOM).
const LAUNCHER_PS1 = String.raw`$ErrorActionPreference = 'Continue'
$utf8 = New-Object System.Text.UTF8Encoding $false
$d = $PSScriptRoot
$code = 1
function Quote-Arg([string]$a) {
  if ($a -eq '') { return '""' }
  if ($a -notmatch '[\s"]') { return $a }
  $sb = New-Object System.Text.StringBuilder
  [void]$sb.Append('"')
  $bs = 0
  foreach ($c in $a.ToCharArray()) {
    if ($c -eq [char]92) { $bs++ }
    elseif ($c -eq [char]34) { [void]$sb.Append([string]::new([char]92, 2 * $bs + 1)); [void]$sb.Append('"'); $bs = 0 }
    else { if ($bs) { [void]$sb.Append([string]::new([char]92, $bs)) }; [void]$sb.Append($c); $bs = 0 }
  }
  if ($bs) { [void]$sb.Append([string]::new([char]92, 2 * $bs)) }
  [void]$sb.Append('"')
  return $sb.ToString()
}
function Invoke-Agy($cfg, [string]$q, [bool]$withEffort) {
  $argv = @('--mode', $cfg.mode)
  if ($cfg.model) { $argv += @('--model', $cfg.model) }
  elseif ($withEffort) { $argv += @('--effort', $cfg.effort) }
  $argv += @('--output-format', 'text', '--print-timeout', ([string]$cfg.timeout + 's'))
  if ($cfg.conversation) { $argv += @('--conversation', $cfg.conversation) }
  if ($cfg.cwd) { $argv += @('--add-dir', $cfg.cwd) }
  if ($cfg.attachDir) { $argv += @('--add-dir', $cfg.attachDir) }
  $argv += ('--print=' + $q)
  $psi = New-Object System.Diagnostics.ProcessStartInfo
  $psi.FileName = $cfg.agy
  $psi.Arguments = (($argv | ForEach-Object { Quote-Arg $_ }) -join ' ')
  $psi.UseShellExecute = $false
  $psi.RedirectStandardOutput = $true
  $psi.RedirectStandardError = $true
  $psi.CreateNoWindow = $true
  $psi.StandardOutputEncoding = $utf8
  $psi.StandardErrorEncoding = $utf8
  if ($cfg.cwd -and (Test-Path -LiteralPath $cfg.cwd)) { $psi.WorkingDirectory = $cfg.cwd }
  $p = [System.Diagnostics.Process]::Start($psi)
  [IO.File]::WriteAllText((Join-Path $d 'pid.txt'), [string]$p.Id, $utf8)
  $errTask = $p.StandardError.ReadToEndAsync()
  $fs = New-Object System.IO.FileStream((Join-Path $d 'sortie.txt'), [System.IO.FileMode]::Append, [System.IO.FileAccess]::Write, [System.IO.FileShare]::ReadWrite)
  $w = New-Object System.IO.StreamWriter($fs, $utf8)
  $w.AutoFlush = $true
  while ($null -ne ($line = $p.StandardOutput.ReadLine())) { $w.WriteLine($line) }
  $p.WaitForExit()
  $w.Close()
  return @{ code = $p.ExitCode; err = $errTask.Result }
}
try {
  $cfg = [IO.File]::ReadAllText((Join-Path $d 'params.json'), $utf8) | ConvertFrom-Json
  $q = [IO.File]::ReadAllText((Join-Path $d 'question.txt'), $utf8)
  $r = Invoke-Agy $cfg $q $true
  # Certains modeles refusent --effort : on relance une fois sans cette option.
  if ($r.code -ne 0 -and $r.err -match 'effort is not supported') { $r = Invoke-Agy $cfg $q $false }
  if ($r.err) { [IO.File]::WriteAllText((Join-Path $d 'erreurs.txt'), $r.err, $utf8) }
  $code = $r.code
} catch {
  [IO.File]::WriteAllText((Join-Path $d 'erreurs.txt'), ('[NEXUS] ' + $_.Exception.Message), $utf8)
}
[IO.File]::WriteAllText((Join-Path $d 'fini.txt'), [string]$code, $utf8)
`;

/**
 * Construit le script PowerShell exécuté par SSH (session sans identifiants) qui
 * délègue agy à la session ouverte puis relaie sa sortie.
 * Les valeurs mode/effort/timeout sont déjà validées par security.mjs ; cwd voyage en Base64.
 */
export function buildSessionAgyScript({ mode, effort, model = '', timeoutSec, cwd = '', createCwd = false, attachName = '', artifactRef = '', taskId = '', conversationId = '' }) {
  if (!/^NexusAgy-[0-9a-f]{12}$/.test(taskId)) throw new Error('Identifiant de tâche invalide.');
  if (!/^([0-9a-f]{16})?$/.test(artifactRef)) throw new Error('Référence d’artefacts invalide.');
  if (!/^(nexus-att-[0-9a-f]{16})?$/.test(attachName)) throw new Error('Nom de dossier joint invalide.');
  if (!/^[a-z0-9.-]*$/.test(model)) throw new Error('Nom de modèle invalide.');
  if (!/^([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})?$/.test(conversationId)) throw new Error('Identifiant de conversation invalide.');
  const cwdB64 = cwd ? Buffer.from(cwd, 'utf8').toString('base64') : '';
  const launcherB64 = Buffer.from(LAUNCHER_PS1, 'utf8').toString('base64');
  const waitSec = Number(timeoutSec) + 60;
  return String.raw`$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
$utf8 = New-Object System.Text.UTF8Encoding $false
[Console]::OutputEncoding = $utf8
# Sortie en Base64 (lignes NXO: / NXE:) : le shell d'accueil SSH de Windows reencode le texte
# et abime les accents ; NEXUS decode ces lignes a l'arrivee (runner.mjs).
function Send-Out([string]$t) { if ($t) { [Console]::Out.WriteLine('NXO:' + [Convert]::ToBase64String($utf8.GetBytes($t))); [Console]::Out.Flush() } }
function Send-Err([string]$t) { if ($t) { [Console]::Out.WriteLine('NXE:' + [Convert]::ToBase64String($utf8.GetBytes($t + [char]10))); [Console]::Out.Flush() } }
function Fail([string]$m, [int]$c) { Send-Err ('[NEXUS] ' + $m); exit $c }
$prompt = $utf8.GetString([Convert]::FromBase64String($NexusPromptB64))
$agy = Join-Path $env:LOCALAPPDATA 'agy\bin\agy.exe'
if (-not (Test-Path -LiteralPath $agy)) { Fail ('agy introuvable sur ce PC : ' + $agy) 3 }
# Session ouverte de CE compte (console ou Bureau a distance) : quser la voit, Win32_ComputerSystem non (RDP).
# Identite Windows reelle (en SSH, USERDOMAIN vaut WORKGROUP au lieu du nom du PC).
$user = [Security.Principal.WindowsIdentity]::GetCurrent().Name
$sessions = @(quser 2>$null | Select-Object -Skip 1 | Where-Object { $_ -match ('^\s*>?' + [regex]::Escape($env:USERNAME) + '\s') })
if ($sessions.Count -eq 0) { Fail 'Aucune session Windows ouverte sur ce PC : ouvre ta session (Gemini a besoin de ta connexion Google, accessible seulement dans ta session).' 4 }
$base = Join-Path $env:LOCALAPPDATA 'nexus-agy'
New-Item -ItemType Directory -Force -Path $base | Out-Null
Get-ChildItem -LiteralPath $base -Directory -ErrorAction SilentlyContinue | Where-Object { $_.LastWriteTime -lt (Get-Date).AddDays(-1) } | Remove-Item -Recurse -Force -ErrorAction SilentlyContinue
Get-ChildItem -LiteralPath $HOME -Directory -Filter 'nexus-att-*' -ErrorAction SilentlyContinue | Where-Object { $_.LastWriteTime -lt (Get-Date).AddDays(-1) } | Remove-Item -Recurse -Force -ErrorAction SilentlyContinue
# Fichiers joints : dossier depose par scp dans le dossier personnel, son vrai chemin remplace le repere dans la question.
$att = ''
if ('${attachName}') {
  $att = Join-Path $HOME '${attachName}'
  if (-not (Test-Path -LiteralPath $att)) { Fail 'Dossier des fichiers joints introuvable sur ce PC.' 6 }
  $prompt = $prompt.Replace('${ATTACH_DIR_PLACEHOLDER}', $att)
}
$id = '${taskId}'
$dir = Join-Path $base $id
New-Item -ItemType Directory -Force -Path $dir | Out-Null
$cwd = ''
if ('${cwdB64}') { $cwd = $utf8.GetString([Convert]::FromBase64String('${cwdB64}')) }
if ($cwd -and -not (Test-Path -LiteralPath $cwd) -and '${createCwd ? '1' : ''}') { New-Item -ItemType Directory -Force -Path $cwd | Out-Null }
if ($cwd -and -not (Test-Path -LiteralPath $cwd)) { Fail ('Dossier cible introuvable sur ce PC : ' + $cwd + ' (les projets de la liste sont des dossiers du PC où tourne NEXUS ; laisse le dossier vide ou joins les fichiers).') 7 }
[IO.File]::WriteAllText((Join-Path $dir 'question.txt'), $prompt, $utf8)
$params = @{ agy = $agy; mode = '${mode}'; effort = '${effort}'; model = '${model}'; timeout = ${Number(timeoutSec)}; cwd = $cwd; attachDir = $att; conversation = '${conversationId}' } | ConvertTo-Json
[IO.File]::WriteAllText((Join-Path $dir 'params.json'), $params, $utf8)
[IO.File]::WriteAllText((Join-Path $dir 'lancer.ps1'), $utf8.GetString([Convert]::FromBase64String('${launcherB64}')), $utf8)
$outFile = Join-Path $dir 'sortie.txt'
$doneFile = Join-Path $dir 'fini.txt'
$errFile = Join-Path $dir 'erreurs.txt'
$pos = 0
$decoder = $utf8.GetDecoder()
function Read-New {
  if (-not (Test-Path -LiteralPath $outFile)) { return }
  $fs = [IO.File]::Open($outFile, [IO.FileMode]::Open, [IO.FileAccess]::Read, [IO.FileShare]::ReadWrite)
  try {
    $len = $fs.Length
    if ($len -gt $script:pos) {
      [void]$fs.Seek($script:pos, [IO.SeekOrigin]::Begin)
      $buf = New-Object byte[] ($len - $script:pos)
      $n = $fs.Read($buf, 0, $buf.Length)
      $script:pos += $n
      $chars = New-Object char[] ($decoder.GetCharCount($buf, 0, $n))
      $k = $decoder.GetChars($buf, 0, $n, $chars, 0)
      Send-Out ([string]::new($chars, 0, $k))
    }
  } finally { $fs.Close() }
}
$code = 124
$registered = $false
try {
  $action = New-ScheduledTaskAction -Execute 'powershell.exe' -Argument ('-NoProfile -NonInteractive -WindowStyle Hidden -ExecutionPolicy Bypass -File "' + (Join-Path $dir 'lancer.ps1') + '"')
  $principal = New-ScheduledTaskPrincipal -UserId $user -LogonType Interactive
  $settings = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -ExecutionTimeLimit (New-TimeSpan -Seconds ${waitSec})
  Register-ScheduledTask -TaskName $id -Action $action -Principal $principal -Settings $settings -Force | Out-Null
  $registered = $true
  Start-ScheduledTask -TaskName $id
  $start = Get-Date
  $deadline = $start.AddSeconds(${waitSec})
  $idleChecks = 0
  while (-not (Test-Path -LiteralPath $doneFile)) {
    Read-New
    if ((Get-Date) -gt $deadline) { Send-Err '[NEXUS] Délai dépassé : Gemini n''a pas fini à temps sur ce PC.'; break }
    if (((Get-Date) - $start).TotalSeconds -gt 8) {
      $state = (Get-ScheduledTask -TaskName $id -ErrorAction SilentlyContinue).State
      if ([string]$state -ne 'Running' -and -not (Test-Path -LiteralPath $doneFile)) { $idleChecks++ } else { $idleChecks = 0 }
      if ($idleChecks -ge 3) { Send-Err '[NEXUS] La tâche n''a pas pu tourner dans ta session (session fermée ou utilisateur déconnecté ?).'; break }
    }
    Start-Sleep -Milliseconds 700
  }
  Read-New
  if (Test-Path -LiteralPath $doneFile) { $code = [int]([IO.File]::ReadAllText($doneFile).Trim()) }
  if ('${artifactRef}') {
    # Fichiers crees par Gemini (plans, artefacts) : dossier brain de CET appel, reconnu a la reference
    # ajoutee en fin de question. Renvoyes en lignes NXA: (JSON en Base64), voir artifacts.mjs.
    $brain = Join-Path $HOME '.gemini\antigravity-cli\brain'
    $marker = '[Ref. NEXUS ${artifactRef}]'
    # Conversation reprise (fil, vague 5) : son dossier est connu. Sinon : dossier recent qui contient la reference.
    $found = $null
    if ('${conversationId}') { $found = Get-Item -LiteralPath (Join-Path $brain '${conversationId}') -ErrorAction SilentlyContinue }
    if (-not $found) {
      $found = Get-ChildItem -LiteralPath $brain -Directory -ErrorAction SilentlyContinue | Where-Object { $_.LastWriteTime -ge $start.AddSeconds(-5) } | Where-Object {
        $t = Join-Path $_.FullName '.system_generated\logs\transcript.jsonl'
        (Test-Path -LiteralPath $t) -and ([IO.File]::ReadAllText($t, $utf8).Contains($marker))
      } | Select-Object -First 1
    }
    if ($found) {
      # Identifiant de la conversation (nom du dossier), pour la reprendre au tour suivant d'un fil.
      [Console]::Out.WriteLine('NXC:' + $found.Name); [Console]::Out.Flush()
      $exts = @('${ARTIFACT_TEXT_EXTS.join("','")}')
      $total = 0
      # Seulement les fichiers ecrits pendant CET appel (une conversation reprise garde les anciens).
      $files = @(Get-ChildItem -LiteralPath $found.FullName -Recurse -File -ErrorAction SilentlyContinue | Where-Object { $_.FullName -notlike '*\.system_generated\*' -and $_.LastWriteTime -ge $start.AddSeconds(-5) } | Select-Object -First ${ARTIFACT_MAX_FILES})
      foreach ($f in $files) {
        $text = $null
        if (($exts -contains $f.Extension.ToLower()) -and $f.Length -le ${ARTIFACT_MAX_FILE_BYTES} -and ($total + $f.Length) -le ${ARTIFACT_MAX_TOTAL_BYTES}) {
          $text = [IO.File]::ReadAllText($f.FullName, $utf8); $total += $f.Length
        }
        $rel = $f.FullName.Substring($found.FullName.Length + 1).Replace([string][char]92, '/')
        $json = @{ dir = $found.FullName; name = $rel; size = $f.Length; text = $text } | ConvertTo-Json -Compress
        [Console]::Out.WriteLine('NXA:' + [Convert]::ToBase64String($utf8.GetBytes($json))); [Console]::Out.Flush()
      }
    }
  }
  if (Test-Path -LiteralPath $errFile) { Send-Err ([IO.File]::ReadAllText($errFile, $utf8)) }
} catch {
  Send-Err ('[NEXUS] ' + $_.Exception.Message)
  $code = 1
} finally {
  if ($registered) { Unregister-ScheduledTask -TaskName $id -Confirm:$false -ErrorAction SilentlyContinue }
  if ((Test-Path -LiteralPath $doneFile) -or -not $registered) {
    Remove-Item -LiteralPath $dir -Recurse -Force -ErrorAction SilentlyContinue
  }
}
exit $code
`;
}

/**
 * Prépare l'appel : fichier à déposer par scp (nom aléatoire, dossier personnel distant)
 * et courte commande d'amorce qui le lit, le supprime puis exécute le script.
 */
export function buildSessionAgySsh({ mode, effort, model = '', timeoutSec, cwd = '', createCwd = false, prompt, withAttachments = false, artifactRef = '', conversationId = '', fixedAttachName = '' }) {
  const taskId = `NexusAgy-${crypto.randomBytes(6).toString('hex')}`;
  // Fil (vague 5) : un seul nom de dossier joint pour tout le fil (une conversation reprise garde ses chemins).
  const attachName = withAttachments ? (fixedAttachName || `nexus-att-${crypto.randomBytes(8).toString('hex')}`) : '';
  const scriptB64 = Buffer.from(buildSessionAgyScript({ mode, effort, model, timeoutSec, cwd, createCwd, attachName, artifactRef, taskId, conversationId }), 'utf8').toString('base64');
  const promptB64 = Buffer.from(String(prompt), 'utf8').toString('base64');
  const uploadName = `nexus-in-${crypto.randomBytes(8).toString('hex')}.txt`;
  const bootstrap = "$ProgressPreference='SilentlyContinue'; "
    + `$f=Join-Path $HOME '${uploadName}'; `
    + "if (-not (Test-Path -LiteralPath $f)) { [Console]::Error.WriteLine('[NEXUS] Fichier de la question introuvable sur ce PC.'); exit 5 }; "
    + "$l=[IO.File]::ReadAllText($f) -split \"`n\"; Remove-Item -LiteralPath $f -Force; $NexusPromptB64=$l[1].Trim(); "
    + "Invoke-Expression ([Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($l[0].Trim())))";
  return {
    remoteCommand: `powershell -NoProfile -NonInteractive -ExecutionPolicy Bypass -EncodedCommand ${Buffer.from(bootstrap, 'utf16le').toString('base64')}`,
    cancelCommand: buildCancelCommand({ taskId, attachName, uploadName }),
    taskId,
    upload: { name: uploadName, text: `${scriptB64}\n${promptB64}\n`, attachName },
  };
}

/**
 * Commande d'annulation (Stopper, délai dépassé, échec d'envoi) : arrête agy et sa tâche sur le PC
 * distant, puis range ses fichiers. Sans elle, couper ssh laisserait Gemini finir sa réponse (et
 * consommer le quota) dans la session ouverte.
 */
export function buildCancelCommand({ taskId, attachName = '', uploadName = '' }) {
  if (!/^NexusAgy-[0-9a-f]{12}$/.test(taskId)) throw new Error('Identifiant de tâche invalide.');
  if (!/^(nexus-att-[0-9a-f]{16})?$/.test(attachName)) throw new Error('Nom de dossier joint invalide.');
  if (!/^(nexus-in-[0-9a-f]{16}\.txt)?$/.test(uploadName)) throw new Error('Nom de fichier invalide.');
  // Script compact : une commande SSH longue est tronquée par Windows (rester sous ~2000 caractères).
  // Seuls des noms validés ci-dessus sont supprimés (jamais le dossier personnel lui-même).
  // Les fichiers joints restent 24 h (ménage au lancement suivant) : seule la question est supprimée.
  const extra = [uploadName].filter(Boolean).map((n) => `,(Join-Path $HOME '${n}')`).join('');
  const script = String.raw`$i='${taskId}';$d=Join-Path $env:LOCALAPPDATA "nexus-agy\$i";$s=0
try{$n=[int](Get-Content "$d\pid.txt" -EA Stop);if((Get-Process -Id $n -EA 0).Name -eq 'agy'){taskkill /PID $n /T /F 2>$null|Out-Null;$s=1}}catch{}
Stop-ScheduledTask $i -EA 0;Unregister-ScheduledTask $i -Confirm:$false -EA 0;Start-Sleep 1
Remove-Item -LiteralPath $d${extra} -Recurse -Force -EA 0
if($s){'NEXUS-ARRETE'}else{'NEXUS-RANGE'}`;
  return `powershell -NoProfile -NonInteractive -ExecutionPolicy Bypass -EncodedCommand ${Buffer.from(script, 'utf16le').toString('base64')}`;
}
