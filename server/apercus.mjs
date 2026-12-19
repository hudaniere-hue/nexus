/**
 * Aperçus IA -> Humain et explorateur maison de documents de projet.
 *
 * - Permet à toute IA (via `outils/nexus.mjs presenter` ou l'API locale) ou à l'utilisateur
 *   de déposer un rapport Markdown, un visuel HTML interactif, un SVG ou une image.
 * - Stockage dans `data/apercus/` (index JSON + fichiers bruts) avec rotation douce
 *   (les aperçus épinglés ou enregistrés dans un projet ne sont jamais purgés).
 * - Explorateur de fichiers en lecture seule pour la fiche Projets, strictement borné
 *   au dossier du projet et filtré contre les fichiers sensibles et images privées.
 */
import crypto from 'node:crypto';
import { EventEmitter } from 'node:events';
import fs from 'node:fs/promises';
import path from 'node:path';
import { getDataPaths } from './config.mjs';
import { isForbiddenContextPath, isLocalProject, projectDataDir } from './project-context.mjs';
import { assertSafeId, isSensitivePath, sanitizeSlug } from './security.mjs';
import { renameWithRetry, writeTextAtomic } from './store.mjs';

export const MAX_TEXT_BYTES = 4 * 1024 * 1024;
export const MAX_BINARY_BYTES = 15 * 1024 * 1024;
export const MAX_UNPINNED_APERCUS = 60;
export const MAX_NOTES_PER_APERCU = 50;
export const MAX_NOTE_CHARS = 4000;
export const MAX_DIR_ENTRIES = 400;

export const apercusEvents = new EventEmitter();
apercusEvents.setMaxListeners(50);

const APERCU_ID_RE = /^ap-[a-z0-9-]{4,48}$/;
const NOTE_ID_RE = /^n-[a-z0-9]{4,24}$/;

const FORMAT_INFO = {
  markdown: { ext: '.md', mime: 'text/markdown; charset=utf-8', binary: false },
  html: { ext: '.html', mime: 'text/html; charset=utf-8', binary: false },
  svg: { ext: '.svg', mime: 'image/svg+xml; charset=utf-8', binary: false },
  text: { ext: '.txt', mime: 'text/plain; charset=utf-8', binary: false },
  code: { ext: '.txt', mime: 'text/plain; charset=utf-8', binary: false },
  image: { ext: '.png', mime: 'image/png', binary: true },
  lot: { ext: '.json', mime: 'application/json; charset=utf-8', binary: false },
};

const EXT_TO_FORMAT = {
  '.md': { format: 'markdown', mime: 'text/markdown; charset=utf-8', binary: false },
  '.markdown': { format: 'markdown', mime: 'text/markdown; charset=utf-8', binary: false },
  '.html': { format: 'html', mime: 'text/html; charset=utf-8', binary: false },
  '.htm': { format: 'html', mime: 'text/html; charset=utf-8', binary: false },
  '.svg': { format: 'svg', mime: 'image/svg+xml; charset=utf-8', binary: false },
  '.png': { format: 'image', mime: 'image/png', binary: true },
  '.jpg': { format: 'image', mime: 'image/jpeg', binary: true },
  '.jpeg': { format: 'image', mime: 'image/jpeg', binary: true },
  '.webp': { format: 'image', mime: 'image/webp', binary: true },
  '.gif': { format: 'image', mime: 'image/gif', binary: true },
  '.txt': { format: 'text', mime: 'text/plain; charset=utf-8', binary: false },
  '.log': { format: 'text', mime: 'text/plain; charset=utf-8', binary: false },
  '.csv': { format: 'text', mime: 'text/plain; charset=utf-8', binary: false },
  '.json': { format: 'code', mime: 'application/json; charset=utf-8', binary: false },
  '.js': { format: 'code', mime: 'text/plain; charset=utf-8', binary: false },
  '.mjs': { format: 'code', mime: 'text/plain; charset=utf-8', binary: false },
  '.cjs': { format: 'code', mime: 'text/plain; charset=utf-8', binary: false },
  '.ts': { format: 'code', mime: 'text/plain; charset=utf-8', binary: false },
  '.tsx': { format: 'code', mime: 'text/plain; charset=utf-8', binary: false },
  '.jsx': { format: 'code', mime: 'text/plain; charset=utf-8', binary: false },
  '.py': { format: 'code', mime: 'text/plain; charset=utf-8', binary: false },
  '.ps1': { format: 'code', mime: 'text/plain; charset=utf-8', binary: false },
  '.css': { format: 'code', mime: 'text/plain; charset=utf-8', binary: false },
  '.xml': { format: 'code', mime: 'text/plain; charset=utf-8', binary: false },
  '.yml': { format: 'code', mime: 'text/plain; charset=utf-8', binary: false },
  '.yaml': { format: 'code', mime: 'text/plain; charset=utf-8', binary: false },
  '.toml': { format: 'code', mime: 'text/plain; charset=utf-8', binary: false },
  '.sql': { format: 'code', mime: 'text/plain; charset=utf-8', binary: false },
  '.sh': { format: 'code', mime: 'text/plain; charset=utf-8', binary: false },
  '.bat': { format: 'code', mime: 'text/plain; charset=utf-8', binary: false },
  '.ini': { format: 'code', mime: 'text/plain; charset=utf-8', binary: false },
};

