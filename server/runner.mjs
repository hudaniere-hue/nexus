import crypto from 'node:crypto';
import { clampTimeout } from './limits.mjs';
import fsSync from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { EventEmitter } from 'node:events';
import { execFile, spawn } from 'node:child_process';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import { appendOrUpdateRun, getProjects } from './store.mjs';
import { readThread } from './thread-store.mjs';
import { normalizeEffort, normalizeMode, validateSshAlias } from './security.mjs';
import { MAX_REMOTE_AGY_PROMPT_CHARS, buildSessionAgySsh } from './remote-agy.mjs';
import { resolveModelChoice } from '../public/js/models.mjs';
import { agentMissingMessage, localToolsCheck, nodeHasAgent } from '../public/js/node-agents.mjs';
import { threadWriteMismatch } from '../public/js/thread-project.mjs';
import { ATTACH_DIR_PLACEHOLDER, composePrompt, offloadLongPrompt } from './attachments.mjs';
import { explainQuotaError, noteQuotaExhausted } from './quota.mjs';
import { acquire, cancelWaiting, pauseAgyForQuota } from './queue.mjs';
import { currentBy } from './client.mjs';
import { killTree, spawnJob } from './proc.mjs';
import { ARTIFACT_MAX_FILES, ARTIFACT_MAX_FILE_BYTES, artifactMarker, artifactOutput, collectLocalArtifacts, isConversationId, newArtifactRef } from './artifacts.mjs';
import { PERMISSION_TOOL, getPermissionEndpoint, hasPendingPermission, registerPermissionRun, unregisterPermissionRun } from './permissions.mjs';
import { detectEnvironment, getDataPaths } from './config.mjs';
import { markLocalText } from './gpu-lock.mjs';
import { gpuBlockersForText } from './images.mjs';
import { ensureOllamaForText } from './local-ai.mjs';

// IA locale (Ollama, version 1.9.0, fiche B4b) : petite ligne de commande maison, voir local-cli.mjs.
const LOCAL_CLI = fileURLToPath(new URL('./local-cli.mjs', import.meta.url));
/** Tests seulement : contrôles de la carte et d'Ollama avant une réponse de l'IA locale. */
let localPreflight = null;
export function setLocalPreflightForTests(fn) {
  localPreflight = fn;
}
async function checkLocalBeforeStart() {
  if (localPreflight) return localPreflight();
  const blockers = await gpuBlockersForText().catch(() => []);
  if (blockers.length) return `[NEXUS] L’IA locale ne part pas : ${blockers.join(' ')}`;
  const down = await ensureOllamaForText();
  return down ? `[NEXUS] L’IA locale ne part pas : ${down}` : '';
}

const PERMISSION_BRIDGE = fileURLToPath(new URL('./permission-mcp.mjs', import.meta.url));

/**
 * Prépare le pont d'autorisation d'une exécution : jeton, fichier de configuration MCP temporaire,
 * arguments complétés (avant « -- »). Renvoie aussi de quoi tout nettoyer à la fin.
 */
function preparePermissionBridge(runId, slot, spec) {
  const endpoint = getPermissionEndpoint();
  if (!endpoint) throw new Error('Pont d’autorisation indisponible (serveur NEXUS pas encore à l’écoute).');
  const token = registerPermissionRun({ runId, slot, label: `Claude · ${spec.modelLabel || ''}` });
  const configPath = path.join(os.tmpdir(), `nexus-perm-${crypto.randomBytes(8).toString('hex')}.json`);
  const config = {
    mcpServers: {
      nexusperm: {
        command: process.execPath,
        args: [PERMISSION_BRIDGE],
        env: { NEXUS_PERM_URL: endpoint, NEXUS_PERM_TOKEN: token },
      },
    },
  };
  fsSync.writeFileSync(configPath, JSON.stringify(config), { encoding: 'utf8', mode: 0o600 });
  const args = [...spec.args];
  const at = args.lastIndexOf('--') >= 0 ? args.length - 2 : args.length;
  args.splice(at, 0, '--mcp-config', configPath);
  return {
    args,
    cleanup() {
      unregisterPermissionRun(token);
      try {
        fsSync.unlinkSync(configPath);
      } catch {
        // déjà supprimé
      }
    },
  };
}

/**
 * Consigne ajoutée devant la question pour Gemini (agy) en mode plan : sans elle, certains modèles
 * (Gemini 4 Carbon, vu le 04/12/2026) rédigent un « plan » dans un fichier au lieu de répondre.
 */
/**
 * agy sans terminal a refusé d'office un outil qui demandait une permission, et n'a rien répondu.
 * (Vérifié le 04/12/2026 : en mode sans terminal, une règle permissions.allow ne vaut que pour la
 * commande EXACTE, ni préfixe ni joker ; et passer --settings remplace les autorisations données
 * dans l'appli. Pas de contournement : on l'explique clairement.)
 */
export function explainAgyPermissionDenial(stdout, stderr) {
  const text = String(stderr || '');
  if (String(stdout || '').trim() || !/cannot prompt for|auto-denied/i.test(text)) return '';
  const kind = (text.match(/required the "([^"]+)" permission/) || [])[1] || 'outil';
  // Vérifié le 04/12/2026 : un outil MCP (Classroom, Canva…) ne passe que s'il a déjà été autorisé
  // « toujours » dans Antigravity (règle mcp(serveur/outil), outil par outil) ; une commande, jamais.
  const detail = kind === 'mcp'
    ? 'Outil de connecteur (Classroom, Canva…) : depuis NEXUS, seuls les outils que tu as déjà autorisés « toujours » dans Antigravity passent, outil par outil. '
      + 'Autorise-le une fois dans Antigravity (sur ce PC), ou joins les documents. '
    : 'Commande (Google Drive, Gmail, Agenda en sont) : refusée depuis NEXUS. Joins les fichiers ou le contexte dont il a besoin, '
      + 'ou lance la demande dans le terminal agy pour accepter toi-même. ';
  return `[NEXUS] Gemini a voulu utiliser un outil qui demande ta permission (« ${kind} ») : `
    + 'lancé depuis NEXUS, il ne peut pas te la demander, donc il a été refusé et Gemini s’est arrêté sans répondre. '
    + detail;
}

/**
 * Jeton de connexion expiré d'un connecteur (Drive, Cloudflare…) : vu le 04/12/2026 (« invalid_grant »).
 * Il faut le reconnecter dans l'appli, NEXUS ne peut que l'expliquer.
 */
export function explainConnectorAuthError(stdout, stderr) {
  const text = `${stdout || ''}\n${stderr || ''}`;
  if (!/invalid_grant|token (?:has )?expired|expired (?:access |refresh |oauth )?token/i.test(text)) return '';
  return '[NEXUS] Un connecteur a un jeton de connexion expiré (« invalid_grant ») : '
    + 'ouvre l’appli Antigravity sur ce PC et reconnecte ce connecteur, puis relance.';
}

/**
 * Windows refuse une ligne de commande de plus de 32 767 caractères (« spawn ENAMETOOLONG », vu le
 * 06/12/2026). Les textes longs passent par un fichier joint (offloadLongPrompt) ; ce contrôle est le
 * dernier filet : un refus clair, en simulation comme en vrai, au lieu d'une erreur du système.
 */
