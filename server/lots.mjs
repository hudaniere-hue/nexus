import fs from 'node:fs/promises';
import path from 'node:path';
import { execFile, spawn } from 'node:child_process';
import { getDataPaths } from './config.mjs';
import { getProjects, writeJsonAtomic, writeTextAtomic } from './store.mjs';
import { gdriveRoot } from './gdrive.mjs';
import { currentBy } from './client.mjs';
import { runPrivacyCheck } from './project-context.mjs';
import { createThread } from './threads.mjs';

/**
 * Registre des lots pour l'appli Gemini (vague 4 de l'audit, fiche C1).
 *
 * Un lot = un dossier de Google Drive (Mon Drive/NEXUS/lots/<ID>-<nom>) avec une consigne et, souvent,
 * des paquets d'images (`lot-01`, `lot-02`…). NEXUS n'envoie rien dans l'appli Gemini et ne l'automatise pas :
 * c'est toujours l'utilisateur qui envoie. Le registre (`data/lots.json`) dit seulement où en est chaque lot.
 * Rien n'est modifié dans Google Drive. Les réponses déposées sont rangées dans `data/lots/<ID>/`.
 *
 * Vague 5 (fiche C3) : trois contrôles à chaque dépôt (réponse coupée, images citées, confidentialité), et
 * « Faire vérifier par Claude » (une conversation ordinaire, la réponse en fichier joint).
 */

export const LOT_STATUSES = ['a-classer', 'prepare', 'envoye', 'recu', 'verifie', 'integre'];
export const IMAGE_RE = /\.(jpe?g|png|webp|tiff?|bmp)$/i;
const PACKET_RE = /^lot-\d+$/i;
const CONSIGNE_NAMES = ['consigne.md', 'prompt.md'];
export const ID_RE = /^[A-Za-z0-9][A-Za-z0-9_-]{0,39}$/;
const MAX_REPORT_CHARS = 2 * 1000 * 1000;

function httpError(status, message) {
  return Object.assign(new Error(message), { statusCode: status });
}

/** Racine des lots : `NEXUS_LOTS_ROOT`, sinon `<racine Drive de NEXUS>/lots`. */
export function lotsRoot() {
  return process.env.NEXUS_LOTS_ROOT || path.join(gdriveRoot(), 'lots');
}

const registryFile = () => path.join(getDataPaths().dataDir, 'lots.json');
const reportsDir = (id) => path.join(getDataPaths().dataDir, 'lots', id);

async function readRegistry() {
  try {
    const list = JSON.parse(await fs.readFile(registryFile(), 'utf8'));
    return Array.isArray(list) ? list : [];
  } catch (err) {
    if (err.code === 'ENOENT') return null;
    throw err;
  }
}

// Une seule écriture du registre à la fois.
let chain = Promise.resolve();
function locked(job) {
  const next = chain.then(job, job);
  chain = next.catch(() => {});
  return next;
}

async function rootAvailable() {
  return fs.stat(lotsRoot()).then((s) => s.isDirectory(), () => false);
}

