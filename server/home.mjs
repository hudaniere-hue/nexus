import { getNodes, getProjects, getRuns } from './store.mjs';
import { listThreads } from './threads.mjs';
import { listPendingPermissions } from './permissions.mjs';
import { buildProjectContext, describeContextFiles, readProjectState } from './project-context.mjs';
import { getAgyQuota } from './quota.mjs';
import { durationStats, entryEffort, typicalFor } from './stats.mjs';
import { agentMissingMessage, nodeHasAgent } from '../public/js/node-agents.mjs';
import { MAX_COMMAND_LINE_CHARS, liveRunInfo } from './runner.mjs';
import { queueState, waitingPosition, wouldWait } from './queue.mjs';
import { formatLocalTime } from './quota.mjs';
import { registeredLots } from './lots.mjs';
import { localModels, ollamaLaunchInfo } from './local-ai.mjs';
import { imageJobRunning } from './images.mjs';
import { fondCarteRunning, localTextRunning } from './gpu-lock.mjs';
import { listFonds } from './fonds.mjs';
import { tousLesFils as listT3Threads } from './t3.mjs';
import { t3GardienEtat } from './t3-gardien.mjs';
import { diagnosticT3 } from './t3-config.mjs';

/**
 * Accueil « Reprendre » (vague 3 de l'audit, fiche A3) et contrôles avant envoi (fiche A4).
 * Tout est léger : aucun texte de réponse, seulement de quoi savoir quoi faire en ouvrant NEXUS.
 */

/** Un fil « en attente de toi » n'est plus signalé sur l'accueil après ce nombre de jours sans mouvement. */
const WAITING_SHOWN_DAYS = 14;
/** Un projet compte une conversation comme « active » si elle a bougé depuis ce nombre de jours. */
const ACTIVE_THREAD_DAYS = 14;
/** Quota de Gemini (5 h) en dessous duquel l'envoi demande une confirmation. */
const QUOTA_LOW_PCT = 15;

function cut(text, max) {
  const t = String(text || '').replace(/\s+/g, ' ').trim();
  return t.length > max ? `${t.slice(0, max - 1)}…` : t;
}

