import { spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import fsSync from 'node:fs';
import path from 'node:path';
import { assertSafeId } from './security.mjs';
import { isLocalProject, projectDataDir } from './project-context.mjs';
import { writeJsonAtomic } from './store.mjs';
import { killTree, spawnJob } from './proc.mjs';
import { currentBy } from './client.mjs';
import { FOND_MAX_DELAY_SEC, launchFond, listFonds } from './fonds.mjs';

/**
 * Actions du projet (fiche B1 de l'audit, version 1.8.0) : des commandes ÉCRITES À L'AVANCE dans
 * `data/projets/<id>/actions.json`, lancées d'un bouton de la fiche du projet.
 *
 * Garde-fous :
 * - aucune route n'écrit ce fichier : il se modifie à la main ou par Claude Code, sur ce PC ;
 * - liste fermée de types (npm, node, powershell, programme), jamais de ligne de commande libre, jamais
 *   d'interpréteur de commandes avec un texte venu d'ailleurs (seul `npm run <script>` passe par cmd.exe,
 *   avec un nom de script contrôlé) ; rien du corps de la requête n'atteint la commande ;
 * - projets de ce PC seulement ; dossier de travail et fichiers dans le dossier du projet ;
 * - par Tailscale : refusé, sauf action marquée `"distant": true` ET en lecture seule ;
 * - une action à la fois par projet ; délai dépassé : le programme et ce qu'il a lancé sont arrêtés.
 *
 * Version 1.11.0 (fiche B5) : `"fond": true` = travail de fond (fonds.mjs) : il tourne hors de NEXUS, survit à un
 * redémarrage, sans délai par défaut (7 jours au plus) ; `"carte": true` = il occupe la carte graphique.
 */

export const MAX_ACTIONS = 12;
export const DEFAULT_DELAY_SEC = 120;
export const MAX_DELAY_SEC = 1800;
export const OUTPUT_MAX = 200 * 1024;
export const JOURNAL_MAX = 20;
export const JOURNAL_OUTPUT_MAX = 20 * 1024;
const MAX_ARGS = 20;
const MAX_ARG_CHARS = 500;
const TYPES = ['npm', 'node', 'powershell', 'programme'];
const ID_RE = /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,39}$/;
const NPM_SCRIPT_RE = /^[A-Za-z0-9:_-]{1,60}$/;

function bad(message, statusCode = 400, code = '') {
  return Object.assign(new Error(message), { statusCode, ...(code ? { code } : {}) });
}

export function actionsFile(projectId) {
  return path.join(projectDataDir(projectId), 'actions.json');
}
function journalFile(projectId) {
  return path.join(projectDataDir(projectId), 'actions-journal.json');
}
function resultFile(projectId, actionId) {
  return path.join(projectDataDir(projectId), 'actions-resultats', `${actionId}.json`);
}

function isInside(root, target) {
  const rel = path.relative(path.resolve(root), path.resolve(target));
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}

/** Exemple montré dans la page quand le projet n'a pas encore de fichier d'actions. */
export const ACTIONS_EXAMPLE = {
  actions: [
    { id: 'verifier', label: 'Vérifier les données', type: 'npm', script: 'validate', cwd: '.', effet: 'lecture', delaiSec: 120 },
    { id: 'controle', label: 'Contrôle maison', type: 'node', file: 'outils/controle.mjs', args: [], effet: 'lecture' },
  ],
};

function cleanArgs(raw, where) {
  if (raw == null) return [];
  if (!Array.isArray(raw)) throw bad(`${where} : « args » doit être une liste de textes.`);
  if (raw.length > MAX_ARGS) throw bad(`${where} : ${MAX_ARGS} arguments au plus.`);
  return raw.map((a, i) => {
    if (typeof a !== 'string') throw bad(`${where} : l’argument n° ${i + 1} n’est pas un texte.`);
    if (a.length > MAX_ARG_CHARS || /[\0\r\n]/.test(a)) throw bad(`${where} : l’argument n° ${i + 1} est trop long ou contient un saut de ligne.`);
    return a;
  });
}