const bad = (message, statusCode = 400) => Object.assign(new Error(message), { statusCode });

function apercusDir() {
  return path.join(getDataPaths().dataDir, 'apercus');
}

function indexPath() {
  return path.join(apercusDir(), 'index.json');
}

function contentPath(item) {
  return path.join(apercusDir(), `${item.id}${item.ext || '.txt'}`);
}

export function assertSafeApercuId(raw) {
  const id = String(raw || '').trim();
  if (!APERCU_ID_RE.test(id)) throw bad('Identifiant d’aperçu invalide.');
  return id;
}

function normForCompare(p) {
  const resolved = path.resolve(String(p || '')).replace(/[\\/]+$/, '');
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
}

function isInsideDir(root, target) {
  const r = normForCompare(root);
  const t = normForCompare(target);
  return t === r || t.startsWith(`${r}${path.sep}`);
}

/**
 * Empêche toute lecture des dossiers privés d'images de l'utilisateur
 * (creations, images-travail, ou dossier privé configuré dans settings.images.outDir).
 */
export function isPrivateImagePath(targetPath, extraForbiddenDirs = []) {
  const resolved = path.resolve(String(targetPath || ''));
  const norm = resolved.replace(/\\/g, '/').toLowerCase();
  if (/(^|\/)images\/creations(\/|$)/.test(norm)) return true;
  if (/(^|\/)data\/images(-travail)?(\/|$)/.test(norm)) return true;
  for (const dir of extraForbiddenDirs || []) {
    if (dir && isInsideDir(dir, resolved)) return true;
  }
  return false;
}

/** File d'écriture séquentielle pour éviter deux écritures concurrentes sur index.json. */
let writeQueue = Promise.resolve();
function serialized(job) {
  const next = writeQueue.catch(() => {}).then(job);
  writeQueue = next;
  return next;
}

