import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';

/**
 * « Gemini Drive » : une IA de fil qui n'est pas lancée par NEXUS, mais par l'utilisateur dans le
 * panneau Gemini de drive.google.com (quota de l'appli Gemini, pas celui d'Antigravity).
 *
 * Boîte aux lettres dans Mon Drive/NEXUS/<dossier du fil> (Google Drive pour ordinateur, lecteur G:) :
 *   boite.md              la tâche du tour (écrite par NEXUS)
 *   contexte/             contexte et fichiers joints du fil (copiés au 1er tour)
 *   historique/           anciennes boîtes
 *   reponse-<id>-<n>      Google Doc écrit par Gemini -> converti en reponse-<id>-<n>.md par le
 *                         script Apps Script de l'utilisateur (outils/drive-convertisseur.gs)
 * Gemini ne sait créer que des Google Docs et oublie parfois des consignes de format : la réponse
 * est reconnue par son nom OU par le repère du tour dans ses premières lignes, et prise quand elle
 * ne bouge plus.
 * Gemini écrit parfois son Doc en plusieurs morceaux, à quelques minutes d'intervalle (vu le 06/12 :
 * Doc exporté avec sa seule 1re ligne « =====DEBUT R », complété 3 min plus tard). Une réponse qui
 * ouvre un bloc « =====DEBUT … » sans le fermer (« =====FIN … ») est donc jugée inachevée : elle doit
 * rester immobile STABLE_INCOMPLETE_MS, et n'est prise telle quelle qu'au bout de MAX_INCOMPLETE_MS.
 */

export const GDRIVE_AGENT = 'gdrive';
export const GDRIVE_PHRASE = 'Fais la tâche de boite.md';
const STABLE_MS = 12000;
const STABLE_INCOMPLETE_MS = 4 * 60 * 1000;
const MAX_INCOMPLETE_MS = 20 * 60 * 1000;

/** Vrai si la réponse ouvre plus de blocs « =====DEBUT » qu'elle n'en ferme par « =====FIN ». */
export function looksUnfinished(text) {
  const t = String(text || '').replace(/\\=/g, '='); // l'export Markdown de Google écrit « \= »
  const opens = (t.match(/^[ \t*]*=====[ \t]*DEBUT\b/gim) || []).length;
  const closes = (t.match(/^[ \t*]*=====[ \t]*FIN\b/gim) || []).length;
  return opens > closes;
}

export function gdriveRoot() {
  if (process.platform === 'darwin' && !process.env.NEXUS_GDRIVE_ROOT) {
    // Aucun choix automatique entre des comptes Google différents.
    return path.join(os.homedir(), 'Library', 'CloudStorage', 'GoogleDrive', 'My Drive', 'NEXUS');
  }
  return process.env.NEXUS_GDRIVE_ROOT || 'G:\\Mon Drive\\NEXUS';
}

/** Nom de dossier sûr sous Mon Drive/NEXUS (lettres, chiffres, espace, - _ .). */
export function sanitizeDriveFolder(name) {
  const clean = String(name || '').normalize('NFC').trim()
    .replace(/[^\p{L}\p{N} _.-]+/gu, '-')
    .replace(/^[.\s-]+|[.\s]+$/g, '')
    .slice(0, 60);
  if (!clean || clean.includes('..')) return '';
  return clean;
}

export function driveFolderPath(folder) {
  const safe = sanitizeDriveFolder(folder);
  if (!safe) throw Object.assign(new Error('Dossier Drive invalide.'), { statusCode: 400 });
  return path.join(gdriveRoot(), safe);
}

/** État pour la page : Drive monté ? dossiers déjà présents ? */
export async function driveStatus() {
  const root = gdriveRoot();
  try {
    const entries = await fs.readdir(root, { withFileTypes: true });
    return { root, available: true, folders: entries.filter((e) => e.isDirectory()).map((e) => e.name).sort() };
  } catch {
    // Racine absente : Drive monté mais dossier NEXUS pas encore créé ?
    try {
      await fs.access(path.dirname(root));
      return { root, available: true, folders: [] };
    } catch {
      return { root, available: false, folders: [] };
    }
  }
}

export async function assertDriveAvailable() {
  const st = await driveStatus();
  if (!st.available) {
    throw Object.assign(new Error(`Google Drive pour ordinateur introuvable (${path.dirname(st.root)}) : lance l’appli Google Drive puis réessaie.`), { statusCode: 400 });
  }
}

/** Repère et nom de la réponse attendue pour le n-ième tour de Gemini Drive dans ce fil. */
export function driveTurnIds(threadId, n) {
  const short = String(threadId).replace(/[^a-z0-9]/gi, '').slice(-6).toLowerCase();
  return { tag: `NEXUS-${short}-${n}`, answerName: `reponse-${short}-${n}` };
}

