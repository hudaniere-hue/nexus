/**
 * Accès au coffre local. Les sources et le registre des autorisations vivent dans
 * deux dossiers distincts. Aucune propriété d'un Markdown ne confère un droit d'écriture.
 */
import fs from 'node:fs/promises';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { validLabel, validFile, directory, readNote, checkEmbeds, MAX_NOTE_BYTES } from './fichiers-notes.mjs';
import { assertSafeId } from './security.mjs';
import { isForbiddenContextPath, assertPrivacy } from './project-context.mjs';
import { wikiLinks, fold } from '../public/js/coffre.mjs';
import { noteBody } from '../public/js/obsidian-format.mjs';

export const fail = (message, statusCode = 400) => Object.assign(new Error(message), { statusCode });
export const hash = (s) => createHash('sha256').update(s).digest('hex');
export const iso = () => new Date().toISOString();
const missing = () => fail('Note absente ou inaccessible. Actualise le coffre.', 404);
const kinds = ['note', 'etat', 'journal', 'reponse', 'apercu', 'decision', 'ia'];
const MAX_FILES = 3000,
  MAX_TOTAL = 48 * 1024 * 1024,
  MAX_DEPTH = 8;
const norm = (s) => s.normalize('NFC').toLowerCase();
const versionOf = (id, file, text) => hash(id + '\0' + file + '\0' + text);
const part = (s) => validLabel(s) && !isForbiddenContextPath(s + '/f.md') && !isForbiddenContextPath(s);
const relfile = (f) =>
  typeof f === 'string' &&
  f.length <= 380 &&
  f.split('/').length <= MAX_DEPTH + 1 &&
  validFile(f.split('/').at(-1)) &&
  f.split('/').slice(0, -1).every(part);
const uidValid = (s) => typeof s === 'string' && /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/.test(s);
const versionValid = (s) => typeof s === 'string' && /^[\da-f]{64}$/.test(s);
const changed = () => fail('Cette note a changé depuis son ouverture. Ton brouillon est conservé.', 409);
const notAllowed = () => fail('Projet absent ou dossier non relié.', 403);

