import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { getDataPaths } from './config.mjs';
import { referencedAttachmentIdsFromIndex } from './thread-store.mjs';

/**
 * Fichiers joints et contexte transmis aux IA.
 *
 * Les fichiers ne sont PAS collés dans la question : ils sont copiés dans un dossier que l'IA a
 * le droit de lire (--add-dir), et la question indique où ils sont. Avantages : PDF, images et gros
 * fichiers passent aussi, et la limite de ~30 000 caractères de Gemini sur un PC distant ne
 * concerne que le texte de la question et du contexte. Sur un PC distant, le dossier est copié
 * par scp à côté de la question (voir remote-agy.mjs).
 */

export const MAX_ATTACHMENTS = 10;
export const MAX_ATTACHMENTS_BYTES = 20 * 1024 * 1024;
export const ATTACH_DIR_PLACEHOLDER = '{{NEXUS_DOSSIER_JOINTS}}';
const KEEP_DAYS = 7;

function attachRoot() {
  return path.join(getDataPaths().dataDir, 'attachments');
}

/** Nom de fichier sûr (pas de chemin, pas de caractères interdits sous Windows). */
export function sanitizeFileName(name) {
  const base = String(name || '').split(/[\\/]/).pop().normalize('NFC');
  const clean = base
    .replace(/[<>:"|?*\u0000-\u001f]/g, '_')
    .replace(/^[.\s]+/, '')
    .replace(/[.\s]+$/, '')
    .slice(0, 120);
  return clean || 'fichier';
}

/**
 * Enregistre les fichiers joints envoyés par la page ({ name, b64 }) dans data/attachments/<id>.
 * @returns {Promise<null | { id: string, dir: string, files: { name: string, size: number }[] }>}
 */
export async function saveAttachments(list) {
  if (!Array.isArray(list) || list.length === 0) return null;
  if (list.length > MAX_ATTACHMENTS) {
    throw new Error(`Trop de fichiers joints (${list.length}, maximum ${MAX_ATTACHMENTS}).`);
  }
  const decoded = list.map((f) => {
    if (!f || typeof f.b64 !== 'string' || !/^[A-Za-z0-9+/=\r\n]*$/.test(f.b64)) {
      throw new Error('Fichier joint invalide.');
    }
    return { name: sanitizeFileName(f.name), data: Buffer.from(f.b64, 'base64') };
  });
  const total = decoded.reduce((n, f) => n + f.data.length, 0);
  if (total > MAX_ATTACHMENTS_BYTES) {
    throw new Error(`Fichiers joints trop lourds (${Math.round(total / 1024 / 1024)} Mo, maximum ${MAX_ATTACHMENTS_BYTES / 1024 / 1024} Mo).`);
  }
  // Noms en double : on numérote.
  const seen = new Map();
  for (const f of decoded) {
    const key = f.name.toLowerCase();
    const n = seen.get(key) || 0;
    seen.set(key, n + 1);
    if (n > 0) {
      const ext = path.extname(f.name);
      f.name = `${path.basename(f.name, ext)} (${n + 1})${ext}`;
    }
  }
  const id = `att-${crypto.randomBytes(6).toString('hex')}`;
  const dir = path.join(attachRoot(), id);
  await fs.mkdir(dir, { recursive: true });
  for (const f of decoded) {
    await fs.writeFile(path.join(dir, f.name), f.data);
  }
  return { id, dir, files: decoded.map((f) => ({ name: f.name, size: f.data.length })) };
}

export async function deleteAttachments(id) {
  if (!id || !/^att-[0-9a-f]{12}$/.test(id)) return;
  await fs.rm(path.join(attachRoot(), id), { recursive: true, force: true });
}

/**
 * Dossiers de fichiers joints encore cités par une conversation : à ne jamais supprimer. Lus dans l'index
 * des conversations (data/fils/index.json, version 1.7.0). Index illisible : lève une erreur, et l'appelant
 * ne supprime RIEN (avant, un fichier illisible ne protégeait rien).
 */
export async function referencedAttachmentIds() {
  return referencedAttachmentIdsFromIndex();
}

/**
 * Supprime les fichiers joints de plus de KEEP_DAYS jours (appelé au démarrage), sauf ceux d'un fil
 * qui existe encore : un fil repris après une semaine retrouve ses fichiers.
 */
export async function cleanupOldAttachments() {
  let entries;
  try {
    entries = await fs.readdir(attachRoot(), { withFileTypes: true });
  } catch {
    return 0;
  }
  const limit = Date.now() - KEEP_DAYS * 24 * 3600 * 1000;
  let keep;
  try {
    keep = await referencedAttachmentIds();
  } catch (err) {
    console.error('[NEXUS] Fichiers joints : index des conversations illisible, rien n’est supprimé.', err?.message || err);
    return 0;
  }
  let removed = 0;
  for (const e of entries) {
    if (!e.isDirectory() || !/^att-[0-9a-f]{12}$/.test(e.name)) continue;
    if (keep.has(e.name)) continue;
    const full = path.join(attachRoot(), e.name);
    const st = await fs.stat(full).catch(() => null);
    if (st && st.mtimeMs < limit) {
      await fs.rm(full, { recursive: true, force: true });
      removed++;
    }
  }
  return removed;
}

function formatSize(bytes) {
  if (bytes < 1024) return `${bytes} o`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} Ko`;
  return `${(bytes / 1024 / 1024).toFixed(1)} Mo`;
}

/**
 * Assemble la question finale : contexte + liste des fichiers joints + question.
 * @param {string} attachDirText chemin du dossier tel que l'IA le verra (ou le repère distant)
 */
export function composePrompt({ question, context = '', attachments = null, attachDirText = '' }) {
  const ctx = String(context || '').trim();
  const files = attachments?.files || [];
  if (!ctx && files.length === 0) return question;
  const parts = [];
  if (ctx) {
    parts.push('=== CONTEXTE FOURNI ===', ctx, '');
  }
  if (files.length) {
    parts.push(
      '=== FICHIERS JOINTS ===',
      `Lis les fichiers utiles avant de répondre. Ils sont dans le dossier : ${attachDirText}`,
      ...files.map((f) => `- ${f.name} (${formatSize(f.size)})`),
      '',
    );
  }
  parts.push('=== QUESTION ===', question);
  return parts.join('\n');
}

/* ---------- Demande longue : le texte en trop devient un fichier joint ---------- */

/**
 * Au-delà de cette longueur (question + contexte), le texte ne passe plus dans la ligne de commande
 * de Windows (32 767 caractères au plus : « spawn ENAMETOOLONG », vu le 06/12/2026).
 */
export const LONG_PROMPT_CHARS = 20000;
const CONTEXT_INLINE_MAX = 4000;
const LONG_PROMPT_PREVIEW = 1500;

function withSuffix(name, suffix) {
  const ext = path.extname(name);
  return `${path.basename(name, ext)}-${suffix}${ext}`;
}

/**
 * Prépare une demande trop longue : le contexte, puis la question elle-même s'il le faut, sont écrits
 * dans des fichiers du dossier des fichiers joints (que l'IA a le droit de lire), et la demande ne
 * garde qu'un renvoi impératif vers ces fichiers. `extraFiles` ({ name, text }) : textes déjà sortis
 * de la demande par l'appelant (fils : réponse longue de l'autre IA).
 * En simulation (dryRun), rien n'est écrit : les fichiers sont seulement listés.
 * @returns {Promise<{ prompt: string, context: string, attachments: object|null, offloaded: string[] }>}
 */
export async function offloadLongPrompt({ prompt, context = '', attachments = null, extraFiles = [], dryRun = false }) {
  let question = String(prompt || '');
  let ctx = String(context || '');
  const files = (extraFiles || []).filter((f) => f && f.name && typeof f.text === 'string')
    .map((f) => ({ name: sanitizeFileName(f.name), text: f.text }));

  if (question.length + ctx.length > LONG_PROMPT_CHARS && ctx.length > CONTEXT_INLINE_MAX) {
    files.push({ name: 'contexte-nexus.md', text: ctx, generated: true });
    ctx = '{{CONTEXTE}}';
  }
  if (question.length + ctx.length > LONG_PROMPT_CHARS) {
    files.push({ name: 'demande-nexus.md', text: question, generated: true });
    question = '{{DEMANDE}}';
  }
  if (files.length === 0) return { prompt: question, context: ctx, attachments, offloaded: [] };

  // Même dossier que les fichiers joints s'il y en a (noms rendus uniques), sinon un nouveau dossier.
  const suffix = crypto.randomBytes(2).toString('hex');
  const hasDir = Boolean(attachments?.id && attachments?.dir);
  // (les fichiers fournis par l'appelant ont déjà un nom unique, cité dans la demande : on n'y touche pas)
  if (hasDir) files.forEach((f) => { if (f.generated) f.name = withSuffix(f.name, suffix); });
  let id = attachments?.id || null;
  let dir = attachments?.dir || '(dossier des fichiers joints)';
  if (!dryRun) {
    if (!hasDir) {
      id = `att-${crypto.randomBytes(6).toString('hex')}`;
      dir = path.join(attachRoot(), id);
    }
    await fs.mkdir(dir, { recursive: true });
    for (const f of files) await fs.writeFile(path.join(dir, f.name), f.text, 'utf8');
  }
  const nameOf = (base) => files.find((f) => f.name.startsWith(base))?.name || '';
  if (ctx === '{{CONTEXTE}}') {
    ctx = `Le contexte de cette demande est long : il est en entier dans le fichier joint « ${nameOf('contexte-nexus')} ». Lis ce fichier en entier (en plusieurs fois s’il le faut) avant de répondre.`;
  }
  if (question === '{{DEMANDE}}') {
    const full = String(prompt || '');
    question = `[NEXUS] Cette demande est trop longue pour être passée directement : elle est en entier dans le fichier joint « ${nameOf('demande-nexus')} ». `
      + 'Lis ce fichier en entier (en plusieurs fois s’il le faut), puis réponds à la demande qu’il contient.\n\n'
      + `Début de la demande, pour repère :\n${full.slice(0, LONG_PROMPT_PREVIEW)}\n[… la suite est dans le fichier]`;
  }
  return {
    prompt: question,
    context: ctx,
    attachments: {
      id,
      dir,
      files: [...(attachments?.files || []), ...files.map((f) => ({ name: f.name, size: Buffer.byteLength(f.text, 'utf8') }))],
    },
    offloaded: files.map((f) => f.name),
  };
}
