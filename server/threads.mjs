import crypto from 'node:crypto';
import { clampTimeout, resolveTimeout } from './limits.mjs';
import fs from 'node:fs/promises';
import path from 'node:path';
import { getDataPaths } from './config.mjs';
import { threadTimeoutSelection } from '../public/js/models.mjs';
import { appendArchive, getNodes, getProjects, getRunById, getSettings } from './store.mjs';
import {
  addThread, archiveExcessThreads, MAX_THREADS, pickThreadsToArchive, readIndex, readThread, removeThread, updateThread,
} from './thread-store.mjs';
import { buildProjectContext, isLocalProject, saveProjectAnswer } from './project-context.mjs';
import { cancelRun, startMissionRun } from './runner.mjs';
import { isWaiting, waitingPosition } from './queue.mjs';
import { currentBy } from './client.mjs';
import { saveAttachments } from './attachments.mjs';
import { assertSafeId } from './security.mjs';
import { formatLocalTime } from './quota.mjs';
import { nodeHasAgent, agentMissingMessage } from '../public/js/node-agents.mjs';
import { threadWriteMismatch } from '../public/js/thread-project.mjs';
import {
  GDRIVE_AGENT, assertDriveAvailable, driveFolderPath, driveTurnIds, findDriveAnswer, sanitizeDriveFolder, writeMailbox,
} from './gdrive.mjs';

/**
 * Fils (vague 5) : une discussion suivie entre l'utilisateur et une ou deux IA (A, et B en option), chacune
 * gardant SA conversation d'un tour à l'autre (Claude : --session-id puis --resume ; Gemini : --conversation).
 *
 * - Une seule IA (vague 3 de l'audit, 10/12/2026) : `participants = { a }`. Une deuxième IA peut être
 *   ajoutée plus tard (« Demander l'avis d'une autre IA », « Faire relire ») : voir addParticipant.
 * - Tour manuel : l'utilisateur écrit à A ou à B. L'IA reçoit tout ce qui s'est dit depuis son
 *   dernier tour (messages de l'utilisateur et réponses de l'autre IA) : c'est aussi « passer la balle ».
 * - Échange automatique (ping-pong) : borné en nombre de tours, toujours en lecture seule (plan).
 *   Chaque IA finit par une balise : [SUITE_IA] (l'autre IA continue), [BESOIN_HUMAIN] ou [TERMINE] (pause).
 *   Balise absente, erreur, permission refusée ou plafond atteint : pause, l'utilisateur reprend la main.
 * - Porte d'édition : un tour en accept-edits seulement sur clic confirmé, jamais en automatique,
 *   jamais pour un projet réglé « édition : aucune », et seulement dans un dossier connu.
 */

export const THREAD_STATUSES = ['idle', 'running', 'waiting_human', 'done', 'stopped', 'error'];
export const AUTO_TURNS_DEFAULT = 4;
export const AUTO_TURNS_MAX = 6;
/** Longueur maximale d'une réponse transmise à l'autre IA (Gemini distant : question ≤ 30 000 caractères). */
export const HANDOFF_MAX_CHARS = 12000;
/** Réponse longue passée par fichier joint : début gardé dans la demande, pour repère. */
const HANDOFF_PREVIEW_CHARS = 2000;
const HISTORY_MAX_CHARS = 20000;
export const MAX_MESSAGES = 120;
const CONTINUE_TEXT = 'Ta réponse précédente a été coupée avant la fin. Reprends exactement où tu t’es arrêté, sans répéter ce qui est déjà écrit.';

const EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max'];

const SIGNAL_RE = /\[\s*(SUITE[\s_-]*IA|BESOIN[\s_-]*HUMAIN|TERMIN[EÉ])\s*\]/i;

// Rangement (fiche D2b, version 1.7.0) : un fichier par conversation et un index léger, voir thread-store.mjs.
// Rangement aux archives au-delà de MAX_THREADS : à la création d'une conversation et au démarrage.
export { MAX_THREADS, pickThreadsToArchive };

function httpError(status, message) {
  return Object.assign(new Error(message), { statusCode: status });
}

/** Balise de fin : cherchée dans les 2 dernières lignes non vides (petites variantes acceptées). */
export function parseSignal(text) {
  const lines = String(text || '').split(/\r?\n/).map((l) => l.trim()).filter(Boolean).slice(-2);
  for (const line of lines.reverse()) {
    const m = line.match(SIGNAL_RE);
    if (m) {
      const key = m[1].toUpperCase().replace(/[\s_-]+/g, '');
      if (key === 'SUITEIA') return 'SUITE_IA';
      if (key === 'BESOINHUMAIN') return 'BESOIN_HUMAIN';
      return 'TERMINE';
    }
  }
  return '';
}

function truncate(text, max) {
  const t = String(text || '').trim();
  if (t.length <= max) return t;
  return `${t.slice(0, max)}\n[… réponse tronquée par NEXUS : ${t.length - max} caractères de plus]`;
}

function agentName(agent) {
  if (agent === PILOT_AGENT) return 'Claude Code';
  if (agent === 'local') return 'IA locale';
  return agent === 'claude' ? 'Claude' : 'Gemini';
}

/** « Pilote » : Claude Code dans le terminal de l'utilisateur, qui pilote NEXUS par l'API (jamais lancé par NEXUS). */
export const PILOT_AGENT = 'pilot';
function isPilot(p) {
  return p?.agent === PILOT_AGENT;
}

function isDrive(p) {
  return p?.agent === GDRIVE_AGENT;
}

export function participantLabel(p) {
  return `${agentName(p.agent)} (${p.nodeName || p.nodeId})`;
}

function other(slot) {
  return slot === 'a' ? 'b' : 'a';
}

/** Message écrit par toi ou par le pilote (Claude Code du terminal), pas par une IA du fil. */
function isHumanSide(thread, author) {
  return author === 'user' || isPilot(thread.participants[author]);
}

/** « IA locale » prend l'article : « la réponse de l’IA locale », « d’accord avec l’IA locale ». */
const withArticle = (label) => (/^IA locale/.test(label) ? `l’${label}` : label);

function authorLabel(thread, author) {
  if (author === 'user') return 'l’utilisateur';
  return participantLabel(thread.participants[author]);
}

/** Messages à transmettre à `slot` : tout ce qui suit sa dernière réponse (hors ses propres messages). */
function pendingFor(thread, slot) {
  let lastOwn = -1;
  thread.messages.forEach((m, i) => { if (m.author === slot) lastOwn = i; });
  return thread.messages.slice(lastOwn + 1).filter((m) => m.author !== slot && m.author !== 'nexus' && String(m.text || '').trim());
}

/**
 * Réponse d'une IA transmise à l'autre. Courte : telle quelle. Longue : avec `longFiles`, elle part en
 * entier dans un fichier joint (la demande garde le début et le renvoi) ; sans, elle est tronquée.
 */
function handoffText(m, longFiles) {
  const text = String(m.text || '').trim();
  if (text.length <= HANDOFF_MAX_CHARS) return text;
  if (!longFiles) return truncate(text, HANDOFF_MAX_CHARS);
  const name = `reponse-${m.author}-${String(m.id || '').replace(/^msg-/, '').replace(/[^0-9a-z]/gi, '') || longFiles.length + 1}.md`;
  if (!longFiles.some((f) => f.name === name)) longFiles.push({ name, text });
  return `${text.slice(0, HANDOFF_PREVIEW_CHARS)}\n[… NEXUS : cette réponse fait ${text.length} caractères. Elle est en entier dans le fichier joint « ${name} » : lis ce fichier en entier (en plusieurs fois s’il le faut) avant de répondre.]`;
}