/** Dossier d'un lot : un nom simple, directement sous la racine. */
function folderPath(name) {
  const clean = String(name || '').trim();
  if (!clean || clean !== path.basename(clean) || clean.startsWith('.') || /[<>:"|?*]/.test(clean)) throw httpError(400, 'Dossier de lot invalide : donne le nom d’un dossier placé directement sous la racine des lots.');
  const root = path.resolve(lotsRoot());
  const full = path.resolve(root, clean);
  if (path.dirname(full) !== root) throw httpError(400, 'Dossier de lot refusé : hors de la racine des lots.');
  return full;
}

/** Identifiant tiré du nom du dossier : « MA1-mars-1737-1746 » → « MA1 ». */
export function lotIdFromFolder(name) {
  const head = String(name || '').split('-')[0].replace(/[^A-Za-z0-9_]/g, '');
  return head || String(name || '').replace(/[^A-Za-z0-9_-]/g, '').slice(0, 40);
}

function titleFromFolder(name) {
  const rest = String(name || '').split('-').slice(1).join(' ').trim();
  return rest ? rest.charAt(0).toUpperCase() + rest.slice(1) : String(name || '');
}

/** Compte les images et les paquets d'un dossier de lot, repère la consigne. Lecture seule. */
export async function inspectLotFolder(full) {
  const entries = await fs.readdir(full, { withFileTypes: true }).catch(() => null);
  if (!entries) return { exists: false, images: 0, packets: 0, packetNames: [], consigne: '', kind: 'texte' };
  let images = entries.filter((e) => e.isFile() && IMAGE_RE.test(e.name)).length;
  const packetNames = [];
  for (const e of entries.filter((x) => x.isDirectory() && PACKET_RE.test(x.name)).sort((x, y) => x.name.localeCompare(y.name, 'fr', { numeric: true }))) {
    const inside = await fs.readdir(path.join(full, e.name)).catch(() => []);
    const n = inside.filter((f) => IMAGE_RE.test(f)).length;
    images += n;
    packetNames.push({ name: e.name, images: n });
  }
  const consigne = CONSIGNE_NAMES.find((n) => entries.some((e) => e.isFile() && e.name.toLowerCase() === n)) || '';
  return { exists: true, images, packets: packetNames.length, packetNames, consigne, kind: images > 0 ? 'images' : 'texte' };
}

function publicLot(lot) {
  return { ...lot };
}

function counts(lots) {
  const out = { tous: lots.length };
  for (const s of LOT_STATUSES) out[s] = lots.filter((l) => l.status === s).length;
  return out;
}

/** Registre tel qu'il est, sans relire Google Drive (pour l'accueil). */
export async function registeredLots() {
  return (await readRegistry()) || [];
}

/** Liste des lots. Au tout premier appel (pas encore de registre), les dossiers existants sont inscrits « à classer ». */
export async function listLots() {
  const available = await rootAvailable();
  let lots = await readRegistry();
  if (lots === null) lots = available ? (await scanLots()).lots : [];
  return { root: lotsRoot(), available, lots: lots.map(publicLot), counts: counts(lots), statuses: LOT_STATUSES };
}

/**
 * Relit la racine : inscrit les dossiers inconnus à l'état « à classer », rafraîchit le nombre d'images et de
 * paquets des lots connus. Ne modifie rien dans Google Drive.
 */
export function scanLots() {
  return locked(async () => {
    if (!(await rootAvailable())) throw httpError(409, `Dossier des lots introuvable (${lotsRoot()}) : Google Drive pour ordinateur est-il lancé ?`);
    const lots = (await readRegistry()) || [];
    const dirs = (await fs.readdir(lotsRoot(), { withFileTypes: true })).filter((e) => e.isDirectory() && !e.name.startsWith('.'));
    const now = new Date().toISOString();
    let added = 0;
    for (const d of dirs.sort((x, y) => x.name.localeCompare(y.name, 'fr', { numeric: true }))) {
      const full = path.join(lotsRoot(), d.name);
      const info = await inspectLotFolder(full);
      let lot = lots.find((l) => l.folderName === d.name);
      if (!lot) {
        let id = lotIdFromFolder(d.name);
        if (!ID_RE.test(id) || lots.some((l) => l.id === id)) id = d.name.replace(/[^A-Za-z0-9_-]/g, '').slice(0, 40);
        if (!ID_RE.test(id) || lots.some((l) => l.id === id)) continue;
        lot = { id, projectId: '', title: titleFromFolder(d.name), folder: full, folderName: d.name, leadId: '', packetsSent: [], status: 'a-classer', history: [{ status: 'a-classer', at: now, by: 'nexus' }], reportPath: '', notes: '', createdAt: now, updatedAt: now };
        lots.push(lot);
        added += 1;
      }
      Object.assign(lot, { folder: full, kind: info.kind, images: info.images, packets: info.packets, packetImages: info.packetNames.map((p) => p.images), consigne: info.consigne, missing: false });
    }
    for (const lot of lots) if (!dirs.some((d) => d.name === lot.folderName)) lot.missing = true;
    await writeJsonAtomic(registryFile(), lots);
    return { added, lots, counts: counts(lots) };
  });
}

async function mutate(id, fn) {
  return locked(async () => {
    const lots = (await readRegistry()) || [];
    const lot = lots.find((l) => l.id === id);
    if (!lot) throw httpError(404, 'Lot introuvable.');
    await fn(lot, lots);
    lot.updatedAt = new Date().toISOString();
    await writeJsonAtomic(registryFile(), lots);
    return publicLot(lot);
  });
}

function setStatus(lot, status) {
  if (!LOT_STATUSES.includes(status)) throw httpError(400, `État de lot inconnu. États possibles : ${LOT_STATUSES.join(', ')}.`);
  if (lot.status === status) return;
  lot.status = status;
  lot.history = [...(lot.history || []), { status, at: new Date().toISOString(), by: currentBy() || 'utilisateur' }].slice(-60);
}

async function projectOrThrow(projectId) {
  if (!projectId) return '';
  const p = (await getProjects()).find((x) => x.id === projectId);
  if (!p) throw httpError(400, 'Projet introuvable.');
  return p.id;
}

/** Inscription d'un lot (par Claude Code quand il le prépare, ou à la main). */
export async function registerLot(body = {}, { prep = null } = {}) {
  const folderName = String(body.folder || '').trim();
  const full = folderPath(folderName);
  const info = await inspectLotFolder(full);
  if (!info.exists) throw httpError(400, `Dossier introuvable sous la racine des lots : ${folderName}`);
  const id = String(body.id || lotIdFromFolder(folderName)).trim();
  if (!ID_RE.test(id)) throw httpError(400, 'Identifiant de lot invalide (lettres, chiffres, tiret ; 40 caractères au plus).');
  const status = body.status || 'prepare';
  if (!LOT_STATUSES.includes(status)) throw httpError(400, `État de lot inconnu. États possibles : ${LOT_STATUSES.join(', ')}.`);
  const projectId = await projectOrThrow(String(body.projectId || ''));
  return locked(async () => {
    const lots = (await readRegistry()) || [];
    if (lots.some((l) => l.id === id)) throw httpError(409, `Le lot « ${id} » est déjà inscrit.`);
    if (lots.some((l) => l.folderName === folderName)) throw httpError(409, 'Ce dossier est déjà inscrit comme lot.');
    const now = new Date().toISOString();
    const lot = {
      id, projectId, title: String(body.title || titleFromFolder(folderName)).slice(0, 160), folder: full, folderName,
      kind: info.kind, images: info.images, packets: info.packets, packetImages: info.packetNames.map((p) => p.images), consigne: info.consigne, missing: false,
      leadId: String(body.leadId || '').slice(0, 200), packetsSent: [], status,
      history: [{ status, at: now, by: currentBy() || 'utilisateur' }], reportPath: '', notes: String(body.notes || '').slice(0, 4000), createdAt: now, updatedAt: now,
      // Lot préparé par NEXUS (version 1.8.0, C2) : les champs de la consigne, proposés pour le lot suivant du projet.
      // (jamais depuis le corps d'une requête : seulement par prepareLot, voir lot-prep.mjs).
      ...(prep && typeof prep === 'object' ? { prep } : {}),
    };
    lots.push(lot);
    await writeJsonAtomic(registryFile(), lots);
    return publicLot(lot);
  });
}

/** État, paquets envoyés, notes, titre, projet, piste liée. Chaque changement d'état est tracé. */
export async function updateLot(id, body = {}) {
  const projectId = body.projectId !== undefined ? await projectOrThrow(String(body.projectId || '')) : undefined;
  return mutate(id, (lot) => {
    if (body.packetsSent !== undefined) {
      if (!Array.isArray(body.packetsSent)) throw httpError(400, 'Paquets envoyés : une liste de numéros est attendue.');
      const max = Math.max(1, Number(lot.packets) || 1);
      lot.packetsSent = [...new Set(body.packetsSent.map(Number).filter((n) => Number.isInteger(n) && n >= 1 && n <= max))].sort((a, b) => a - b);
    }
    if (body.title !== undefined) lot.title = String(body.title).slice(0, 160);
    if (body.notes !== undefined) lot.notes = String(body.notes).slice(0, 4000);
    if (body.leadId !== undefined) lot.leadId = String(body.leadId).slice(0, 200);
    if (projectId !== undefined) lot.projectId = projectId;
    if (body.status !== undefined) setStatus(lot, String(body.status));
  });
}

async function lotOrThrow(id) {
  const lot = ((await readRegistry()) || []).find((l) => l.id === id);
  if (!lot) throw httpError(404, 'Lot introuvable.');
  // Le dossier est recalculé depuis son nom : jamais un chemin lu tel quel dans le registre.
  return { ...lot, folder: folderPath(lot.folderName) };
}

/** Texte de la consigne du lot, pour « Copier la consigne ». */
export async function lotConsigne(id) {
  const lot = await lotOrThrow(id);
  const info = await inspectLotFolder(lot.folder);
  if (!info.exists) throw httpError(409, 'Dossier du lot introuvable : Google Drive pour ordinateur est-il lancé ?');
  if (!info.consigne) throw httpError(404, 'Ce lot n’a pas de consigne (ni consigne.md ni prompt.md dans son dossier).');
  const text = await fs.readFile(path.join(lot.folder, info.consigne), 'utf8');
  return { file: info.consigne, text };
}

let opener = (folder) => {
  const child = spawn('explorer.exe', [folder], { detached: true, stdio: 'ignore', windowsHide: false });
  child.on('error', () => {});
  child.unref();
};
/** Tests seulement : remplace l'ouverture de l'Explorateur. */
export function setLotOpenerForTests(fn) {
  opener = fn || opener;
}

/** Ouvre le dossier du lot (ou d'un paquet précis) dans l'Explorateur de ce PC. */
export async function openLotFolder(id, { local, paquet = 0 } = {}) {
  if (!local) throw httpError(403, 'Ouvrir le dossier ne marche que sur ce PC (pas depuis le téléphone ni par Tailscale).');
  const lot = await lotOrThrow(id);
  const info = await inspectLotFolder(lot.folder);
  if (!info.exists) throw httpError(409, 'Dossier du lot introuvable : Google Drive pour ordinateur est-il lancé ?');
  let target = lot.folder;
  const num = Number(paquet) || 0;
  if (num >= 1 && info.packetNames.length) {
    const pkt = info.packetNames[num - 1];
    if (!pkt) throw httpError(404, `Paquet ${num} introuvable dans ce lot.`);
    target = path.join(lot.folder, pkt.name);
  }
  opener(target);
  return { opened: target };
}

/** Place une liste de fichiers réels dans le presse-papiers Windows (format CF_HDROP, collable par Ctrl+V). */
let clipboardFilesImpl = (files) => new Promise((resolve, reject) => {
  if (process.platform !== 'win32') {
    reject(httpError(501, 'Copier des fichiers dans le presse-papiers ne marche que sous Windows.'));
    return;
  }
  const ps = [
    '$ErrorActionPreference = "Stop"',
    'Add-Type -AssemblyName System.Windows.Forms',
    '$items = $env:NEXUS_CLIP_FILES | ConvertFrom-Json',
    'Remove-Item Env:NEXUS_CLIP_FILES -ErrorAction SilentlyContinue',
    '$col = New-Object System.Collections.Specialized.StringCollection',
    'foreach ($f in @($items)) { [void]$col.Add([string]$f) }',
    '[System.Windows.Forms.Clipboard]::SetFileDropList($col)',
  ].join('; ');
  execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-STA', '-Command', ps], {
    env: { ...process.env, NEXUS_CLIP_FILES: JSON.stringify(files) },
    windowsHide: true,
    timeout: 10000,
  }, (err, _stdout, stderr) => {
    if (err) reject(httpError(500, `Impossible de copier dans le presse-papiers Windows : ${String(stderr || err.message).trim()}`));
    else resolve();
  });
});

