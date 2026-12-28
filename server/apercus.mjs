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
import { cleanOrigin, cleanZone, familyId, nextDate, prepareVersion, rotation } from './livrables.mjs';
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
    if (!Array.isArray(parsed)) throw bad('Index des livrables illisible. Aucune modification effectuée.', 500);
    return parsed;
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

const newNoteId = () => 'n-' + crypto.randomBytes(8).toString('hex');

function sanitizeMeta(item) {
  return {
    id: item.id,
    documentId: familyId(item),
    revision: item.revision || 1,
    parentId: item.parentId || '',
    fingerprint: item.fingerprint || '',
    origin: item.origin || { kind: 'manual' },
    valide: Boolean(item.valide),
    valideLe: item.valideLe || '',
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
export async function listApercus({
  projectId = '', onlyPinned = false, search = '', limit = 100, offset = 0, threadId = '',
  environmentId = '', kind = '', documentId = '', filter = '', latest = false, compact = false,
} = {}) {
  const all = await readIndex();
  const q = String(search || '').trim().toLowerCase();
  const pid = String(projectId || '').trim();
  const versions = new Map(), selected = new Set();
  for (const it of all) versions.set(familyId(it), (versions.get(familyId(it)) || 0) + 1);
  let scopedUnread = 0;
  const filtered = all.filter((it) => {
    if (pid && it.projectId !== pid) return false;
    if (threadId && it.origin?.threadId !== threadId) return false;
    if (environmentId && it.origin?.environmentId !== environmentId) return false;
    if (kind && it.origin?.kind !== kind) return false;
    if (documentId && familyId(it) !== documentId) return false;
    if (filter === 'none' && it.projectId) return false;
    if (!it.lu) scopedUnread++;
    if ((onlyPinned || filter === 'pinned') && !it.epingle) return false;
    if (filter === 'unread' && it.lu) return false;
    if (filter === 'approved' && !it.valide) return false;
    if (filter === 'review' && !it.notes?.some(n => n.statut !== 'traitee')) return false;
    if (q) {
      const hay = [it.titre, it.resume, it.auteur, it.sourcePath, it.origin?.threadId].join(' ').toLowerCase();
      if (!hay.includes(q)) return false;
    }
    if (latest && selected.has(familyId(it))) return false;
    selected.add(familyId(it));
    return true;
  });
  const max = Math.min(200, Math.max(1, Math.trunc(Number(limit)) || 100));
  const start = Math.max(0, Math.trunc(Number(offset)) || 0);
  const unreadCount = all.filter(x => !x.lu).length;
  return {
    apercus: filtered.slice(start, start + max).map(it => {
      const m = sanitizeMeta(it);
      m.versions = versions.get(m.documentId);
      if (compact) {
        m.nbNotes = m.notes.length;
        m.ouvertes = m.notes.filter(n => n.statut !== 'traitee').length;
        delete m.notes;
        delete m.gardes;
      }
      return m;
    }),
    total: all.length,
    resultats: filtered.length,
    suite: filtered.length > start + max ? start + max : null,
    nonLus: unreadCount,
    nonLusProjet: pid ? all.filter(x => !x.lu && x.projectId === pid).length : unreadCount,
    nonLusSelection: scopedUnread,
  };
}

// Le client 1.29 accuse réception après affichage. Les anciens clients ?lu=1
// restent compatibles, sans jamais marquer lu un contenu introuvable.
export async function getApercu(id, { includeContent = true, markRead = false } = {}) {
  const safeId = assertSafeApercuId(id);
  const item = (await readIndex()).find(x => x.id === safeId);
  if (!item) throw bad('Aperçu introuvable.', 404);
  let meta = sanitizeMeta(item);
  let contenu;
  try {
    if (includeContent && meta.format !== 'image') contenu = await fs.readFile(contentPath(meta), 'utf8');
    else if (markRead) await fs.access(contentPath(meta));
  } catch (err) {
    if (err?.code === 'ENOENT') throw bad('Fichier de contenu introuvable pour cet aperçu.', 404);
    throw err;
  }
  if (markRead && !meta.lu) meta = await updateApercu(safeId, { lu: true });
  return contenu === undefined ? meta : { ...meta, contenu };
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
  parentId = '',
  origin = null,
  reporterNotes = true,
  gardes = [],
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
  let cleanSource = String(sourcePath || '').trim();
  if (origin?.kind === 'file' && cleanSource.length > 4096) throw bad('Chemin du fichier trop long.');
  cleanSource = cleanSource.slice(0, origin?.kind === 'file' ? 4096 : 260);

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
    info = normalizeFormat(format, cleanSource);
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
    origin: cleanOrigin(origin),
    fingerprint: crypto.createHash('sha256').update(buf).digest('hex'),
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
    gardes,
    notes: [],
  });

  return serialized(async () => {
    const all = await readIndex();
    const previous = prepareVersion(all, item, {
      parentId: parentId ? assertSafeApercuId(parentId) : '',
      reporterNotes,
      texte: info.binary ? '' : buf.toString('utf8'),
      newNoteId,
    });
    if (previous) return { ...sanitizeMeta(previous), existant: true };
    await writeBufferAtomic(contentPath(item), buf);
    const { kept, removed } = rotation([item, ...all], MAX_UNPINNED_APERCUS);
    try {
      await saveIndex(kept);
    } catch (err) {
      await fs.rm(contentPath(item), { force: true }).catch(() => {});
      throw err;
    }
    for (const old of removed) {
      await fs.rm(contentPath(old), { force: true }).catch(() => {});
      emitChange({ type: 'deleted', id: old.id });
    }
    emitChange({ type: 'created', apercu: item });
    return item;
  });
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
    const changed = [];
    const family = all.filter(x => familyId(x) === familyId(item));
    if (patch.version !== undefined && patch.version !== (item.majLe || item.creeLe)) {
      throw bad('Le document a changé dans une autre fenêtre. Rouvre-le.', 409);
    }
    if (patch.projectId !== undefined && item.projectId !== patch.projectId) {
      if (family.some(x => x.lieAuCoffre || (x.projectId && (x.origin?.threadId || x.origin?.kind === 'file' || x.origin?.runId)))) {
        throw bad('Ce livrable reste associé à sa source et à son projet.', 409);
      }
      const target = patch.projectId ? assertSafeId(String(patch.projectId)) : '';
      for (const other of family) {
        other.projectId = target;
        if (other !== item) changed.push(other);
      }
    }
    if (patch.valide !== undefined) {
      if (typeof patch.valide !== 'boolean') throw bad('Choix de validation invalide.');
      if (patch.referenceId !== undefined && patch.referenceId !== (family.find(x => x.valide)?.id || '')) {
        throw bad('La version validée a changé ailleurs. Vérifie la référence avant de confirmer.', 409);
      }
      if (patch.valide) {
        for (const other of family) {
          if (other === item || !other.valide) continue;
          other.valide = false;
          other.valideLe = '';
          changed.push(other);
        }
      }
      item.valide = patch.valide;
      item.valideLe = item.valide ? nextDate(item) : '';
    }
    const related = new Set(changed);
    for (const other of related) other.majLe = nextDate(other);
    // L'accusé de lecture ne rend pas périmé un formulaire d'annotation ou d'archivage.
    if (Object.keys(patch).some(k => k !== 'lu' && k !== 'version')) item.majLe = nextDate(item);
    await saveIndex(all);
    for (const other of related) emitChange({ type: 'updated', apercu: sanitizeMeta(other) });
    return sanitizeMeta(item);
  });
  emitChange({ type: 'updated', apercu: updated });
  return updated;
}