function formatMessages(thread, msgs, longFiles = null) {
  const parts = msgs.map((m) => {
    const who = m.author === 'user' ? 'Message de l’utilisateur'
      : isPilot(thread.participants[m.author]) ? `Message de ${withArticle(authorLabel(thread, m.author))}` : `Réponse de ${withArticle(authorLabel(thread, m.author))}`;
    return `--- ${who} ---\n${m.author === 'user' ? String(m.text).trim() : handoffText(m, longFiles)}`;
  });
  // Historique trop long (premier tour d'une IA arrivée en cours de fil) : on garde la fin.
  let total = 0;
  const kept = [];
  for (let i = parts.length - 1; i >= 0; i--) {
    total += parts[i].length;
    if (total > HISTORY_MAX_CHARS && kept.length) {
      kept.unshift('[… messages plus anciens omis par NEXUS]');
      break;
    }
    kept.unshift(parts[i]);
  }
  return kept.join('\n\n');
}

function threadIntro(thread, me, peer) {
  if (!peer) return `[Conversation NEXUS « ${thread.title} » avec l’utilisateur. Réponds en français.]`;
  return `[Fil NEXUS « ${thread.title} »] Tu participes à une discussion entre l’utilisateur, toi (${participantLabel(me)}) et ${participantLabel(peer)}. `
    + 'NEXUS transmet les messages entre vous : tu ne peux pas contacter l’autre IA toi-même. Réponds en français.';
}

/** Question envoyée à l'IA `slot` pour ce tour. */
export function buildTurnPrompt(thread, slot, { auto = false, longFiles = null } = {}) {
  const me = thread.participants[slot];
  const peer = thread.participants[other(slot)];
  const firstTurn = !thread.sessions?.[slot]?.started;
  const msgs = pendingFor(thread, slot);
  if (!msgs.length) return '';
  const parts = [];
  if (!peer && msgs.every((m) => m.author === 'user')) {
    // Conversation avec une seule IA : la demande part telle quelle, sous une ligne d'en-tête
    // (la question ne commence jamais par un tiret, pris pour une option par les CLI).
    parts.push(firstTurn
      ? `[Conversation NEXUS « ${thread.title} » avec l’utilisateur. Réponds en français.]`
      : `[Conversation NEXUS « ${thread.title} » : suite]`);
    parts.push(msgs.map((m) => String(m.text).trim()).join('\n\n'));
    return parts.join('\n\n');
  }
  if (!firstTurn) {
    // Toujours une ligne d'en-tête : la question ne commence jamais par « --- » (pris pour une option par les CLI).
    parts.push(`[Fil NEXUS « ${thread.title} » : suite de la discussion]`);
  } else {
    parts.push(threadIntro(thread, me, peer));
  }
  parts.push(formatMessages(thread, msgs, longFiles));
  if (auto) {
    const readOnly = isDrive(me)
      ? 'Ne modifie aucun fichier existant (seul le Google Doc de ta réponse est à créer).'
      : 'Tu es en lecture seule : ne modifie aucun fichier.';
    parts.push(`[Consigne NEXUS – échange automatique] ${readOnly} Termine ta réponse par une ligne seule contenant exactement une de ces balises :\n`
      + `[SUITE_IA] si ${participantLabel(peer)} doit réagir (vérifier, compléter, répondre à ta question) ;\n`
      + '[BESOIN_HUMAIN] si une décision, une information ou une autorisation de l’utilisateur est nécessaire ;\n'
      + '[TERMINE] si le travail est fini et que vous êtes d’accord.');
  }
  return parts.join('\n\n');
}

/**
 * « Continuer la réponse » quand la conversation de l'IA ne peut pas être reprise : on repart d'une
 * conversation neuve, avec ce qui lui était demandé et ce qu'elle avait déjà écrit (en fichier joint si long).
 */
export function buildRestartPrompt(thread, slot, { longFiles = null } = {}) {
  const me = thread.participants[slot];
  const peer = thread.participants[other(slot)];
  const cutIdx = thread.messages.findIndex((m) => m.id === thread.partial?.messageId);
  if (cutIdx < 0) return '';
  let prevOwn = -1;
  thread.messages.slice(0, cutIdx).forEach((m, i) => { if (m.author === slot) prevOwn = i; });
  const asked = thread.messages.slice(prevOwn + 1, cutIdx).filter((m) => m.author !== slot && m.author !== 'nexus' && String(m.text || '').trim());
  const cut = thread.messages[cutIdx];
  return [
    threadIntro(thread, me, peer),
    'Ta réponse précédente a été coupée avant la fin, et ta conversation d’alors ne peut pas être reprise. Voici ce qui t’était demandé, puis ce que tu avais déjà écrit.',
    formatMessages(thread, asked, longFiles),
    `--- Ta réponse coupée ---\n${handoffText(cut, longFiles)}`,
    'Reprends exactement où tu t’es arrêté, sans répéter ce qui est déjà écrit.',
  ].filter(Boolean).join('\n\n');
}

/** Dernière réponse d'une IA du fil (le pilote, Claude Code du terminal, n'en est pas une). */
function lastAiMessage(t) {
  return [...t.messages].reverse().find((m) => (m.author === 'a' || m.author === 'b') && !isPilot(t.participants[m.author])) || null;
}

/** Résumé d'une conversation pour la liste, calculé depuis son entrée d'index (voir indexEntry). */
function summary(e) {
  const piloted = isPilot(e.participants?.a) || isPilot(e.participants?.b);
  return {
    id: e.id,
    title: e.title,
    status: e.status,
    createdAt: e.createdAt,
    updatedAt: e.updatedAt,
    projectId: e.projectId || '',
    loggedAt: e.loggedAt || '',
    participants: e.participants,
    messagesCount: e.messagesCount,
    lastAuthor: e.lastAuthor || '',
    lastAiAt: e.lastAiAt || '',
    lastAiAuthor: e.lastAiAuthor || '',
    seenAt: e.seenAt || '',
    // « Ignorer » sur l'accueil : vrai tant que rien n'a bougé dans le fil depuis.
    ignored: Boolean(e.ignoredAt && e.ignoredAt >= e.updatedAt),
    // « Archiver » (vague 5) : hors de la liste ordinaire et de l'accueil, jamais effacé.
    archived: Boolean(e.archivedAt),
    // Non lu : une IA a répondu depuis ta dernière ouverture du fil dans la page (les fils pilotés par
    // Claude Code du terminal ne comptent pas : c'est lui qui lit la réponse).
    unread: Boolean(e.lastAiAt && !piloted && e.status !== 'running' && (!e.seenAt || e.lastAiAt > e.seenAt)),
    partialSlot: e.partialSlot && e.status !== 'running' ? e.partialSlot : '',
    driveWaiting: Boolean(e.status === 'running' && e.drive),
    lastNote: e.lastNote || '',
    by: e.by || '',
    // File d'attente (vague 4) : le tour lancé attend encore sa place (nombre de demandes devant lui).
    queued: Boolean(e.status === 'running' && e.currentRunId && isWaiting(e.currentRunId)),
    queueAhead: e.status === 'running' && e.currentRunId ? Math.max(0, waitingPosition(e.currentRunId)) : 0,
  };
}

export async function listThreads() {
  return (await readIndex()).map(summary);
}

export async function getThread(id) {
  assertSafeId(id);
  const t = await readThread(id);
  if (!t) throw httpError(404, 'Fil introuvable.');
  return t;
}

/**
 * « Ignorer » sur l'accueil : le fil n'est plus rappelé dans « Ce qui t'attend » tant que rien n'y bouge.
 * Il reste entier dans « Conversations » ; un nouveau tour le fait revenir s'il attend de nouveau.
 */