/** Texte de boite.md. */
export function buildMailbox({ tag, answerName, prompt, title, hasContext }) {
  return [
    `# Tâche ${tag}`,
    '',
    `Fil NEXUS « ${title} ». Tu es « Gemini (Google Drive) ». NEXUS (le logiciel de l’utilisateur) a écrit ce fichier et récupérera ta réponse.`,
    hasContext
      ? 'Si tu ne connais pas encore ce fil (nouvelle conversation), lis d’abord les fichiers du dossier « contexte » de ce dossier ; les réponses précédentes sont les Google Docs « reponse-… » et les anciennes tâches sont dans « historique ».'
      : 'Si tu ne connais pas encore ce fil (nouvelle conversation), les réponses précédentes sont les Google Docs « reponse-… » de ce dossier et les anciennes tâches sont dans « historique ».',
    '',
    '---',
    '',
    String(prompt || '').trim(),
    '',
    '---',
    '',
    'CONSIGNES DE RÉPONSE (obligatoires) :',
    `1. Écris ta réponse complète dans un NOUVEAU Google Doc nommé exactement « ${answerName} », dans ce même dossier (celui de boite.md).`,
    `2. La première ligne du Doc est exactement : Réponse à ${tag}`,
    '3. Ensuite ta réponse, en français. Dans la conversation, dis seulement que le Doc est créé.',
    '',
  ].join('\n');
}

/**
 * Écrit la boîte du tour (l'ancienne part dans historique/) ; au premier tour du fil, copie le
 * contexte et les fichiers joints dans contexte/.
 */
export async function writeMailbox(dir, { tag, answerName, prompt, title, context = '', attachmentsDir = '', attachmentFiles = [] }) {
  await fs.mkdir(path.join(dir, 'historique'), { recursive: true });
  const boite = path.join(dir, 'boite.md');
  try {
    const old = await fs.readFile(boite, 'utf8');
    const oldTag = (old.match(/^# Tâche (\S+)/m) || [])[1] || `ancienne-${Date.now()}`;
    await fs.writeFile(path.join(dir, 'historique', `boite-${oldTag.replace(/[^\w.-]/g, '_')}.md`), old, 'utf8');
  } catch (err) {
    if (err?.code !== 'ENOENT') throw err;
  }
  const ctxDir = path.join(dir, 'contexte');
  if (String(context).trim() || attachmentFiles.length) {
    await fs.mkdir(ctxDir, { recursive: true });
    if (String(context).trim()) await fs.writeFile(path.join(ctxDir, `contexte-${tag}.md`), String(context), 'utf8');
    for (const f of attachmentFiles) {
      await fs.copyFile(path.join(attachmentsDir, f.name), path.join(ctxDir, f.name));
    }
  }
  let hasContext = false;
  try { hasContext = (await fs.readdir(ctxDir)).length > 0; } catch { /* pas de contexte */ }
  await fs.writeFile(boite, buildMailbox({ tag, answerName, prompt, title, hasContext }), 'utf8');
}

/** Retire ce que l'export Markdown de Google ajoute (barres obliques d'échappement, espaces de fin de ligne). */
export function cleanDriveAnswer(text) {
  return String(text || '')
    .replace(/^\uFEFF/, '')
    .replace(/\\([\\`*_{}[\]()#+\-.!|>~<=])/g, '$1')
    .replace(/[ \t]+$/gm, '')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/** Première ligne « Réponse à <tag> » retirée (le repère ne sert qu'à NEXUS). */
function stripTagLine(text, tag) {
  const lines = text.split('\n');
  const i = lines.findIndex((l) => l.trim());
  if (i >= 0 && lines[i].includes(tag)) lines.splice(i, 1);
  return lines.join('\n').trim();
}

/**
 * Cherche la réponse du tour : `<answerName>.md`, sinon tout .md (hors boite.md) récent dont le
 * début contient le repère. `memo` (Map) garde taille + date pour juger la stabilité entre deux appels.
 * @returns {Promise<null | { file: string, text: string }>}
 */
export async function findDriveAnswer(dir, { tag, answerName, sinceMs = 0 }, memo, now = Date.now()) {
  let names;
  try {
    names = (await fs.readdir(dir)).filter((n) => /\.md$/i.test(n) && n.toLowerCase() !== 'boite.md');
  } catch {
    return null;
  }
  const exact = `${answerName}.md`.toLowerCase();
  names.sort((x, y) => (x.toLowerCase() === exact ? -1 : y.toLowerCase() === exact ? 1 : 0));
  for (const name of names) {
    const file = path.join(dir, name);
    let st;
    try { st = await fs.stat(file); } catch { continue; }
    const isExact = name.toLowerCase() === exact;
    if (!isExact && st.mtimeMs < sinceMs - 60000) continue;
    let raw;
    try { raw = await fs.readFile(file, 'utf8'); } catch { continue; }
    if (!isExact && !raw.slice(0, 400).includes(tag)) continue;
    const key = `${tag}|${file}`;
    const sig = `${st.size}|${st.mtimeMs}`;
    const prev = memo.get(key);
    if (!prev || prev.sig !== sig) {
      memo.set(key, { sig, since: now, born: prev?.born ?? now });
      continue;
    }
    if (now - prev.since < STABLE_MS) continue;
    const text = stripTagLine(cleanDriveAnswer(raw), tag);
    if (!text) continue;
    // Bloc ouvert mais pas fermé : Gemini écrit sans doute encore (export partiel du Doc).
    if (looksUnfinished(text) && now - prev.since < STABLE_INCOMPLETE_MS && now - prev.born < MAX_INCOMPLETE_MS) continue;
    memo.delete(key);
    return { file, text };
  }
  return null;
}