/** Tests seulement : remplace la copie de fichiers dans le presse-papiers. */
export function setLotClipboardForTests(fn) {
  clipboardFilesImpl = fn || clipboardFilesImpl;
}

/** Détail d'un lot pour le panneau Aperçu : métadonnées, consigne lue et liste exacte des paquets. */
export async function lotDetail(id) {
  const lot = await lotOrThrow(id);
  const info = await inspectLotFolder(lot.folder);
  let consigneText = '';
  if (info.exists && info.consigne) {
    consigneText = await fs.readFile(path.join(lot.folder, info.consigne), 'utf8').catch(() => '');
  }
  const packets = info.packetNames.length
    ? info.packetNames.map((p, idx) => ({ numero: idx + 1, nom: p.name, images: p.images }))
    : (info.images > 0 ? [{ numero: 1, nom: 'Dossier du lot', images: info.images }] : []);
  return {
    lot,
    exists: info.exists,
    consigneFile: info.consigne,
    consigne: consigneText,
    packets,
  };
}

/**
 * Copie les fichiers images d'un paquet (ou de la racine du lot s'il n'y a pas de sous-dossiers)
 * dans le presse-papiers Windows (format CF_HDROP : prêt pour Ctrl+V dans l'appli Gemini).
 */
export async function copyLotPacketImages(id, { local, paquet = 1 } = {}) {
  if (!local) throw httpError(403, 'Copier les images dans le presse-papiers ne marche que sur ce PC (pas par Tailscale).');
  const lot = await lotOrThrow(id);
  const info = await inspectLotFolder(lot.folder);
  if (!info.exists) throw httpError(409, 'Dossier du lot introuvable : Google Drive pour ordinateur est-il lancé ?');

  let dir = lot.folder;
  let nom = 'Dossier du lot';
  const num = Math.max(1, Number(paquet) || 1);
  if (info.packetNames.length) {
    const pkt = info.packetNames[num - 1];
    if (!pkt) throw httpError(404, `Paquet ${num} introuvable dans ce lot.`);
    dir = path.join(lot.folder, pkt.name);
    nom = pkt.name;
  }
  const names = (await fs.readdir(dir).catch(() => []))
    .filter((f) => IMAGE_RE.test(f))
    .sort((a, b) => a.localeCompare(b, 'fr', { numeric: true }));
  if (!names.length) throw httpError(404, `Aucune image trouvée dans « ${nom} ».`);

  const files = names.map((f) => path.join(dir, f));
  await clipboardFilesImpl(files);
  return { copied: files.length, paquet: num, nom, files: names };
}

