/**
 * Travaux de fond (version 1.11.0, fiche B5 de l'audit, validée par l'utilisateur le 10/12/2026).
 *
 * Une action du projet marquée `"fond": true` dans data/projets/<id>/actions.json ne tourne pas dans NEXUS :
 * NEXUS lance un petit programme détaché (server/fond-runner.mjs) qui lance la commande, écrit sa sortie dans
 * data/fonds/<id>.log et son état dans data/fonds/<id>.json. Le travail continue donc si NEXUS redémarre.
 *
 * - Survie : au démarrage, un travail « en-cours » dont le programme n'existe plus devient « interrompu »
 *   (PID vérifié AVEC sa date de création : un PID peut être réutilisé par Windows).
 * - Arrêter : fichier <id>.stop (le programme arrête la commande et ce qu'elle a lancé, puis écrit « arrete ») ;
 *   si le programme n'existe plus, NEXUS arrête lui-même la commande restée seule.
 * - Carte graphique (`"carte": true`) : un seul à la fois ; refusé si la carte est déjà prise (image, IA locale,
 *   entraînement) ; pendant qu'il tourne, images et IA locale sont refusées (voir gpu-lock.mjs).
 * - Par Tailscale : lancer et arrêter sont refusés. Jamais de commande libre : la commande vient de actions.json,
 *   contrôlée comme les actions de la 1.8.0.
 * - Les fichiers de plus de 30 jours (travaux finis) sont rangés dans data/fonds/anciens.
 */
import { spawn, execFile } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import fsSync from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { getDataPaths } from './config.mjs';
import { assertSafeId } from './security.mjs';
import { setFondCarte } from './gpu-lock.mjs';

export const FOND_MAX_DELAY_SEC = 7 * 24 * 3600;
export const FOND_KEEP_DAYS = 30;
const TAIL_BYTES = 256 * 1024;
const FULL_LOG_MAX = 2 * 1024 * 1024;
const RUNNER = path.join(path.dirname(fileURLToPath(import.meta.url)), 'fond-runner.mjs');
const ID_RE = /^fond-\d{13}-[0-9a-f]{6}$/;
const LIVE = new Set(['demarrage', 'en-cours']);

const bad = (message, statusCode = 400, extra = {}) => Object.assign(new Error(message), { statusCode, ...extra });

export function fondsDir() {
  return path.join(getDataPaths().dataDir, 'fonds');
}
const files = (id) => {
  const dir = fondsDir();
  return { state: path.join(dir, `${id}.json`), log: path.join(dir, `${id}.log`), spec: path.join(dir, `${id}.lancement.json`), stop: path.join(dir, `${id}.stop`) };
};

function checkId(id) {
  assertSafeId(id);
  if (!ID_RE.test(id)) throw bad('Travail de fond introuvable.', 404);
  return id;
}

async function readState(id) {
  try {
    return JSON.parse(await fs.readFile(files(id).state, 'utf8'));
  } catch {
    return null;
  }
}

async function writeState(id, patch) {
  const file = files(id).state;
  const next = { ...(await readState(id)), ...patch };
  const tmp = `${file}.${process.pid}.tmp`;
  await fs.writeFile(tmp, JSON.stringify(next, null, 2), 'utf8');
  for (let i = 0; ; i++) {
    try {
      await fs.rename(tmp, file);
      return next;
    } catch (err) {
      if (i >= 20) throw err;
      await new Promise((r) => setTimeout(r, 50));
    }
  }
}

/* ---------- Le programme existe-t-il encore ? ---------- */

function pidAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return err.code === 'EPERM';
  }
}

/** Date de création d'un processus (Windows : PowerShell ; ailleurs : inconnue). */
function osStartTime(pid) {
  if (process.platform === 'darwin') return new Promise(resolve => {
    execFile('/bin/ps', ['-p', String(pid), '-o', 'lstart='], { env: { ...process.env, LC_ALL: 'C' }, timeout: 5000 }, (err, out) => {
      const ms = Date.parse(String(out).trim());
      resolve(!err && Number.isFinite(ms) ? ms : null);
    });
  });
  if (process.platform !== 'win32') return Promise.resolve(null);
  return new Promise((resolve) => {
    execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', `try { (Get-Process -Id ${Number(pid)} -ErrorAction Stop).StartTime.ToUniversalTime().ToString('o') } catch { '' }`], { windowsHide: true, timeout: 15000 }, (err, stdout) => {
      const t = Date.parse(String(stdout || '').trim());
      resolve(err || !Number.isFinite(t) ? null : t);
    });
  });
}

