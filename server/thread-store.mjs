import fs from 'node:fs/promises';
import path from 'node:path';
import { getDataPaths } from './config.mjs';
import { appendArchive, renameWithRetry, writeJsonAtomic } from './store.mjs';
import { assertSafeId } from './security.mjs';

/**
 * Rangement des conversations (fiche D2b de l'audit, version 1.7.0) : un fichier par conversation.
 *
 * - `data/fils/<id>.json` : la conversation entière (même objet qu'avant dans threads.json, rien de renommé).
 * - `data/fils/index.json` : une entrée légère par conversation, la plus récente en tête. C'est un CACHE :
 *   absent, illisible ou faux (pas le même nombre que les fichiers), il est reconstruit à partir des fichiers.
 * - Modifier une conversation n'écrit que son fichier, puis son entrée d'index (dans cet ordre).
 * - Une file d'écriture par conversation, une pour l'index : deux modifications simultanées ne s'écrasent pas.
 * - Conversion de l'ancien threads.json au démarrage : vérifiée fichier par fichier, ancien fichier renommé
 *   (jamais supprimé) ; en cas d'échec, rien n'est touché et NEXUS refuse de démarrer.
 */

export const MAX_THREADS = 60;
/** Une conversation n'est rangée aux archives que si elle n'a pas bougé depuis ce nombre de jours. */
const ARCHIVE_AFTER_DAYS = 14;

function dataDir() {
  return getDataPaths().dataDir;
}
export function filsDir() {
  return path.join(dataDir(), 'fils');
}
function indexFile() {
  return path.join(filsDir(), 'index.json');
}
function legacyFile() {
  return path.join(dataDir(), 'threads.json');
}
function threadFile(id) {
  assertSafeId(id);
  if (id === 'index') throw Object.assign(new Error('Identifiant invalide.'), { statusCode: 400 });
  return path.join(filsDir(), `${id}.json`);
}

async function exists(p) {
  return fs.stat(p).then(() => true, () => false);
}

/* ---------- Entrée d'index : ce dont la liste a besoin, sans les messages ---------- */

const PILOT = 'pilot';

/** Entrée légère d'une conversation (tout ce que `summary()` de threads.mjs lit, sans les messages). */
export function indexEntry(t) {
  const msgs = Array.isArray(t.messages) ? t.messages : [];
  const last = [...msgs].reverse().find((m) => m.author !== 'nexus');
  const lastAi = [...msgs].reverse().find((m) => (m.author === 'a' || m.author === 'b') && t.participants?.[m.author]?.agent !== PILOT);
  const e = {
    id: t.id,
    title: t.title,
    status: t.status,
    createdAt: t.createdAt,
    updatedAt: t.updatedAt,
    projectId: t.projectId || '',
    loggedAt: t.loggedAt || '',
    participants: t.participants || {},
    messagesCount: msgs.length,
    lastAuthor: last?.author || '',
    lastAiAt: lastAi?.at || '',
    lastAiAuthor: lastAi?.author || '',
    seenAt: t.seenAt || '',
    ignoredAt: t.ignoredAt || '',
    archivedAt: t.archivedAt || '',
    partialSlot: t.partial?.slot || '',
    drive: Boolean(t.drive),
    lastNote: t.lastNote || '',
    by: t.by || '',
    currentRunId: t.currentRunId || '',
    dedupeKey: t.dedupeKey || '',
    attachmentsId: t.attachments?.id || '',
    attachNames: t.attachNames || {},
  };
  return e;
}

function sortByCreatedDesc(list) {
  return list.sort((x, y) => String(y.createdAt || '').localeCompare(String(x.createdAt || '')));
}

/* ---------- Files d'écriture ---------- */

const threadQueues = new Map();
/** Exécute `fn` après les écritures déjà en attente pour cette conversation. */
function withThreadLock(id, fn) {
  const prev = threadQueues.get(id) || Promise.resolve();
  const run = prev.then(fn);
  const tail = run.catch(() => {});
  threadQueues.set(id, tail);
  tail.then(() => { if (threadQueues.get(id) === tail) threadQueues.delete(id); });
  return run;
}

let indexQueue = Promise.resolve();
function withIndex(fn) {
  const run = indexQueue.then(async () => {
    const list = await loadIndexUnlocked();
    const result = await fn(list);
    await writeJsonAtomic(indexFile(), list);
    return result;
  });
  indexQueue = run.catch(() => {});
  return run;
}

/* ---------- Lecture ---------- */

