// Seuls des segments et fichiers Markdown ordinaires dans le coffre dédié sont admis.
import fs from 'node:fs/promises';
import path from 'node:path';
import { isForbiddenContextPath } from './project-context.mjs';

export const MAX_NOTE_BYTES = 128 * 1024;
const bad = (message, statusCode = 400) => Object.assign(new Error(message), { statusCode });
const same = (a, b) => path.relative(a, b) === '';
const missing = () => bad('Note introuvable ou inaccessible. Actualise la liste.', 404);

// Un seul segment, ni flux NTFS, ni chemin, ni nom réservé, ni fragment de lien.
export function validLabel(s) {
  return (
    typeof s === 'string' &&
    s.length > 0 &&
    s.length <= 110 &&
    s === s.trim() &&
    !/^[.]|[.]$|[\\/:*?"<>|#^\[\]\x00-\x1f\x7f\u202a-\u202e\u2066-\u2069]|%%/u.test(s) &&
    !/^(?:con|nul|prn|aux|com[0-9¹²³]|lpt[0-9¹²³])(?:\s*\.|$)/i.test(s) &&
    !isForbiddenContextPath(s)
  );
}
export function validFile(name) {
  return (
    typeof name === 'string' &&
    /\.md$/i.test(name) &&
    validLabel(name.slice(0, -3)) &&
    !isForbiddenContextPath(name)
  );
}
export async function directory(dir) {
  // Contrôle la destination réelle aussi, en particulier les jonctions Windows.
  const st = await fs.lstat(dir).catch(() => null);
  if (!st?.isDirectory() || st.isSymbolicLink() || !same(dir, await fs.realpath(dir))) {
    throw bad('Dossier du coffre ou des références indisponible ou redirigé.', 409);
  }
  return dir;
}
export async function readNote(dir, file) {
  if (!validFile(file)) throw missing();
  const full = path.join(dir, file);
  const st = await fs.lstat(full).catch(() => null);
  if (!st?.isFile() || st.nlink !== 1 || !same(full, await fs.realpath(full))) throw missing();
  if (st.size > MAX_NOTE_BYTES) throw bad('Note trop grande pour cet aperçu (128 Kio maximum).', 413);
  const handle = await fs.open(full, 'r');
  try {
    const current = await handle.stat();
    // Node 22.16 sous Windows rend 0 comme numéro de disque avant l'ouverture : ne comparer que s'il est connu.
    if (current.ino !== st.ino || (st.dev && current.dev !== st.dev) || current.nlink !== 1 || current.size !== st.size)
      throw missing();
    const data = Buffer.alloc(st.size + 1);
    const { bytesRead } = await handle.read(data, 0, data.length, 0);
    if (bytesRead !== st.size) throw bad('La note a changé. Actualise la liste.', 409);
    let text;
    try {
      text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(data.subarray(0, bytesRead));
    } catch {
      throw missing();
    }
    if (text.includes('\0')) throw missing();
    const title = file.slice(0, -3);
    const modified = st.mtime.toISOString();
    const uri = 'obsidian://open?path=' + encodeURIComponent(full);
    return { file, title, modified, text, uri, size: bytesRead };
  } finally {
    await handle.close();
  }
}

// Refuse les incorporations distantes actives dans les notes exportées.
// Le Markdown ordinaire et les liens cliquables restent du texte dans le lecteur NEXUS.
export function checkEmbeds(text) {
  if (
    /!\[[^\]\n]*\]\s*[\[(]|<\s*(?:iframe|img|audio|video|object|embed|script|source|link|style)\b/i.test(text)
  ) {
    throw bad('Retire les images ou contenus intégrés avant l’export. Un lien simple est accepté.');
  }
}