/**
 * Supprime un aperçu et son fichier de contenu.
 */
export async function deleteApercu(id, version = null) {
  const safeId = assertSafeApercuId(id);
  const removed = await serialized(async () => {
    const all = await readIndex();
    const idx = all.findIndex((x) => x.id === safeId);
    if (idx === -1) throw bad('Aperçu introuvable.', 404);
    if (version != null && version !== (all[idx].majLe || all[idx].creeLe)) throw bad('Cette version a changé. Vérifie le document avant de le supprimer.', 409);
    if (all[idx].lieAuCoffre) throw bad('La note du coffre référence cet original. Il doit être conservé.', 409);
    if (all[idx].valide) throw bad('Retire la validation avant de supprimer cette version.', 409);
    if (all.some(x => x.parentId === safeId)) throw bad('Cette version est la source d’une autre version. Elle est conservée.', 409);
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
export async function addApercuNote(id, { texte = '', extrait = '', auteur = 'Toi', zone = null } = {}) {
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
      id: newNoteId(),
      statut: 'ouverte',
      ...(zone ? { zone: cleanZone(zone) } : {}),
      texte: cleanText,
      extrait: cleanExcerpt,
      auteur: cleanAuthor,
      le: nextDate(item),
    };
    item.notes.unshift(note);
    item.majLe = note.le;
    await saveIndex(all);
    return { apercu: sanitizeMeta(item), note };
  });
  emitChange({ type: 'note', apercu: result.apercu, note: result.note });
  return result;
}