/**
 * Dépose la réponse de Gemini pour ce lot : rangée dans `data/lots/<ID>/<date>_<ID>-rapport.md` (un second dépôt
 * ne remplace pas le premier : suffixe -2, -3…), puis le lot passe à « réponse reçue ».
 */
export async function saveLotReport(id, body = {}) {
  const text = String(body.text || '');
  if (!text.trim()) throw httpError(400, 'Réponse vide : colle le texte ou dépose le fichier de réponse.');
  if (text.length > MAX_REPORT_CHARS) throw httpError(400, 'Réponse trop longue (2 millions de caractères au plus).');
  await lotOrThrow(id);
  const dir = reportsDir(id);
  await fs.mkdir(dir, { recursive: true });
  const day = new Date().toISOString().slice(0, 10);
  let file = '';
  for (let n = 1; n < 100 && !file; n++) {
    const name = `${day}_${id}-rapport${n > 1 ? `-${n}` : ''}.md`;
    if (!(await fs.stat(path.join(dir, name)).then(() => true, () => false))) file = path.join(dir, name);
  }
  if (!file) throw httpError(409, 'Trop de rapports déposés aujourd’hui pour ce lot.');
  await writeTextAtomic(file, text.endsWith('\n') ? text : `${text}\n`);
  // Contrôles à la réception (C3) : ils préviennent, la réponse est rangée dans tous les cas.
  const controles = await checkLotReport(await lotOrThrow(id), text).catch((err) => [{ id: 'erreur', label: 'Contrôles', etat: 'info', detail: `Contrôles impossibles : ${err.message}` }]);
  const lot = await mutate(id, (l) => {
    l.reportPath = file;
    l.reports = [...(l.reports || []), { path: file, at: new Date().toISOString(), chars: text.length, controles: briefChecks(controles) }].slice(-20);
    if (['a-classer', 'prepare', 'envoye'].includes(l.status)) setStatus(l, 'recu');
  });
  return { lot, file, controles };
}