export const MAX_COMMAND_LINE_CHARS = 30000;
function assertCommandLineFits(bin, args) {
  // Estimation prudente : guillemets autour de chaque argument, antislash devant chaque guillemet.
  const length = bin.length + args.reduce((n, a) => n + a.length + 3 + (a.match(/"/g)?.length || 0), 0);
  if (length > MAX_COMMAND_LINE_CHARS) {
    throw Object.assign(new Error(`Demande trop longue pour être lancée (${length} caractères sur la ligne de commande, maximum ${MAX_COMMAND_LINE_CHARS} sous Windows). `
      + 'Raccourcis-la, ou mets le texte long dans un fichier joint.'), { statusCode: 400 });
  }
}

/** Réponse coupée par le délai : gardée comme « partielle » si elle fait au moins cette longueur. */
export const PARTIAL_MIN_CHARS = 200;

/** Les fichiers joints (donc les textes longs passés par fichier) : en local, ou Gemini sur un PC Windows distant. */
function canAttach(agent, node) {
  return node?.type !== 'ssh' || (node.remoteOs !== 'linux' && agent !== 'claude');
}

/** Texte long → fichier joint, si toutes les IA visées savent lire un dossier joint. */
async function prepareLongRequest({ prompt, context, attachments, extraFiles = [], dryRun = false }, targets) {
  if (!targets.every((t) => canAttach(t.agent === 'claude' ? 'claude' : 'agy', t.node))) {
    return { prompt, context, attachments, offloaded: [] };
  }
  return offloadLongPrompt({ prompt, context, attachments, extraFiles, dryRun });
}

function offloadNote(long) {
  return long.offloaded.length ? `\n\nTexte long passé par fichier joint : ${long.offloaded.join(', ')}` : '';
}

export const AGY_DIRECT_ANSWER = '[Consigne NEXUS] Réponds directement dans ta réponse, en texte, sans créer de plan, d’artefact ni de fichier.';

const execFileAsync = promisify(execFile);

/**
 * Registre en mémoire des exécutions actives et récentes pour le streaming SSE.
 */
const activeRunStreams = new Map();

function getOrCreateStreamState(runId) {
  let state = activeRunStreams.get(runId);
  if (!state) {
    state = {
      emitter: new EventEmitter(),
      events: [],
      finished: false,
      children: new Set(),
      cancelled: false,
    };
    activeRunStreams.set(runId, state);
  }
  return state;
}

function emitRunEvent(runId, eventName, data) {
  const state = getOrCreateStreamState(runId);
  const packet = { event: eventName, data, ts: Date.now() };
  state.events.push(packet);
  if (state.events.length > 2000) {
    state.events.shift();
  }
  state.emitter.emit('message', packet);
  if (eventName === 'done') {
    // Flux terminé : gardé 10 min pour les pages ouvertes, ensuite l'historique (runs.json) prend le relais.
    setTimeout(() => activeRunStreams.delete(runId), STREAM_KEEP_MS).unref();
  }
}

const STREAM_KEEP_MS = 10 * 60 * 1000;

export function getRunStreamState(runId) {
  return activeRunStreams.get(runId) || null;
}

/**
 * Demandes non terminées, avec les emplacements qui attendent leur tour dans la file (vague 4, fiche A6b).
 * L'historique montre alors « en attente » au lieu de « en cours » tant que l'IA n'est pas partie.
 */
const liveRuns = new Map();

function withQueueState(record, queued) {
  if (!queued.size) return record;
  const entries = (record.entries || []).map((e) => (queued.has(e.slot) && (e.status === 'running' || e.status === 'pending') ? { ...e, status: 'queued' } : e));
  return { ...record, status: entries.some((e) => e.status === 'running') ? record.status : 'queued', entries };
}

/** Un antivirus ou une sauvegarde peut tenir runs.json quelques secondes : la réponse a coûté du quota, insister. */
const REPRISES_MS = [2000, 5000, 10000, 20000];
async function saveFinished(record) {
  for (const pause of [...REPRISES_MS, 0]) {
    try { return await appendOrUpdateRun(record); }
    catch (err) {
      if (!pause) throw Object.assign(err, { finishedRecord: record });
      await new Promise((r) => setTimeout(r, pause));
    }
  }
}

async function saveRun(record) {
  if (record.finishedAt) {
    liveRuns.delete(record.id);
    return saveFinished(record);
  }
  const live = liveRuns.get(record.id) || { queued: new Set() };
  live.record = record;
  liveRuns.set(record.id, live);
  return appendOrUpdateRun(withQueueState(record, live.queued));
}

async function setQueued(runId, slot, on) {
  const live = liveRuns.get(runId);
  if (!live) return;
  if (on) live.queued.add(slot);
  else live.queued.delete(slot);
  await appendOrUpdateRun(withQueueState(live.record, live.queued)).catch(() => {});
}

/** Titre, projet et fil d'une demande non terminée (pour la page « File et quota »). */
export function liveRunInfo(runId) {
  const r = liveRuns.get(runId)?.record;
  return r ? { title: r.title || '', kind: r.kind || '', projectId: r.projectId || '', threadId: r.threadId || '', by: r.by || '', createdAt: r.createdAt } : null;
}

function quoteForDisplay(arg) {
  if (/^[a-zA-Z0-9._/:=-]+$/.test(arg)) return arg;
  const compact = arg.length > 90 ? `${arg.slice(0, 87)}...` : arg;
  return `"${compact.replace(/"/g, '\\"')}"`;
}

/**
 * Session d'un fil (vague 5) : { id, resume }. Claude : identifiant choisi par NEXUS (UUID), toujours
 * présent. Gemini : identifiant connu seulement après le premier tour (dossier brain).
 * Pris en charge : Claude sur ce PC, Gemini sur ce PC ou sur un PC Windows distant.
 */
function normalizeThreadSession(agent, node, threadSession) {
  const id = String(threadSession.id || '');
  const resume = Boolean(threadSession.resume);
  if (id && !isConversationId(id)) throw Object.assign(new Error('Identifiant de session invalide.'), { statusCode: 400 });
  if (node.type === 'ssh' && (agent === 'claude' || node.remoteOs === 'linux')) {
    throw Object.assign(new Error('Fils : pris en charge pour Claude sur ce PC et pour Gemini (sur ce PC ou un PC Windows distant) seulement.'), { statusCode: 400 });
  }
  if (agent === 'claude' && !id) throw Object.assign(new Error('Session Claude sans identifiant.'), { statusCode: 400 });
  if (agent === 'local' && !id) throw Object.assign(new Error('Session de l’IA locale sans identifiant.'), { statusCode: 400 });
  if (resume && !id) throw Object.assign(new Error('Reprise impossible : identifiant de conversation inconnu.'), { statusCode: 400 });
  return { id, resume };
}

function sanitizeWorkingDir(cwd) {
  if (!cwd || typeof cwd !== 'string') return undefined;
  try {
    if (fsSync.existsSync(cwd) && fsSync.statSync(cwd).isDirectory()) {
      return cwd;
    }
  } catch {
    return undefined;
  }
  return undefined;
}

/**
 * Construit de manière transparente et sécurisée la commande exacte à exécuter (local ou SSH).
 */
export function buildCommandSpec({
  agent = 'agy',
  node = { id: 'local', type: 'local', remoteOs: 'windows', defaultCwd: '' },
  prompt = '',
  cwd = '',
  mode = 'plan',
  effort = 'medium',
  model = '',
  context = '',
  attachments = null,
  directAnswer = true,
  timeoutSec = 180,
  threadSession = null,
  fixedAttachName = '',
  extraAddDirs = [],
  askPermissions = false,
  localTools = [],
}) {
  const cleanAgent = agent === 'claude' ? 'claude' : agent === 'local' ? 'local' : 'agy';
  if (!nodeHasAgent(node, cleanAgent)) throw Object.assign(new Error(agentMissingMessage(node, cleanAgent)), { statusCode: 400 });
  const session = threadSession ? normalizeThreadSession(cleanAgent, node, threadSession) : null;
  if (fixedAttachName && !/^nexus-att-[0-9a-f]{16}$/.test(fixedAttachName)) throw new Error('Nom de dossier joint invalide.');
  // Autorisations à la demande (piste 1) : Claude sur ce PC seulement (le pont tourne ici).
  const ask = Boolean(askPermissions) && cleanAgent === 'claude' && node.type !== 'ssh';
  let safeMode = normalizeMode(cleanAgent, mode);
  // En lecture seule (plan), Claude ne ferait rien : avec ton accord, il travaille en mode normal
  // où chaque commande, téléchargement ou modification te sera demandé.
  if (ask && safeMode === 'plan') safeMode = 'default';
  // Modèle + effort résolus d'après le catalogue (public/js/models.mjs) : pour Gemini l'effort
  // est dans le nom du modèle, pour Claude il passe par --effort.
  const choice = resolveModelChoice(cleanAgent, model, normalizeEffort(effort));
  const safeEffort = choice.effort;
  const modelFlags = choice.modelArg ? ['--model', choice.modelArg] : [];
  const effortFlags = choice.passEffort ? ['--effort', safeEffort] : [];
  const flagText = [...modelFlags, ...effortFlags].join(' ');
  const safeTimeout = clampTimeout(timeoutSec, 180);
  let cleanPrompt = String(prompt || '').trim();

  if (!cleanPrompt) {
    throw new Error('Le prompt ne peut pas être vide.');
  }

  // Contexte + fichiers joints (le dossier des fichiers est connu seulement sur le PC qui exécute).
  const hasAttachments = Boolean(attachments?.files?.length);
  if (hasAttachments && node.type === 'ssh' && !(node.remoteOs !== 'linux' && cleanAgent === 'agy')) {
    throw new Error('Fichiers joints : pris en charge en local et pour Gemini (agy) sur un PC Windows distant seulement.');
  }
  cleanPrompt = composePrompt({
    question: cleanPrompt,
    context,
    attachments,
    attachDirText: node.type === 'ssh' ? ATTACH_DIR_PLACEHOLDER : attachments?.dir,
  });
  // Gemini : soit réponse directe (consigne, mode plan), soit on le laisse créer plans/artefacts
  // et NEXUS les récupère ensuite (référence unique en fin de question, voir artifacts.mjs).
  let artifactRef = '';
  if (cleanAgent === 'agy') {
    const direct = safeMode === 'plan' && directAnswer !== false;
    if (direct) {
      cleanPrompt = `${AGY_DIRECT_ANSWER}\n\n${cleanPrompt}`;
    }
    // Fil (vague 5) : la référence sert aussi à retrouver l'identifiant de la conversation (dossier brain).
    if (!direct || session) {
      artifactRef = newArtifactRef();
      cleanPrompt = `${cleanPrompt}\n\n${artifactMarker(artifactRef)}`;
    }
  }

  const warnings = [];
  if (askPermissions && !ask) {
    warnings.push('« Demander mon accord » ne marche qu’avec Claude sur ce PC : cette IA reste dans le mode choisi.');
  }
  const effectiveCwd = cwd || node.defaultCwd || '';
  if (node.type !== 'ssh' && effectiveCwd && !fsSync.existsSync(effectiveCwd)) {
    throw new Error(`Dossier cible introuvable sur ce PC : ${effectiveCwd}`);
  }

  // IA locale : la question passe par un fichier (aucune limite de ligne de commande Windows), lu puis effacé
  // par local-cli.mjs. Jamais d'écriture ni de commande ; outils (web, lecture du projet) seulement si demandés.
  if (cleanAgent === 'local') {
    if (safeMode !== 'plan' || askPermissions) warnings.push('L’IA locale n’a pas d’outils d’écriture : elle répond seulement, sans modifier de fichiers.');
    const outils = [...new Set((Array.isArray(localTools) ? localTools : []).filter((t) => t === 'web' || t === 'fichiers'))];
    const tmpDir = path.join(getDataPaths().dataDir, 'tmp');
    const questionFile = path.join(tmpDir, `local-q-${crypto.randomBytes(6).toString('hex')}.txt`);
    const args = [LOCAL_CLI, '--modele', choice.modelArg, '--reflexion', choice.think ? '1' : '0', '--question-fichier', questionFile];
    if (session?.id) {
      args.push('--session', session.id);
      if (session.resume) args.push('--reprendre');
    }
    if (hasAttachments) args.push('--joints', attachments.dir);
    // Seulement le dossier d'un projet : sans projet, le dossier par défaut de la machine ne la concerne pas.
    if (cwd) args.push('--dossier', cwd);
    if (outils.length) args.push('--outils', outils.join(','));
    return {
      agent: 'local',
      nodeId: node.id || 'local',
      bin: process.execPath,
      args,
      // Écrit juste avant le lancement (executeSpecNow) : rien sur le disque en simulation.
      questionFile: { path: questionFile, text: cleanPrompt },
      cwd: sanitizeWorkingDir(effectiveCwd),
      // Chargement du modèle dans la carte graphique (jusqu'à 30 s la première fois).
      timerMarginSec: 30,
      modelLabel: choice.label,
      effort: safeEffort,
      artifactRef: '',
      threadSession: session,
      askPermissions: false,
      displayCommand: `ia-locale --modele ${choice.modelArg}${choice.think ? ' --reflexion' : ''}${outils.length ? ` --outils ${outils.join(',')}` : ''}${session?.resume ? ' --reprendre' : ''} (question : ${cleanPrompt.length} caractères)`,
      warnings,
    };
  }

  if (node.type !== 'ssh') {
    const args = [];
    if (cleanAgent === 'agy') {
      // Question collée à l'option (--print=…) : une question qui commence par « - » ne peut pas être lue comme une option.
      args.push(`--print=${cleanPrompt}`, '--mode', safeMode, ...modelFlags, ...effortFlags, '--output-format', 'text', '--print-timeout', `${safeTimeout}s`);
      if (session?.resume) {
        args.push('--conversation', session.id);
      }
      if (effectiveCwd) {
        args.push('--add-dir', effectiveCwd);
      }
      if (hasAttachments) {
        args.push('--add-dir', attachments.dir);
      }
    } else {
      // La question est ajoutée en DERNIER, après « -- » (voir plus bas).
      args.push('-p', '--permission-mode', safeMode, ...modelFlags, ...effortFlags, '--output-format', 'text');
      // Fil (vague 5) : NEXUS choisit l'identifiant au premier tour, puis reprend la même session.
      if (session) {
        args.push(session.resume ? '--resume' : '--session-id', session.id);
      }
      if (effectiveCwd) {
        args.push('--add-dir', effectiveCwd);
      }
      if (hasAttachments) {
        args.push('--add-dir', attachments.dir);
      }
    }
    // Dossiers déjà donnés dans un tour précédent du fil (fichiers joints) : à redonner à Claude.
    for (const dir of extraAddDirs) {
      if (typeof dir === 'string' && dir && fsSync.existsSync(dir) && !args.includes(dir)) args.push('--add-dir', dir);
    }
    // Autorisations à la demande : Claude pose ses questions de permission à NEXUS (pont MCP ajouté
    // au lancement, avec un jeton propre à l'exécution).
    if (ask) {
      args.push('--permission-prompt-tool', PERMISSION_TOOL);
    }
    // Claude : « -- » puis la question. Sans ça, une question qui commence par « - » (ex. « --- Réponse de
    // Gemini --- » dans un fil) est prise pour une option et Claude refuse de démarrer (vu le 04/12).
    if (cleanAgent === 'claude') {
      args.push('--', cleanPrompt);
    }

    if (args.includes('--dangerously-skip-permissions')) {
      throw new Error('Sécurité : option dangereuse bloquée.');
    }
    assertCommandLineFits(cleanAgent, args);

    const resolvedLocalCwd = sanitizeWorkingDir(effectiveCwd);
    if (effectiveCwd && !resolvedLocalCwd) {
      warnings.push(`Dossier "${effectiveCwd}" introuvable localement : exécution dans le dossier par défaut.`);
    }

    return {
      agent: cleanAgent,
      nodeId: node.id || 'local',
      bin: cleanAgent,
      args,
      cwd: resolvedLocalCwd,
      timerMarginSec: cleanAgent === 'agy' ? 15 : 0,
      modelLabel: choice.label,
    effort: choice.model?.noEffort ? '' : safeEffort,
      artifactRef,
      threadSession: session,
      askPermissions: ask,
      displayCommand: `${cleanAgent} ${args.map(quoteForDisplay).join(' ')}`,
      warnings,
    };
  }

  // Exécution distante via pont SSH avec transport Base64 UTF-8 (zéro injection shell)
  const alias = validateSshAlias(node.sshAlias);
  const promptB64 = Buffer.from(cleanPrompt, 'utf8').toString('base64');
  const remoteOs = node.remoteOs === 'linux' ? 'linux' : 'windows';
  const cwdB64 = effectiveCwd ? Buffer.from(effectiveCwd, 'utf8').toString('base64') : '';

  // agy sur un PC Windows distant : lancé dans la session ouverte de l'utilisateur
  // (par SSH direct, il n'a pas accès à la connexion Google et échoue). Voir remote-agy.mjs.
  if (remoteOs === 'windows' && cleanAgent === 'agy') {
    if (cleanPrompt.length > MAX_REMOTE_AGY_PROMPT_CHARS) {
      throw new Error(`Prompt trop long pour agy sur un PC distant (${cleanPrompt.length} caractères, maximum ${MAX_REMOTE_AGY_PROMPT_CHARS} à cause de la ligne de commande Windows).`);
    }
    const { remoteCommand, upload, cancelCommand } = buildSessionAgySsh({ mode: safeMode, effort: safeEffort, model: choice.modelArg, timeoutSec: safeTimeout, cwd: effectiveCwd, createCwd: !cwd && Boolean(node.defaultCwd), prompt: cleanPrompt, withAttachments: hasAttachments, artifactRef, conversationId: session?.resume ? session.id : '', fixedAttachName });
    const sshArgs = ['-n', '-o', 'BatchMode=yes', '-o', 'ConnectTimeout=10', '-o', 'ServerAliveInterval=15', '-o', 'ServerAliveCountMax=3', '--', alias, remoteCommand];
    return {
      agent: cleanAgent,
      nodeId: node.id,
      bin: 'ssh',
      args: sshArgs,
      upload: { ...upload, alias, attachDir: hasAttachments ? attachments.dir : null },
      remoteCancel: { alias, command: cancelCommand },
      encodedOutput: true,
      timerMarginSec: 75,
      cwd: undefined,
      modelLabel: choice.label,
    effort: choice.model?.noEffort ? '' : safeEffort,
      artifactRef,
      threadSession: session,
      displayCommand: `ssh -o BatchMode=yes ${alias} "[session ouverte] agy -p ${quoteForDisplay(cleanPrompt)} --mode ${safeMode} ${flagText}${session?.resume ? ` --conversation ${session.id}` : ''}"`,
      warnings,
    };
  }

  let remoteCommand;
  if (remoteOs === 'windows') {
    const pathSetup = '$env:PATH="$env:LOCALAPPDATA\\agy\\bin;$env:USERPROFILE\\.local\\bin;$env:APPDATA\\npm;$env:PATH"; ';
    const cdSnippet = cwdB64
      ? `$d=[System.Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('${cwdB64}')); if(Test-Path $d){Set-Location $d}; `
      : '';
    const cliFlags = cleanAgent === 'agy'
      ? `--mode ${safeMode} ${flagText} --output-format text --print-timeout ${safeTimeout}s`
      : `--permission-mode ${safeMode} ${flagText} --output-format text`;
    const psScript = `$ErrorActionPreference='Stop'; ${pathSetup}${cdSnippet}$p=[System.Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('${promptB64}')); & ${cleanAgent} -p $p ${cliFlags}`;
    const encodedPs = Buffer.from(psScript, 'utf16le').toString('base64');
    remoteCommand = `powershell -NoProfile -NonInteractive -InputFormat None -EncodedCommand ${encodedPs}`;
  } else {
    const cdSnippet = cwdB64
      ? `D=$(printf '%s' '${cwdB64}' | base64 -d); [ -d "$D" ] && cd "$D"; `
      : '';
    const cliFlags = cleanAgent === 'agy'
      ? `--mode ${safeMode} ${flagText} --output-format text --print-timeout ${safeTimeout}s`
      : `--permission-mode ${safeMode} ${flagText} --output-format text`;
    remoteCommand = `bash -lc "${cdSnippet}P=$(printf '%s' '${promptB64}' | base64 -d); ${cleanAgent} -p \\"$P\\" ${cliFlags}"`;
  }

  const sshArgs = [
    '-n',
    '-o', 'BatchMode=yes',
    '-o', 'ConnectTimeout=10',
    '-o', 'ServerAliveInterval=15',
    '-o', 'ServerAliveCountMax=3',
    '--',
    alias,
    remoteCommand,
  ];

  if (sshArgs.some((a) => a.includes('--dangerously-skip-permissions'))) {
    throw new Error('Sécurité : option dangereuse bloquée.');
  }
  assertCommandLineFits('ssh', sshArgs);

  const humanRemote = `${cleanAgent} -p ${quoteForDisplay(cleanPrompt)} --mode ${safeMode} ${flagText}`;
  return {
    agent: cleanAgent,
    nodeId: node.id,
    bin: 'ssh',
    args: sshArgs,
    cwd: undefined,
    modelLabel: choice.label,
    effort: choice.model?.noEffort ? '' : safeEffort,
    artifactRef,
    displayCommand: `ssh -o BatchMode=yes ${alias} "${humanRemote}"`,
    warnings,
  };
}

/**
 * Dépose un fichier dans le dossier personnel du PC distant par scp (voir remote-agy.mjs).
 */
async function uploadPayload({ alias, name, text, attachDir, attachName }) {
  const safeAlias = validateSshAlias(alias);
  if (attachDir && attachName) {
    // Dossier des fichiers joints, copié à côté de la question dans le dossier personnel distant.
    await execFileAsync('scp', ['-r', '-q', '-o', 'BatchMode=yes', '-o', 'ConnectTimeout=10', '--', attachDir, `${safeAlias}:${attachName}`], {
      timeout: 300000,
      windowsHide: true,
    });
  }
  const local = path.join(os.tmpdir(), `${name}`);
  fsSync.writeFileSync(local, text, { encoding: 'utf8', mode: 0o600 });
  try {
    await execFileAsync('scp', ['-q', '-o', 'BatchMode=yes', '-o', 'ConnectTimeout=10', '--', local, `${safeAlias}:${name}`], {
      timeout: 60000,
      windowsHide: true,
    });
  } finally {
    fsSync.rmSync(local, { force: true });
  }
}

/** Arrête Gemini et range ses fichiers sur le PC distant (au mieux : une erreur est seulement signalée). */
async function runRemoteCancel(runId, slot, remoteCancel) {
  try {
    const { stdout } = await execFileAsync('ssh', ['-n', '-o', 'BatchMode=yes', '-o', 'ConnectTimeout=10', '--', validateSshAlias(remoteCancel.alias), remoteCancel.command], {
      timeout: 45000,
      windowsHide: true,
    });
    const text = String(stdout).includes('NEXUS-ARRETE')
      ? '[NEXUS] Gemini arrêté sur le PC distant, fichiers rangés.\n'
      : '[NEXUS] Rien à arrêter sur le PC distant (fichiers rangés).\n';
    emitRunEvent(runId, 'chunk', { slot, stream: 'stderr', text });
    return text;
  } catch (err) {
    const text = `[NEXUS] Impossible de joindre le PC distant pour arrêter Gemini : ${String(err?.message || err).split(/\r?\n/)[0].slice(0, 200)}\n`;
    emitRunEvent(runId, 'chunk', { slot, stream: 'stderr', text });
    return text;
  }
}

/**
 * Toute exécution passe par la file d'attente : elle prend une place, s'exécute, puis la rend.
 * Le délai de la demande ne court pas pendant l'attente (il démarre avec l'IA).
 */
async function executeSpecStreaming(runId, slot, spec, timeoutSec) {
  const ticket = await acquire({
    runId,
    slot,
    agent: spec.agent,
    effort: spec.effort || '',
    onWait: (position) => {
      setQueued(runId, slot, true);
      emitRunEvent(runId, 'queue', { slot, queued: true, position });
    },
  });
  if (ticket.waited) {
    await setQueued(runId, slot, false);
    emitRunEvent(runId, 'queue', { slot, queued: false, position: 0 });
  }
  if (ticket.cancelled || getOrCreateStreamState(runId).cancelled) {
    ticket.release();
    const message = 'Retirée de la file d’attente avant son lancement : aucune IA n’a été appelée.';
    emitRunEvent(runId, 'chunk', { slot, stream: 'stderr', text: `${message}\n` });
    return { slot, agent: spec.agent, nodeId: spec.nodeId, displayCommand: spec.displayCommand, stdout: '', stderr: message, exitCode: -1, durationMs: 0, status: 'cancelled', waitedMs: ticket.waitedMs };
  }
  try {
    const res = await executeSpecNow(runId, slot, spec, timeoutSec);
    return ticket.waitedMs > 0 ? { ...res, waitedMs: ticket.waitedMs } : res;
  } finally {
    ticket.release();
  }
}

async function executeSpecNow(runId, slot, spec, timeoutSec) {
  // Le projet peut avoir changé pendant l'attente. Vérifier avant tout transfert ou lancement.
  if (spec.threadWrite) {
    const { projectId, cwd, threadId, threadSlot } = spec.threadWrite;
    const [projects, thread] = await Promise.all([getProjects(), readThread(threadId)]);
    const participant = thread?.participants?.[threadSlot];
    if (thread?.projectId !== projectId || participant?.nodeId !== spec.nodeId || participant?.cwd !== cwd ||
        (spec.bin !== 'ssh' && !spec.cwd)) {
      throw new Error('La destination de ce tour a changé. Vérifie le fil et son projet.');
    }
    const project = projects.find((p) => p.id === projectId);
    const mismatch = threadWriteMismatch(projectId, participant, project);
    if (mismatch || project?.editPolicy === 'none') throw new Error(mismatch || 'Ce projet n’autorise plus les modifications.');
  }
  if (spec.upload) {
    const startedAt = Date.now();
    try {
      await uploadPayload(spec.upload);
    } catch (err) {
      const detail = String(err?.stderr || err?.message || err).trim().split(/\r?\n/).filter((l) => !/post-quantum|store now|openssh\.com\/pq/.test(l)).join(' ').slice(0, 300);
      const message = `[NEXUS] Envoi de la question au PC distant impossible (scp) : ${detail}`;
      emitRunEvent(runId, 'chunk', { slot, stream: 'stderr', text: `${message}\n` });
      const cleanup = spec.remoteCancel ? await runRemoteCancel(runId, slot, spec.remoteCancel) : '';
      return {
        slot,
        agent: spec.agent,
        nodeId: spec.nodeId,
        displayCommand: spec.displayCommand,
        stdout: '',
        stderr: `${message}\n${cleanup}`.trim(),
        exitCode: -1,
        durationMs: Date.now() - startedAt,
        status: 'error',
      };
    }
    if (getOrCreateStreamState(runId).cancelled) {
      const cleanup = spec.remoteCancel ? await runRemoteCancel(runId, slot, spec.remoteCancel) : '';
      return {
        slot,
        agent: spec.agent,
        nodeId: spec.nodeId,
        displayCommand: spec.displayCommand,
        stdout: '',
        stderr: `Annulé avant le lancement.\n${cleanup}`.trim(),
        exitCode: -1,
        durationMs: Date.now() - startedAt,
        status: 'cancelled',
      };
    }
  }
  if (spec.agent === 'local') return executeLocalNow(runId, slot, spec, timeoutSec);
  return executeSpawnStreaming(runId, slot, spec, timeoutSec);
}

/**
 * IA locale : juste avant de partir, la carte graphique doit être libre (pas d'image ni d'entraînement) et
 * Ollama doit répondre (NEXUS le lance sinon). Pendant la réponse, la page Images refuse de créer une image.
 */
async function executeLocalNow(runId, slot, spec, timeoutSec) {
  const refusal = await checkLocalBeforeStart();
  if (refusal) {
    emitRunEvent(runId, 'chunk', { slot, stream: 'stderr', text: `${refusal}\n` });
    return { slot, agent: spec.agent, nodeId: spec.nodeId, displayCommand: spec.displayCommand, stdout: '', stderr: refusal, exitCode: -1, durationMs: 0, status: 'error', reason: 'gpu' };
  }
  if (spec.questionFile) {
    fsSync.mkdirSync(path.dirname(spec.questionFile.path), { recursive: true });
    fsSync.writeFileSync(spec.questionFile.path, spec.questionFile.text, 'utf8');
  }
  markLocalText(1);
  try {
    return await executeSpawnStreaming(runId, slot, spec, timeoutSec);
  } finally {
    markLocalText(-1);
  }
}

function executeSpawnStreaming(runId, slot, spec, timeoutSec) {
  const state = getOrCreateStreamState(runId);
  const startedAt = Date.now();

  return new Promise((resolve) => {
    let stdout = '';
    let stderr = '';
    let settled = false;
    let timedOut = false;

    let bridge = null;
    let args = spec.args;
    if (spec.askPermissions) {
      try {
        bridge = preparePermissionBridge(runId, slot, spec);
        args = bridge.args;
      } catch (err) {
        const message = `[NEXUS] ${err.message}`;
        emitRunEvent(runId, 'chunk', { slot, stream: 'stderr', text: `${message}\n` });
        resolve({ slot, agent: spec.agent, nodeId: spec.nodeId, displayCommand: spec.displayCommand, stdout: '', stderr: message, exitCode: -1, durationMs: 0, status: 'error' });
        return;
      }
    }

    const child = spawnJob(spawn, spec.bin, args, {
      cwd: spec.cwd,
      shell: false,
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
      env: process.env,
    });
    state.children.add(child);

    // Temps limite. Quand une demande d'autorisation attend ta réponse, le compteur est en pause.
    const limitSec = spec.limitSecForTests || (Math.max(15, timeoutSec) + (spec.timerMarginSec || 0));
    let deadline = Date.now() + limitSec * 1000;
    let lastTick = Date.now();
    const timer = setInterval(() => {
      const now = Date.now();
      if (bridge && hasPendingPermission(runId)) deadline += now - lastTick;
      lastTick = now;
      if (settled || now < deadline) return;
      clearInterval(timer);
      emitRunEvent(runId, 'chunk', {
        slot,
        stream: 'stderr',
        text: `\n[NEXUS] Temps limite (${limitSec}s) atteint : arrêt du processus.\n`,
      });
      timedOut = true;
      // L'IA et les programmes qu'elle a lancés (D5).
      killTree(child);
    }, 500);
    const finishBridge = () => {
      bridge?.cleanup();
      bridge = null;
    };

    const pushOut = (text) => {
      if (!text) return;
      stdout += text;
      emitRunEvent(runId, 'chunk', { slot, stream: 'stdout', text });
    };
    const pushErr = (text) => {
      if (!text) return;
      stderr += text;
      emitRunEvent(runId, 'chunk', { slot, stream: 'stderr', text });
    };
    // Sortie encodée ligne par ligne (NXO: = sortie, NXE: = erreur, en Base64 UTF-8), voir remote-agy.mjs.
    let pendingLine = '';
    // Au pire un caractère ASCII devient six octets JSON puis huit caractères Base64.
    const maxArtifactLine = 8 * ARTIFACT_MAX_FILE_BYTES + 32768;
    let skipArtifactLine = false;
    const remoteArtifacts = { dir: '', files: [] };
    let remoteConversationId = '';
    const decodeLine = (line) => {
      const clean = line.replace(/\r$/, '');
      if (clean.startsWith('NXO:')) pushOut(Buffer.from(clean.slice(4), 'base64').toString('utf8'));
      else if (clean.startsWith('NXE:')) pushErr(Buffer.from(clean.slice(4), 'base64').toString('utf8'));
      else if (clean.startsWith('NXC:')) {
        // Identifiant de la conversation Gemini (fil, vague 5).
        if (isConversationId(clean.slice(4).trim())) remoteConversationId = clean.slice(4).trim();
      }
      else if (clean.startsWith('NXA:')) {
        // Fichier créé par Gemini sur le PC distant (JSON en Base64), affiché à la fin.
        if (!spec.artifactRef || remoteArtifacts.files.length >= ARTIFACT_MAX_FILES || clean.length > maxArtifactLine) return;
        try {
          const a = JSON.parse(Buffer.from(clean.slice(4), 'base64').toString('utf8'));
          if (typeof a.dir === 'string') remoteArtifacts.dir ||= a.dir;
          remoteArtifacts.files.push({ name: a.name, size: a.size, text: a.text });
        } catch {
          // ligne abîmée : ignorée
        }
      }
      else if (clean) pushOut(`${clean}\n`);
    };
    // Avertissement d'OpenSSH sans intérêt pour l'utilisateur.
    const isSshNoise = (l) => /post-quantum key exchange|store now, decrypt later|openssh\.com\/pq\.html/.test(l);

    child.stdout.setEncoding('utf8').on('data', (text) => {
      if (!spec.encodedOutput) {
        pushOut(text);
        return;
      }
      if (skipArtifactLine) {
        const newline = text.indexOf('\n');
        if (newline === -1) return;
        text = text.slice(newline + 1);
        skipArtifactLine = false;
      }
      pendingLine += text;
      const lines = pendingLine.split('\n');
      pendingLine = lines.pop();
      lines.forEach(decodeLine);
      if (pendingLine.startsWith('NXA:') && pendingLine.length > maxArtifactLine) {
        pendingLine = '';
        skipArtifactLine = true;
      }
    });
    child.stdout.on('end', () => {
      if (spec.encodedOutput && pendingLine) {
        decodeLine(pendingLine);
        pendingLine = '';
      }
    });

    child.stderr.on('data', (buf) => {
      let text = buf.toString('utf8');
      if (spec.bin === 'ssh') {
        text = text.split(/(?<=\n)/).filter((l) => !isSshNoise(l)).join('');
      }
      pushErr(text);
    });

    child.on('error', (err) => {
      if (settled) return;
      settled = true;
      clearInterval(timer);
      finishBridge();
      state.children.delete(child);
      const message = err.code === 'ENOENT'
        ? `Exécutable "${spec.bin}" introuvable dans le PATH.`
        : `Erreur d’exécution : ${err.message}`;
      emitRunEvent(runId, 'chunk', { slot, stream: 'stderr', text: `${message}\n` });
      resolve({
        slot,
        agent: spec.agent,
        nodeId: spec.nodeId,
        displayCommand: spec.displayCommand,
        stdout,
        stderr: stderr ? `${stderr}\n${message}` : message,
        exitCode: -1,
        durationMs: Date.now() - startedAt,
        status: 'error',
      });
    });

    child.on('close', async (code) => {
      if (settled) return;
      settled = true;
      clearInterval(timer);
      finishBridge();
      state.children.delete(child);
      if ((state.cancelled || timedOut) && spec.remoteCancel) {
        stderr += await runRemoteCancel(runId, slot, spec.remoteCancel);
      }
      let conversationId = spec.agent === 'claude' || spec.agent === 'local' ? (spec.threadSession?.id || '') : '';
      let output = { stdout: stdout.trim() };
      if (spec.artifactRef) {
        const knownId = spec.threadSession?.resume ? spec.threadSession.id : '';
        const remote = spec.encodedOutput || spec.bin === 'ssh';
        const found = remote
          ? remoteArtifacts
          : await collectLocalArtifacts(spec.artifactRef, startedAt, knownId).catch(() => null);
        conversationId = remote ? remoteConversationId : (found?.conversationId || '');
        output = artifactOutput(output.stdout, found, runId, slot);
        // Les fichiers ne sont ni des signaux de contrôle, ni des erreurs, ni une réponse partielle.
        if (output.answerEnd !== undefined) {
          emitRunEvent(runId, 'chunk', { slot, stream: 'stdout', text: output.stdout.slice(output.answerEnd) });
        }
      }
      let status = state.cancelled ? 'cancelled' : code === 0 ? 'success' : 'error';
      // Nuance du statut « error » (les outils existants testent status, jamais reason) :
      // partial = réponse coupée par le délai mais gardée ; timeout = délai sans réponse ; quota = 429.
      let reason = '';
      let quotaResetAt = null;
      const addNote = (note) => {
        stderr = `${stderr.trim()}\n${note}`;
        emitRunEvent(runId, 'chunk', { slot, stream: 'stderr', text: `\n${note}\n` });
      };
      // agy s'arrête lui-même à son délai (--print-timeout) et rend ce qu'il a écrit (code 3).
      const agyTimeout = spec.agent === 'agy' && /print timeout after/i.test(stderr);
      if (!state.cancelled && (timedOut || agyTimeout)) {
        status = 'error';
        reason = stdout.trim().length >= PARTIAL_MIN_CHARS ? 'partial' : 'timeout';
        addNote(reason === 'partial'
          ? '[NEXUS] Délai atteint : la réponse est coupée. Ce qui est écrit est gardé ; tu peux la faire continuer.'
          : '[NEXUS] Délai atteint avant toute réponse : relance avec un délai plus long, ou un effort plus bas.');
      }
      const quota = spec.agent === 'agy' && status === 'error' && !reason ? explainQuotaError(stdout, stderr) : null;
      if (quota) {
        reason = 'quota';
        quotaResetAt = quota.resetAt;
        noteQuotaExhausted(quota.resetAt);
        // La voie Gemini se met en pause jusqu'à la remise à zéro : les demandes en attente n'échouent pas à leur tour.
        pauseAgyForQuota(quota.resetAt);
        addNote(quota.message);
      }
      const denial = spec.agent === 'agy' && status === 'success' ? explainAgyPermissionDenial(stdout, stderr) : '';
      if (denial) {
        status = 'error';
        stderr = `${stderr.trim()}\n${denial}`;
        emitRunEvent(runId, 'chunk', { slot, stream: 'stderr', text: `\n${denial}\n` });
      }
      const authHint = explainConnectorAuthError(stdout, stderr);
      if (authHint) {
        if (status === 'success' && !stdout.trim()) status = 'error';
        stderr = `${stderr.trim()}\n${authHint}`;
        emitRunEvent(runId, 'chunk', { slot, stream: 'stderr', text: `\n${authHint}\n` });
      }
      resolve({
        slot,
        agent: spec.agent,
        nodeId: spec.nodeId,
        displayCommand: spec.displayCommand,
        ...output,
        stderr: stderr.trim(),
        exitCode: code ?? -1,
        durationMs: Date.now() - startedAt,
        status,
        ...(reason ? { reason } : {}),
        ...(quotaResetAt ? { quotaResetAt } : {}),
        ...(spec.threadSession ? { conversationId } : {}),
      });
    });
  });
}

/** Tests seulement : exécute une commande factice par le même chemin qu'une vraie demande. */
export function executeSpecForTests(runId, spec, timeoutSec = 15) {
  return executeSpecStreaming(runId, 'A', spec, timeoutSec);
}

/**
 * Tests seulement : une demande factice complète, par le même chemin qu'une vraie (enregistrée, mise en
 * file d'attente, exécutée, terminée). `finished` se résout avec l'enregistrement final.
 */
export async function startFakeRunForTests(record, spec, timeoutSec = 15) {
  const initialRecord = {
    kind: 'mission', title: 'Essai', prompt: '', context: '', attachments: null, createdAt: new Date().toISOString(), finishedAt: null, durationMs: 0, status: 'running', dryRun: false,
    ...(currentBy() ? { by: currentBy() } : {}),
    ...record,
    entries: [{ slot: 'A', label: 'essai', agent: spec.agent, effort: spec.effort || '', nodeId: 'local', status: 'running', stdout: '', stderr: '' }],
  };
  const runId = initialRecord.id;
  await saveRun(initialRecord);
  const started = Date.now();
  let done;
  const finished = new Promise((resolve) => { done = resolve; });
  runInBackground(runId, initialRecord, started, async () => {
    const res = await executeSpecStreaming(runId, 'A', spec, timeoutSec);
    const finishedRecord = { ...initialRecord, finishedAt: new Date().toISOString(), durationMs: Date.now() - started, status: res.status, ...(res.reason ? { reason: res.reason } : {}), entries: [{ ...initialRecord.entries[0], ...res }] };
    await saveRun(finishedRecord);
    getOrCreateStreamState(runId).finished = true;
    emitRunEvent(runId, 'done', { run: finishedRecord });
    done(finishedRecord);
  });
  return { record: initialRecord, finished };
}

/**
 * Lance le corps d'une exécution en arrière-plan. Une erreur imprévue marque l'exécution « erreur »
 * (enregistrée et signalée à la page) au lieu de planter tout le serveur.
 */
function runInBackground(runId, initialRecord, startedAt, body, onFinished = null) {
  body().catch(async (err) => {
    const message = `[NEXUS] Erreur interne pendant l’exécution : ${err?.message || err}`;
    console.error(message);
    emitRunEvent(runId, 'chunk', { slot: 'A', stream: 'stderr', text: `\n${message}\n` });
    // Seul l'enregistrement a échoué : montrer la réponse reçue au lieu de la remplacer par une erreur.
    const failed = err?.finishedRecord ?? {
      ...initialRecord,
      finishedAt: new Date().toISOString(),
      durationMs: Date.now() - startedAt,
      status: 'error',
      entries: (initialRecord.entries || []).map((e) => ({ ...e, status: 'error', stderr: `${e.stderr || ''}\n${message}`.trim() })),
    };
    await saveRun(failed).catch(() => {});
    if (onFinished) await Promise.resolve(onFinished(failed)).catch(() => {});
    getOrCreateStreamState(runId).finished = true;
    emitRunEvent(runId, 'done', { run: failed });
  });
}

function makeRunId(prefix) {
  return `${prefix}-${Date.now()}-${crypto.randomBytes(3).toString('hex')}`;
}

/**
 * Lance une mission simple (ou simulation dry-run).
 */
export async function startMissionRun({
  title,
  prompt,
  agent,
  node,
  cwd,
  mode,
  effort,
  model = '',
  context = '',
  attachments = null,
  directAnswer = true,
  timeoutSec = 180,
  dryRun = false,
  kind = 'mission',
  threadSession = null,
  fixedAttachName = '',
  extraAddDirs = [],
  threadId = '',
  threadSlot = '',
  onFinished = null,
  askPermissions = false,
  extraFiles = [],
  projectId = '',
  projectHeader = '',
  extraWarnings = [],
  localTools = [],
}) {
  // Contexte du projet (A1) : placé avant le contexte de la demande. L'historique garde le contexte d'origine.
  const sentContext = [String(projectHeader || '').trim(), String(context || '').trim()].filter(Boolean).join('\n\n');
  const long = await prepareLongRequest({ prompt, context: sentContext, attachments, extraFiles, dryRun }, [{ agent, node }]);
  attachments = long.attachments;
  const spec = buildCommandSpec({ agent, node, prompt: long.prompt, cwd, mode, effort, model, context: long.context, attachments, directAnswer, timeoutSec, threadSession, fixedAttachName, extraAddDirs, askPermissions, localTools });
  if (kind === 'thread' && projectId && (mode === 'accept-edits' || askPermissions)) {
    spec.threadWrite = { projectId, cwd, threadId, threadSlot };
  }
  const runId = makeRunId(kind === 'thread' ? 'thread' : 'mission');
  const createdAt = new Date().toISOString();

  const initialRecord = {
    id: runId,
    ...(currentBy() ? { by: currentBy() } : {}),
    kind: kind === 'thread' ? 'thread' : 'mission',
    ...(threadId ? { threadId } : {}),
    ...(threadId && kind === 'thread' ? {
      messageId: `msg-${crypto.randomBytes(8).toString('hex')}`,
      threadSlot,
      threadMode: askPermissions ? 'ask' : mode,
    } : {}),
    title: title || 'Mission ponctuelle',
    prompt,
    context: context || '',
    ...(projectId ? { projectId, projectContext: Boolean(projectHeader) } : {}),
    attachments: attachments ? { id: attachments.id, files: attachments.files } : null,
    createdAt,
    finishedAt: dryRun ? createdAt : null,
    durationMs: 0,
    status: dryRun ? 'dry-run' : 'running',
    dryRun: Boolean(dryRun),
    entries: [
      {
        slot: 'A',
        label: `${spec.agent.toUpperCase()} (${node.name}) · ${spec.modelLabel}`,
        agent: spec.agent,
        effort: spec.effort || '',
        nodeId: node.id,
        nodeName: node.name,
        displayCommand: spec.displayCommand,
        warnings: [...(spec.warnings || []), ...extraWarnings],
        stdout: dryRun
          ? `[SIMULATION DRY-RUN]\nAucune IA n’a été lancée.\n\nCommande qui serait exécutée :\n${spec.displayCommand}\n\nPrompt envoyé :\n${long.prompt}${offloadNote(long)}${projectHeader ? `\n\nContexte du projet envoyé avec la demande :\n\`\`\`\n${projectHeader}\n\`\`\`` : ''}`
          : '',
        stderr: '',
        exitCode: dryRun ? 0 : null,
        durationMs: 0,
        status: dryRun ? 'dry-run' : 'running',
      },
    ],
  };

  await saveRun(initialRecord);

  if (dryRun) {
    const state = getOrCreateStreamState(runId);
    emitRunEvent(runId, 'chunk', { slot: 'A', stream: 'stdout', text: initialRecord.entries[0].stdout });
    emitRunEvent(runId, 'done', { run: initialRecord });
    state.finished = true;
    return initialRecord;
  }

  const started = Date.now();
  runInBackground(runId, initialRecord, started, async () => {
    const res = await executeSpecStreaming(runId, 'A', spec, timeoutSec);
    const finishedRecord = {
      ...initialRecord,
      finishedAt: new Date().toISOString(),
      durationMs: Date.now() - started,
      status: res.status,
      ...(res.reason ? { reason: res.reason } : {}),
      entries: [
        {
          ...initialRecord.entries[0],
          ...res,
        },
      ],
    };
    await saveRun(finishedRecord);
    // Fil (vague 5) : le fil enregistre la réponse AVANT que la page reçoive la fin du tour.
    if (onFinished) await Promise.resolve(onFinished(finishedRecord)).catch((err) => console.error('[NEXUS] Fil :', err?.message || err));
    const state = getOrCreateStreamState(runId);
    state.finished = true;
    emitRunEvent(runId, 'done', { run: finishedRecord });
  }, onFinished);

  return initialRecord;
}

/**
 * Lance un Duel en parallèle entre Combattant A et Combattant B.
 */
export async function startDuelRun({
  projectId = '',
  title,
  prompt,
  fighterA,
  fighterB,
  cwd,
  mode,
  effort,
  timeoutSec = 180,
  context = '',
  attachments = null,
  directAnswer = true,
  dryRun = false,
}) {
  const long = await prepareLongRequest({ prompt, context, attachments, dryRun }, [fighterA, fighterB]);
  attachments = long.attachments;
  const specA = buildCommandSpec({ agent: fighterA.agent, node: fighterA.node, prompt: long.prompt, cwd, mode, effort: fighterA.effort || effort, model: fighterA.model || '', context: long.context, attachments, directAnswer, timeoutSec });
  const specB = buildCommandSpec({ agent: fighterB.agent, node: fighterB.node, prompt: long.prompt, cwd, mode, effort: fighterB.effort || effort, model: fighterB.model || '', context: long.context, attachments, directAnswer, timeoutSec });
  const runId = makeRunId('duel');
  const createdAt = new Date().toISOString();

  const makeDryText = (label, spec) =>
    `[SIMULATION DRY-RUN — ${label}]\nCommande : ${spec.displayCommand}\n\nPrompt :\n${long.prompt}${offloadNote(long)}`;

  const initialRecord = {
    id: runId,
    ...(currentBy() ? { by: currentBy() } : {}),
    kind: 'duel',
    ...(projectId ? { projectId } : {}),
    title: title || 'Duel IA (A vs B)',
    prompt,
    context: context || '',
    attachments: attachments ? { id: attachments.id, files: attachments.files } : null,
    createdAt,
    finishedAt: dryRun ? createdAt : null,
    durationMs: 0,
    status: dryRun ? 'dry-run' : 'running',
    dryRun: Boolean(dryRun),
    entries: [
      {
        slot: 'A',
        label: `Combattant A · ${specA.agent.toUpperCase()} (${fighterA.node.name}) · ${specA.modelLabel}`,
        agent: specA.agent,
        nodeId: fighterA.node.id,
        nodeName: fighterA.node.name,
        displayCommand: specA.displayCommand,
        stdout: dryRun ? makeDryText('Combattant A', specA) : '',
        stderr: '',
        exitCode: dryRun ? 0 : null,
        durationMs: 0,
        status: dryRun ? 'dry-run' : 'running',
      },
      {
        slot: 'B',
        label: `Combattant B · ${specB.agent.toUpperCase()} (${fighterB.node.name}) · ${specB.modelLabel}`,
        agent: specB.agent,
        nodeId: fighterB.node.id,
        nodeName: fighterB.node.name,
        displayCommand: specB.displayCommand,
        stdout: dryRun ? makeDryText('Combattant B', specB) : '',
        stderr: '',
        exitCode: dryRun ? 0 : null,
        durationMs: 0,
        status: dryRun ? 'dry-run' : 'running',
      },
    ],
  };

  await saveRun(initialRecord);

  if (dryRun) {
    const state = getOrCreateStreamState(runId);
    emitRunEvent(runId, 'chunk', { slot: 'A', stream: 'stdout', text: initialRecord.entries[0].stdout });
    emitRunEvent(runId, 'chunk', { slot: 'B', stream: 'stdout', text: initialRecord.entries[1].stdout });
    emitRunEvent(runId, 'done', { run: initialRecord });
    state.finished = true;
    return initialRecord;
  }

  const started = Date.now();
  runInBackground(runId, initialRecord, started, async () => {
    const [resA, resB] = await Promise.all([
      executeSpecStreaming(runId, 'A', specA, timeoutSec),
      executeSpecStreaming(runId, 'B', specB, timeoutSec),
    ]);
    const overallStatus = resA.status === 'success' && resB.status === 'success'
      ? 'success'
      : resA.status === 'cancelled' || resB.status === 'cancelled'
        ? 'cancelled'
        : resA.status === 'success' || resB.status === 'success'
          ? 'partial'
          : 'error';
    const finishedRecord = {
      ...initialRecord,
      finishedAt: new Date().toISOString(),
      durationMs: Date.now() - started,
      status: overallStatus,
      entries: [
        { ...initialRecord.entries[0], ...resA },
        { ...initialRecord.entries[1], ...resB },
      ],
    };
    await saveRun(finishedRecord);
    const state = getOrCreateStreamState(runId);
    state.finished = true;
    emitRunEvent(runId, 'done', { run: finishedRecord });
  });

  return initialRecord;
}

/**
 * Lance un Relais séquentiel (Étape 1 → injection de la sortie dans Étape 2).
 */
export async function startRelayRun({
  projectId = '',
  title,
  prompt,
  reviewInstruction,
  step1,
  step2,
  cwd,
  mode,
  effort,
  timeoutSec = 180,
  context = '',
  attachments = null,
  directAnswer = true,
  dryRun = false,
}) {
  const long = await prepareLongRequest({ prompt, context, attachments, dryRun }, [step1, step2]);
  attachments = long.attachments;
  const fullContext = context;
  context = long.context;
  const spec1 = buildCommandSpec({ agent: step1.agent, node: step1.node, prompt: long.prompt, cwd, mode, effort: step1.effort || effort, model: step1.model || '', context, attachments, directAnswer, timeoutSec });
  const reviewPromptPreview = `${reviewInstruction || 'Relis, critique et améliore la proposition suivante :'}\n\n--- SORTIE DE L'ÉTAPE 1 ---\n<sortie_etape_1>`;
  const spec2Preview = buildCommandSpec({
    agent: step2.agent,
    node: step2.node,
    prompt: reviewPromptPreview,
    cwd,
    mode,
    effort: step2.effort || effort,
    model: step2.model || '',
    context,
    attachments,
    directAnswer,
    timeoutSec,
  });

  const runId = makeRunId('relay');
  const createdAt = new Date().toISOString();

  const initialRecord = {
    id: runId,
    ...(currentBy() ? { by: currentBy() } : {}),
    kind: 'relay',
    ...(projectId ? { projectId } : {}),
    title: title || 'Relais IA (Étape 1 → Étape 2)',
    prompt,
    context: fullContext || '',
    attachments: attachments ? { id: attachments.id, files: attachments.files } : null,
    createdAt,
    finishedAt: dryRun ? createdAt : null,
    durationMs: 0,
    status: dryRun ? 'dry-run' : 'running',
    dryRun: Boolean(dryRun),
    entries: [
      {
        slot: 'A',
        label: `Étape 1 · ${spec1.agent.toUpperCase()} (${step1.node.name}) · ${spec1.modelLabel}`,
        agent: spec1.agent,
        nodeId: step1.node.id,
        nodeName: step1.node.name,
        displayCommand: spec1.displayCommand,
        stdout: dryRun ? `[SIMULATION DRY-RUN — ÉTAPE 1]\nCommande : ${spec1.displayCommand}` : '',
        stderr: '',
        exitCode: dryRun ? 0 : null,
        durationMs: 0,
        status: dryRun ? 'dry-run' : 'running',
      },
      {
        slot: 'B',
        label: `Étape 2 (Relecture) · ${spec2Preview.agent.toUpperCase()} (${step2.node.name}) · ${spec2Preview.modelLabel}`,
        agent: spec2Preview.agent,
        nodeId: step2.node.id,
        nodeName: step2.node.name,
        displayCommand: spec2Preview.displayCommand,
        stdout: dryRun
          ? `[SIMULATION DRY-RUN — ÉTAPE 2]\nAttend la sortie de l’Étape 1 puis lance :\n${spec2Preview.displayCommand}`
          : '',
        stderr: '',
        exitCode: dryRun ? 0 : null,
        durationMs: 0,
        status: dryRun ? 'dry-run' : 'pending',
      },
    ],
  };

  await saveRun(initialRecord);

  if (dryRun) {
    const state = getOrCreateStreamState(runId);
    emitRunEvent(runId, 'chunk', { slot: 'A', stream: 'stdout', text: initialRecord.entries[0].stdout });
    emitRunEvent(runId, 'chunk', { slot: 'B', stream: 'stdout', text: initialRecord.entries[1].stdout });
    emitRunEvent(runId, 'done', { run: initialRecord });
    state.finished = true;
    return initialRecord;
  }

  const started = Date.now();
  runInBackground(runId, initialRecord, started, async () => {
    const res1 = await executeSpecStreaming(runId, 'A', spec1, timeoutSec);
    const state = getOrCreateStreamState(runId);

    if (state.cancelled || res1.status !== 'success' || !res1.stdout) {
      const skippedEntry = {
        ...initialRecord.entries[1],
        status: state.cancelled ? 'cancelled' : 'skipped',
        stderr: state.cancelled ? 'Annulé avant l’étape 2.' : 'Étape 2 ignorée car l’étape 1 n’a pas produit de sortie valide.',
      };
      const finishedRecord = {
        ...initialRecord,
        finishedAt: new Date().toISOString(),
        durationMs: Date.now() - started,
        status: res1.status,
        ...(res1.reason ? { reason: res1.reason } : {}),
        entries: [{ ...initialRecord.entries[0], ...res1 }, skippedEntry],
      };
      await saveRun(finishedRecord);
      state.finished = true;
      emitRunEvent(runId, 'done', { run: finishedRecord });
      return;
    }

    const injectedPrompt = [
      reviewInstruction || 'Relis attentivement la réponse de la première IA, signale ses manques ou erreurs éventuelles, puis propose une version finale encore plus claire et robuste.',
      '',
      '--- DEMANDE INITIALE ---',
      prompt,
      '',
      `--- RÉPONSE DE L'ÉTAPE 1 (${spec1.agent.toUpperCase()}) ---`,
      res1.stdout,
    ].join('\n');

    let spec2;
    let res2;
    try {
      // La réponse de l'étape 1 peut être longue : elle passe alors par un fichier joint.
      const long2 = await prepareLongRequest({ prompt: injectedPrompt, context, attachments }, [step2]);
      spec2 = buildCommandSpec({
        agent: step2.agent,
        node: step2.node,
        prompt: long2.prompt,
        cwd,
        mode,
        effort: step2.effort || effort,
        model: step2.model || '',
        context: long2.context,
        attachments: long2.attachments,
        directAnswer,
        timeoutSec,
      });
    } catch (err) {
      const message = `[NEXUS] Étape 2 impossible : ${err.message}`;
      emitRunEvent(runId, 'chunk', { slot: 'B', stream: 'stderr', text: `${message}\n` });
      res2 = { slot: 'B', stdout: '', stderr: message, exitCode: -1, durationMs: 0, status: 'error' };
    }
    if (!res2) {
      emitRunEvent(runId, 'phase', { slot: 'B', label: initialRecord.entries[1].label });
      res2 = await executeSpecStreaming(runId, 'B', spec2, timeoutSec);
    }

    const finishedRecord = {
      ...initialRecord,
      finishedAt: new Date().toISOString(),
      durationMs: Date.now() - started,
      status: res2.status,
      ...(res2.reason ? { reason: res2.reason } : {}),
      entries: [
        { ...initialRecord.entries[0], ...res1 },
        { ...initialRecord.entries[1], ...res2 },
      ],
    };
    await saveRun(finishedRecord);
    state.finished = true;
    emitRunEvent(runId, 'done', { run: finishedRecord });
  });

  return initialRecord;
}

/**
 * Annule une exécution en cours (tue ses processus enfants proprement).
 */
export function cancelRun(runId) {
  const state = activeRunStreams.get(runId);
  if (!state || state.finished) return false;
  state.cancelled = true;
  // Une demande qui attend encore son tour est simplement retirée de la file.
  cancelWaiting(runId);
  // L'IA et les programmes qu'elle a lancés (D5).
  for (const child of state.children) killTree(child);
  return true;
}

/**
 * Teste la connectivité d'un nœud SSH et détecte si `agy` et `claude` répondent côté distant.
 */
export async function testSshNode(node, localEnv) {
  if (node.type !== 'ssh') return localToolsCheck(localEnv || await detectEnvironment({ force: true }));
  const alias = validateSshAlias(node.sshAlias);
  const remoteOs = node.remoteOs === 'linux' ? 'linux' : 'windows';
  let probeCmd;
  if (remoteOs === 'windows') {
    const psProbe = '$env:PATH="$env:LOCALAPPDATA\\agy\\bin;$env:USERPROFILE\\.local\\bin;$env:APPDATA\\npm;$env:PATH"; $h=$env:COMPUTERNAME; $a=[bool](Get-Command agy -ErrorAction SilentlyContinue); $c=[bool](Get-Command claude -ErrorAction SilentlyContinue); $s=[bool](@(quser 2>$null | Select-Object -Skip 1 | Where-Object { $_ -match ("^\\s*>?" + [regex]::Escape($env:USERNAME) + "\\s") }).Count); Write-Output "$h|$a|$c|$s"';
    const encodedProbe = Buffer.from(psProbe, 'utf16le').toString('base64');
    probeCmd = `powershell -NoProfile -NonInteractive -InputFormat None -EncodedCommand ${encodedProbe}`;
  } else {
    probeCmd = 'bash -lc "export PATH=$HOME/.local/bin:$PATH; H=$(hostname); A=$(command -v agy >/dev/null 2>&1 && echo true || echo false); C=$(command -v claude >/dev/null 2>&1 && echo true || echo false); echo \\"$H|$A|$C\\""';
  }

  const started = Date.now();
  try {
    const { stdout } = await execFileAsync('ssh', ['-n', '-o', 'BatchMode=yes', '-o', 'ConnectTimeout=8', '--', alias, probeCmd], {
      timeout: 15000,
      windowsHide: true,
      maxBuffer: 64 * 1024,
    });
    const latencyMs = Date.now() - started;
    const line = stdout.trim().split(/\r?\n/).pop() || '';
    const [remoteHost, agyRaw, claudeRaw, sessionRaw] = line.split('|');
    const sessionOpen = sessionRaw === undefined ? null : String(sessionRaw).toLowerCase() === 'true';
    return {
      ok: true,
      latencyMs,
      remoteHost: remoteHost || alias,
      tools: {
        agy: String(agyRaw).toLowerCase() === 'true',
        claude: String(claudeRaw).toLowerCase() === 'true',
      },
      session: sessionOpen,
      message: `Connecté en ${latencyMs} ms à ${remoteHost || alias}`
        + (sessionOpen === false ? ' — aucune session Windows ouverte : agy ne pourra pas répondre.' : ''),
      checkedAt: new Date().toISOString(),
    };
  } catch (err) {
    const latencyMs = Date.now() - started;
    let msg;
    if (err?.killed) {
      msg = `Délai dépassé (${latencyMs} ms) : le shell distant n’a pas répondu à temps.`;
    } else {
      const detail = (err?.stderr || err?.stdout || err?.message || 'Échec de connexion SSH').toString().trim();
      msg = detail.split(/\r?\n/)[0].slice(0, 220);
    }
    return {
      ok: false,
      latencyMs,
      remoteHost: null,
      tools: { agy: false, claude: false },
      message: msg,
      checkedAt: new Date().toISOString(),
    };
  }
}