/** Changer le statut ou replacer une annotation sur la révision ouverte. */
export async function updateApercuNote(id, noteId, patch = {}) {
  const safeId = assertSafeApercuId(id);
  if (!NOTE_ID_RE.test(noteId)) throw bad('Identifiant de note invalide.');
  const updated = await serialized(async () => {
    const all = await readIndex();
    const item = all.find(x => x.id === safeId);
    const note = item?.notes?.find(n => n.id === noteId);
    if (!note) throw bad('Annotation introuvable.', 404);
    if (patch.version !== undefined && patch.version !== (item.majLe || item.creeLe)) {
      throw bad('Les annotations ont changé. Vérifie la liste avant de réessayer.', 409);
    }
    if (patch.statut !== undefined) {
      if (!['ouverte', 'traitee'].includes(patch.statut)) throw bad('Statut de la remarque invalide.');
      note.statut = patch.statut;
    }
    if (patch.zone !== undefined || patch.extrait !== undefined) {
      note.zone = cleanZone(patch.zone);
      note.extrait = String(patch.extrait || '').trim().slice(0, 600);
      if (!note.zone && !note.extrait) throw bad('Sélectionne un nouvel extrait ou une zone.');
      note.aReplacer = false;
    }
    if (patch.texte !== undefined) {
      const t = String(patch.texte).trim();
      if (!t || t.length > MAX_NOTE_CHARS) throw bad('Texte manquant ou trop long.');
      note.texte = t;
    }
    note.modifieLe = item.majLe = nextDate(item);
    await saveIndex(all);
    return sanitizeMeta(item);
  });
  emitChange({ type: 'updated', apercu: updated });
  return updated;
}

/**
 * Supprime une annotation d'un aperçu.
 */