/** Fichier d'une action : dans le dossier du projet (ou chemin complet d'un .exe pour « programme »), existant. */
function resolveFile(project, raw, exts, where, { absoluteOk = false } = {}) {
  const rel = String(raw || '').trim();
  if (!rel) throw bad(`${where} : il manque « file ».`);
  const abs = absoluteOk ? path.resolve(rel) : path.resolve(project.path, rel);
  if (absoluteOk && !path.isAbsolute(rel)) throw bad(`${where} : « file » doit être un chemin complet.`);
  if (!absoluteOk && !isInside(project.path, abs)) throw bad(`${where} : le fichier doit être dans le dossier du projet.`);
  if (!exts.includes(path.extname(abs).toLowerCase())) throw bad(`${where} : fichier ${exts.join(' ou ')} attendu.`);
  if (!fsSync.existsSync(abs) || !fsSync.statSync(abs).isFile()) throw bad(`${where} : fichier introuvable (${rel}).`);
  return abs;
}

function quoteForDisplay(a) {
  return /[\s"]/.test(a) ? `"${a.replace(/"/g, '\\"')}"` : a;
}

/** Vérifie une action et calcule la commande exacte. Lève une erreur claire si quelque chose ne va pas. */
function checkAction(raw, project, index) {
  const where = `Action n° ${index + 1}${raw?.label ? ` (« ${String(raw.label).slice(0, 40)} »)` : ''}`;
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw bad(`${where} : un objet est attendu.`);
  const id = String(raw.id || '');
  if (!ID_RE.test(id)) throw bad(`${where} : « id » invalide (lettres, chiffres, - et _, 40 au plus).`);
  const label = String(raw.label || '').replace(/\s+/g, ' ').trim();
  if (!label || label.length > 80) throw bad(`${where} : « label » obligatoire, 80 caractères au plus.`);
  if (!TYPES.includes(raw.type)) throw bad(`${where} : type « ${String(raw.type)} » inconnu (${TYPES.join(', ')}).`);
  if (!['lecture', 'modifie'].includes(raw.effet)) throw bad(`${where} : « effet » doit valoir « lecture » ou « modifie ».`);
  if (raw.fond != null && typeof raw.fond !== 'boolean') throw bad(`${where} : « fond » vaut true ou false.`);
  if (raw.carte != null && typeof raw.carte !== 'boolean') throw bad(`${where} : « carte » vaut true ou false.`);
  const fond = raw.fond === true;
  if (raw.carte === true && !fond) throw bad(`${where} : « carte » ne sert qu’à un travail de fond (ajoute "fond": true).`);
  const maxDelay = fond ? FOND_MAX_DELAY_SEC : MAX_DELAY_SEC;
  // Travail de fond : pas de délai par défaut (0) ; sinon 2 minutes.
  const delaiSec = raw.delaiSec == null ? (fond ? 0 : DEFAULT_DELAY_SEC) : Math.round(Number(raw.delaiSec));
  if (!Number.isFinite(delaiSec) || (delaiSec < 1 && !(fond && delaiSec === 0)) || delaiSec > maxDelay) throw bad(`${where} : « delaiSec » entre 1 et ${maxDelay}${fond ? ' (ou 0 : sans délai)' : ''}.`);
  const cwdRel = String(raw.cwd || '.').trim() || '.';
  const cwd = path.resolve(project.path, cwdRel);
  if (!isInside(project.path, cwd)) throw bad(`${where} : « cwd » doit rester dans le dossier du projet.`);
  if (!fsSync.existsSync(cwd) || !fsSync.statSync(cwd).isDirectory()) throw bad(`${where} : dossier de travail introuvable (${cwdRel}).`);

  let exe;
  let argv;
  let apercu;
  if (raw.type === 'npm') {
    const script = String(raw.script || '');
    if (!NPM_SCRIPT_RE.test(script)) throw bad(`${where} : nom de script npm invalide (lettres, chiffres, : - _ seulement).`);
    if (raw.args != null && (!Array.isArray(raw.args) || raw.args.length)) throw bad(`${where} : pas d’argument pour une action npm.`);
    if (!fsSync.existsSync(path.join(cwd, 'package.json'))) throw bad(`${where} : pas de package.json dans ${cwdRel}.`);
    // npm est un .cmd sous Windows : Node refuse de le lancer sans interpréteur. Seul ce texte, au nom contrôlé, passe par cmd.exe.
    if (process.platform === 'win32') {
      exe = process.env.ComSpec || 'cmd.exe';
      argv = ['/d', '/s', '/c', `npm run ${script}`];
    } else {
      exe = 'npm';
      argv = ['run', script];
    }
    apercu = `npm run ${script}`;
  } else if (raw.type === 'node') {
    const file = resolveFile(project, raw.file, ['.mjs', '.js', '.cjs'], where);
    const args = cleanArgs(raw.args, where);
    exe = process.execPath;
    argv = [file, ...args];
    apercu = ['node', path.relative(project.path, file), ...args].map(quoteForDisplay).join(' ');
  } else if (raw.type === 'powershell') {
    const file = resolveFile(project, raw.file, ['.ps1'], where);
    const args = cleanArgs(raw.args, where);
    exe = process.platform === 'darwin' ? 'pwsh' : 'powershell.exe';
    argv = process.platform === 'darwin' ? ['-NoProfile', '-NonInteractive', '-File', file, ...args] : ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', file, ...args];
    apercu = ['powershell -File', quoteForDisplay(path.relative(project.path, file)), ...args.map(quoteForDisplay)].join(' ');
  } else {
    const file = resolveFile(project, raw.file, ['.exe'], where, { absoluteOk: true });
    const args = cleanArgs(raw.args, where);
    if (process.platform === 'darwin') throw bad('Les programmes .exe nécessitent Windows. Utilise une action Node ou npm sur Mac.');
    exe = file;
    argv = args;
    apercu = [file, ...args].map(quoteForDisplay).join(' ');
  }
  if (cwdRel !== '.') apercu += `   (dans ${cwdRel})`;
  return { id, label, type: raw.type, effet: raw.effet, delaiSec, distant: raw.distant === true && !fond, fond, carte: raw.carte === true, cwd, cwdRel, exe, argv, apercu };
}

/**
 * Lit et vérifie le fichier d'actions d'un projet. Fichier absent : liste vide (`absent: true`).
 * Fichier mal formé : `erreur` et aucune action (rien n'est lancé à moitié).
 */
export async function loadActions(project) {
  const file = actionsFile(project.id);
  if (!isLocalProject(project)) return { file, actions: [], erreur: 'Projet d’un autre PC : les actions ne se lancent que pour un dossier de ce PC.' };
  let raw;
  try {
    raw = await fs.readFile(file, 'utf8');
  } catch (err) {
    if (err?.code === 'ENOENT') return { file, actions: [], absent: true, erreur: '' };
    return { file, actions: [], erreur: `Fichier d’actions illisible : ${err.message}` };
  }
  try {
    const data = JSON.parse(raw.replace(/^﻿/, ''));
    const list = data?.actions;
    if (!Array.isArray(list)) throw bad('le fichier doit contenir { "actions": [ … ] }.');
    if (list.length > MAX_ACTIONS) throw bad(`${MAX_ACTIONS} actions au plus.`);
    const actions = list.map((a, i) => checkAction(a, project, i));
    const ids = new Set();
    for (const a of actions) {
      if (ids.has(a.id)) throw bad(`deux actions portent l’identifiant « ${a.id} ».`);
      ids.add(a.id);
    }
    return { file, actions, erreur: '' };
  } catch (err) {
    return { file, actions: [], erreur: `Fichier d’actions refusé : ${err.message}` };
  }
}

/* ---------- Exécution ---------- */

/** projectId → { actionId, child, startedAt, head, tail, dropped, stopped, timedOut, done } */
const running = new Map();
const journalQueues = new Map();

function makeCollector() {
  const half = OUTPUT_MAX / 2;
  return {
    head: '',
    tail: '',
    dropped: 0,
    push(chunk) {
      let s = String(chunk);
      if (this.head.length < half) {
        const take = Math.min(s.length, half - this.head.length);
        this.head += s.slice(0, take);
        s = s.slice(take);
      }
      if (!s) return;
      this.tail += s;
      if (this.tail.length > half) {
        this.dropped += this.tail.length - half;
        this.tail = this.tail.slice(-half);
      }
    },
    text() {
      return this.dropped ? `${this.head}\n[… ${this.dropped} caractères du milieu retirés par NEXUS …]\n${this.tail}` : this.head + this.tail;
    },
  };
}

function shorten(text, max) {
  if (text.length <= max) return text;
  const half = Math.floor(max / 2);
  return `${text.slice(0, half)}\n[… ${text.length - max} caractères retirés …]\n${text.slice(-half)}`;
}

async function readJournal(projectId) {
  try {
    const list = JSON.parse(await fs.readFile(journalFile(projectId), 'utf8'));
    return Array.isArray(list) ? list : [];
  } catch {
    return [];
  }
}

function appendJournal(projectId, entry) {
  const prev = journalQueues.get(projectId) || Promise.resolve();
  const run = prev.then(async () => {
    const list = await readJournal(projectId);
    list.unshift(entry);
    await writeJsonAtomic(journalFile(projectId), list.slice(0, JOURNAL_MAX));
  });
  journalQueues.set(projectId, run.catch(() => {}));
  return run;
}

function publicResult(r) {
  return r ? { action: r.action, label: r.label, at: r.at, finishedAt: r.finishedAt, ok: r.ok, code: r.code, dureeMs: r.dureeMs, arretee: r.arretee, delaiDepasse: r.delaiDepasse, erreur: r.erreur || '', tronquee: r.tronquee, sortie: r.sortie, par: r.par || '' } : null;
}

/** Liste pour la page : chaque action avec sa commande affichée et son dernier résultat. */
export async function listActions(project) {
  const loaded = await loadActions(project);
  const journal = await readJournal(project.id);
  const cur = running.get(project.id);
  const fonds = loaded.actions.some((a) => a.fond) ? await listFonds({ projectId: project.id, limit: 50 }) : { enCours: [], derniers: [] };
  return {
    file: loaded.file,
    absent: Boolean(loaded.absent),
    erreur: loaded.erreur,
    exemple: loaded.absent ? ACTIONS_EXAMPLE : undefined,
    enCours: cur ? { action: cur.actionId, depuisMs: Date.now() - cur.startedAt } : null,
    actions: loaded.actions.map((a) => {
      const last = journal.find((e) => e.action === a.id);
      return {
        id: a.id,
        label: a.label,
        type: a.type,
        apercu: a.apercu,
        effet: a.effet,
        delaiSec: a.delaiSec,
        distant: a.distant,
        fond: a.fond,
        carte: a.carte,
        fondEnCours: a.fond ? fonds.enCours.find((f) => f.actionId === a.id) || null : null,
        dernierFond: a.fond ? fonds.derniers.find((f) => f.actionId === a.id) || null : null,
        dernier: last ? { at: last.at, ok: last.ok, code: last.code, dureeMs: last.dureeMs, arretee: Boolean(last.arretee), delaiDepasse: Boolean(last.delaiDepasse) } : null,
      };
    }),
  };
}

let spawner = spawn;
/** Tests seulement : remplace le lancement des programmes. */
export function setActionSpawnerForTests(fn) {
  spawner = fn || spawn;
}

/**
 * Lance une action. Rien du corps de la requête n'atteint la commande : seulement l'identifiant (contrôlé)
 * et la confirmation. Rend tout de suite ; le résultat se lit par `actionResult`.
 */
export async function launchAction(project, actionId, { confirme = false, remote = false, verifyAction } = {}) {
  assertSafeId(actionId);
  const loaded = await loadActions(project);
  if (loaded.erreur) throw bad(loaded.erreur);
  if (loaded.absent) throw bad('Ce projet n’a pas de fichier d’actions.', 404);
  const action = loaded.actions.find((a) => a.id === actionId);
  if (!action) throw bad('Action introuvable dans le fichier d’actions du projet.', 404);
  // Dot vérifie la commande réellement chargée, juste avant le lancement.
  if (verifyAction) verifyAction(action);
  if (remote && !(action.distant && action.effet === 'lecture')) {
    throw bad('Depuis un autre appareil (Tailscale), seules les actions en lecture seule marquées « distant » se lancent. Lance celle-ci depuis ce PC.', 403);
  }
  if (action.effet === 'modifie' && confirme !== true) {
    throw bad(`« ${action.label} » modifie des fichiers : confirme d’abord.`, 400, 'confirmation-requise');
  }
  // Travail de fond (1.11.0) : il tourne hors de NEXUS, sans bloquer les autres actions du projet.
  if (action.fond) return launchFond(project, action, { remote, by: currentBy() || '' });
  if (running.has(project.id)) {
    const cur = running.get(project.id);
    throw bad(`Une action de ce projet est déjà en cours (« ${cur.label} ») : attends sa fin ou arrête-la.`, 409);
  }
  const out = makeCollector();
  const startedAt = Date.now();
  const state = { actionId: action.id, label: action.label, startedAt, out, stopped: false, timedOut: false, child: null, by: currentBy() || '' };
  running.set(project.id, state);
  let child;
  try {
    child = spawnJob(spawner, action.exe, action.argv, { cwd: action.cwd, windowsHide: true, shell: false, stdio: ['ignore', 'pipe', 'pipe'], env: process.env });
  } catch (err) {
    running.delete(project.id);
    await finish(project.id, action, state, null, err);
    throw bad(`Lancement impossible : ${err.message}`, 500);
  }
  state.child = child;
  child.stdout?.on('data', (c) => out.push(c));
  child.stderr?.on('data', (c) => out.push(c));
  const timer = setTimeout(() => {
    state.timedOut = true;
    killTree(child);
  }, action.delaiSec * 1000);
  timer.unref?.();
  state.done = new Promise((resolve) => {
    let settled = false;
    const end = async (code, err) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      try {
        await finish(project.id, action, state, code, err);
      } finally {
        running.delete(project.id);
        resolve();
      }
    };
    child.on('error', (err) => end(null, err));
    child.on('close', (code) => end(code, null));
  });
  return { lancee: true, action: action.id, label: action.label, startedAt: new Date(startedAt).toISOString() };
}

async function finish(projectId, action, state, code, err) {
  const finishedAt = Date.now();
  const sortie = state.out.text();
  const result = {
    action: action.id,
    label: action.label,
    at: new Date(state.startedAt).toISOString(),
    finishedAt: new Date(finishedAt).toISOString(),
    ok: !err && code === 0 && !state.timedOut && !state.stopped,
    code: Number.isInteger(code) ? code : null,
    dureeMs: finishedAt - state.startedAt,
    arretee: state.stopped,
    delaiDepasse: state.timedOut,
    erreur: err ? String(err.message || err) : state.timedOut ? `Délai dépassé (${action.delaiSec} s) : arrêtée par NEXUS.` : '',
    tronquee: state.out.dropped > 0,
    sortie,
    par: state.by,
  };
  await writeJsonAtomic(resultFile(projectId, action.id), result).catch((e) => console.error('[NEXUS] Résultat d’action non enregistré :', e?.message || e));
  await appendJournal(projectId, { ...result, sortie: shorten(sortie, JOURNAL_OUTPUT_MAX) }).catch((e) => console.error('[NEXUS] Journal des actions :', e?.message || e));
}

/** Action en cours et dernière sortie complète d'une action. */
export async function actionResult(project, actionId) {
  assertSafeId(actionId);
  const cur = running.get(project.id);
  let last = null;
  try {
    last = JSON.parse(await fs.readFile(resultFile(project.id, actionId), 'utf8'));
  } catch { /* jamais lancée */ }
  return {
    enCours: cur && cur.actionId === actionId ? { depuisMs: Date.now() - cur.startedAt, sortie: cur.out.text().slice(-4000) } : null,
    autreEnCours: cur && cur.actionId !== actionId ? cur.actionId : '',
    resultat: publicResult(last),
  };
}

/** « Arrêter » : le programme et ce qu'il a lancé. */
export function stopAction(project, actionId) {
  assertSafeId(actionId);
  const cur = running.get(project.id);
  if (!cur || cur.actionId !== actionId) throw bad('Cette action n’est pas en cours.', 409);
  cur.stopped = true;
  killTree(cur.child);
  return { arretee: true };
}

/** Tests et outil : attend la fin de l'action en cours d'un projet. */
export async function waitAction(projectId) {
  await running.get(projectId)?.done;
}

/** Les 20 derniers lancements (avec 20 Ko de sortie chacun au plus). */
export async function actionsJournal(project) {
  return { journal: await readJournal(project.id) };
}