export async function ignoreThread(id, ignore = true) {
  assertSafeId(id);
  return updateThread(id, (t) => {
    if (!t) throw httpError(404, 'Fil introuvable.');
    if (ignore) t.ignoredAt = new Date(Math.max(Date.now(), new Date(t.updatedAt || 0).getTime())).toISOString();
    else delete t.ignoredAt;
    return { id: t.id, ignored: ignore };
  });
}

/** Le fil vient d'être ouvert dans la page : ses réponses sont « lues » (l'accueil ne le signale plus). */
export async function markThreadSeen(id) {
  assertSafeId(id);
  return updateThread(id, (t) => {
    if (!t) throw httpError(404, 'Fil introuvable.');
    t.seenAt = new Date().toISOString();
    return t;
  });
}

async function resolveParticipant(raw, nodes, project) {
  if (raw?.agent === PILOT_AGENT) {
    return { agent: PILOT_AGENT, nodeId: 'pilot', nodeName: 'pilote, terminal', model: '', effort: '', cwd: '' };
  }
  if (raw?.agent === GDRIVE_AGENT) {
    // Gemini dans Google Drive : lancé par l'utilisateur, pas par NEXUS (aucune machine, aucun modèle).
    return { agent: GDRIVE_AGENT, nodeId: 'gdrive', nodeName: 'Google Drive', model: '', effort: '', cwd: '' };
  }
  const agent = raw?.agent === 'claude' ? 'claude' : raw?.agent === 'local' ? 'local' : 'agy';
  const node = nodes.find((n) => n.id === (raw?.nodeId || 'local'));
  if (!node) throw httpError(400, 'Machine introuvable pour une des IA du fil.');
  if (!nodeHasAgent(node, agent)) throw httpError(400, agentMissingMessage(node, agent));
  if (node.type === 'ssh' && (agent === 'claude' || node.remoteOs === 'linux')) {
    throw httpError(400, 'Fils : pris en charge pour Claude sur ce PC et pour Gemini (sur ce PC ou un PC Windows distant) seulement.');
  }
  const projectNode = project ? (project.nodeId || 'local') : '';
  return {
    agent,
    nodeId: node.id,
    nodeName: node.name,
    model: typeof raw?.model === 'string' ? raw.model.slice(0, 80) : '',
    effort: ['low', 'medium', 'high', 'xhigh', 'max'].includes(raw?.effort) ? raw.effort : (agent === 'local' ? 'low' : 'medium'),
    // Dossier figé pour tout le fil : le projet s'il est sur la machine de cette IA.
    cwd: project && projectNode === node.id ? project.path : '',
    // IA locale (version 1.9.0) : outils permis pour tout le fil, coupés par défaut (web, lecture seule du projet).
    ...(agent === 'local' ? { localTools: Array.isArray(raw?.localTools) ? [...new Set(raw.localTools.filter((t) => t === 'web' || t === 'fichiers'))] : [] } : {}),
  };
}

function clampAutoTurns(n) {
  const v = Math.round(Number(n));
  if (!Number.isFinite(v) || v < 1) return 0;
  return Math.min(AUTO_TURNS_MAX, v);
}

/** Crée un fil et lance son premier tour. */
/** Clé anti-doublon (vague 4, fiche D6) : la même clé dans ce délai rend la conversation déjà créée. */
export const DEDUPE_WINDOW_MS = 24 * 3600 * 1000;

export async function createThread(body) {
  const dedupeKey = String(body.dedupeKey || '').trim().slice(0, 80);
  if (dedupeKey) {
    const hit = (await readIndex()).find((t) => t.dedupeKey === dedupeKey && Date.now() - new Date(t.createdAt).getTime() < DEDUPE_WINDOW_MS);
    const existing = hit ? await readThread(hit.id) : null;
    // Création lancée deux fois (outil relancé, double appel) : on rend la première, rien n'est relancé.
    if (existing) return { thread: existing, duplicate: true };
  }
  const [nodes, projects] = await Promise.all([getNodes(), getProjects()]);
  const project = body.projectId ? projects.find((p) => p.id === body.projectId) : null;
  if (body.projectId && !project) throw httpError(400, 'Projet introuvable.');
  if (body.expectedProject && (!project || body.expectedProject.path !== (project.path || '') ||
    body.expectedProject.nodeId !== (project.nodeId || 'local'))) {
    throw httpError(409, 'Le dossier ou la machine du projet a changé. Vérifie la destination avant de reprendre ta demande.');
  }
  const a = await resolveParticipant(body.participants?.a, nodes, project);
  // Deuxième IA facultative (vague 3) : sans elle, c'est une conversation avec une seule IA.
  const b = body.participants?.b == null ? null : await resolveParticipant(body.participants.b, nodes, project);
  const text = String(body.text || '').trim();
  if (!text) throw httpError(400, 'Écris le premier message du fil.');
  if (text.length > 60000) throw httpError(400, `Demande trop longue (${text.length} caractères, 60 000 au plus) : mets le détail dans un fichier joint.`);
  if (!b) {
    if (clampAutoTurns(body.autoTurns)) throw httpError(400, 'L’échange automatique demande deux IA.');
    if (body.target === 'b') throw httpError(400, 'Cette conversation n’a qu’une IA.');
  }
  const wantAsk = body.askPermissions === true;
  if (wantAsk) {
    const first = body.target === 'b' && b ? b : a;
    const firstNode = nodes.find((n) => n.id === first.nodeId);
    if (first.agent !== 'claude' || firstNode?.type === 'ssh') throw httpError(400, '« Demander mon accord » ne marche qu’avec Claude sur ce PC.');
    if (project?.editPolicy === 'none') throw httpError(403, `Le projet « ${project.name} » est réglé « édition : aucune » : pas de commandes ni de modifications.`);
    if (clampAutoTurns(body.autoTurns)) throw httpError(400, '« Demander mon accord » : pas pendant un échange automatique.');
  }
  if (isPilot(a) || isPilot(b)) {
    if (!(isDrive(a) || isDrive(b))) throw httpError(400, 'Pilote (Claude Code du terminal) : seulement avec Gemini Drive en face.');
  }
  let driveFolder = '';
  if (isDrive(a) || isDrive(b)) {
    if (isDrive(a) && isDrive(b)) throw httpError(400, 'Gemini Drive : une seule des deux IA peut l’être (l’autre doit être Claude ou Gemini Antigravity).');
    driveFolder = sanitizeDriveFolder(body.driveFolder || project?.name || '');
    if (!driveFolder) throw httpError(400, 'Gemini Drive : indique le dossier du projet dans Mon Drive/NEXUS (ex. mon-projet).');
    await assertDriveAvailable();
  }
  const attachments = Array.isArray(body.attachments) && body.attachments.length ? await saveAttachments(body.attachments) : null;
  const now = new Date().toISOString();
  const thread = {
    id: `thread-${Date.now()}-${crypto.randomBytes(3).toString('hex')}`,
    title: String(body.title || '').trim().slice(0, 120) || text.slice(0, 60),
    status: 'idle',
    createdAt: now,
    updatedAt: now,
    ...(dedupeKey ? { dedupeKey } : {}),
    ...(currentBy() ? { by: currentBy() } : {}),
    projectId: project?.id || '',
    // Contexte du projet (fichiers à lire, consignes, état) donné au premier tour de chaque IA, sauf refus.
    noProjectContext: body.noProjectContext === true,
    // 0 = automatique : le délai suit l'effort de l'IA qui répond (voir limits.mjs).
    timeoutSec: Number(body.timeoutSec) > 0 ? clampTimeout(body.timeoutSec, 600) : 0,
    timeoutExplicit: Number(body.timeoutSec) > 0,
    context: String(body.context || '').slice(0, 60000),
    attachments,
    // Un nom de dossier joint distant par IA, stable pour tout le fil.
    attachNames: { a: `nexus-att-${crypto.randomBytes(8).toString('hex')}`, ...(b ? { b: `nexus-att-${crypto.randomBytes(8).toString('hex')}` } : {}) },
    participants: b ? { a, b } : { a },
    driveFolder,
    drive: null,
    sessions: { a: newSession(a), ...(b ? { b: newSession(b) } : {}) },
    // Ouvert par toi à l'instant : rien à lire pour l'instant.
    seenAt: now,
    auto: { active: false, remaining: 0, used: 0 },
    currentRunId: '',
    currentTarget: '',
    lastNote: '',
    messages: [],
  };
  await addThread(thread);
  if (isPilot(a) || isPilot(b)) {
    // Fil piloté : le premier message est celui du pilote, adressé à Gemini Drive.
    return runTurn(thread.id, { target: isDrive(a) ? 'a' : 'b', text, asPilot: true });
  }
  return runTurn(thread.id, { target: body.target === 'b' && b ? 'b' : 'a', text, autoTurns: body.autoTurns, askPermissions: wantAsk });
}