export async function deleteApercuNote(id, noteId, version = null) {
  const safeId = assertSafeApercuId(id);
  const cleanNoteId = String(noteId || '').trim();
  if (!NOTE_ID_RE.test(cleanNoteId)) throw bad('Identifiant de note invalide.');
  const updated = await serialized(async () => {
    const all = await readIndex();
    const item = all.find((x) => x.id === safeId);
    if (!item) throw bad('Aperçu introuvable.', 404);
    const notes = Array.isArray(item.notes) ? item.notes : [];
    if (version != null && version !== (item.majLe || item.creeLe)) throw bad('Les annotations ont changé. Vérifie-les avant la suppression.', 409);
    const next = notes.filter((n) => n.id !== cleanNoteId);
    if (next.length === notes.length) throw bad('Note introuvable.', 404);
    item.notes = next;
    item.majLe = nextDate(item);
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
  return serialized(async () => {
    const { meta, buffer } = await readApercuBuffer(id);
    const dir = path.join(projectDataDir(project.id), 'documents');
    await fs.mkdir(dir, { recursive: true });
    const date = new Date().toISOString().slice(0, 10);
    const slug = sanitizeSlug(meta.titre).slice(0, 48);
    const ext = meta.ext || '.txt';
    const all = await readIndex();
    const item = all.find(x => x.id === meta.id);
    if (!item) throw bad('Livrable introuvable.', 404);
    const savedAt = nextDate(item);
    // Création exclusive, même si deux utilisateurs ont choisi le même titre.
    let name, target;
    for (let i = 1; ; i++) {
      const suffix = i === 1 ? '' : '-' + (i <= 100 ? i : crypto.randomUUID());
      name = date + '_' + slug + suffix + ext;
      target = path.join(dir, name);
      try {
        await fs.writeFile(target, buffer, { flag: 'wx' });
        break;
      } catch (err) {
        if (err?.code !== 'EEXIST') throw err;
      }
    }
    const record = { projectId: project.id, nom: name, le: savedAt };
    item.gardes = [record, ...(item.gardes || [])];
    item.epingle = true;
    const related = [];
    if (!item.projectId) {
      for (const other of all) {
        if (familyId(other) !== familyId(item)) continue;
        other.projectId = project.id;
        other.majLe = nextDate(other);
        if (other !== item) related.push(other);
      }
    }
    item.majLe = savedAt;
    try {
      await saveIndex(all);
    } catch (err) {
      await fs.rm(target, { force: true }).catch(() => {});
      throw err;
    }
    const updated = sanitizeMeta(item);
    for (const other of related) emitChange({ type: 'updated', apercu: sanitizeMeta(other) });
    emitChange({ type: 'updated', apercu: updated });
    return { apercu: updated, fichier: { ...record, chemin: target } };
  });
}

/* ---------- Rendu HTML isolé (iframe sandbox="allow-scripts") ---------- */

/**
 * En-têtes de sécurité pour un visuel HTML servi dans l'iframe sandboxée.
 * - `sandbox` : l'isolement vaut aussi pour un lien direct ouvert dans un onglet. Sans lui, un HTML écrit par une IA
 *   tournerait avec l'identité de NEXUS et pourrait appeler toute son API.
 * - `connect-src 'none'` : interdit tout appel réseau (local ou Internet) depuis le visuel.
 * - `script-src 'self' 'unsafe-inline'` : autorise JS inline + /vendor/chart.umd.min.js et /vendor/mermaid.min.js.
 */
export const SANDBOX_HTML_CSP = [
  'sandbox allow-scripts allow-downloads allow-modals',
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
export async function createApercuFromProjectFile(project, relPath, { titre = '', auteur = 'Toi', forbiddenDirs = [], parentId = '', reporterNotes = true } = {}) {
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
    origin: { kind: 'file' },
    epingle: true,
    parentId,
    reporterNotes,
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
    st = await fs.lstat(full);
  } catch {
    throw bad('Document enregistré introuvable.', 404);
  }
  if (!st.isFile()) throw bad('Document introuvable.', 404);
  const root = await fs.realpath(projectDataDir(project.id));
  const real = await fs.realpath(full);
  if (!isInsideDir(root, real)) throw bad('Document hors du dossier de ce projet.', 403);
  const ext = path.extname(name).toLowerCase();
  const cat = fileCategory(ext);
  if (!cat.viewable) throw bad('Format non visualisable.', 415);
  if (st.size > (cat.binary ? MAX_BINARY_BYTES : MAX_TEXT_BYTES)) throw bad('Document trop volumineux.', 413);
  const buffer = await fs.readFile(real);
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

// Une copie inchangée retrouve ses versions et ses annotations, même s’il s’agit d’une image.
export async function openSavedLivrable(project, filename) {
  const doc = await readProjectSavedDoc(project, filename);
  const fingerprint = crypto.createHash('sha256').update(doc.buffer).digest('hex');
  // Les documents gardés avant la 1.29 n'ont pas d'empreinte : comparer alors leur contenu, sinon chaque ouverture les copie.
  for (const x of await readIndex()) {
    if (x.projectId !== project.id || (x.fingerprint && x.fingerprint !== fingerprint)
      || !x.gardes?.some(g => g.projectId === project.id && g.nom === doc.nom)) continue;
    const contenu = await fs.readFile(contentPath(x)).catch(() => null);
    if (contenu?.equals(doc.buffer)) return sanitizeMeta(x);
  }
  return createApercu({
    projectId: project.id, titre: doc.nom, format: doc.format, sourcePath: doc.nom,
    auteur: 'Toi', contenuB64: doc.buffer.toString('base64'), epingle: true,
    gardes: [{ projectId: project.id, nom: doc.nom, le: doc.modifieLe }],
  });
}