/**
 * Le processus `pid`, lancé vers `startedIso`, existe-t-il encore ? Vérifie la date de création (à 2 minutes près)
 * quand elle est connue : un PID réutilisé par un autre programme ne compte pas.
 */
const defaultPidChecker = async (pid, startedIso) => {
  if (!pidAlive(pid)) return false;
  const started = Date.parse(startedIso || '');
  if (!Number.isFinite(started)) return true;
  const os = await osStartTime(pid);
  if (os === null) return process.platform !== 'darwin';
  if (process.platform === 'darwin') return Math.abs(os - started) < 3000;
  return Math.abs(os - started) < 120000;
};
let pidChecker = defaultPidChecker;
/** Tests seulement : remplace la vérification d'un processus. */
export function setPidCheckerForTests(fn) {
  pidChecker = fn || defaultPidChecker;
}

function killPidTree(pid) {
  return new Promise((resolve) => {
    if (process.platform === 'win32') execFile('taskkill', ['/F', '/T', '/PID', String(pid)], { windowsHide: true, timeout: 15000 }, () => resolve());
    else {
      try { process.kill(pid, 'SIGTERM'); } catch { /* déjà fini */ }
      resolve();
    }
  });
}

/* ---------- Lecture ---------- */

async function tailOf(file, lines = 40) {
  let fh;
  try {
    fh = await fs.open(file, 'r');
    const { size } = await fh.stat();
    const start = Math.max(0, size - TAIL_BYTES);
    const buf = Buffer.alloc(size - start);
    await fh.read(buf, 0, buf.length, start);
    const text = buf.toString('utf8').replace(/\r\n/g, '\n').replace(/\r/g, '\n');
    const all = text.split('\n');
    if (all[all.length - 1] === '') all.pop();
    if (start > 0) all.shift(); // première ligne sans doute coupée
    return { size, lignes: all.slice(-lines).join('\n'), total: all.length };
  } catch {
    return { size: 0, lignes: '', total: 0 };
  } finally {
    await fh?.close().catch(() => {});
  }
}

function publicFond(s) {
  if (!s) return null;
  const end = s.finishedAt ? Date.parse(s.finishedAt) : Date.now();
  return {
    id: s.id,
    projectId: s.projectId,
    actionId: s.actionId,
    label: s.label,
    apercu: s.apercu,
    carte: Boolean(s.carte),
    status: s.status,
    enCours: LIVE.has(s.status),
    startedAt: s.startedAt,
    finishedAt: s.finishedAt || null,
    dureeMs: Math.max(0, end - Date.parse(s.startedAt)),
    exitCode: s.exitCode ?? null,
    erreur: s.erreur || '',
    delaiSec: s.delaiSec || 0,
    par: s.par || '',
  };
}

/**
 * Relit un travail ; s'il se dit en cours mais que son programme n'existe plus, il devient « interrompu »
 * (« arrete » si un arrêt avait été demandé). `deep` : vérifie aussi la date de création du processus.
 */
async function refresh(id, { deep = false } = {}) {
  const s = await readState(id);
  if (!s || !LIVE.has(s.status)) return s;
  // Juste lancé, pas encore de PID noté : on laisse au programme le temps de démarrer.
  if (!s.pid && Date.now() - Date.parse(s.startedAt) < 30000) return s;
  const alive = deep ? await pidChecker(s.pid, s.runnerStartedAt || s.startedAt) : pidAlive(s.pid);
  if (alive) return s;
  // Le programme a pu finir à l'instant : relire avant de conclure.
  const again = await readState(id);
  if (!again || !LIVE.has(again.status)) return again;
  // Si la commande tourne encore seule (programme tué à part), on l'arrête : personne ne la suivrait.
  if (again.childPid && await pidChecker(again.childPid, again.childStartedAt)) await killPidTree(again.childPid);
  const stopped = fsSync.existsSync(files(id).stop);
  return writeState(id, { status: stopped ? 'arrete' : 'interrompu', finishedAt: new Date().toISOString(), erreur: stopped ? '' : 'Le programme du travail s’est arrêté sans rien dire (PC éteint ou redémarré ?).' });
}

async function allIds() {
  let names = [];
  try {
    names = await fs.readdir(fondsDir());
  } catch {
    return [];
  }
  return names.filter((n) => /^fond-\d{13}-[0-9a-f]{6}\.json$/.test(n)).map((n) => n.slice(0, -5)).sort().reverse();
}