function newSession(p) {
  // Claude et l'IA locale : identifiant choisi par NEXUS dès le départ (Gemini : connu après son premier tour).
  return { id: p.agent === 'claude' || p.agent === 'local' ? crypto.randomUUID() : '', started: false };
}

const ASK_TEXTS = {
  avis: (label) => `Donne ton propre avis sur la demande ci-dessus, en repartant de la demande elle-même. Dis ensuite où tu es d’accord avec ${withArticle(label)} et où tu ne l’es pas, et pourquoi.`,
  relire: (label) => `Relis la dernière réponse de ${withArticle(label)} ci-dessus : cherche les erreurs, les affirmations sans source et les oublis. Pour chaque remarque, cite le passage concerné. Dis aussi ce qui est juste.`,
};

/**
 * « Demander l'avis d'une autre IA » ou « Faire relire » (vague 3) : ajoute une deuxième IA à une conversation
 * qui n'en a qu'une, puis lui passe la main. Elle reçoit toute la conversation (demandes de l'utilisateur et
 * réponses de la première IA ; une réponse longue part en entier dans un fichier joint), en lecture seule.
 */
export async function addParticipant(id, body = {}) {
  assertSafeId(id);
  const [nodes, projects] = await Promise.all([getNodes(), getProjects()]);
  const current = await getThread(id);
  const project = current.projectId ? projects.find((x) => x.id === current.projectId) : null;
  if (body.participant?.agent === PILOT_AGENT || body.participant?.agent === GDRIVE_AGENT) {
    throw httpError(400, 'La deuxième IA ajoutée en cours de conversation doit être Claude ou Gemini (Antigravity).');
  }
  const b = await resolveParticipant(body.participant, nodes, project);
  const kind = body.kind === 'relire' ? 'relire' : 'avis';
  const text = String(body.text || '').trim().slice(0, 60000) || ASK_TEXTS[kind](participantLabel(current.participants.a));
  await updateThread(id, (t) => {
    if (!t) throw httpError(404, 'Fil introuvable.');
    if (t.participants.b) throw httpError(409, 'Cette conversation a déjà deux IA : écris à l’une ou à l’autre.');
    if (t.status === 'running') throw httpError(409, 'Un tour est en cours : attends sa fin.');
    if (isPilot(t.participants.a)) throw httpError(400, 'Fil piloté par Claude Code : pas de deuxième IA.');
    if (!t.messages.some((m) => m.author === 'a')) throw httpError(400, 'Attends la première réponse avant de demander un autre avis.');
    t.participants.b = b;
    t.sessions.b = newSession(b);
    t.attachNames = { ...(t.attachNames || {}), b: `nexus-att-${crypto.randomBytes(8).toString('hex')}` };
    t.updatedAt = new Date().toISOString();
  });
  if (body.launch === false) return { thread: await getThread(id), run: null };
  return runTurn(id, { target: 'b', text });
}

/**
 * Lance un tour. `text` (facultatif) est ajouté comme message de l'utilisateur.
 * `autoTurns` > 0 démarre (ou prolonge) l'échange automatique. `mode: 'accept-edits'` exige `confirmEdit`.
 */