/** Fichiers de conversation présents dans data/fils (sans l'index ni les .tmp). */
async function listThreadFiles() {
  const names = await fs.readdir(filsDir()).catch((err) => {
    if (err?.code === 'ENOENT') return [];
    throw err;
  });
  return names.filter((n) => n.endsWith('.json') && n !== 'index.json').map((n) => n.slice(0, -5));
}

/** Reconstruit l'index à partir des fichiers (illisibles : écartés et signalés, jamais supprimés). */
async function buildIndexFromFiles() {
  const out = [];
  for (const id of await listThreadFiles()) {
    try {
      const t = JSON.parse(await fs.readFile(path.join(filsDir(), `${id}.json`), 'utf8'));
      if (t && typeof t === 'object' && t.id === id) out.push(indexEntry(t));
      else console.error(`[NEXUS] Conversation ${id}.json : contenu inattendu, laissée hors de la liste.`);
    } catch (err) {
      console.error(`[NEXUS] Conversation ${id}.json illisible, laissée hors de la liste : ${err?.message || err}`);
    }
  }
  return sortByCreatedDesc(out);
}

async function readIndexRaw() {
  const list = JSON.parse(await fs.readFile(indexFile(), 'utf8'));
  if (!Array.isArray(list)) throw new Error('index.json : une liste était attendue.');
  return list;
}

/** Index lu sans verrou ; absent ou illisible : reconstruit (pas écrit ici, l'appelant s'en charge). */
async function loadIndexUnlocked() {
  try {
    return await readIndexRaw();
  } catch (err) {
    if (err?.code === 'ENOENT' && !(await exists(filsDir()))) return [];
    console.error(`[NEXUS] Index des conversations ${err?.code === 'ENOENT' ? 'absent' : 'illisible'} : reconstruit à partir des fichiers.`);
    return buildIndexFromFiles();
  }
}

/** Liste légère des conversations, la plus récente en tête. */
export async function readIndex() {
  try {
    return await readIndexRaw();
  } catch {
    // Absent ou illisible : reconstruit et réécrit (dans la file de l'index).
    return withIndex((list) => list.map((e) => ({ ...e })));
  }
}

/**
 * Index lu SANS reconstruction : pour décider de ce qu'on peut supprimer (fichiers joints). Illisible :
 * lève une erreur, et l'appelant ne supprime rien. Aucune conversation du tout (installation neuve) : liste vide.
 */
export async function readIndexStrict() {
  try {
    return await readIndexRaw();
  } catch (err) {
    if (err?.code === 'ENOENT' && !(await exists(filsDir())) && !(await exists(legacyFile()))) return [];
    throw err;
  }
}

/** Conversation entière, ou null si elle n'existe pas. */
export async function readThread(id) {
  try {
    return JSON.parse(await fs.readFile(threadFile(id), 'utf8'));
  } catch (err) {
    if (err?.code === 'ENOENT') return null;
    throw err;
  }
}

/* ---------- Écriture ---------- */

async function putIndexEntry(t, { first = false } = {}) {
  const entry = indexEntry(t);
  await withIndex((list) => {
    const i = list.findIndex((e) => e.id === t.id);
    if (i >= 0) list[i] = entry;
    else if (first) list.unshift(entry);
    else {
      // Entrée absente (index reconstruit entre-temps…) : remise à sa place selon sa date de création.
      const at = list.findIndex((e) => String(e.createdAt || '') < String(t.createdAt || ''));
      list.splice(at < 0 ? list.length : at, 0, entry);
    }
  });
}

async function dropIndexEntry(id) {
  await withIndex((list) => {
    const i = list.findIndex((e) => e.id === id);
    if (i >= 0) list.splice(i, 1);
  });
}

/**
 * Modifie une conversation : `mutator(t)` reçoit la conversation (null si elle n'existe pas) et la modifie
 * sur place. Son fichier est réécrit, puis son entrée d'index. Rend ce que rend `mutator`.
 */
export function updateThread(id, mutator) {
  const file = threadFile(id);
  return withThreadLock(id, async () => {
    const t = await readThread(id);
    const result = await mutator(t);
    if (!t) return result;
    await writeJsonAtomic(file, t);
    await putIndexEntry(t);
    return result;
  });
}

/** Nouvelle conversation, en tête de liste. Puis rangement aux archives de ce qui dépasse MAX_THREADS. */
export async function addThread(thread) {
  const file = threadFile(thread.id);
  await withThreadLock(thread.id, async () => {
    if (await exists(file)) throw Object.assign(new Error('Une conversation porte déjà cet identifiant.'), { statusCode: 409 });
    await writeJsonAtomic(file, thread);
    await putIndexEntry(thread, { first: true });
  });
  await archiveExcessThreads().catch((err) => console.error('[NEXUS] Rangement des conversations :', err?.message || err));
}