/* ---------- Vague 5 de l'audit (fiche C3) : contrôles à la réception, « Faire vérifier par Claude » ---------- */

const CITED_IMAGE_RE = /[A-Za-z0-9_][A-Za-z0-9_.()-]{0,100}\.(?:jpe?g|png|webp|tiff?|bmp)\b/gi;
const CITED_NUMBER_RE = /\b(?:images?|vues?|img|photos?)\s*(?:n[°o]\.?\s*)?(\d{1,4})\b/gi;
const VERIFY_EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max'];
/** Le contrôle de confidentialité lit au plus ce nombre de caractères de la réponse. */
const PRIVACY_CHECK_CHARS = 400000;

/** Noms des images d'un lot (à la racine du dossier et dans ses paquets). Lecture seule. */
export async function listLotImages(full) {
  const entries = await fs.readdir(full, { withFileTypes: true }).catch(() => []);
  const names = entries.filter((e) => e.isFile() && IMAGE_RE.test(e.name)).map((e) => e.name);
  for (const e of entries.filter((x) => x.isDirectory() && PACKET_RE.test(x.name))) {
    for (const f of await fs.readdir(path.join(full, e.name)).catch(() => [])) if (IMAGE_RE.test(f)) names.push(f);
  }
  return names;
}

/** La réponse s'arrête-t-elle en route ? Indices seulement : un avertissement, jamais un refus. */
export function checkCut(text) {
  const base = { id: 'coupee', label: 'Réponse complète ?' };
  const t = String(text || '').replace(/\r\n/g, '\n').trimEnd();
  if ((t.match(/^\s*```/gm) || []).length % 2 === 1) return { ...base, etat: 'attention', detail: 'Un bloc de code n’est pas refermé : la réponse semble coupée.' };
  const last = (t.split('\n').filter((l) => l.trim()).pop() || '').trim();
  const bare = last.replace(/[*_`"”»)\]\s]+$/g, '');
  if (/^#{1,6}\s/.test(last)) return { ...base, etat: 'attention', detail: 'La réponse se termine sur un titre sans rien dessous.' };
  if (/(^|[^\p{L}])(à suivre|suite au prochain|to be continued)(?![\p{L}])|\[\s*suite\s*\]\s*$/iu.test(last)) return { ...base, etat: 'attention', detail: 'La réponse annonce une suite qui n’est pas là.' };
  if (last.startsWith('|') && !/\|\s*$/.test(last)) return { ...base, etat: 'attention', detail: 'La dernière ligne d’un tableau est interrompue.' };
  if (/[,;:(\-–—]$/.test(bare) && !last.startsWith('|')) return { ...base, etat: 'attention', detail: `La réponse se termine au milieu d’une phrase (« …${bare.slice(-50)} »).` };
  const isItem = /^([-*+]|\d+[.)])\s/.test(last) || last.startsWith('|') || last.startsWith('>');
  if (!isItem && bare.length > 80 && /[\p{L}\p{N}]$/u.test(bare)) return { ...base, etat: 'attention', detail: `La dernière phrase n’a pas de ponctuation finale (« …${bare.slice(-50)} ») : à vérifier.` };
  return { ...base, etat: 'ok', detail: 'La réponse se termine normalement.' };
}

/** Images citées dans la réponse mais absentes du lot ; images du lot jamais citées (oublis possibles). */
export function checkImages(lot, text, imageNames) {
  const base = { id: 'images', label: 'Images citées' };
  if (!imageNames.length) return { ...base, etat: 'info', detail: 'Lot sans images (ou dossier introuvable) : rien à comparer.' };
  const inLot = new Set(imageNames.map((n) => n.toLowerCase()));
  const body = String(text || '');
  const cited = new Set((body.match(CITED_IMAGE_RE) || []).map((n) => n.toLowerCase()));
  const unknown = [...cited].filter((n) => !inLot.has(n));
  // Numéros (« image 12 », « vue 75 ») : valables s'ils correspondent à un rang du lot ou au numéro d'un fichier.
  const fileNumbers = new Set(imageNames.map((n) => Number((n.replace(/\.[^.]+$/, '').match(/(\d+)\D*$/) || [])[1])).filter((n) => Number.isFinite(n)));
  const badNumbers = [...new Set([...body.matchAll(CITED_NUMBER_RE)].map((m) => Number(m[1])))].filter((n) => n > imageNames.length && !fileNumbers.has(n));
  const short = (list) => `${list.slice(0, 8).join(', ')}${list.length > 8 ? `, et ${list.length - 8} autre${list.length - 8 > 1 ? 's' : ''}` : ''}`;
  const problems = [];
  if (unknown.length) problems.push(`${unknown.length} image${unknown.length > 1 ? 's citées n’existent' : ' citée n’existe'} pas dans le lot : ${short(unknown)}.`);
  if (badNumbers.length) problems.push(`Numéro${badNumbers.length > 1 ? 's' : ''} d’image hors du lot (${imageNames.length} images) : ${short(badNumbers.sort((a, b) => a - b).map(String))}.`);
  const knownCited = [...cited].filter((n) => inLot.has(n));
  if (knownCited.length) {
    const missing = imageNames.filter((n) => !cited.has(n.toLowerCase()));
    if (missing.length) problems.push(`${missing.length} image${missing.length > 1 ? 's' : ''} du lot sur ${imageNames.length} ${missing.length > 1 ? 'ne sont citées' : 'n’est citée'} nulle part (oubli possible) : ${short(missing)}.`);
    if (!problems.length) return { ...base, etat: 'ok', detail: `Les ${imageNames.length} images du lot sont toutes citées, aucune image inconnue.` };
  } else if (!problems.length) {
    return { ...base, etat: 'info', detail: 'La réponse ne cite pas les images par leur nom de fichier : les oublis ne peuvent pas être repérés automatiquement.' };
  }
  return { ...base, etat: 'attention', detail: problems.join(' ') };
}

async function checkPrivacy(lot, text) {
  const base = { id: 'vivants', label: 'Confidentialité' };
  if (!lot.projectId) return { ...base, etat: 'info', detail: 'Lot sans projet : choisis son projet (plus bas) pour lancer le contrôle de confidentialité.' };
  const project = (await getProjects()).find((p) => p.id === lot.projectId);
  if (!project?.privacyCheck?.script) return { ...base, etat: 'info', detail: 'Ce projet n’a pas de contrôle de confidentialité.' };
  const res = await runPrivacyCheck(project, String(text || '').slice(0, PRIVACY_CHECK_CHARS)).catch((err) => ({ ok: false, label: project.privacyCheck.label, output: err.message }));
  const label = res?.label || project.privacyCheck.label || base.label;
  if (!res?.ok) return { ...base, label, etat: 'info', detail: `Contrôle impossible : ${String(res?.output || 'aucune sortie').slice(0, 300)}` };
  const alertWord = project.privacyCheck.alert || 'VIVANT';
  const output = String(res.output || '').trim();
  return { ...base, label, etat: output.includes(alertWord) ? 'attention' : 'ok', detail: output.slice(0, 1200) || 'Rien à signaler.' };
}

/** Les trois contrôles faits à la réception d'une réponse de lot. Ils préviennent, ils ne bloquent rien. */
export async function checkLotReport(lot, text) {
  const folder = folderPath(lot.folderName);
  const names = await listLotImages(folder);
  return [checkCut(text), checkImages(lot, text, names), await checkPrivacy(lot, text)];
}

const briefChecks = (controles) => controles.map((c) => ({ id: c.id, label: c.label, etat: c.etat, detail: String(c.detail).slice(0, 1400) }));

/** Dernier rapport déposé : son chemin est recalculé depuis son nom (jamais lu tel quel dans le registre). */
async function lastReport(lot) {
  const last = (lot.reports || []).at(-1);
  if (!last) throw httpError(400, 'Aucune réponse déposée pour ce lot : range d’abord la réponse de Gemini.');
  const name = path.basename(String(last.path || ''));
  const file = path.join(reportsDir(lot.id), name);
  const text = await fs.readFile(file, 'utf8').catch(() => null);
  if (text === null) throw httpError(409, `Fichier de réponse introuvable dans les données de NEXUS (${name}).`);
  return { name, file, text };
}

/** Relance les contrôles sur la dernière réponse déposée (par exemple après avoir choisi le projet du lot). */
export async function recheckLot(id) {
  const lot = await lotOrThrow(id);
  const report = await lastReport(lot);
  const controles = await checkLotReport(lot, report.text);
  const updated = await mutate(id, (l) => {
    const entry = (l.reports || []).at(-1);
    if (entry) Object.assign(entry, { controles: briefChecks(controles), checkedAt: new Date().toISOString() });
  });
  return { lot: updated, controles };
}

let threadCreator = createThread;
/** Tests seulement : remplace l'ouverture de la conversation (aucune IA lancée, arguments observables). */
export function setLotThreadCreatorForTests(fn) {
  threadCreator = fn || createThread;
}

/**
 * « Faire vérifier par Claude » : ouvre une conversation avec Claude (ce PC, lecture seule), la réponse déposée
 * et la consigne du lot en fichiers joints. L'état du lot ne change pas : c'est l'utilisateur qui le dit « vérifié ».
 */
export async function verifyLot(id, body = {}) {
  const lot = await lotOrThrow(id);
  const report = await lastReport(lot);
  const controles = await checkLotReport(lot, report.text);
  const b64 = (s) => Buffer.from(String(s), 'utf8').toString('base64');
  const attachments = [{ name: report.name, b64: b64(report.text) }];
  const consigne = await lotConsigne(id).catch(() => null);
  if (consigne?.text) attachments.push({ name: `consigne-${lot.id}.md`, b64: b64(consigne.text) });
  const effort = VERIFY_EFFORTS.includes(body.effort) ? body.effort : 'medium';
  const content = lot.kind === 'images' ? `${lot.images} image${lot.images > 1 ? 's' : ''}${lot.packets ? `, ${lot.packets} paquet${lot.packets > 1 ? 's' : ''}` : ''}` : 'texte';
  const text = [
    `Vérifie la réponse que l’appli Gemini a rendue pour le lot « ${lot.id} : ${lot.title} » (${content}). Elle est jointe : ${report.name}.${consigne?.text ? ` La consigne donnée à Gemini est jointe aussi : consigne-${lot.id}.md.` : ''}`,
    'Ne modifie rien. Ce que je te demande :\n'
      + '1. Ce que la consigne demandait et qui manque dans la réponse (éléments, images ou périodes sautés).\n'
      + '2. Les affirmations sans source, et celles qui se contredisent (dates, noms, liens).\n'
      + '3. Les passages où Gemini semble deviner au lieu de lire (formules vagues, noms modernisés, texte trop lisse).\n'
      + '4. Si la réponse va jusqu’au bout ou s’arrête en route.',
    `Contrôles automatiques faits par NEXUS à la réception :\n${controles.map((c) => `- ${c.label} : ${c.detail}`).join('\n')}`,
    `Les fichiers du lot sont dans « ${lot.folder} » (Google Drive, sur ce PC). Tu n’as pas à les ouvrir : dis-moi lesquels relire en priorité.`,
    'Rends une liste courte, en français : ce qui paraît sûr, ce qui est à revérifier (avec l’image ou le passage concerné), ce qui manque.',
  ].join('\n\n');
  const res = await threadCreator({
    title: `Vérification du lot ${lot.id}`,
    text,
    projectId: lot.projectId || '',
    participants: { a: { agent: 'claude', nodeId: 'local', model: '', effort } },
    attachments,
    // Deux clics de suite (ou une relance de la page) n'ouvrent pas deux vérifications du même rapport.
    dedupeKey: `lot-verif-${lot.id}-${report.name}`.slice(0, 80),
  });
  const updated = await mutate(id, (l) => { l.verifyThreadId = res.thread.id; });
  return { lot: updated, threadId: res.thread.id, duplicate: Boolean(res.duplicate), controles };
}