export async function runTurn(id, { target, text = '', mode = 'plan', confirmEdit = false, askPermissions = false, autoTurns = 0, fromAuto = false, timeoutSec = 0, asPilot = false, continuePartial = false, effort = '' } = {}) {
  assertSafeId(id);
  const slot = target === 'b' ? 'b' : 'a';
  const cleanText = continuePartial ? CONTINUE_TEXT : String(text || '').trim();
  const wantEdit = mode === 'accept-edits' && !continuePartial;
  if (continuePartial) askPermissions = false;
  const extraAuto = continuePartial ? 0 : clampAutoTurns(autoTurns);
  const [nodes, projects, settings] = await Promise.all([getNodes(), getProjects(), getSettings()]);

  // Vérifications + réservation du fil (un seul tour à la fois), dans la file d'écriture.
  const prepared = await updateThread(id, async (t) => {
    if (!t) throw httpError(404, 'Fil introuvable.');
    if (t.status === 'running') throw httpError(409, 'Un tour est déjà en cours dans ce fil : attends sa fin ou arrête-le.');
    if (fromAuto && !t.auto?.active) return null; // arrêté entre-temps
    // Un nouveau tour sort la conversation des archives.
    delete t.archivedAt;
    // Délai changé pour ce tour : il devient celui du fil (gardé pour les tours suivants).
    // Valeur négative : retour au délai automatique (selon l'effort de l'IA qui répond).
    if (Number(timeoutSec) > 0) t.timeoutSec = clampTimeout(timeoutSec, t.timeoutSec || 600);
    else if (Number(timeoutSec) < 0) t.timeoutSec = 0;
    if (Number(timeoutSec)) t.timeoutExplicit = Number(timeoutSec) > 0;
    const p = t.participants[slot];
    if (!p) throw httpError(400, 'Cette conversation n’a qu’une IA : demande d’abord l’avis d’une autre IA.');
    if (extraAuto && !t.participants.b) throw httpError(400, 'L’échange automatique demande deux IA.');
    const drive = isDrive(p);
    // Effort changé pour ce tour : il devient celui de cette IA (gardé pour les tours suivants).
    if (EFFORTS.includes(effort) && effort !== p.effort && !continuePartial) {
      if (drive || isPilot(p)) throw httpError(400, 'Pas d’effort à régler pour cette IA.');
      // Pour Gemini, l'effort fait partie du nom du modèle : en changer revient à changer de modèle au milieu
      // d'une conversation reprise. Vérifié avec Antigravity le 10/12/2026 (voir le README, vague 4 bis).
      p.effort = effort;
    }
    const node = drive ? null : nodes.find((n) => n.id === p.nodeId);
    if (!node && !drive) throw httpError(400, `Machine introuvable : ${p.nodeName || p.nodeId}.`);
    const project = t.projectId ? projects.find((x) => x.id === t.projectId) : null;
    if (drive && (wantEdit || askPermissions)) {
      throw httpError(400, 'Gemini Drive travaille dans Google Drive : pas de modification de fichiers ni de commandes sur ce PC.');
    }
    if (p.agent === 'local' && (wantEdit || askPermissions)) {
      throw httpError(400, 'L’IA locale n’a pas d’outils d’écriture : elle répond seulement, sans modifier de fichiers ni lancer de commandes.');
    }

    let effectiveMode = 'plan';
    if (wantEdit) {
      if (!confirmEdit) throw httpError(400, 'Modification de fichiers : confirmation explicite requise.');
      if (extraAuto || t.auto?.active || fromAuto) throw httpError(400, 'Jamais de modification de fichiers pendant un échange automatique.');
      if (project?.editPolicy === 'none') throw httpError(403, `Le projet « ${project.name} » est réglé « édition : aucune » : les IA du fil n’y modifient rien.`);
      if (!p.cwd && !(node.type === 'ssh' && node.defaultCwd)) {
        throw httpError(400, 'Modification de fichiers : choisis à la création du fil un projet sur la machine de cette IA (aucun dossier connu pour l’instant).');
      }
      effectiveMode = 'accept-edits';
    }
    // Autorisations à la demande (piste 1) : Claude de ce PC, tour lancé par toi, chaque commande,
    // téléchargement ou modification te sera demandé dans la page.
    const wantAsk = Boolean(askPermissions);
    if (wantAsk) {
      if (p.agent !== 'claude' || node.type === 'ssh') throw httpError(400, '« Demander mon accord » ne marche qu’avec Claude sur ce PC.');
      if (extraAuto || t.auto?.active || fromAuto) throw httpError(400, '« Demander mon accord » : pas pendant un échange automatique (lance ce tour toi-même).');
      if (project?.editPolicy === 'none') throw httpError(403, `Le projet « ${project.name} » est réglé « édition : aucune » : pas de commandes ni de modifications.`);
    }
    if (wantEdit || wantAsk) {
      const mismatch = threadWriteMismatch(t.projectId, p, project);
      if (mismatch) throw httpError(409, mismatch);
    }

    const pilotSlot = isPilot(t.participants.a) ? 'a' : isPilot(t.participants.b) ? 'b' : '';
    if (pilotSlot === slot) throw httpError(400, 'Le pilote (Claude Code du terminal) répond depuis le terminal, pas par NEXUS.');
    if (pilotSlot && extraAuto) throw httpError(400, 'Fil piloté : pas d’échange automatique (le pilote passe la main lui-même).');
    if (asPilot && !pilotSlot) throw httpError(400, 'Ce fil n’a pas de pilote.');
    // « Continuer la réponse » : même conversation si elle peut être reprise, sinon conversation neuve.
    let restart = false;
    if (continuePartial) {
      if (drive || t.partial?.slot !== slot || !t.messages.some((m) => m.id === t.partial.messageId)) {
        throw httpError(400, 'Aucune réponse coupée à continuer pour cette IA.');
      }
      restart = !(t.sessions[slot].started && t.sessions[slot].id);
    }
    if (cleanText) t.messages.push({ id: `msg-${crypto.randomBytes(4).toString('hex')}`, author: asPilot ? pilotSlot : 'user', target: slot, text: cleanText.slice(0, 60000), at: new Date().toISOString() });
    if (extraAuto) t.auto = { active: true, remaining: extraAuto, used: 0 };
    const auto = Boolean(t.auto?.active);
    // Réponses longues de l'autre IA : passées en entier par fichier joint (jamais tronquées), sauf pour
    // Gemini Drive qui lit sa tâche dans Google Drive.
    const longFiles = drive ? null : [];
    if (restart) t.sessions[slot] = newSession(p);
    const prompt = restart ? buildRestartPrompt(t, slot, { longFiles }) : buildTurnPrompt(t, slot, { auto, longFiles });
    if (!prompt) throw httpError(400, `Rien de nouveau à transmettre à ${participantLabel(p)} : écris un message.`);

    const firstTurn = !t.sessions[slot].started;
    t.status = 'running';
    t.currentTarget = slot;
    t.lastNote = '';
    t.updatedAt = new Date().toISOString();
    return {
      thread: JSON.parse(JSON.stringify(t)),
      node,
      prompt,
      effectiveMode,
      wantAsk,
      firstTurn,
      auto,
      longFiles: longFiles || [],
      project: project || null,
    };
  });
  if (!prepared) return null;

  const { thread: t, node, prompt, effectiveMode, wantAsk, firstTurn, longFiles, project } = prepared;
  const p = t.participants[slot];
  if (isDrive(p)) return startDriveTurn(t, slot, prompt, firstTurn);
  const session = t.sessions[slot];
  const isRemoteAgy = node.type === 'ssh' && p.agent === 'agy';
  let run;
  let projectCtx = null;
  try {
    // Contexte du projet (A1) : en-tête au premier tour de chaque IA ; aux tours suivants, note légère si etat.md a changé.
    if (project && !t.noProjectContext) {
      const lastAsk = [...t.messages].reverse().find((m) => m.author !== slot && m.author !== 'nexus' && isHumanSide(t, m.author));
      projectCtx = await buildProjectContext(project, { objective: lastAsk?.text || t.title, withFiles: (project.nodeId || 'local') === node.id });
    }
    const projectDirs = projectCtx && isLocalProject(project) && node.type !== 'ssh' ? projectCtx.addDirs : [];
    let projectHeader = '';
    if (projectCtx) {
      if (firstTurn) {
        projectHeader = projectCtx.header;
      } else if (session.etatVersion && projectCtx.etatVersion && session.etatVersion !== projectCtx.etatVersion) {
        projectHeader = `[NEXUS — projet « ${project.name} » : l’état du projet a évolué depuis le début de ce fil (version ${projectCtx.etatVersion}) — relis-le avec « projet etat ${project.id} » si cela concerne ce tour.]`;
      }
    }
    run = await missionStarter({
      title: `Fil · ${t.title} · ${participantLabel(p)}`,
      prompt,
      agent: p.agent,
      node,
      cwd: p.cwd,
      mode: effectiveMode,
      effort: p.effort,
      model: p.model,
      // Contexte et fichiers joints : seulement au premier tour de chaque IA (ensuite elle s'en souvient).
      context: firstTurn ? t.context : '',
      attachments: firstTurn ? t.attachments : null,
      directAnswer: true,
      // Délai : celui du fil s'il a été choisi, sinon selon l'effort de cette IA.
      timeoutSec: resolveTimeout(threadTimeoutSelection(t), p.effort, settings.timeoutSec),
      extraFiles: longFiles,
      kind: 'thread',
      threadId: t.id,
      threadSlot: slot,
      threadSession: { id: session.id, resume: session.started && Boolean(session.id) },
      fixedAttachName: isRemoteAgy && firstTurn && t.attachments ? t.attachNames[slot] : '',
      extraAddDirs: [...(!firstTurn && p.agent === 'claude' && t.attachments?.dir ? [t.attachments.dir] : []), ...projectDirs],
      projectId: project?.id || '',
      projectHeader,
      extraWarnings: firstTurn && projectCtx ? projectCtx.warnings : [],
      askPermissions: wantAsk,
      localTools: p.localTools || [],
      onFinished: (record) => recordTurnResult(t.id, slot, wantAsk ? 'ask' : effectiveMode, record, { continuation: Boolean(continuePartial) }),
    });
  } catch (err) {
    await updateThread(id, (x) => {
      if (x) {
        x.status = 'waiting_human';
        x.auto = { active: false, remaining: 0, used: x.auto?.used || 0 };
        x.lastNote = `Tour non lancé : ${err.message}`;
        x.updatedAt = new Date().toISOString();
      }
    });
    throw err;
  }
  await updateThread(id, (x) => {
    if (x && x.status === 'running') {
      x.currentRunId = run.id;
      if (projectCtx?.etatVersion && x.sessions?.[slot]) x.sessions[slot].etatVersion = projectCtx.etatVersion;
    }
  });
  return { thread: await getThread(id), run };
}