/**
 * Supprime une conversation. `check(t)` peut refuser (lève une erreur) ; t vaut null si elle n'existe pas.
 * Le fichier d'abord, l'entrée d'index ensuite (un arrêt entre les deux : l'index est reconstruit au démarrage).
 */
export function removeThread(id, check = () => {}) {
  const file = threadFile(id);
  return withThreadLock(id, async () => {
    const t = await readThread(id);
    await check(t);
    if (!t) return null;
    await fs.rm(file, { force: true });
    await dropIndexEntry(id);
    return t;
  });
}

/**
 * Conversations à ranger quand la liste dépasse MAX_THREADS : les plus anciennes d'abord, jamais une
 * conversation en cours, en attente de ta réponse, ou modifiée depuis moins de ARCHIVE_AFTER_DAYS jours.
 * Marche sur l'index comme sur les conversations entières.
 */
function archivable(t, now) {
  const limit = now - ARCHIVE_AFTER_DAYS * 24 * 3600 * 1000;
  const age = new Date(t.updatedAt || t.createdAt || 0).getTime() || 0;
  return t.status !== 'running' && t.status !== 'waiting_human' && age < limit;
}

export function pickThreadsToArchive(list, now = Date.now()) {
  const excess = list.length - MAX_THREADS;
  if (excess <= 0) return [];
  const age = (t) => new Date(t.updatedAt || t.createdAt || 0).getTime() || 0;
  return list
    .filter((t) => archivable(t, now))
    .sort((x, y) => age(x) - age(y))
    .slice(0, excess);
}

/**
 * Rien n'est effacé : au-delà de MAX_THREADS, les conversations finies et anciennes vont aux archives du mois.
 * L'archive d'abord, puis le fichier, puis l'index : un arrêt entre deux laisse un double, jamais une perte.
 */
export async function archiveExcessThreads(now = Date.now()) {
  const picked = pickThreadsToArchive(await readIndex(), now);
  let n = 0;
  for (const e of picked) {
    await withThreadLock(e.id, async () => {
      const t = await readThread(e.id);
      if (!t) return dropIndexEntry(e.id);
      // Revérifié sur la conversation entière (elle a pu bouger depuis la lecture de l'index).
      if (!archivable(t, now)) return null;
      await appendArchive('threads', [t]);
      await fs.rm(threadFile(e.id), { force: true });
      await dropIndexEntry(e.id);
      n++;
      return null;
    });
  }
  return n;
}

/** Dossiers de fichiers joints cités par une conversation (depuis l'index). Index illisible : erreur. */
export async function referencedAttachmentIdsFromIndex() {
  const ids = new Set();
  for (const e of await readIndexStrict()) if (e?.attachmentsId) ids.add(e.attachmentsId);
  return ids;
}

/* ---------- Démarrage : conversion de threads.json, contrôle de l'index ---------- */

