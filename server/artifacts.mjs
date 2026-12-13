import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

/**
 * Récupération des fichiers créés par Gemini (agy) : plans, artefacts, notes…
 *
 * Chaque appel à agy a son propre dossier `~/.gemini/antigravity-cli/brain/<uuid>/` ; ses
 * artefacts sont à la racine (ex. implementation_plan.md), ses journaux dans `.system_generated/`.
 * Pour retrouver LE dossier de cet appel (deux Gemini peuvent tourner en même temps en duel),
 * une référence unique est ajoutée en fin de question et cherchée dans le journal
 * `.system_generated/logs/transcript.jsonl`, qui contient la question en clair.
 * Sur un PC distant, la même recherche est faite par le script de session (remote-agy.mjs),
 * qui renvoie chaque fichier dans une ligne `NXA:` (JSON en Base64).
 */

export const ARTIFACT_MAX_FILES = 10;
export const ARTIFACT_MAX_FILE_BYTES = 200 * 1024;
export const ARTIFACT_MAX_TOTAL_BYTES = 600 * 1024;
export const ARTIFACT_TEXT_EXTS = ['.md', '.txt', '.json', '.html', '.htm', '.csv', '.xml', '.yml', '.yaml', '.toml',
  '.js', '.mjs', '.ts', '.py', '.ps1', '.sh', '.bat', '.css', '.java', '.kt', '.go', '.rs', '.c', '.cpp', '.h', '.sql', '.mermaid', '.svg'];

export function newArtifactRef() {
  return crypto.randomBytes(8).toString('hex');
}

/** Ligne ajoutée en fin de question (ASCII : elle doit se retrouver telle quelle dans le journal). */
export function artifactMarker(ref) {
  return `[Ref. NEXUS ${ref}]`;
}

/** Identifiant de conversation agy (= nom du dossier brain) ou de session claude : un UUID. */
export function isConversationId(id) {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(String(id || ''));
}

function brainDir() {
  return path.join(os.homedir(), '.gemini', 'antigravity-cli', 'brain');
}

async function listFiles(dir, rel = '') {
  const out = [];
  let entries;
  try {
    entries = await fs.readdir(path.join(dir, rel), { withFileTypes: true });
  } catch {
    return out;
  }
  for (const e of entries) {
    const r = rel ? path.join(rel, e.name) : e.name;
    if (e.isDirectory()) {
      if (e.name === '.system_generated') continue;
      out.push(...await listFiles(dir, r));
    } else if (e.isFile()) {
      out.push(r);
    }
  }
  return out;
}

/**
 * Cherche sur CE PC les fichiers créés par l'appel agy portant la référence `ref`.
 * @returns {Promise<{ dir: string, files: { name: string, size: number, text: string|null }[] } | null>}
 */
export async function collectLocalArtifacts(ref, sinceMs, conversationId = '') {
  if (!/^[0-9a-f]{16}$/.test(ref || '')) return null;
  const root = brainDir();
  let dirs;
  try {
    dirs = await fs.readdir(root, { withFileTypes: true });
  } catch {
    return null;
  }
  const marker = artifactMarker(ref);
  // Conversation reprise (fil, vague 5) : son dossier est connu (sa date ne change pas forcément).
  const known = isConversationId(conversationId) ? dirs.find((d) => d.isDirectory() && d.name === conversationId) : null;
  for (const d of known ? [known] : dirs) {
    if (!d.isDirectory()) continue;
    const full = path.join(root, d.name);
    if (!known) {
      const st = await fs.stat(full).catch(() => null);
      if (!st || st.mtimeMs < sinceMs - 5000) continue;
      const transcript = await fs.readFile(path.join(full, '.system_generated', 'logs', 'transcript.jsonl'), 'utf8').catch(() => '');
      if (!transcript.includes(marker)) continue;
    }

    const files = [];
    let total = 0;
    for (const rel of await listFiles(full)) {
      if (files.length >= ARTIFACT_MAX_FILES) break;
      const fst = await fs.stat(path.join(full, rel)).catch(() => null);
      // Seulement les fichiers écrits pendant CET appel (une conversation reprise garde les anciens).
      if (!fst || fst.mtimeMs < sinceMs - 5000) continue;
      const isText = ARTIFACT_TEXT_EXTS.includes(path.extname(rel).toLowerCase());
      const fits = fst.size <= ARTIFACT_MAX_FILE_BYTES && total + fst.size <= ARTIFACT_MAX_TOTAL_BYTES;
      let text = null;
      if (isText && fits) {
        text = await fs.readFile(path.join(full, rel), 'utf8').catch(() => null);
        if (text !== null) total += fst.size;
      }
      files.push({ name: rel.split(path.sep).join('/'), size: fst.size, text });
    }
    return { dir: full, conversationId: d.name, files };
  }
  return null;
}

function formatSize(bytes) {
  if (bytes < 1024) return `${bytes} o`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} Ko`;
  return `${(bytes / 1024 / 1024).toFixed(1)} Mo`;
}

/** Texte ajouté à la réponse affichée. */
export function formatArtifacts(result) {
  if (!result || !result.files?.length) return '';
  const parts = ['', '', '=== FICHIERS CRÉÉS PAR GEMINI ===', `(sur le PC où il a tourné : ${result.dir})`];
  for (const f of result.files) {
    parts.push('', `--- ${f.name} (${formatSize(f.size)}) ---`);
    parts.push(f.text !== null && f.text !== undefined ? f.text.trimEnd() : '(fichier non affiché : pas du texte, ou trop gros)');
  }
  return `${parts.join('\n')}\n`;
}