let missionStarter = startMissionRun;
/** Tests seulement : remplace le lancement d'une demande (aucune IA lancée, arguments observables). */
export function setMissionStarterForTests(fn) {
  missionStarter = fn || startMissionRun;
}

export const LOG_PROMPT = 'Résume la conversation donnée en contexte en dix lignes au plus, sous quatre titres : « Fait », « Trouvé », « Reste à faire », « Pièges ». '
  + 'N’ajoute rien qui n’a pas été dit. Rends seulement ce résumé, en français, sans phrase d’introduction.';

/**
 * « Consigner » (A2) : demande à une IA du fil un résumé de la conversation pour le journal du projet.
 * C'est une demande à part (elle ne s'ajoute pas au fil) ; son résultat n'est qu'un brouillon : rien
 * n'est écrit dans le journal tant que tu ne l'as pas validé dans la page.
 */
export async function startLogDraft(id, { effort = 'medium', dryRun = false } = {}) {
  const t = await getThread(id);
  if (!t.projectId) throw httpError(400, 'Ce fil n’est rattaché à aucun projet : il n’y a pas de journal où consigner.');
  if (t.status === 'running') throw httpError(409, 'Un tour est en cours dans ce fil : attends sa fin.');
  const [nodes, settings] = await Promise.all([getNodes(), getSettings()]);
  // La dernière IA qui a parlé, sinon l'autre ; jamais le pilote ni Gemini Drive.
  const spoke = [...t.messages].reverse().map((m) => m.author).filter((a) => a === 'a' || a === 'b');
  const slot = [...new Set([...spoke, 'a', 'b'])].find((s) => {
    const p = t.participants[s];
    return p && !isPilot(p) && !isDrive(p) && nodes.some((n) => n.id === p.nodeId);
  });
  if (!slot) throw httpError(400, 'Aucune IA de ce fil ne peut résumer (pilote ou Gemini Drive) : écris l’entrée toi-même.');
  const msgs = t.messages.filter((m) => m.author !== 'nexus' && String(m.text || '').trim());
  if (!msgs.length) throw httpError(400, 'Ce fil est vide : rien à résumer.');
  const p = t.participants[slot];
  const node = nodes.find((n) => n.id === p.nodeId);
  const cleanEffort = ['low', 'medium', 'high', 'xhigh', 'max'].includes(effort) ? effort : 'medium';
  const text = msgs.map((m) => `--- ${m.author === 'user' ? 'Message de l’utilisateur' : `Message de ${withArticle(authorLabel(t, m.author))}`} ---\n${String(m.text).trim()}`).join('\n\n');
  const run = await missionStarter({
    title: `Résumé pour le journal · ${t.title}`,
    prompt: LOG_PROMPT,
    agent: p.agent,
    node,
    cwd: '',
    mode: 'plan',
    effort: cleanEffort,
    model: p.model,
    context: `Conversation du fil « ${t.title} » :\n\n${text}`,
    directAnswer: true,
    timeoutSec: resolveTimeout(0, cleanEffort, settings.timeoutSec),
    dryRun,
  });
  return { run, slot, label: participantLabel(p), effort: cleanEffort };
}

/** Le fil a été consigné dans le journal de son projet. */
export async function markThreadLogged(id) {
  assertSafeId(id);
  await updateThread(id, (t) => {
    if (t) t.loggedAt = new Date().toISOString();
  });
}

/** « Continuer la réponse » : relance l'IA dont la dernière réponse a été coupée (délai ou quota). */
export async function continuePartialTurn(id, { timeoutSec = 0 } = {}) {
  const t = await getThread(id);
  if (!t.partial?.slot) throw httpError(400, 'Aucune réponse coupée à continuer dans ce fil.');
  return runTurn(id, { target: t.partial.slot, continuePartial: true, timeoutSec });
}

/* ---------- Gemini Drive : tour par boîte aux lettres dans Google Drive ---------- */

async function startDriveTurn(t, slot, prompt, firstTurn) {
  const n = t.messages.filter((m) => m.author === slot).length + 1;
  const { tag, answerName } = driveTurnIds(t.id, n);
  const dir = driveFolderPath(t.driveFolder);
  try {
    await writeMailbox(dir, {
      tag,
      answerName,
      prompt,
      title: t.title,
      context: firstTurn ? t.context : '',
      attachmentsDir: firstTurn ? t.attachments?.dir || '' : '',
      attachmentFiles: firstTurn ? t.attachments?.files || [] : [],
    });
  } catch (err) {
    await updateThread(t.id, (x) => {
      if (x) {
        x.status = 'waiting_human';
        x.auto = { active: false, remaining: 0, used: x.auto?.used || 0 };
        x.lastNote = `Boîte Drive non écrite : ${err.message}`;
        x.updatedAt = new Date().toISOString();
      }
    });
    throw httpError(500, `Écriture dans Google Drive impossible (${dir}) : ${err.message}`);
  }
  await updateThread(t.id, (x) => {
    if (!x) return;
    x.currentRunId = '';
    x.drive = { slot, tag, answerName, folder: t.driveFolder, startedAt: new Date().toISOString() };
  });
  return { thread: await getThread(t.id), run: null };
}

/** Réponse de Gemini Drive collée à la main (Gemini s'est trompé de fichier, script en panne…). */
export async function submitDriveAnswer(id, text) {
  assertSafeId(id);
  const clean = String(text || '').trim();
  if (!clean) throw httpError(400, 'Colle la réponse de Gemini.');
  const t = await getThread(id);
  if (t.status !== 'running' || !t.drive) throw httpError(409, 'Ce fil n’attend pas de réponse de Gemini Drive.');
  await finishDriveTurn(t, clean.slice(0, 200000), 'manuel');
  return { thread: await getThread(id) };
}

async function finishDriveTurn(t, text, how) {
  const started = new Date(t.drive.startedAt).getTime();
  await recordTurnResult(t.id, t.drive.slot, 'drive', {
    id: t.drive.tag,
    entries: [{ status: 'success', stdout: text, durationMs: Math.max(0, Date.now() - started), driveHow: how }],
  });
}

const driveMemo = new Map();
let driveBusy = false;

/** Un passage de surveillance : les fils qui attendent Gemini Drive ont-ils leur réponse ? */
export async function pollDriveAnswers(now = Date.now()) {
  if (driveBusy) return 0;
  driveBusy = true;
  let found = 0;
  try {
    const waiting = [];
    for (const e of (await readIndex()).filter((x) => x.status === 'running' && x.drive)) {
      const t = await readThread(e.id).catch(() => null);
      if (t?.status === 'running' && t.drive) waiting.push(t);
    }
    for (const t of waiting) {
      let ans = null;
      try {
        ans = await findDriveAnswer(driveFolderPath(t.drive.folder), {
          tag: t.drive.tag,
          answerName: t.drive.answerName,
          sinceMs: new Date(t.drive.startedAt).getTime(),
        }, driveMemo, now);
      } catch { /* Drive momentanément absent : on réessaiera */ }
      if (!ans) continue;
      const fresh = await getThread(t.id).catch(() => null);
      if (!fresh?.drive || fresh.drive.tag !== t.drive.tag || fresh.status !== 'running') continue;
      await finishDriveTurn(fresh, ans.text, path.basename(ans.file));
      found++;
    }
  } finally {
    driveBusy = false;
  }
  return found;
}