/** Texte sous un titre « ## … » de l'état d'un projet (jusqu'au titre suivant). */
export function stateSection(etat, title) {
  const lines = String(etat || '').split('\n');
  const start = lines.findIndex((l) => /^#{1,3}\s/.test(l) && l.toLowerCase().includes(title.toLowerCase()));
  if (start < 0) return '';
  const out = [];
  for (const l of lines.slice(start + 1)) {
    if (/^#{1,3}\s/.test(l)) break;
    out.push(l);
  }
  return out.join('\n').trim();
}

function agentName(agent) {
  if (agent === 'gdrive') return 'Gemini (Google Drive)';
  if (agent === 'pilot') return 'Claude Code';
  if (agent === 'local') return 'IA locale';
  return agent === 'claude' ? 'Claude' : 'Gemini';
}

// Figer le rang avec l’historique avant que les lectures de T3 et des lots laissent
// la file avancer. Une demande à plusieurs participants peut n’attendre que pour un seul.
async function homeRuns() {
  const runs = await getRuns();
  return runs.map((r) => {
    if (r.status !== 'running' && r.status !== 'queued') return r;
    const position = waitingPosition(r.id);
    const queued = r.status === 'queued' || position >= 0 || r.entries?.some((e) => e.status === 'queued') === true;
    return { ...r, queued, ahead: Math.max(0, position) };
  });
}

export async function buildHome(now = Date.now()) {
  const [threads, runs, projects, stats] = await Promise.all([listThreads(), homeRuns(), getProjects(), durationStats()]);
  const t3Info = await listT3Threads(projects, { perimes: true }).catch(() => ({ configure: true, disponible: false, complet: false, perime: true, fils: [], erreur: 'Inventaire T3 indisponible.' }));
  const version = t3Info.configure ? await diagnosticT3() : {};
  const releves = new Map((t3Info.projets || []).map((r) => [r.projetId, r]));
  const threadById = new Map(threads.map((t) => [t.id, t]));
  const projectName = (id) => projects.find((p) => p.id === id)?.name || '';
  const day = 24 * 3600 * 1000;
  // 1.21.0 : un fil T3 « Clos » ou « Reporté » ne compte plus parmi ce qui t'attend ou ce qui tourne.
  // Les clos sont seulement comptés ; les reportés ont leur sous-section (home.t3.reportes).
  const t3Actifs = t3Info.fils.filter((f) => !f.range && !f.perime);

  /* ---- Ce qui t'attend ---- */
  const attend = [];
  for (const f of t3Actifs) {
    if (!f.attend) continue;
    attend.push({
      type: 't3_accord',
      title: cut(f.titre, 120),
      detail: 'L’Atelier T3 attend ta réponse ou ton accord',
      projectId: f.projetId || '',
      threadId: '',
      t3Id: f.id,
      t3Page: f.page,
      agent: f.provider === 'antigravity' ? 'agy' : 'claude',
      at: f.maj || new Date(now).toISOString(),
    });
  }
  for (const perm of listPendingPermissions()) {
    const run = runs.find((r) => r.id === perm.runId);
    const thread = run?.threadId ? threadById.get(run.threadId) : null;
    attend.push({
      type: 'accord',
      title: cut(`${perm.action}${perm.detail ? ` : ${perm.detail}` : ''}`, 160),
      detail: thread ? `Conversation « ${cut(thread.title, 80)} »` : cut(run?.title || '', 80),
      projectId: thread?.projectId || run?.projectId || '',
      threadId: thread?.id || '',
      runId: perm.runId,
      at: perm.createdAt,
    });
  }
  for (const t of threads) {
    if (t.archived) continue; // « Archiver » : plus rien à rappeler
    const base = { title: cut(t.title, 120), projectId: t.projectId || '', threadId: t.id, at: t.updatedAt, by: t.by || '' };
    const piloted = t.participants.a?.agent === 'pilot' || t.participants.b?.agent === 'pilot';
    if (t.driveWaiting) {
      // Fil piloté par Claude Code : c'est lui qui te dit quand taper la phrase dans Drive (il suit le fil lui-même).
      attend.push({ ...base, type: 'drive', detail: piloted ? 'Gemini dans Google Drive attend sa tâche (fil piloté par Claude Code)' : 'À toi de lancer Gemini dans Google Drive' });
    } else if (t.ignored) {
      // « Ignorer » : rien à rappeler tant que rien n'a bougé dans ce fil (les réponses coupées et les attentes).
      if (t.unread) {
        const author = t.participants[t.lastAiAuthor] || null;
        attend.push({ ...base, type: 'reponse', agent: author?.agent || '', at: t.lastAiAt || t.updatedAt, detail: `${agentName(author?.agent)} a répondu` });
      }
    } else if (t.partialSlot) {
      attend.push({ ...base, type: 'partielle', agent: t.participants[t.partialSlot]?.agent || '', detail: 'Réponse coupée : le début est gardé, tu peux la faire continuer' });
    } else if (t.unread) {
      const author = t.participants[t.lastAiAuthor] || null;
      attend.push({ ...base, type: 'reponse', agent: author?.agent || '', at: t.lastAiAt || t.updatedAt, detail: `${agentName(author?.agent)} a répondu` });
    } else if (t.status === 'waiting_human' && !piloted && now - new Date(t.updatedAt).getTime() < WAITING_SHOWN_DAYS * day) {
      attend.push({ ...base, type: 'attente', detail: cut(t.lastNote, 160) || 'La conversation attend ta réponse' });
    }
  }
  // Lots préparés pour l'appli Gemini et pas encore envoyés (vague 4, fiche C1).
  for (const l of await registeredLots().catch(() => [])) {
    if (l.status !== 'prepare') continue;
    attend.push({ type: 'lot', title: cut(`${l.id} : ${l.title}`, 120), detail: l.kind === 'images' ? `${l.images} images, ${l.packets} paquet${l.packets > 1 ? 's' : ''}` : 'texte', projectId: l.projectId || '', threadId: '', lotId: l.id, at: l.updatedAt });
  }
  const order = { t3_accord: 0, accord: 1, drive: 2, partielle: 3, reponse: 4, lot: 5, attente: 6 };
  attend.sort((x, y) => order[x.type] - order[y.type] || String(y.at).localeCompare(String(x.at)));

  /* ---- En cours ---- */
  const enCours = [];
  for (const f of t3Actifs) {
    if (!f.enCours) continue;
    enCours.push({
      runId: '',
      threadId: '',
      t3Id: f.id,
      t3Page: f.page,
      kind: 't3',
      title: cut(f.titre, 120),
      projectId: f.projetId || '',
      agent: f.provider === 'antigravity' ? 'agy' : 'claude',
      effort: '',
      status: 'running',
      queued: false,
      ahead: 0,
      by: 't3',
      startedAt: f.maj || new Date(now).toISOString(),
      typicalSec: null,
    });
  }
  for (const r of runs) {
    if (r.status !== 'running' && r.status !== 'queued') continue;
    const thread = r.threadId ? threadById.get(r.threadId) : null;
    const entry = (r.entries || []).find((e) => e.status === 'running') || r.entries?.[0] || {};
    const effort = entryEffort(entry);
    const typical = typicalFor(stats, entry.agent, effort);
    enCours.push({
      runId: r.id,
      threadId: thread?.id || '',
      kind: r.kind,
      title: cut(thread?.title || r.title, 120),
      projectId: thread?.projectId || r.projectId || '',
      agent: entry.agent || '',
      effort,
      status: r.status,
      // File d'attente (vague 4) : la demande attend-elle son tour, et combien sont devant elle ?
      queued: r.queued,
      ahead: r.ahead,
      by: r.by || '',
      startedAt: r.createdAt,
      typicalSec: typical && !typical.few ? [typical.medianSec, typical.p90Sec] : null,
    });
  }

  /* ---- Tes projets ---- */
  const projets = [];
  for (const p of projects) {
    const state = await readProjectState(p.id, { journalLimit: 0 }).catch(() => ({ etat: '', etatVide: true, updatedAt: null }));
    const own = threads.filter((t) => t.projectId === p.id);
    const active = own.filter((t) => ['idle', 'running', 'waiting_human'].includes(t.status) && now - new Date(t.updatedAt).getTime() < ACTIVE_THREAD_DAYS * day);
    const t3Own = t3Actifs.filter((f) => f.projetId === p.id);
    // L'activité récente d'un projet compte tous ses fils, même clos ou reportés.
    const lastT3At = t3Info.fils.filter((f) => f.projetId === p.id).map((f) => f.maj).filter(Boolean).sort().pop() || '';
    const lastThreadAt = own.map((t) => t.updatedAt).sort().pop() || '';
    const ou = stateSection(state.etat, 'où on en est');
    projets.push({
      id: p.id,
      name: p.name,
      tag: p.tag || '',
      nodeId: p.nodeId || 'local',
      readOnly: p.editPolicy === 'none',
      etat: state.etatVide ? '' : cut(ou || state.etat.replace(/^#{1,3}\s.*$/gm, ''), 320),
      prochaine: state.etatVide ? '' : cut(stateSection(state.etat, 'prochaine'), 240),
      updatedAt: state.etatVide ? null : state.updatedAt,
      filsActifs: active.length,
      dernierFil: active.reduce((latest, t) => !latest || t.updatedAt > latest.updatedAt ? t : latest, null)?.id || '',
      t3Fils: releves.get(p.id)?.perime ? null : t3Own.length,
      t3Attend: releves.get(p.id)?.perime ? null : t3Own.filter((f) => f.attend).length,
      t3Perime: !!releves.get(p.id)?.perime,
      t3DernierReleve: releves.get(p.id)?.perime ? releves.get(p.id).releveLe : '',
      lastActivityAt: [lastT3At, lastThreadAt, state.etatVide ? '' : state.updatedAt || ''].sort().pop() || '',
      contexte: { files: (p.context?.files || []).length, rules: Boolean(String(p.context?.rules || '').trim()) },
      preferred: p.context?.preferred || null,
    });
  }
  // Les projets qui bougent d'abord ; ceux sans état ni conversation à la fin, dans leur ordre d'origine.
  projets.sort((x, y) => String(y.lastActivityAt).localeCompare(String(x.lastActivityAt)));

  // Version 1.11.0 : travaux de fond en cours (actions « fond » des projets).
  const fonds = (await listFonds({ limit: 0 }).catch(() => ({ enCours: [] }))).enCours.map(({ dureeMs, ...f }) => f);
  const totalInconnu = t3Info.incomplet && t3Info.source === 'cli';
  const t3 = {
    ...version,
    configure: t3Info.configure,
    disponible: t3Info.disponible,
    complet: t3Info.complet,
    incomplet: t3Info.incomplet,
    partiel: t3Info.partiel,
    perime: t3Info.perime,
    source: t3Info.source,
    erreur: t3Info.erreur || '',
    erreurs: t3Info.erreurs || [],
    anciens: t3Info.fils.filter((f) => f.perime && !f.range).slice(0, 6),
    garde: t3GardienEtat(),
    enAttente: totalInconnu ? null : t3Actifs.filter((f) => f.attend).length,
    enCours: totalInconnu ? null : t3Actifs.filter((f) => f.enCours).length,
    echecs: totalInconnu ? null : t3Actifs.filter((f) => f.echec).length,
    total: totalInconnu ? null : t3Actifs.length,
    clos: totalInconnu ? null : t3Info.fils.filter((f) => f.clos && !f.perime).length,
    recents: t3Actifs.slice(0, 6),
    // Le plus tôt réveillé d'abord ; sans heure connue (ex. « jusqu'à la recharge du quota ») à la fin.
    reportes: t3Info.fils.filter((f) => f.reporte && !f.perime)
      .sort((a, b) => (a.reveil ? 0 : 1) - (b.reveil ? 0 : 1) || String(a.reveil).localeCompare(String(b.reveil)) || String(b.maj).localeCompare(String(a.maj))),
  };
  return { at: new Date(now).toISOString(), attend, enCours, fonds, projets, t3, nomsProjets: Object.fromEntries(projects.map((p) => [p.id, projectName(p.id)])) };
}

/**
 * Contrôles faits par « Envoyer » avant de lancer une demande (ils remplacent l'ancien bouton « Simuler ») :
 * rien n'est lancé et aucun quota n'est consommé ici. `bloquant` : rien ne partira ; `attention` : la page
 * demande un second clic.
 * @returns {Promise<{ ok: boolean, attention: boolean, checks: Array<{ id: string, label: string, etat: 'ok'|'attention'|'bloquant', detail: string }> }>}
 */
export async function checkRequest(body = {}) {
  const [nodes, projects, runs] = await Promise.all([getNodes(), getProjects(), getRuns()]);
  const checks = [];
  const add = (id, label, etat, detail) => checks.push({ id, label, etat, detail });

  // 1. La demande
  const text = String(body.text || '').trim();
  if (!text) add('longueur', 'Ta demande', 'bloquant', 'vide : écris ce que tu veux');
  else if (text.length > 60000) add('longueur', 'Longueur de la demande', 'bloquant', `${text.length} caractères, 60 000 au plus : mets le détail dans un fichier joint`);
  else if (text.length > MAX_COMMAND_LINE_CHARS - 4000) add('longueur', 'Longueur de la demande', 'ok', `${text.length} caractères : remise à l’IA sous forme de fichier`);
  else add('longueur', 'Longueur de la demande', 'ok', `bonne (${text.length} caractères)`);

  // 2. La machine et l'IA
  const raw = body.participants?.a || {};
  const agent = raw.agent === 'claude' ? 'claude' : raw.agent === 'local' ? 'local' : 'agy';
  const node = nodes.find((n) => n.id === (raw.nodeId || 'local'));
  if (!node) add('machine', 'Machine', 'bloquant', 'introuvable');
  else if (!nodeHasAgent(node, agent)) add('machine', `Machine « ${node.name} »`, 'bloquant', agentMissingMessage(node, agent));
  else if (node.type === 'ssh' && (agent === 'claude' || node.remoteOs === 'linux')) add('machine', `Machine « ${node.name} »`, 'bloquant', 'conversations : Claude sur ce PC, ou Gemini sur ce PC ou un PC Windows distant');
  else add('machine', `Machine « ${node.name} »`, 'ok', node.type === 'ssh' ? 'autre PC : joint au lancement' : 'prête');

  // 3. Le contexte du projet
  const project = body.projectId ? projects.find((p) => p.id === body.projectId) : null;
  if (body.projectId && !project) add('contexte', 'Projet', 'bloquant', 'introuvable');
  else if (project && body.noProjectContext !== true) {
    const sameMachine = node ? (project.nodeId || 'local') === node.id : true;
    const ctx = await buildProjectContext(project, { objective: text, withFiles: sameMachine });
    const files = sameMachine ? await describeContextFiles(project) : [];
    const good = files.filter((f) => !f.refused && f.exists !== false).length;
    if (!ctx.header) add('contexte', `Contexte du projet « ${project.name} »`, 'ok', 'rien à donner (ni état, ni consignes, ni fichiers) : la demande part seule');
    else if (ctx.warnings.length) add('contexte', `Contexte du projet « ${project.name} »`, 'attention', ctx.warnings[0]);
    else add('contexte', `Contexte du projet « ${project.name} »`, 'ok', files.length ? `${good} fichier${good > 1 ? 's' : ''} sur ${files.length} lisible${good > 1 ? 's' : ''}${ctx.etatVide ? '' : ', état du projet joint'}` : 'état et consignes joints');
  }

  // 4. Le quota et les demandes en cours (Gemini par Antigravity)
  if (agent === 'agy') {
    const quota = await getAgyQuota().catch(() => null);
    const pct = quota?.known && quota.fiveHour ? Number(quota.fiveHour.remainingPct) : null;
    if (quota?.exhaustedUntil) add('quota', 'Quota Gemini', 'attention', 'épuisé : la demande échouera sans doute avant la remise à zéro');
    else if (pct !== null && pct < QUOTA_LOW_PCT) add('quota', 'Quota Gemini', 'attention', `il reste ${pct} % sur 5 h`);
    else if (pct !== null) add('quota', 'Quota Gemini', 'ok', `${pct} % sur 5 h, suffisant`);
    else add('quota', 'Quota Gemini', 'ok', 'inconnu (Antigravity ne l’a pas donné)');
  }
  // 4 bis. L'IA locale (version 1.9.0) : Ollama, le modèle, la carte graphique.
  if (agent === 'local') {
    const list = await localModels();
    const name = String(raw.model || '') || list.suggested || '';
    if (list.available) {
      if (!list.models.length) add('ia-locale', 'IA locale', 'bloquant', 'aucun modèle installé dans Ollama : installe-en un (ollama pull <nom>, choix sur ollama.com)');
      else if (list.models.some((m) => m.name === name)) add('ia-locale', 'IA locale', 'ok', `Ollama répond, modèle ${name} installé`);
      else add('ia-locale', 'IA locale', 'bloquant', `le modèle ${name} n’est pas installé dans Ollama : choisis-en un autre (réglages avancés) ou installe-le`);
    } else if ((await ollamaLaunchInfo()).canLaunch) add('ia-locale', 'IA locale', 'ok', 'Ollama est arrêté : NEXUS le lancera au départ de la demande');
    else add('ia-locale', 'IA locale', 'bloquant', 'Ollama n’est pas lancé et NEXUS ne le trouve pas : lance l’appli Ollama');
    if (imageJobRunning()) add('carte', 'Carte graphique', 'attention', 'une création d’images est en cours : la demande échouera si elle part avant la fin');
    if (fondCarteRunning()) add('carte', 'Carte graphique', 'attention', `le travail de fond « ${fondCarteRunning()} » occupe la carte : la demande échouera tant qu’il tourne`);
  }
  // 5. La file d'attente (vague 4) : la demande part-elle tout de suite ?
  {
    const w = wouldWait(agent, String(raw.effort || ''));
    const label = agent === 'agy' ? 'File d’attente de Gemini' : agent === 'local' ? 'File d’attente de l’IA locale (une à la fois)' : 'File d’attente de Claude';
    if (w.pausedUntil) add('file', label, 'attention', `en pause jusqu’à ${formatLocalTime(w.pausedUntil)} (quota épuisé) : ta demande attendra et partira seule`);
    else if (w.wait) add('file', label, 'ok', `elle attendra son tour (${w.ahead ? `${w.ahead} demande${w.ahead > 1 ? 's' : ''} devant` : 'la prochaine à partir'})`);
    else if (agent === 'agy') add('file', label, 'ok', 'elle part tout de suite');
  }

  return { ok: !checks.some((c) => c.etat === 'bloquant'), attention: checks.some((c) => c.etat === 'attention'), checks };
}

/**
 * Page « File et quota » (vague 4 de l'audit, fiche A6b) : ce qui tourne, ce qui attend, les pauses,
 * et ce qui s'est terminé aujourd'hui. Léger : aucun texte de réponse.
 */
export async function buildQueueView(now = Date.now()) {
  const [runs, threads, projects] = await Promise.all([getRuns(), listThreads(), getProjects()]);
  const threadById = new Map(threads.map((t) => [t.id, t]));
  const runById = new Map(runs.map((r) => [r.id, r]));
  const state = queueState();
  const describe = (item) => {
    const info = liveRunInfo(item.runId) || runById.get(item.runId) || {};
    const thread = info.threadId ? threadById.get(info.threadId) : null;
    return {
      ...item,
      title: cut(thread?.title || info.title || item.runId, 120),
      kind: info.kind || '',
      threadId: thread?.id || '',
      projectId: thread?.projectId || info.projectId || '',
      by: info.by || '',
    };
  };
  const lanes = {};
  for (const [key, lane] of Object.entries(state.lanes)) {
    lanes[key] = { pausedUntil: lane.pausedUntil, pauseReason: lane.pauseReason, running: lane.running.map(describe), waiting: lane.waiting.map(describe) };
  }

  // Terminées aujourd'hui (jour du PC), les plus récentes d'abord.
  const day = new Date(now).toDateString();
  const today = [];
  const claude = { count: 0, totalMs: 0 };
  for (const r of runs) {
    if (!r.finishedAt || r.dryRun || new Date(r.finishedAt).toDateString() !== day) continue;
    const entry = (r.entries || [])[0] || {};
    for (const e of r.entries || []) {
      if (e.agent === 'claude') { claude.count += 1; claude.totalMs += Number(e.durationMs) || 0; }
    }
    if (today.length >= 40) continue;
    const thread = r.threadId ? threadById.get(r.threadId) : null;
    today.push({
      runId: r.id,
      threadId: thread?.id || '',
      title: cut(thread?.title || r.title, 120),
      projectId: thread?.projectId || r.projectId || '',
      agent: entry.agent || '',
      effort: entryEffort(entry),
      status: r.status,
      reason: r.reason || entry.reason || '',
      durationMs: Number(entry.durationMs) || Number(r.durationMs) || 0,
      waitedMs: Number(entry.waitedMs) || 0,
      finishedAt: r.finishedAt,
      by: r.by || '',
      partialThread: Boolean(thread?.partialSlot),
    });
  }
  today.sort((x, y) => String(y.finishedAt).localeCompare(String(x.finishedAt)));

  return {
    at: new Date(now).toISOString(),
    limits: state.limits,
    lanes,
    today,
    claude,
    fonds: await listFonds({ limit: 10 }).then((x) => ({ ...x, enCours: x.enCours.map(({ dureeMs, ...f }) => f) })).catch(() => ({ enCours: [], derniers: [] })),
    nomsProjets: Object.fromEntries(projects.map((x) => [x.id, x.name])),
  };
}