async function readIndex() {
  try {
    const raw = await fs.readFile(indexPath(), 'utf8');
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch (err) {
    if (err?.code === 'ENOENT') return [];
    throw err;
  }
}

async function saveIndex(items) {
  await writeTextAtomic(indexPath(), `${JSON.stringify(items, null, 2)}\n`);
}

async function writeBufferAtomic(filePath, buf) {
  await fs.mkdir(path.dirname(filePath), { recursive: true });
  const tmpPath = `${filePath}.${process.pid}.${Date.now()}.${crypto.randomBytes(3).toString('hex')}.tmp`;
  await fs.writeFile(tmpPath, buf);
  try {
    await renameWithRetry(tmpPath, filePath);
  } catch (err) {
    await fs.rm(tmpPath, { force: true }).catch(() => {});
    throw err;
  }
}

function emitChange(payload) {
  apercusEvents.emit('change', { ...payload, at: new Date().toISOString() });
}

function normalizeFormat(rawFormat, filename = '') {
  const f = String(rawFormat || '').trim().toLowerCase();
  const extFromName = path.extname(String(filename || '')).toLowerCase();
  if (f === 'md' || f === 'markdown') return { format: 'markdown', ext: '.md', mime: FORMAT_INFO.markdown.mime, binary: false };
  if (f === 'html' || f === 'htm') return { format: 'html', ext: '.html', mime: FORMAT_INFO.html.mime, binary: false };
  if (f === 'svg') return { format: 'svg', ext: '.svg', mime: FORMAT_INFO.svg.mime, binary: false };
  if (f === 'lot') return { format: 'lot', ext: '.json', mime: FORMAT_INFO.lot.mime, binary: false };
  if (f === 'txt' || f === 'text' || f === 'texte') return { format: 'text', ext: extFromName && EXT_TO_FORMAT[extFromName] ? extFromName : '.txt', mime: FORMAT_INFO.text.mime, binary: false };
  if (f === 'code') return { format: 'code', ext: extFromName && EXT_TO_FORMAT[extFromName] ? extFromName : '.txt', mime: FORMAT_INFO.code.mime, binary: false };
  if (f === 'image' || f === 'img' || f === 'png' || f === 'jpg' || f === 'jpeg' || f === 'webp' || f === 'gif') {
    const ext = ['.png', '.jpg', '.jpeg', '.webp', '.gif'].includes(extFromName) ? extFromName
      : f === 'jpg' || f === 'jpeg' ? '.jpg'
        : f === 'webp' ? '.webp'
          : f === 'gif' ? '.gif' : '.png';
    return { format: 'image', ext, mime: EXT_TO_FORMAT[ext].mime, binary: true };
  }
  if (extFromName && EXT_TO_FORMAT[extFromName]) {
    return { ...EXT_TO_FORMAT[extFromName], ext: extFromName };
  }
  return { format: 'markdown', ext: '.md', mime: FORMAT_INFO.markdown.mime, binary: false };
}

function makeApercuId() {
  const d = new Date();
  const stamp = `${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, '0')}${String(d.getDate()).padStart(2, '0')}`;
  return `ap-${stamp}-${crypto.randomBytes(4).toString('hex')}`;
}

function sanitizeMeta(item) {
  return {
    id: item.id,
    titre: item.titre,
    format: item.format,
    ext: item.ext,
    mime: item.mime,
    projectId: item.projectId || '',
    lotId: item.lotId || '',
    auteur: item.auteur || 'IA',
    resume: item.resume || '',
    sourcePath: item.sourcePath || '',
    taille: Number(item.taille) || 0,
    creeLe: item.creeLe,
    majLe: item.majLe || item.creeLe,
    lu: Boolean(item.lu),
    epingle: Boolean(item.epingle),
    ...(item.lieAuCoffre ? {lieAuCoffre:true} : {}),
    gardes: Array.isArray(item.gardes) ? item.gardes : [],
    notes: Array.isArray(item.notes) ? item.notes : [],
  };
}

/**
 * Liste les aperçus (triés : plus récents d'abord, avec filtres optionnels).
 */
export async function listApercus({ projectId = '', onlyPinned = false, search = '', limit = 100 } = {}) {
  const all = await readIndex();
  const q = String(search || '').trim().toLowerCase();
  const pid = String(projectId || '').trim();
  const filtered = all.filter((it) => {
    if (pid && it.projectId !== pid) return false;
    if (onlyPinned && !it.epingle) return false;
    if (q) {
      const hay = `${it.titre || ''} ${it.resume || ''} ${it.auteur || ''} ${it.sourcePath || ''}`.toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });
  const max = Math.max(1, Math.min(200, Number(limit) || 100));
  const unreadCount = all.filter((x) => !x.lu).length;
  const projectUnreadCount = pid ? all.filter((x) => !x.lu && x.projectId === pid).length : unreadCount;
  return {
    apercus: filtered.slice(0, max).map(sanitizeMeta),
    total: all.length,
    nonLus: unreadCount,
    nonLusProjet: projectUnreadCount,
  };
}

/**
 * Lit un aperçu (métadonnées + contenu texte si non binaire).
 */
export async function getApercu(id, { includeContent = true, markRead = false } = {}) {
  const safeId = assertSafeApercuId(id);
  let item;
  if (markRead) {
    item = await serialized(async () => {
      const all = await readIndex();
      const found = all.find((x) => x.id === safeId);
      if (!found) throw bad('Aperçu introuvable.', 404);
      if (!found.lu) {
        found.lu = true;
        await saveIndex(all);
        emitChange({ type: 'updated', apercu: sanitizeMeta(found) });
      }
      return found;
    });
  } else {
    const all = await readIndex();
    item = all.find((x) => x.id === safeId);
    if (!item) throw bad('Aperçu introuvable.', 404);
  }
  const meta = sanitizeMeta(item);
  if (!includeContent || meta.format === 'image') return meta;
  try {
    const contenu = await fs.readFile(contentPath(meta), 'utf8');
    return { ...meta, contenu };
  } catch (err) {
    if (err?.code === 'ENOENT') throw bad('Fichier de contenu introuvable pour cet aperçu.', 404);
    throw err;
  }
}

/**
 * Lit le tampon brut d'un aperçu (pour /rendu ou téléchargement).
 */
export async function readApercuBuffer(id) {
  const safeId = assertSafeApercuId(id);
  const all = await readIndex();
  const item = all.find((x) => x.id === safeId);
  if (!item) throw bad('Aperçu introuvable.', 404);
  const meta = sanitizeMeta(item);
  try {
    const buffer = await fs.readFile(contentPath(meta));
    return { meta, buffer };
  } catch (err) {
    if (err?.code === 'ENOENT') throw bad('Contenu de l’aperçu introuvable.', 404);
    throw err;
  }
}

/**
 * Crée un nouvel aperçu à partir d'un texte, d'un Base64 ou d'un fichier local sûr.
 */
export async function createApercu({
  titre = '',
  format = '',
  contenu = undefined,
  contenuB64 = undefined,
  fichier = '',
  lotId = '',
  projectId = '',
  auteur = 'IA',
  resume = '',
  epingle = false,
  sourcePath = '',
  forbiddenDirs = [],
} = {}) {
  const cleanProjectId = projectId ? assertSafeId(String(projectId)) : '';
  const cleanLotId = String(lotId || '').trim();
  if (cleanLotId && !/^[A-Za-z0-9][A-Za-z0-9_-]{0,39}$/.test(cleanLotId)) {
    throw bad('Identifiant de lot invalide.');
  }
  let buf;
  let info;
  let derivedTitle = String(titre || '').replace(/\s+/g, ' ').trim().slice(0, 140);
  let cleanSource = String(sourcePath || '').trim().slice(0, 260);

  if (cleanLotId) {
    info = { format: 'lot', ext: '.json', mime: FORMAT_INFO.lot.mime, binary: false };
    buf = Buffer.from(JSON.stringify({ lotId: cleanLotId }, null, 2), 'utf8');
    if (!derivedTitle) derivedTitle = `Lot ${cleanLotId}`;
    if (!cleanSource) cleanSource = `lot:${cleanLotId}`;
  } else if (fichier) {
    const resolved = path.resolve(String(fichier));
    if (isForbiddenContextPath(resolved) || isPrivateImagePath(resolved, forbiddenDirs)) {
      throw bad('Fichier refusé pour raison de sécurité ou de confidentialité.', 403);
    }
    let st;
    try {
      st = await fs.stat(resolved);
    } catch {
      throw bad(`Fichier introuvable : ${resolved}`, 404);
    }
    if (!st.isFile()) throw bad('Le chemin indiqué n’est pas un fichier.');
    const real = await fs.realpath(resolved).catch(() => resolved);
    if (isForbiddenContextPath(real) || isPrivateImagePath(real, forbiddenDirs)) {
      throw bad('Fichier refusé pour raison de sécurité ou de confidentialité.', 403);
    }
    info = normalizeFormat(format, path.basename(resolved));
    const maxBytes = info.binary ? MAX_BINARY_BYTES : MAX_TEXT_BYTES;
    if (st.size > maxBytes) {
      throw bad(`Fichier trop volumineux (${Math.round(st.size / 1024)} Ko ; limite : ${Math.round(maxBytes / 1048576)} Mo).`, 413);
    }
    buf = await fs.readFile(resolved);
    if (!derivedTitle) derivedTitle = path.basename(resolved, path.extname(resolved)).replace(/[_-]+/g, ' ').trim();
    if (!cleanSource) cleanSource = path.basename(resolved);
  } else if (typeof contenuB64 === 'string' && contenuB64.length > 0) {
    info = normalizeFormat(format, cleanSource);
    const maxBytes = info.binary ? MAX_BINARY_BYTES : MAX_TEXT_BYTES;
    buf = Buffer.from(contenuB64, 'base64');
    if (buf.length > maxBytes) {
      throw bad(`Contenu trop volumineux (limite : ${Math.round(maxBytes / 1048576)} Mo).`, 413);
    }
  } else if (typeof contenu === 'string') {
    info = normalizeFormat(format || 'markdown', cleanSource);
    if (info.binary) throw bad('Utilise contenuB64 ou un fichier pour une image.');
    buf = Buffer.from(contenu, 'utf8');
    if (buf.length > MAX_TEXT_BYTES) {
      throw bad(`Contenu texte trop volumineux (limite : ${Math.round(MAX_TEXT_BYTES / 1048576)} Mo).`, 413);
    }
  } else {
    throw bad('Contenu manquant : fournis contenu, contenuB64 ou fichier.');
  }

  if (buf.length === 0) throw bad('Le contenu est vide.');
  if (!derivedTitle) derivedTitle = `Aperçu ${info.format.toUpperCase()}`;

  const now = new Date().toISOString();
  const item = sanitizeMeta({
    id: makeApercuId(),
    titre: derivedTitle,
    format: info.format,
    ext: info.ext,
    mime: info.mime,
    projectId: cleanProjectId,
    lotId: cleanLotId,
    auteur: String(auteur || 'IA').replace(/\s+/g, ' ').trim().slice(0, 60) || 'IA',
    resume: String(resume || '').replace(/\s+/g, ' ').trim().slice(0, 240),
    sourcePath: cleanSource,
    taille: buf.length,
    creeLe: now,
    majLe: now,
    lu: false,
    epingle: Boolean(epingle),
    gardes: [],
    notes: [],
  });

  await writeBufferAtomic(contentPath(item), buf);

  const removedIds = await serialized(async () => {
    const all = await readIndex();
    all.unshift(item);
    // Rotation douce : on ne purge jamais les aperçus épinglés ou enregistrés dans un projet.
    const removed = [];
    let unpinnedSeen = 0;
    const kept = [];
    for (const entry of all) {
      const protectedItem = entry.lieAuCoffre === true || Boolean(entry.epingle) || (Array.isArray(entry.gardes) && entry.gardes.length > 0);
      if (protectedItem) {
        kept.push(entry);
      } else if (unpinnedSeen < MAX_UNPINNED_APERCUS) {
        unpinnedSeen += 1;
        kept.push(entry);
      } else {
        removed.push(entry);
      }
    }
    await saveIndex(kept);
    return removed;
  });

  for (const old of removedIds) {
    await fs.rm(contentPath(old), { force: true }).catch(() => {});
  }

  emitChange({ type: 'created', apercu: item });
  return item;
}

/**
 * Modifie les métadonnées d'un aperçu (titre, épinglage, lu, projet).
 */
export async function updateApercu(id, patch = {}, expected = null) {
  const safeId = assertSafeApercuId(id);
  const updated = await serialized(async () => {
    const all = await readIndex();
    const item = all.find((x) => x.id === safeId);
    if (!item) throw bad('Aperçu introuvable.', 404);
    if (expected && ((item.majLe || item.creeLe) !== expected.version || (item.projectId || '') !== expected.projectId)) {
      throw bad('Le document a changé. Vérifie le projet et les annotations.', 409);
    }
    if (patch.titre !== undefined) {
      const t = String(patch.titre).replace(/\s+/g, ' ').trim().slice(0, 140);
      if (!t) throw bad('Le titre ne peut pas être vide.');
      item.titre = t;
    }
    if (patch.lieAuCoffre === true) item.lieAuCoffre = true;
    if (item.lieAuCoffre && patch.epingle !== undefined && !patch.epingle) {
      throw bad('Cet original est conservé avec une note. Il doit rester épinglé.', 409);
    }
    if (patch.epingle !== undefined) item.epingle = Boolean(patch.epingle);
    if (patch.lu !== undefined) item.lu = Boolean(patch.lu);
    if (patch.projectId !== undefined) {
      if (item.lieAuCoffre && item.projectId !== patch.projectId) throw bad('Cet aperçu est lié à une note de ce projet.', 409);
      item.projectId = patch.projectId ? assertSafeId(String(patch.projectId)) : '';
    }
    item.majLe = new Date().toISOString();
    await saveIndex(all);
    return sanitizeMeta(item);
  });
  emitChange({ type: 'updated', apercu: updated });
  return updated;
}

/**
 * Supprime un aperçu et son fichier de contenu.
 */
export async function deleteApercu(id) {
  const safeId = assertSafeApercuId(id);
  const removed = await serialized(async () => {
    const all = await readIndex();
    const idx = all.findIndex((x) => x.id === safeId);
    if (idx === -1) throw bad('Aperçu introuvable.', 404);
    const [gone] = all.splice(idx, 1);
    await saveIndex(all);
    return gone;
  });
  await fs.rm(contentPath(removed), { force: true }).catch(() => {});
  emitChange({ type: 'deleted', id: safeId });
  return { ok: true, id: safeId };
}

/**
 * Ajoute une annotation sur un aperçu (Humain -> IA).
 */
export async function addApercuNote(id, { texte = '', extrait = '', auteur = 'Toi' } = {}) {
  const safeId = assertSafeApercuId(id);
  const cleanText = String(texte || '').replace(/\r\n/g, '\n').trim();
  if (!cleanText) throw bad('Écris d’abord une note avant d’enregistrer.');
  if (cleanText.length > MAX_NOTE_CHARS) throw bad(`Note trop longue (${MAX_NOTE_CHARS} caractères au plus).`);
  const cleanExcerpt = String(extrait || '').replace(/\r\n/g, '\n').trim().slice(0, 600);
  const cleanAuthor = String(auteur || 'Toi').replace(/\s+/g, ' ').trim().slice(0, 60) || 'Toi';

  const result = await serialized(async () => {
    const all = await readIndex();
    const item = all.find((x) => x.id === safeId);
    if (!item) throw bad('Aperçu introuvable.', 404);
    item.notes = Array.isArray(item.notes) ? item.notes : [];
    if (item.notes.length >= MAX_NOTES_PER_APERCU) {
      throw bad(`Limite atteinte : ${MAX_NOTES_PER_APERCU} notes par aperçu.`);
    }
    const note = {
      id: `n-${crypto.randomBytes(4).toString('hex')}`,
      texte: cleanText,
      extrait: cleanExcerpt,
      auteur: cleanAuthor,
      le: new Date().toISOString(),
    };
    item.notes.unshift(note);
    item.majLe = note.le;
    await saveIndex(all);
    return { apercu: sanitizeMeta(item), note };
  });
  emitChange({ type: 'note', apercu: result.apercu, note: result.note });
  return result;
}

/**
 * Supprime une annotation d'un aperçu.
 */
export async function deleteApercuNote(id, noteId) {
  const safeId = assertSafeApercuId(id);
  const cleanNoteId = String(noteId || '').trim();
  if (!NOTE_ID_RE.test(cleanNoteId)) throw bad('Identifiant de note invalide.');
  const updated = await serialized(async () => {
    const all = await readIndex();
    const item = all.find((x) => x.id === safeId);
    if (!item) throw bad('Aperçu introuvable.', 404);
    const notes = Array.isArray(item.notes) ? item.notes : [];
    const next = notes.filter((n) => n.id !== cleanNoteId);
    if (next.length === notes.length) throw bad('Note introuvable.', 404);
    item.notes = next;
    item.majLe = new Date().toISOString();
    await saveIndex(all);
    return sanitizeMeta(item);
  });
  emitChange({ type: 'updated', apercu: updated });
  return updated;
}

/**
 * Enregistre un aperçu dans les documents gardés d'un projet NEXUS (`data/projets/<id>/documents/`).
 * Ne touche jamais aux fichiers source du projet.
 */
export async function saveApercuToProject(id, project) {
  if (!project?.id) throw bad('Projet requis pour enregistrer cet aperçu.');
  const { meta, buffer } = await readApercuBuffer(id);
  const dir = path.join(projectDataDir(project.id), 'documents');
  await fs.mkdir(dir, { recursive: true });
  const date = new Date().toISOString().slice(0, 10);
  const slug = sanitizeSlug(meta.titre).slice(0, 48);
  const ext = meta.ext || '.txt';
  let name = `${date}_${slug}${ext}`;
  let target = path.join(dir, name);
  for (let i = 2; i <= 50; i++) {
    try {
      await fs.access(target);
      name = `${date}_${slug}-${i}${ext}`;
      target = path.join(dir, name);
    } catch {
      break;
    }
  }
  await writeBufferAtomic(target, buffer);

  const savedAt = new Date().toISOString();
  const record = { projectId: project.id, nom: name, le: savedAt };
  const updated = await serialized(async () => {
    const all = await readIndex();
    const item = all.find((x) => x.id === meta.id);
    if (!item) return meta;
    item.gardes = Array.isArray(item.gardes) ? item.gardes : [];
    item.gardes.unshift(record);
    item.epingle = true;
    if (!item.projectId) item.projectId = project.id;
    item.majLe = savedAt;
    await saveIndex(all);
    return sanitizeMeta(item);
  });
  emitChange({ type: 'updated', apercu: updated });
  return { apercu: updated, fichier: { nom: name, chemin: target, projectId: project.id, le: savedAt } };
}

/* ---------- Rendu HTML isolé (iframe sandbox="allow-scripts") ---------- */

/**
 * En-têtes de sécurité pour un visuel HTML servi dans l'iframe sandboxée.
 * - `connect-src 'none'` : interdit tout appel réseau (local ou Internet) depuis le visuel.
 * - `script-src 'self' 'unsafe-inline'` : autorise JS inline + /vendor/chart.umd.min.js et /vendor/mermaid.min.js.
 */
export const SANDBOX_HTML_CSP = [
  "default-src 'self' data: blob:",
  "script-src 'self' 'unsafe-inline'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob:",
  "font-src 'self' data:",
  "connect-src 'none'",
  "object-src 'none'",
  "base-uri 'self'",
  "frame-ancestors 'self'",
].join('; ');

/**
 * Prépare un document HTML pour l'affichage dans NEXUS (injection légère du thème clair/sombre
 * et écouteur postMessage, sans altérer les pages qui ont déjà leur propre style complet).
 */
export function renderHtmlForIframe(rawHtml, { theme = 'sombre' } = {}) {
  const cleanTheme = theme === 'clair' ? 'clair' : 'sombre';
  const html = String(rawHtml || '');
  const themeBridge = `<meta name="nexus-theme" content="${cleanTheme}"><style data-nexus-base>:root{color-scheme:${cleanTheme === 'clair' ? 'light' : 'dark'};}body{font-family:system-ui,-apple-system,Segoe UI,Roboto,sans-serif;}</style><script>(function(){var r=document.documentElement;r.dataset.nexusTheme=${JSON.stringify(cleanTheme)};window.addEventListener('message',function(e){if(!e.data||e.data.type!=='nexus-theme')return;var t=e.data.theme==='clair'?'clair':'sombre';r.dataset.nexusTheme=t;r.style.colorScheme=t==='clair'?'light':'dark';window.dispatchEvent(new CustomEvent('nexus-theme-change',{detail:{theme:t}}));});})();</script>`;

  if (/<head(\s[^>]*)?>/i.test(html)) {
    return html.replace(/<head(\s[^>]*)?>/i, (m) => `${m}\n${themeBridge}`);
  }
  if (/<html(\s[^>]*)?>/i.test(html)) {
    return html.replace(/<html(\s[^>]*)?>/i, (m) => `${m}\n<head><meta charset="utf-8">${themeBridge}</head>`);
  }
  return `<!doctype html><html lang="fr" data-nexus-theme="${cleanTheme}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">${themeBridge}</head><body>${html}</body></html>`;
}

/* ---------- Explorateur maison des projets (lecture seule) ---------- */

function fileCategory(ext) {
  const info = EXT_TO_FORMAT[ext];
  if (!info) return { format: 'other', viewable: false };
  return { format: info.format, viewable: true, mime: info.mime, binary: info.binary };
}

/**
 * Résout un chemin relatif dans un projet local en vérifiant qu'il reste strictement dedans
 * (même après résolution des liens symboliques) et qu'il n'est ni sensible ni privé.
 */
async function resolveProjectFileSafe(project, relPath, { forbiddenDirs = [], allowDir = false } = {}) {
  if (!project || !isLocalProject(project) || !project.path) {
    throw bad('L’explorateur maison ne marche que pour un projet de ce PC.');
  }
  const rawRel = String(relPath || '').replace(/\\/g, '/').replace(/^\/+/, '');
  if (rawRel.includes('\0') || rawRel.split('/').some((seg) => seg === '..')) {
    throw bad('Chemin refusé (traversée de répertoire interdite).', 403);
  }
  const rootReal = await fs.realpath(path.resolve(project.path)).catch(() => null);
  if (!rootReal) throw bad('Dossier du projet introuvable sur ce PC.', 404);

  const target = rawRel ? path.resolve(rootReal, rawRel) : rootReal;
  if (!isInsideDir(rootReal, target)) throw bad('Chemin hors du dossier du projet.', 403);
  if (rawRel && (isSensitivePath(rawRel) || isForbiddenContextPath(target) || isPrivateImagePath(target, forbiddenDirs))) {
    throw bad('Accès refusé (fichier sensible ou dossier privé).', 403);
  }

  let st;
  try {
    st = await fs.lstat(target);
  } catch {
    throw bad('Fichier ou dossier introuvable.', 404);
  }
  const real = await fs.realpath(target).catch(() => null);
  if (!real || !isInsideDir(rootReal, real)) {
    throw bad('Lien symbolique hors du dossier du projet refusé.', 403);
  }
  if (isForbiddenContextPath(real) || isPrivateImagePath(real, forbiddenDirs)) {
    throw bad('Accès refusé (fichier sensible ou dossier privé).', 403);
  }
  if (!allowDir && st.isDirectory()) throw bad('Ce chemin est un dossier, pas un fichier.');
  const realStat = st.isSymbolicLink() ? await fs.stat(real) : st;
  return { rootReal, target: real, rel: path.relative(rootReal, real).replace(/\\/g, '/'), stat: realStat };
}

/**
 * Liste les entrées d'un dossier du projet (explorateur maison en lecture seule).
 */
export async function listProjectDir(project, relDir = '', { forbiddenDirs = [] } = {}) {
  const { target, rel, stat } = await resolveProjectFileSafe(project, relDir, { forbiddenDirs, allowDir: true });
  if (!stat.isDirectory()) throw bad('Le chemin demandé n’est pas un dossier.');
  const dirents = await fs.readdir(target, { withFileTypes: true });
  const entries = [];
  for (const d of dirents) {
    const childRel = rel ? `${rel}/${d.name}` : d.name;
    const childFull = path.join(target, d.name);
    if (isSensitivePath(childRel) || isForbiddenContextPath(childFull) || isPrivateImagePath(childFull, forbiddenDirs)) {
      continue;
    }
    if (d.isDirectory()) {
      entries.push({ nom: d.name, chemin: childRel, type: 'dossier' });
    } else if (d.isFile()) {
      const ext = path.extname(d.name).toLowerCase();
      const cat = fileCategory(ext);
      const fst = await fs.stat(childFull).catch(() => null);
      entries.push({
        nom: d.name,
        chemin: childRel,
        type: 'fichier',
        ext,
        format: cat.format,
        visualisable: cat.viewable,
        taille: fst?.size || 0,
        modifieLe: fst?.mtime?.toISOString() || '',
      });
    }
    if (entries.length >= MAX_DIR_ENTRIES) break;
  }
  entries.sort((a, b) => {
    if (a.type !== b.type) return a.type === 'dossier' ? -1 : 1;
    return a.nom.localeCompare(b.nom, 'fr', { sensitivity: 'base' });
  });
  const parent = rel ? rel.split('/').slice(0, -1).join('/') : null;
  return { dossier: rel, parent, tronque: dirents.length > MAX_DIR_ENTRIES, entrees: entries };
}

/**
 * Lit un fichier visualisable d'un projet local (pour l'explorateur maison).
 */
export async function readProjectDoc(project, relPath, { forbiddenDirs = [] } = {}) {
  if (!String(relPath || '').trim()) throw bad('Chemin du fichier requis.');
  const { target, rel, stat } = await resolveProjectFileSafe(project, relPath, { forbiddenDirs, allowDir: false });
  const ext = path.extname(target).toLowerCase();
  const cat = fileCategory(ext);
  if (!cat.viewable) {
    throw bad(`Format « ${ext || 'sans extension'} » non visualisable directement dans NEXUS.`, 415);
  }
  const maxBytes = cat.binary ? MAX_BINARY_BYTES : MAX_TEXT_BYTES;
  if (stat.size > maxBytes) {
    throw bad(`Fichier trop volumineux pour l’aperçu (${Math.round(stat.size / 1024)} Ko ; limite : ${Math.round(maxBytes / 1048576)} Mo).`, 413);
  }
  const buffer = await fs.readFile(target);
  return {
    nom: path.basename(target),
    chemin: rel,
    ext,
    format: cat.format,
    mime: cat.mime,
    binary: cat.binary,
    taille: buffer.length,
    modifieLe: stat.mtime.toISOString(),
    buffer,
    contenu: cat.binary ? null : buffer.toString('utf8'),
  };
}

/**
 * Crée un Aperçu NEXUS à partir d'un fichier du projet (pour l'ouvrir d'un clic dans l'Atelier T3).
 */
export async function createApercuFromProjectFile(project, relPath, { titre = '', auteur = 'Toi', forbiddenDirs = [] } = {}) {
  const doc = await readProjectDoc(project, relPath, { forbiddenDirs });
  const cleanTitle = String(titre || '').trim() || doc.nom;
  return createApercu({
    titre: cleanTitle,
    format: doc.format,
    ...(doc.binary ? { contenuB64: doc.buffer.toString('base64') } : { contenu: doc.contenu }),
    projectId: project.id,
    auteur,
    resume: `Fichier du projet : ${doc.chemin}`,
    sourcePath: doc.chemin,
    forbiddenDirs,
  });
}

/**
 * Liste les documents associés à un projet dans NEXUS :
 * - les aperçus rattachés à ce projet,
 * - les documents enregistrés dans `data/projets/<id>/documents/`.
 */
export async function listProjectDocuments(project) {
  assertSafeId(project?.id);
  const { apercus } = await listApercus({ projectId: project.id, limit: 100 });
  const docsDir = path.join(projectDataDir(project.id), 'documents');
  const enregistres = [];
  try {
    const entries = await fs.readdir(docsDir, { withFileTypes: true });
    for (const d of entries) {
      if (!d.isFile()) continue;
      const ext = path.extname(d.name).toLowerCase();
      const cat = fileCategory(ext);
      const st = await fs.stat(path.join(docsDir, d.name)).catch(() => null);
      if (!st) continue;
      enregistres.push({
        nom: d.name,
        ext,
        format: cat.format,
        visualisable: cat.viewable,
        taille: st.size,
        modifieLe: st.mtime.toISOString(),
      });
    }
    enregistres.sort((a, b) => b.modifieLe.localeCompare(a.modifieLe));
  } catch (err) {
    if (err?.code !== 'ENOENT') throw err;
  }
  return { apercus, enregistres };
}

/**
 * Lit un document enregistré dans `data/projets/<id>/documents/<nom>`.
 */
export async function readProjectSavedDoc(project, filename) {
  assertSafeId(project?.id);
  const name = String(filename || '').trim();
  if (!name || name.includes('/') || name.includes('\\') || name.includes('..') || name.includes('\0')) {
    throw bad('Nom de document invalide.');
  }
  const full = path.join(projectDataDir(project.id), 'documents', name);
  let st;
  try {
    st = await fs.stat(full);
  } catch {
    throw bad('Document enregistré introuvable.', 404);
  }
  if (!st.isFile()) throw bad('Document introuvable.', 404);
  const ext = path.extname(name).toLowerCase();
  const cat = fileCategory(ext);
  if (!cat.viewable) throw bad('Format non visualisable.', 415);
  const buffer = await fs.readFile(full);
  return {
    nom: name,
    ext,
    format: cat.format,
    mime: cat.mime,
    binary: cat.binary,
    taille: buffer.length,
    modifieLe: st.mtime.toISOString(),
    buffer,
    contenu: cat.binary ? null : buffer.toString('utf8'),
  };
}