let driveTimer = null;
export function startDriveWatcher(intervalMs = 6000) {
  if (driveTimer) return;
  driveTimer = setInterval(() => {
    pollDriveAnswers().catch((err) => console.error('[NEXUS] Gemini Drive :', err?.message || err));
  }, intervalMs);
  driveTimer.unref?.();
}
export function stopDriveWatcher() {
  if (driveTimer) clearInterval(driveTimer);
  driveTimer = null;
}

/** Fin d'un tour : réponse enregistrée, session retenue, puis suite automatique ou pause. */
export async function recordTurnResult(id, slot, mode, record, { continuation = false, recovering = false } = {}) {
  const entry = record.entries?.[0] || {};
  let next = null;
  let recovered = false;
  await updateThread(id, async (t) => {
    if (!t) return;
    if (recovering) {
      if (t.status !== 'running' || t.drive || t.currentRunId !== record.id ||
          !t.participants?.[t.currentTarget] || (record.threadSlot && record.threadSlot !== t.currentTarget) ||
          (entry.agent && entry.agent !== t.participants[t.currentTarget].agent) ||
          (record.projectId || '') !== (t.projectId || '')) return;
      slot = t.currentTarget;
      // Ne jamais relancer l'autre IA au démarrage, même si le dernier signal le demandait.
      t.auto = { active: false, remaining: 0, used: t.auto?.used || 0 };
      t.seenAt ||= new Date().toISOString();
      t.lastNote = 'NEXUS a redémarré. La réponse déjà enregistrée a été retrouvée dans l’historique.';
      recovered = true;
      if (t.messages.some((m) => m.runId === record.id)) {
        t.status = 'waiting_human';
        t.currentRunId = '';
        t.currentTarget = '';
        return;
      }
    }
    const ok = entry.status === 'success';
    const stdout = String(entry.stdout || '');
    const answer = stdout.slice(0, entry.answerEnd);
    // Réponse coupée (délai, ou quota épuisé en route) mais dont le début existe : gardée comme une
    // vraie réponse, marquée « partielle », et l'IA pourra la continuer.
    const partial = !ok && answer.trim().length >= 200 && (entry.reason === 'partial' || entry.reason === 'quota');
    const text = ok || partial ? entry.stdout : [entry.stdout, entry.stderr].filter(Boolean).join('\n\n');
    const signal = ok ? parseSignal(answer) : '';
    const message = {
      id: record.messageId || `msg-${crypto.randomBytes(4).toString('hex')}`,
      author: slot,
      runId: record.id,
      // Les bornes pointent aussi dans le texte du fil. Au-delà des 200 000 caractères, la page
      // lira le contenu complet dans cette exécution précise, seulement sur demande.
      ...(entry.artifacts?.length ? { artifacts: entry.artifacts } : {}),
      ...(entry.answerEnd !== undefined || !ok || !answer || answer.length > 200000 ? { answerEnd: answer.length } : {}),
      // Version 1.10.0 : conversation de Gemini (dossier brain) qui a donné cette réponse, pour retrouver sa réflexion.
      ...(entry.conversationId && t.participants[slot]?.agent === 'agy' ? { conv: entry.conversationId } : {}),
      status: entry.status,
      ...(entry.reason ? { reason: entry.reason } : {}),
      ...(partial ? { partial: true } : {}),
      mode,
      signal,
      durationMs: entry.durationMs || 0,
      text: String(text || '(réponse vide)').slice(0, 200000),
      at: record.finishedAt || new Date().toISOString(),
    };
    t.messages.push(message);
    if (t.messages.length > MAX_MESSAGES) {
      // Les messages les plus anciens quittent le fil mais vont aux archives (jamais effacés).
      const old = t.messages.splice(0, t.messages.length - MAX_MESSAGES);
      await appendArchive('threads', [{
        id: `messages-${t.id}-${Date.now()}`, kind: 'thread-messages', threadId: t.id, title: t.title, createdAt: t.createdAt, messages: old,
      }]);
    }
    // Session : retenue seulement si l'IA l'a vraiment créée (une réponse coupée l'a créée aussi).
    const s = t.sessions[slot];
    if (entry.conversationId && (ok || entry.exitCode === 0 || partial)) {
      t.sessions[slot] = { ...s, id: entry.conversationId, started: true };
    } else if (!s.started && ['claude', 'local'].includes(t.participants[slot].agent) && entry.exitCode === 0) {
      t.sessions[slot] = { ...s, started: true };
    } else if (!s.started && isDrive(t.participants[slot]) && ok) {
      t.sessions[slot] = { ...s, started: true };
    }
    t.drive = null;
    t.currentRunId = '';
    t.currentTarget = '';
    t.updatedAt = new Date().toISOString();

    if (entry.status === 'cancelled') {
      t.status = 'stopped';
      t.auto = { active: false, remaining: 0, used: t.auto?.used || 0 };
      t.lastNote = 'Tour arrêté.';
      return;
    }
    const resetText = entry.quotaResetAt ? ` (remise à zéro vers ${formatLocalTime(entry.quotaResetAt)})` : '';
    if (partial) {
      t.partial = { slot, messageId: message.id };
      t.status = 'waiting_human';
      t.auto = { active: false, remaining: 0, used: t.auto?.used || 0 };
      t.lastNote = entry.reason === 'quota'
        ? `Quota Gemini épuisé pendant la réponse${resetText} : le début est gardé. Après la remise à zéro, clique sur « Continuer la réponse ».`
        : 'Réponse coupée par le délai : le début est gardé. Clique sur « Continuer la réponse » pour que cette IA reprenne où elle s’est arrêtée.';
      return;
    }
    if (ok && t.partial?.slot === slot) t.partial = null;
    if (!ok) {
      t.status = 'waiting_human';
      t.auto = { active: false, remaining: 0, used: t.auto?.used || 0 };
      if (entry.reason === 'quota') {
        t.lastNote = `Quota Gemini épuisé${resetText} : rien n’a été répondu. Relance ce tour après la remise à zéro${t.participants.b ? ', ou écris à l’autre IA' : ', ou demande l’avis d’une autre IA'}.`;
      } else if (entry.reason === 'timeout') {
        t.lastNote = 'Délai atteint avant toute réponse : relance ce tour avec un délai plus long.';
      } else if (continuation && t.partial?.slot === slot) {
        // La conversation n'a pas pu être reprise : la prochaine tentative repartira d'une conversation neuve.
        t.sessions[slot] = newSession(t.participants[slot]);
        t.lastNote = 'La reprise de la conversation a échoué (voir la réponse). Clique encore sur « Continuer la réponse » : NEXUS repartira d’une conversation neuve, avec la réponse coupée en fichier joint.';
      } else {
        t.lastNote = 'Le tour a échoué (voir la réponse) : corrige la cause (fichier à joindre, permission, connexion) puis relance.';
      }
      return;
    }
    if (t.auto?.active) {
      t.auto.used += 1;
      t.auto.remaining -= 1;
      if (signal === 'SUITE_IA' && t.auto.remaining > 0) {
        t.status = 'idle';
        next = other(slot);
        return;
      }
      t.auto.active = false;
      if (signal === 'TERMINE') {
        t.status = 'done';
        t.lastNote = 'Échange automatique terminé : les IA ont marqué [TERMINE].';
      } else {
        t.status = 'waiting_human';
        t.lastNote = signal === 'BESOIN_HUMAIN'
          ? 'Les IA attendent ta décision ([BESOIN_HUMAIN]).'
          : signal === 'SUITE_IA'
            ? `Plafond de tours atteint (${t.auto.used}) : continue (+2 tours) ou réponds toi-même.`
            : 'Balise de fin absente : échange automatique mis en pause.';
      }
      return;
    }
    t.status = signal === 'TERMINE' ? 'done' : 'idle';
  });
  if (recovering) return recovered;
  if (next) {
    // Tour suivant de l'échange automatique (hors de la file d'écriture).
    setImmediate(() => {
      Promise.resolve(launchNextTurn(id, next)).catch((err) => {
        console.error('[NEXUS] Fil, tour automatique :', err?.message || err);
      });
    });
  }
}