function stamp(d = new Date()) {
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}_${p(d.getHours())}-${p(d.getMinutes())}-${p(d.getSeconds())}`;
}

async function freeName(base) {
  if (!(await exists(base))) return base;
  for (let i = 2; ; i++) if (!(await exists(`${base}-${i}`))) return `${base}-${i}`;
}

/** Renomme threads.json en threads.json.converti-<date> (jamais supprimé). */
async function retireLegacy() {
  const target = await freeName(`${legacyFile()}.converti-${stamp()}`);
  await renameWithRetry(legacyFile(), target);
  return target;
}

/** Index juste ? Sinon reconstruit. Les .tmp de plus d'une heure (écriture interrompue) sont retirés. */
async function checkIndex() {
  const names = await fs.readdir(filsDir()).catch(() => []);
  for (const name of names) {
    if (!name.endsWith('.tmp')) continue;
    const full = path.join(filsDir(), name);
    const st = await fs.stat(full).catch(() => null);
    if (st?.isFile() && Date.now() - st.mtimeMs > 3600 * 1000) await fs.rm(full, { force: true }).catch(() => {});
  }
  const files = new Set(await listThreadFiles());
  let ok = false;
  try {
    const list = await readIndexRaw();
    ok = list.length === files.size && list.every((e) => files.has(e?.id));
  } catch { /* absent ou illisible */ }
  if (ok) return false;
  console.error('[NEXUS] Index des conversations absent ou faux : reconstruit à partir des fichiers.');
  await withIndex(async (list) => {
    list.splice(0, list.length, ...(await buildIndexFromFiles()));
  });
  return true;
}

class MigrationError extends Error {}

/**
 * Conversion de l'ancien `threads.json` en un fichier par conversation. À appeler une fois au démarrage,
 * avant d'accepter des requêtes. Échec : rien n'est touché, et l'erreur est levée (NEXUS ne démarre pas :
 * un serveur sans conversations laisserait croire qu'elles sont perdues).
 */
export async function migrateThreadsToFiles() {
  const root = dataDir();
  await fs.mkdir(root, { recursive: true });
  // Dossier temporaire d'une conversion interrompue : jamais les vraies données (elles sont dans fils ou threads.json).
  for (const name of await fs.readdir(root).catch(() => [])) {
    if (/^fils\.tmp-\d+$/.test(name)) await fs.rm(path.join(root, name), { recursive: true, force: true }).catch(() => {});
  }
  const hasLegacy = await exists(legacyFile());
  if (await exists(filsDir())) {
    // Déjà converti : threads.json ne devrait plus exister ; s'il reste (renommage raté), on le range.
    await checkIndex();
    if (hasLegacy) {
      const to = await retireLegacy().catch((err) => { console.error('[NEXUS] threads.json non renommé :', err?.message || err); return ''; });
      return { converted: 0, renamedTo: to };
    }
    return { converted: 0 };
  }
  if (!hasLegacy) {
    await fs.mkdir(filsDir(), { recursive: true });
    await writeJsonAtomic(indexFile(), []);
    return { converted: 0 };
  }
  const tmp = path.join(root, `fils.tmp-${process.pid}`);
  let list;
  try {
    const raw = await fs.readFile(legacyFile(), 'utf8');
    list = JSON.parse(raw);
    if (!Array.isArray(list)) throw new MigrationError('threads.json ne contient pas une liste');
    const seen = new Set();
    for (const t of list) {
      if (!t || typeof t !== 'object' || typeof t.id !== 'string' || !/^[a-zA-Z0-9_-]{1,80}$/.test(t.id) || t.id === 'index') {
        throw new MigrationError(`identifiant de conversation inattendu (${JSON.stringify(t?.id)})`);
      }
      if (seen.has(t.id)) throw new MigrationError(`deux conversations portent le même identifiant (${t.id})`);
      seen.add(t.id);
    }
    await fs.rm(tmp, { recursive: true, force: true });
    await fs.mkdir(tmp, { recursive: true });
    for (const t of list) await fs.writeFile(path.join(tmp, `${t.id}.json`), JSON.stringify(t, null, 2), 'utf8');
    const index = list.map(indexEntry);
    await fs.writeFile(path.join(tmp, 'index.json'), JSON.stringify(index, null, 2), 'utf8');
    // Contrôle : chaque fichier relu est identique à la source, et rien de plus n'est écrit.
    const names = (await fs.readdir(tmp)).filter((n) => n.endsWith('.json'));
    if (names.length !== list.length + 1) throw new MigrationError(`${names.length - 1} fichiers écrits pour ${list.length} conversations`);
    for (const t of list) {
      const back = JSON.parse(await fs.readFile(path.join(tmp, `${t.id}.json`), 'utf8'));
      if (JSON.stringify(back) !== JSON.stringify(t)) throw new MigrationError(`la conversation ${t.id} relue diffère de l'original`);
    }
    const backIndex = JSON.parse(await fs.readFile(path.join(tmp, 'index.json'), 'utf8'));
    if (JSON.stringify(backIndex) !== JSON.stringify(index)) throw new MigrationError('l’index relu diffère de celui calculé');
    await renameWithRetry(tmp, filsDir());
  } catch (err) {
    await fs.rm(tmp, { recursive: true, force: true }).catch(() => {});
    const msg = `Conversion des conversations impossible : ${err?.message || err}. threads.json est intact. `
      + 'NEXUS ne démarre pas, pour ne pas laisser croire que tes conversations sont perdues. '
      + 'Remède : remettre le code de la version précédente (voir README, version 1.7.0, « Retour en arrière »).';
    console.error(`[NEXUS] ${msg}`);
    throw Object.assign(new Error(msg), { cause: err });
  }
  // Les données sont dans data/fils : l'ancien fichier est renommé (jamais supprimé). Un échec ici n'empêche
  // pas de démarrer (il sera renommé au prochain démarrage).
  const renamedTo = await retireLegacy().catch((err) => { console.error('[NEXUS] threads.json non renommé :', err?.message || err); return ''; });
  console.log(`[NEXUS] ${list.length} conversations converties en un fichier chacune (data/fils). Ancien fichier : ${renamedTo ? path.basename(renamedTo) : 'threads.json (non renommé)'}.`);
  return { converted: list.length, renamedTo };
}