/** Tous les travaux, le plus récent en tête (en cours d'abord). Options : projectId, limit (finis). */
export async function listFonds({ projectId = '', limit = 10 } = {}) {
  const running = [];
  const done = [];
  for (const id of await allIds()) {
    const s = await refresh(id);
    if (!s) continue;
    if (LIVE.has(s.status)) running.push(publicFond(s));
    else if ((!projectId || s.projectId === projectId) && done.length < limit) done.push(publicFond(s));
  }
  // Le GPU est commun à tous les projets. Filtrer uniquement la vue renvoyée.
  updateCarte(running);
  return { enCours: projectId ? running.filter(f => f.projectId === projectId) : running, derniers: done };
}

/** Un travail et la fin de son journal. */
export async function fondDetail(id, { lignes = 40 } = {}) {
  checkId(id);
  const s = await refresh(id);
  if (!s) throw bad('Travail de fond introuvable.', 404);
  const n = Math.max(1, Math.min(2000, Number(lignes) || 40));
  const tail = await tailOf(files(id).log, n);
  return { ...publicFond(s), journal: tail.lignes, journalOctets: tail.size };
}

/** Tout le journal (2 Mo au plus : la fin). */
export async function fondFullLog(id) {
  checkId(id);
  if (!await readState(id)) throw bad('Travail de fond introuvable.', 404);
  let fh;
  try {
    fh = await fs.open(files(id).log, 'r');
    const { size } = await fh.stat();
    const start = Math.max(0, size - FULL_LOG_MAX);
    const buf = Buffer.alloc(size - start);
    await fh.read(buf, 0, buf.length, start);
    return { texte: buf.toString('utf8'), coupe: start > 0, octets: size };
  } catch {
    return { texte: '', coupe: false, octets: 0 };
  } finally {
    await fh?.close().catch(() => {});
  }
}

/* ---------- Carte graphique ---------- */

/** Tient gpu-lock.mjs au courant du travail « carte » en cours (ou de son absence). */
function updateCarte(running) {
  const c = running.find((f) => f.carte);
  setFondCarte(c ? c.label : '');
}

let gpuGuard = async () => [];
/** Branché par index.mjs : ce qui occupe déjà la carte (images, IA locale, entraînement). Évite un import circulaire. */
export function setFondGpuGuard(fn) {
  gpuGuard = fn || (async () => []);
}

/* ---------- Lancer ---------- */

let runnerCommand = null;
/** Tests seulement : autre programme intermédiaire (même contrat). */
export function setFondRunnerForTests(cmd) {
  runnerCommand = cmd;
}

const launching = new Set();

/**
 * Lance une action de fond (déjà contrôlée par project-actions.mjs). Rend l'identifiant tout de suite.
 * @param {object} project
 * @param {{ id, label, apercu, exe, argv, cwd, carte, delaiSec }} action
 */
export async function launchFond(project, action, { remote = false, by = '' } = {}) {
  if (remote) throw bad('Un travail de fond se lance seulement depuis ce PC (pas depuis le téléphone ni par Tailscale).', 403);
  const key = `${project.id}/${action.id}`;
  if (launching.has(key)) throw bad(`« ${action.label} » est déjà en train de partir.`, 409);
  launching.add(key);
  try {
    const { enCours } = await listFonds({ limit: 0 });
    const same = enCours.find((f) => f.projectId === project.id && f.actionId === action.id);
    if (same) throw bad(`« ${action.label} » tourne déjà en travail de fond (depuis ${new Date(same.startedAt).toLocaleString('fr-FR')}). Arrête-le d’abord.`, 409);
    if (action.carte) {
      const other = enCours.find((f) => f.carte);
      if (other) throw bad(`La carte graphique est déjà prise par le travail de fond « ${other.label} » : un seul à la fois.`, 409, { code: 'gpu-busy' });
      const reasons = await gpuGuard();
      if (reasons.length) throw bad(`La carte graphique est prise : ${reasons.join(' ')} Relance quand elle sera libre.`, 409, { code: 'gpu-busy', reasons });
    }
    const id = `fond-${Date.now()}-${crypto.randomBytes(3).toString('hex')}`;
    const f = files(id);
    await fs.mkdir(fondsDir(), { recursive: true });
    const startedAt = new Date().toISOString();
    const state = {
      id, projectId: project.id, actionId: action.id, label: action.label, apercu: action.apercu, carte: Boolean(action.carte),
      delaiSec: action.delaiSec || 0, status: 'demarrage', startedAt, par: by,
    };
    await writeState(id, state);
    await fs.writeFile(f.log, '', 'utf8');
    const spec = {
      id, exe: action.exe, argv: action.argv, cwd: action.cwd, apercu: action.apercu, delaiSec: action.delaiSec || 0,
      env: action.carte ? { MIOPEN_FIND_MODE: process.env.MIOPEN_FIND_MODE || 'FAST' } : {},
      stateFile: f.state, logFile: f.log, stopFile: f.stop,
    };
    await fs.writeFile(f.spec, JSON.stringify(spec, null, 2), 'utf8');
    const cmd = runnerCommand || { exe: process.execPath, args: [RUNNER] };
    let child;
    try {
      child = spawn(cmd.exe, [...cmd.args, f.spec], { detached: true, stdio: 'ignore', windowsHide: true, cwd: fondsDir() });
    } catch (err) {
      await writeState(id, { status: 'echec', finishedAt: new Date().toISOString(), erreur: `Lancement impossible : ${err.message}` });
      throw bad(`Lancement impossible : ${err.message}`, 500);
    }
    child.on('error', (err) => { writeState(id, { status: 'echec', finishedAt: new Date().toISOString(), erreur: `Lancement impossible : ${err.message}` }).catch(() => {}); });
    // Le PID est noté tout de suite (écriture immédiate, avant que le programme n'ait démarré et n'écrive lui-même) :
    // s'il meurt avant d'écrire, NEXUS le verra « interrompu ».
    if (child.pid) fsSync.writeFileSync(f.state, JSON.stringify({ ...state, pid: child.pid, runnerStartedAt: new Date().toISOString() }, null, 2), 'utf8');
    child.unref();
    if (action.carte) setFondCarte(action.label);
    return { lancee: true, fond: id, action: action.id, label: action.label, startedAt };
  } finally {
    launching.delete(key);
  }
}