export async function ensure(dir) {
  await fs.mkdir(dir).catch((e) => {
    if (e.code !== 'EEXIST') throw e;
  });
  return directory(dir);
}
export async function readJson(file, empty, max = 4 * 1024 * 1024) {
  try {
    const st = await fs.lstat(file);
    if (!st.isFile() || st.nlink !== 1 || st.size > max || path.relative(file, await fs.realpath(file)))
      throw fail('Registre local illisible.', 409);
    return JSON.parse(await fs.readFile(file, 'utf8'));
  } catch (e) {
    if (e.code === 'ENOENT') return empty;
    throw e;
  }
}
export async function atomJson(file, obj) {
  const temp = file + '.' + randomUUID() + '.tmp';
  const src = JSON.stringify(obj, null, 2);
  if (Buffer.byteLength(src) > 4 * 1024 * 1024)
    throw fail('Registre plein. Vérifie les éléments en attente.', 409);
  await durable(temp, src);
  try {
    await fs.rename(temp, file);
  } finally {
    await fs.unlink(temp).catch(() => {});
  }
}
async function safeSubdir(root, parts, create = false) {
  if (parts.length > MAX_DEPTH || !parts.every(part)) throw missing();
  let dir = await directory(root);
  for (const name of parts) dir = await (create ? ensure : directory)(path.join(dir, name));
  return dir;
}
function validateBody(text) {
  if (typeof text !== 'string' || !text.trim() || text.includes('\0')) throw fail('Un texte est nécessaire.');
  if (Buffer.byteLength(text) > MAX_NOTE_BYTES) throw fail('Limite d’édition de 128 Kio.', 413);
  checkEmbeds(text);
}
function details(raw) {
  const { text, signature, ...row } = raw;
  const body = noteBody(text);
  const kind = text.match(/^\uFEFF?---\r?\nprojet: .+\r?\norigine: (.+?)\r?\n/)?.[1];
  const tags = [...new Set(Array.from(body.matchAll(/(?:^|\s)#([\p{L}0-9_/-]+)/gu), (m) => m[1]))].slice(0, 40);
  const source =
    body.match(/\[Revoir dans l’Atelier\]\(http:\/\/127\.0\.0\.1:\d+\/#\/discussion\/[\w-]+\/([\w-]+)\)/)?.[1] ||
    '';
  const summary = body
    .replace(/^# .+\r?\n/, '')
    .replace(/[*#>_~\[\]]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 135);
  return { ...row, tags, links: wikiLinks(body), kind: kinds.includes(kind) ? kind : 'note', source, summary };
}
function stamp(st) {
  return [st.dev, st.ino, st.size, st.mtimeNs, st.ctimeNs].join('-');
}

const statIfPresent = async (file) =>
  fs.lstat(file).catch((e) => {
    if (e.code !== 'ENOENT') throw e;
    return null;
  });
const removeTemp = async (file) =>
  fs.unlink(file).catch((e) => {
    if (e.code !== 'ENOENT') throw e;
  });
const paths = (dest, nonce) => ({
  held: path.join(path.dirname(dest), '.nexus-' + nonce + '.ancien'),
  temp: path.join(path.dirname(dest), '.nexus-' + nonce + '.tmp'),
});
async function checkedText(file) {
  const st = await fs.lstat(file);
  if (!st.isFile() || st.nlink !== 1 || st.size > MAX_NOTE_BYTES || path.relative(file, await fs.realpath(file)))
    throw changed();
  return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(await fs.readFile(file));
}
async function durable(file, text) {
  const h = await fs.open(file, 'wx');
  try {
    await h.writeFile(text);
    await h.sync();
  } finally {
    await h.close();
  }
}
async function install(temp, dest, conflict) {
  try {
    await fs.link(temp, dest);
  } catch (e) {
    if (e.code === 'EEXIST') throw conflict();
    if (!['EPERM', 'ENOTSUP', 'EXDEV', 'ENOSYS', 'EINVAL'].includes(e.code)) throw e;
    await fs.copyFile(temp, dest, 1);
  }
  await fs.unlink(temp);
}
async function putNew(dir, file, body, conflict) {
  const temp = path.join(dir, '.nexus-' + randomUUID() + '.tmp');
  try {
    await durable(temp, body);
    await install(temp, path.join(dir, file), conflict);
  } finally {
    await removeTemp(temp);
  }
}

export function createDisk({ vault, folders, port, project, checkpoint = async () => {} }) {
  if (!path.isAbsolute(vault) || isForbiddenContextPath(vault)) throw fail('Coffre non configuré.');
  const cache = new Map();
  function verifyFolder(id, folder) {
    assertSafeId(id);
    if (!part(folder) || Object.entries(folders).some(([p, f]) => p !== id && fold(f) === fold(folder)))
      throw notAllowed();
  }
  for (const [id, f] of Object.entries(folders)) verifyFolder(id, f);
  const settings = { name: path.basename(vault), folders, port };
  async function read(ctx, file, diskCache = false) {
    if (!relfile(file)) throw missing();
    const rel = file.split('/'),
      leaf = rel.pop();
    const dir = await safeSubdir(ctx.root, rel);
    return readChecked(ctx, dir, leaf, file, diskCache);
  }
  // Lors d’un inventaire, chaque dossier a déjà été vérifié en y entrant.
  // Une lecture hors cache repasse toujours par la vérification du fichier ouvert.
  async function readChecked(ctx, dir, leaf, file, diskCache) {
    const full = path.join(dir, leaf);
    const st = await fs.lstat(full, { bigint: true }).catch(() => null);
    if (!st?.isFile() || st.nlink !== 1n) throw missing();
    if (st.size > BigInt(MAX_NOTE_BYTES)) throw fail('Cette note dépasse la limite de lecture de 128 Kio.', 413);
    const sig = stamp(st);
    const hit = cache.get(full);
    if (diskCache && hit && sig === hit.signature) return hit;
    const raw = await readNote(dir, leaf);
    const props = raw.text.match(/^\uFEFF?---\r?\n([\s\S]{1,8192}?)\r?\n---(?:\r?\n|$)/)?.[1] || '';
    const ids = [...props.matchAll(/^nexus-id:[ \t]*["']?([\da-f-]+)["']?[ \t]*\r?$/gm)];
    const uid = ids.length === 1 ? ids[0][1] : null;
    const record = {
      ...raw,
      file,
      folder: file.split('/').slice(0, -1).join('/'),
      signature: sig,
      identity: uidValid(uid) ? uid : null,
      fingerprint: hash(raw.text),
      version: versionOf(ctx.id, file, raw.text),
    };
    if (cache.size >= 4000) cache.delete(cache.keys().next().value);
    cache.set(full, record);
    return record;
  }
  async function scan(ctx) {
    const files = [],
      omitted = { count: 0 },
      oversized = [];
    // Un dossier caché est hors du périmètre de lecture. Une grande note est
    // identifiée par son nom seul, sans ouvrir son contenu. Les autres échecs
    // (répertoire inaccessible, plafond atteint, etc.) rendent le relevé incertain.
    let bytes = 0,
      dirs = 0;
    async function visit(root, parts) {
      const entries = await fs.readdir(root, { withFileTypes: true });
      entries.sort((a, b) => a.name.localeCompare(b.name, 'fr'));
      for (const entry of entries) {
        if (entry.name.startsWith('.')) continue;
        if (entry.isSymbolicLink()) {
          omitted.count++;
          continue;
        }
        if (entry.isDirectory()) {
          if (!part(entry.name) || parts.length >= MAX_DEPTH || ++dirs > 500) {
            omitted.count++;
            continue;
          }
          try {
            await visit(await directory(path.join(root, entry.name)), [...parts, entry.name]);
          } catch {
            omitted.count++;
          }
          continue;
        }
        if (!/\.md$/i.test(entry.name)) continue;
        if (!validFile(entry.name) || files.length >= MAX_FILES || bytes >= MAX_TOTAL) {
          omitted.count++;
          continue;
        }
        try {
          const file = [...parts, entry.name].join('/');
          if (!relfile(file)) {
            omitted.count++;
            continue;
          }
          const n = await readChecked(ctx, root, entry.name, file, true);
          if (bytes + n.size > MAX_TOTAL) {
            omitted.count++;
            continue;
          }
          files.push(n);
          bytes += n.size;
        } catch (e) {
          if (e.statusCode === 413) oversized.push(entry.name.slice(0, -3));
          else omitted.count++;
        }
      }
    }
    await visit(ctx.root, []);
    files.sort((a, b) => b.modified.localeCompare(a.modified) || a.file.localeCompare(b.file, 'fr'));
    return { files, skipped: omitted.count + oversized.length, incomplete: omitted.count > 0, oversized };
  }
  async function create(ctx, input) {
    const title = typeof input.title === 'string' ? input.title.normalize('NFC').trim() : '';
    const kind = input.kind ?? 'note';
    const text = typeof input.text === 'string' ? input.text.replace(/\r\n?/g, '\n').trim() : '';
    if (!validLabel(title) || /\.md$/i.test(title) || !kinds.includes(kind))
      throw fail('Titre simple requis, sans extension ni caractères réservés.');
    validateBody(text);
    const sub = input.folder || '';
    const file = (sub ? sub + '/' : '') + title + '.md';
    if (!relfile(file)) throw missing();
    const back = 'http://127.0.0.1:' + port + '/#/projets/' + encodeURIComponent(ctx.id);
    const uid = randomUUID();
    const body = [
      '---',
      'projet: ' + JSON.stringify(ctx.id),
      'origine: ' + kind,
      'creation: ' + iso(),
      'nexus-id: ' + uid,
      '---',
      '',
      text,
      '',
      '---',
      '[Revenir au projet dans NEXUS](' + back + ')',
      '',
    ].join('\n');
    validateBody(body);
    await assertPrivacy(ctx.p, title + '\n' + body);
    const dir = await safeSubdir(ctx.root, sub ? sub.split('/') : [], true);
    const conflict = () => fail('Ce titre existe dans ce dossier. Ouvre la note ou utilise un autre titre.', 409);
    if ((await fs.readdir(dir)).some((f) => norm(f) === norm(title + '.md'))) throw conflict();
    await putNew(dir, title + '.md', body, conflict);
    const result = await read(ctx, file);
    if (result.text !== body) throw changed();
    return result;
  }
  async function histories(ctx, uid) {
    if (!uidValid(uid)) throw missing();
    return ensure(path.join(await ensure(path.join(ctx.meta, 'historique')), uid));
  }
  async function history(ctx, uid, version) {
    const dir = await histories(ctx, uid);
    if (!version) {
      const versions = (await fs.readdir(dir))
        .filter((n) => /^\d{13}-[a-f0-9]{64}\.md$/.test(n))
        .map((n) => n.slice(0, -3))
        .sort()
        .reverse();
      return { versions: versions.slice(0, 80), total: versions.length };
    }
    if (!/^\d{13}-[a-f0-9]{64}$/.test(version)) throw missing();
    const { text } = await readNote(dir, version + '.md');
    if (hash(text) !== version.slice(14)) throw missing();
    return { text };
  }
  async function save(ctx, uid, { file, version, text }) {
    if (!versionValid(version)) throw fail('Version manquante.');
    validateBody(text);
    const old = await read(ctx, file);
    if (old.version !== version) throw changed();
    if (old.text === text) return old;
    await assertPrivacy(ctx.p, old.title + '\n' + text);
    const dir = await histories(ctx, uid);
    const dest = path.join(ctx.root, file);
    const before = path.join(dir, Date.now() + '-' + old.fingerprint + '.md');
    await durable(before, old.text);
    // Ce témoin précède tout déplacement. Après une interruption on rétablit
    // le fichier qui manque sans écraser un changement intervenu dans Obsidian.
    const nonce = randomUUID();
    const journal = path.join(ctx.meta, 'ecriture.json');
    await atomJson(journal, { file, nonce, uid });
    const { held, temp } = paths(dest, nonce);
    try {
      await durable(temp, text);
      await checkpoint('prepared');
      if ((await read(ctx, file)).version !== version) throw changed();
      await fs.rename(dest, held);
      await checkpoint('held');
      if ((await checkedText(held)) !== old.text) throw changed();
      await directory(path.dirname(dest));
      await install(temp, dest, changed);
      await checkpoint('installed');
    } finally {
      await recover(ctx);
    }
    cache.delete(dest);
    const fresh = await read(ctx, file);
    if (fresh.text !== text) throw changed();
    return fresh;
  }
  async function recover(ctx) {
    const journal = path.join(ctx.meta, 'ecriture.json');
    const pending = await readJson(journal, null);
    if (!pending) return;
    const { file, uid, nonce } = pending;
    if (!relfile(file) || !uidValid(uid) || !uidValid(nonce))
      throw fail('Reprise de la note impossible. Vérifie la sauvegarde.', 409);
    const parts = file.split('/'),
      leaf = parts.pop();
    const dest = path.join(await safeSubdir(ctx.root, parts), leaf);
    const { held, temp } = paths(dest, nonce);
    // Si les deux noms existent encore, retirer seulement le lien temporaire.
    // Ne jamais suivre une redirection ni choisir entre deux textes différents.
    const saved = await statIfPresent(held);
    const newFile = await statIfPresent(temp);
    const current = await statIfPresent(dest);
    if (newFile && current && newFile.dev === current.dev && newFile.ino === current.ino) await fs.unlink(temp);
    if (saved) {
      const backup = await checkedText(held);
      if (!current) {
        await fs.copyFile(held, dest, 1);
        if ((await checkedText(dest)) !== backup) throw changed();
      } else {
        const dir = await histories(ctx, uid);
        const suffix = '-' + hash(backup) + '.md';
        if (!(await fs.readdir(dir)).some((name) => name.endsWith(suffix)))
          await durable(path.join(dir, Date.now() + suffix), backup);
      }
      if ((await checkedText(held)) !== backup) throw changed();
      await fs.unlink(held);
    }
    await removeTemp(temp);
    await fs.unlink(journal);
    cache.delete(dest);
  }
  async function snapshot(ctx, raw) {
    const name = raw.version + '.md';
    const dir = await ensure(path.join(ctx.meta, 'copies'));
    await fs.writeFile(path.join(dir, name), raw.text, { flag: 'wx' }).catch((e) => {
      if (e.code !== 'EEXIST') throw e;
    });
    const ref = { title: raw.title, file: raw.file, version: raw.version, date: iso() };
    await approved(ctx, ref);
    return ref;
  }
  async function approved(ctx, ref) {
    if (!ref || !versionValid(ref.version) || !relfile(ref.file)) throw missing();
    const dir = await directory(path.join(ctx.meta, 'copies'));
    const { text } = await readNote(dir, ref.version + '.md');
    if (versionOf(ctx.id, ref.file, text) !== ref.version) throw fail('La copie approuvée est altérée.', 409);
    return text;
  }
  return {
    settings,
    project,
    recover,
    scan,
    read,
    details,
    create,
    save,
    history,
    snapshot,
    approved,
    verifyFolder,
    validTitle: validLabel,
    versionOf,
  };
}