let launchNextTurn = (id, target) => runTurn(id, { target, fromAuto: true });
/** Tests seulement : remplace le lancement du tour automatique suivant (aucune IA lancée). */
export function setNextTurnLauncherForTests(fn) {
  launchNextTurn = fn;
}

/** Arrête le tour en cours et l'échange automatique. */
export async function stopThread(id) {
  assertSafeId(id);
  let runId = '';
  await updateThread(id, (t) => {
    if (!t) throw httpError(404, 'Fil introuvable.');
    runId = t.currentRunId;
    t.auto = { active: false, remaining: 0, used: t.auto?.used || 0 };
    if (t.status === 'running' && t.drive) {
      // Attente de Gemini Drive : rien à tuer, on arrête d'attendre (une réponse arrivée plus tard est ignorée).
      t.drive = null;
      t.status = 'stopped';
      t.currentTarget = '';
      t.lastNote = 'Attente de Gemini Drive arrêtée.';
    } else if (t.status !== 'running') {
      t.status = t.status === 'done' ? 'done' : 'stopped';
      t.lastNote = 'Échange arrêté.';
    }
    t.updatedAt = new Date().toISOString();
  });
  const cancelled = runId ? cancelRun(runId) : false;
  return { cancelled, thread: await getThread(id) };
}

export async function deleteThread(id) {
  assertSafeId(id);
  await removeThread(id, (t) => {
    if (!t) throw httpError(404, 'Fil introuvable.');
    if (t.status === 'running') throw httpError(409, 'Arrête d’abord le tour en cours.');
  });
  return true;
}

/** Au démarrage : un fil resté « en cours » (NEXUS arrêté pendant un tour) repasse en attente. */
export async function recoverThreads() {
  let n = 0;
  const now = new Date().toISOString();
  // Seules les conversations concernées sont réécrites (repérées par l'index).
  for (const e of (await readIndex()).filter((x) => !x.seenAt || (x.status === 'running' && !x.drive))) {
    // Arrêt entre les écritures de runs.json et du fil. N'accepter que leur lien réciproque exact.
    if (e.status === 'running' && !e.drive && e.currentRunId) {
      const run = await getRunById(e.currentRunId).catch(() => null);
      if (run?.threadId === e.id && run.kind === 'thread' && run.finishedAt && !run.dryRun &&
          ['success', 'error', 'cancelled'].includes(run.status) && run.reason !== 'restart' &&
          run.entries?.length === 1 && run.entries[0].status === run.status &&
          await recordTurnResult(e.id, run.threadSlot, run.threadMode || 'plan', run, { recovering: true })) {
        n++;
        continue;
      }
    }
    await updateThread(e.id, (t) => {
      if (!t) return;
      if (!t.seenAt) t.seenAt = now;
      // Attente de Gemini Drive : elle survit au redémarrage (la surveillance reprend).
      if (t.status === 'running' && !t.drive) {
        t.status = 'waiting_human';
        t.auto = { active: false, remaining: 0, used: t.auto?.used || 0 };
        t.currentRunId = '';
        t.currentTarget = '';
        t.lastNote = 'NEXUS a redémarré pendant un tour. Aucune réponse terminée n’a pu être rattachée. Vérifie l’historique avant de relancer.';
        n++;
      }
    });
  }
  await archiveExcessThreads().catch((err) => console.error('[NEXUS] Rangement des conversations :', err?.message || err));
  return n;
}

/* ---------- Vague 5 de l'audit (fiche A5) : archiver, chercher, garder une réponse ---------- */

/** Texte ramené à une forme comparable : minuscules, sans accents. */
function foldText(s) {
  return String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();
}

/**
 * « Archiver » : la conversation quitte la liste ordinaire et l'accueil ; elle reste entière et se retrouve
 * sous « Archives » et par la recherche. Rien n'est effacé ni déplacé. Un nouveau tour la désarchive.
 */
export async function archiveThread(id, archive = true) {
  assertSafeId(id);
  return updateThread(id, (t) => {
    if (!t) throw httpError(404, 'Fil introuvable.');
    if (archive && t.status === 'running') throw httpError(409, 'Un tour est en cours dans cette conversation : attends sa fin ou arrête-le avant de l’archiver.');
    if (archive) t.archivedAt = new Date().toISOString();
    else delete t.archivedAt;
    return { id: t.id, archived: Boolean(archive) };
  });
}

/**
 * Recherche dans les titres et le texte des conversations (majuscules et accents ignorés).
 * Les conversations rangées dans les archives mensuelles ne sont pas cherchées.
 */
export async function searchThreads(query) {
  const q = foldText(query).replace(/\s+/g, ' ').trim();
  if (q.length < 2) throw httpError(400, 'Recherche : deux caractères au moins.');
  const out = [];
  // Une conversation à la fois (pas de lecture massive en parallèle).
  for (const e of await readIndex()) {
    const t = await readThread(e.id).catch(() => null);
    if (!t) continue;
    const inTitle = foldText(t.title).includes(q);
    let count = 0;
    let snippet = '';
    let messageId = '';
    for (const m of t.messages) {
      if (m.author === 'nexus') continue;
      const text = String(m.text || '');
      const at = foldText(text).replace(/\s/g, ' ').indexOf(q);
      if (at < 0) continue;
      count += 1;
      if (!snippet) {
        const from = Math.max(0, at - 70);
        const to = Math.min(text.length, at + q.length + 110);
        snippet = `${from > 0 ? '… ' : ''}${text.slice(from, to).replace(/\s+/g, ' ').trim()}${to < text.length ? ' …' : ''}`;
        messageId = m.id;
      }
    }
    if (inTitle || count) {
      out.push({ id: t.id, title: t.title, projectId: t.projectId || '', archived: Boolean(t.archivedAt), updatedAt: t.updatedAt, inTitle, count, snippet, messageId });
    }
  }
  out.sort((x, y) => String(y.updatedAt).localeCompare(String(x.updatedAt)));
  return { query: String(query).trim(), total: out.length, results: out.slice(0, 40) };
}

/**
 * « Garder dans le projet » : la réponse d'une IA est rangée dans les données de NEXUS du projet
 * (`data/projets/<id>/reponses/`), sous un nom daté. Le dossier du projet lui-même n'est pas touché.
 */
export async function keepAnswer(id, messageId) {
  const t = await getThread(id);
  if (!t.projectId) throw httpError(400, 'Cette conversation n’est rattachée à aucun projet : rien où garder la réponse.');
  if (!(await getProjects()).some((p) => p.id === t.projectId)) throw httpError(400, 'Le projet de cette conversation n’existe plus.');
  const m = t.messages.find((x) => x.id === String(messageId || '') && (x.author === 'a' || x.author === 'b'));
  if (!m || !String(m.text || '').trim()) throw httpError(404, 'Réponse introuvable dans cette conversation.');
  const saved = await saveProjectAnswer(t.projectId, {
    title: t.title, text: m.text, author: participantLabel(t.participants[m.author]), at: m.at, threadId: t.id,
  });
  await updateThread(id, (t2) => {
    const msg = t2?.messages.find((x) => x.id === m.id);
    if (msg) msg.savedAs = saved.name;
  });
  return saved;
}