/** « Arrêter » : demande au programme d'arrêter la commande (et ce qu'elle a lancé). */
export async function stopFond(id, { remote = false } = {}) {
  checkId(id);
  if (remote) throw bad('Un travail de fond s’arrête seulement depuis ce PC.', 403);
  const s = await refresh(id);
  if (!s) throw bad('Travail de fond introuvable.', 404);
  if (!LIVE.has(s.status)) throw bad('Ce travail n’est plus en cours.', 409);
  await fs.writeFile(files(id).stop, new Date().toISOString(), 'utf8');
  // Le programme regarde chaque seconde ; s'il ne répond plus, NEXUS conclut lui-même (refresh avec vérification).
  for (let i = 0; i < 40; i++) {
    await new Promise((r) => setTimeout(r, 250));
    const now = await readState(id);
    if (now && !LIVE.has(now.status)) return { arrete: true, status: now.status };
  }
  if (s.childPid && await pidChecker(s.childPid, s.childStartedAt)) await killPidTree(s.childPid);
  if (await pidChecker(s.pid, s.runnerStartedAt || s.startedAt)) await killPidTree(s.pid);
  const after = await refresh(id, { deep: true });
  return { arrete: true, status: after?.status || 'arrete' };
}

/** Tests et outil : attend la fin d'un travail. */
export async function waitFond(id, ms = 30000) {
  for (let t = 0; t < ms; t += 100) {
    const s = await refresh(id);
    if (s && !LIVE.has(s.status)) return publicFond(s);
    await new Promise((r) => setTimeout(r, 100));
  }
  return publicFond(await readState(id));
}

/* ---------- Démarrage de NEXUS ---------- */

/**
 * Au démarrage : chaque travail « en cours » est vérifié (PID ET date de création) ; ceux dont le programme
 * n'existe plus deviennent « interrompus ». Les travaux finis depuis plus de 30 jours sont rangés.
 */
export async function recoverFonds() {
  const ids = await allIds();
  let interrompus = 0;
  let ranges = 0;
  const limit = Date.now() - FOND_KEEP_DAYS * 864e5;
  for (const id of ids) {
    const before = await readState(id);
    if (!before) continue;
    const s = LIVE.has(before.status) ? await refresh(id, { deep: true }) : before;
    if (LIVE.has(before.status) && s && !LIVE.has(s.status)) interrompus += 1;
    if (s && !LIVE.has(s.status) && Date.parse(s.finishedAt || s.startedAt) < limit) {
      const old = path.join(fondsDir(), 'anciens');
      await fs.mkdir(old, { recursive: true });
      for (const f of Object.values(files(id))) {
        if (fsSync.existsSync(f)) await fs.rename(f, path.join(old, path.basename(f))).catch(() => {});
      }
      ranges += 1;
    }
  }
  updateCarte((await listFonds({ limit: 0 })).enCours);
  return { interrompus, ranges };
}
