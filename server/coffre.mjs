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
import { wikiLinks, fold, sourceLink } from '../public/js/coffre.mjs';
import { noteBody, splitNexusNote } from '../public/js/obsidian-format.mjs';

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
// Les lignes de l'index ne contiennent ni le texte ni une autorisation. Un nouveau
// relevé de fichier (taille, identité ou dates différentes) remplace aussi son index.
const rows = new WeakMap(), searches = new WeakMap();
function searchable(raw) {
  if (!searches.has(raw)) searches.set(raw, fold(raw.file + '\n' + noteBody(raw.text)));
  return searches.get(raw);
}
function details(raw) {
  if (rows.has(raw)) return rows.get(raw);
  const { text, signature, ...row } = raw;
  const parts = splitNexusNote(text);
  const body = parts.body.trim();
  const property = (key) => {
    const matches = [...parts.prefix.matchAll(new RegExp('^' + key + ':[ \\t]*["\']?([\\w-]+)["\']?[ \\t]*\\r?$', 'gm'))];
    return matches.length === 1 ? matches[0][1] : '';
  };
  const kind = property('origine');
  const tags = [...new Set(Array.from(body.matchAll(/(?:^|\s)#([\p{L}0-9_/-]+)/gu), (m) => m[1]))].slice(0, 40);
  const id = property('nexus-livrable');
  const source = /^ap-[a-z0-9-]{4,48}$/.test(id) ? id : sourceLink(body)?.id || '';
  const revision = Number(property('nexus-revision'));
  const archive = property('nexus-archive');
  const summary = body
    .replace(/^# .+\r?\n/, '')
    .replace(/[*#>_~\[\]]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 135);
  const item = {
    ...row, tags, links: wikiLinks(body), kind: kinds.includes(kind) ? kind : 'note', source, summary,
    ...(source && revision > 0 && Number.isSafeInteger(revision) ? { sourceRevision: revision } : {}),
    ...(source && versionValid(archive) ? { archiveKey: archive } : {}),
  };
  rows.set(raw, item);
  return item;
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
async function checkedBytes(file, max = MAX_NOTE_BYTES) {
  const st = await fs.lstat(file);
  if (!st.isFile() || st.nlink !== 1 || st.size > max || path.relative(file, await fs.realpath(file)))
    throw changed();
  return fs.readFile(file);
}
async function checkedText(file) {
  return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(await checkedBytes(file));
}
export const MAX_ATTACHMENT_BYTES = 15 * 1024 * 1024;
const attachmentName = (name) => typeof name === 'string' &&
  /^[a-f0-9]{64}\.(?:png|jpg|gif|webp|(?:html|svg|markdown|text|code)\.txt)$/.test(name);
// Au plus 40 images intégrées et, si nécessaire, le texte du rapport.
const validAssets = (names) => Array.isArray(names) && names.length <= 41 && names.every(attachmentName);
const attachmentConflict = () => fail('Pièce jointe modifiée. Vérifie le fichier dans Obsidian.', 409);
export async function readAttachment(dir, name) {
  if (!attachmentName(name)) throw fail('Nom de pièce jointe refusé.', 404);
  const folder = await directory(dir).catch(() => {
    throw fail('Dossier des pièces jointes inaccessible.', 404);
  });
  const bytes = await checkedBytes(path.join(folder, name), MAX_ATTACHMENT_BYTES).catch(() => {
    throw fail('Pièce jointe absente ou inaccessible.', 404);
  });
  if (!name.startsWith(hash(bytes) + '.')) throw attachmentConflict();
  return bytes;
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
    await fs.copyFile(temp, dest, fs.constants.COPYFILE_EXCL).catch((err) => {
      if (err.code === 'EEXIST') throw conflict();
      throw err;
    });
  }
  await fs.unlink(temp);
}
export async function putNew(dir, file, body, conflict, nonce = randomUUID(), beforeInstall) {
  const dest = path.join(dir, file);
  const { temp } = paths(dest, nonce);
  await durable(temp, body).catch(async (e) => {
    if (e.code !== 'EEXIST') await removeTemp(temp);
    throw e;
  });
  try {
    if (beforeInstall) await beforeInstall();
    await directory(dir);
    await install(temp, dest, conflict);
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
  // L'inventaire et la préparation peuvent être longs. Repasser par la liaison
  // vérifie aussi le bail, les dossiers réels et l'éligibilité du projet.
  async function assertWritable(ctx) {
    const now = project ? await project(ctx.id) : ctx;
    if (!now || now.id !== ctx.id || now.p?.id !== ctx.id || now.binding !== ctx.binding ||
        now.root !== ctx.root || now.meta !== ctx.meta || now.guard !== ctx.guard ||
        now.p.path !== ctx.p.path || (now.p.nodeId || 'local') !== (ctx.p.nodeId || 'local'))
      throw notAllowed();
    if (ctx.p.editPolicy === 'none' || now.p.editPolicy === 'none')
      throw fail('Édition interdite pour ce projet.', 403);
  }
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
      // Borner les lectures en vol et consommer les résultats dans l'ordre du
      // parcours. Les plafonds et le traitement des sous-dossiers restent identiques.
      const batch = [];
      async function flush() {
        const results = await Promise.allSettled(batch.map(({ name, file }) =>
          readChecked(ctx, root, name, file, true)));
        for (const [i, result] of results.entries()) {
          if (result.status === 'rejected') {
            if (result.reason.statusCode === 413) oversized.push(batch[i].name.slice(0, -3));
            else omitted.count++;
          } else if (bytes + result.value.size > MAX_TOTAL) {
            omitted.count++;
          } else {
            files.push(result.value);
            bytes += result.value.size;
          }
        }
        batch.length = 0;
      }
      for (const entry of entries) {
        if (entry.name.startsWith('.')) continue;
        if (entry.isSymbolicLink()) {
          omitted.count++;
          continue;
        }
        if (entry.isDirectory()) {
          if (batch.length) await flush();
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
        const file = [...parts, entry.name].join('/');
        if (!relfile(file)) {
          omitted.count++;
          continue;
        }
        batch.push({ name: entry.name, file });
        if (batch.length >= 12 || files.length + batch.length >= MAX_FILES ||
            bytes + batch.length * MAX_NOTE_BYTES >= MAX_TOTAL) await flush();
      }
      if (batch.length) await flush();
    }
    await visit(ctx.root, []);
    files.sort((a, b) => b.modified.localeCompare(a.modified) || a.file.localeCompare(b.file, 'fr'));
    return { files, skipped: omitted.count + oversized.length, incomplete: omitted.count > 0, oversized };
  }
  const documentJournal = (ctx) => path.join(ctx.meta, 'livrable.json');
  const finishDocument = (ctx) => removeTemp(documentJournal(ctx));
  // Les pièces restent hors du coffre jusqu'au contrôle atomique du projet et
  // de la version de la source. Le témoin ne contient que leurs noms vérifiables.
  const stagedAsset = (ctx, nonce, i) => path.join(ctx.meta, '.nexus-' + nonce + '-' + i + '.tmp');
  async function discardAssets(ctx, pending) {
    for (const i of pending.assets.keys()) await removeTemp(stagedAsset(ctx, pending.nonce, i));
  }
  async function stageAssets(ctx, pending, attachments) {
    if (!pending.assets.length) return;
    const dir = path.join(ctx.root, 'Fichiers');
    const exists = await statIfPresent(dir);
    if (exists) await directory(dir);
    for (const [i, name] of pending.assets.entries()) {
      if (exists && await statIfPresent(path.join(dir, name))) await readAttachment(dir, name);
      await durable(stagedAsset(ctx, pending.nonce, i), attachments.get(name));
    }
  }
  async function publishDocument(ctx, pending, temp, dest, conflict, resuming = false) {
    await assertWritable(ctx);
    if (pending.assets.length) {
      const dir = await ensure(path.join(ctx.root, 'Fichiers'));
      for (const [i, name] of pending.assets.entries()) {
        const file = path.join(await directory(dir), name);
        const nonce = pending.nonce + '-' + i;
        // La copie locale permet un lien exclusif même si le registre et le
        // coffre sont sur deux disques. En reprise, seul son nom privé disparaît.
        if (resuming) await removeTemp(paths(file, nonce).temp);
        if (!(await statIfPresent(file))) {
          const bytes = await checkedBytes(stagedAsset(ctx, pending.nonce, i), MAX_ATTACHMENT_BYTES);
          if (!name.startsWith(hash(bytes) + '.')) throw attachmentConflict();
          await putNew(dir, name, bytes, attachmentConflict, nonce, () => assertWritable(ctx));
        }
        await readAttachment(dir, name);
        await checkpoint('document-asset');
      }
      await assertWritable(ctx);
    }
    await directory(ctx.root);
    if (hash(await checkedBytes(temp)) !== pending.fingerprint) throw changed();
    await install(temp, dest, conflict);
  }
  async function createDocument(ctx, file, body, document, conflict) {
    const nonce = randomUUID();
    const dest = path.join(ctx.root, file);
    const { temp } = paths(dest, nonce);
    const pending = {
      nonce, file, projectId: ctx.id, binding: ctx.binding, fingerprint: hash(body),
      id: document.id, version: document.version, pinned: document.pinned,
      decision: document.decision, assets: [...(document.attachments?.keys() ?? [])],
    };
    if (!validAssets(pending.assets)) throw attachmentConflict();
    await atomJson(documentJournal(ctx), pending);
    try {
      // Même si l'original était déjà épinglé, un Markdown complet ne doit
      // jamais faire reprendre une préparation de pièces restée inachevée.
      await stageAssets(ctx, pending, document.attachments);
      await durable(temp, body);
      await checkpoint('document-staged');
      await document.retain();
    } catch (e) {
      await discardAssets(ctx, pending);
      await removeTemp(temp);
      await finishDocument(ctx);
      throw e;
    }
    // Pour un original déjà lié, l'épinglage seul ne prouve pas que cette
    // demande a validé sa version. Un changement de titre ultérieur est permis.
    if (pending.pinned) {
      pending.confirmed = true;
      await atomJson(documentJournal(ctx), pending);
    }
    await checkpoint('document-pinned');
    await publishDocument(ctx, pending, temp, dest, conflict);
    await discardAssets(ctx, pending);
    await checkpoint('document-installed');
  }
  async function resumeDocument(ctx, retained) {
    // Une lecture ne doit ni publier, ni abandonner la saisie en attente.
    if (ctx.p.editPolicy === 'none') return null;
    const pending = await readJson(documentJournal(ctx), null);
    if (!pending) return null;
    if (pending.assets === undefined) pending.assets = []; // Témoin antérieur à la préparation des pièces.
    const { nonce, file, fingerprint, id } = pending;
    if (
      pending.projectId !== ctx.id || pending.binding !== ctx.binding || !uidValid(nonce) ||
      !validAssets(pending.assets) ||
      !validFile(file) || !versionValid(fingerprint) || !/^ap-[a-z0-9-]{4,48}$/.test(id)
    ) throw fail('Témoin de livrable illisible. Vérifie le registre.', 409);
    await assertWritable(ctx);
    const published = () => read(ctx, pending.file).catch((e) => {
      if (![404, 413].includes(e.statusCode)) throw e;
    });
    const dest = path.join(await directory(ctx.root), file);
    const { temp } = paths(dest, nonce);
    const staged = await statIfPresent(temp);
    const current = await statIfPresent(dest);
    if (staged) {
      if (!staged.isFile()) throw changed();
      // Un arrêt entre link et unlink laisse les deux noms du même fichier.
      // Une décision saisie ne peut pas être reconstituée depuis le livrable.
      const occupied = current && pending.decision === true && staged.nlink === 1 &&
        (await published())?.fingerprint !== fingerprint;
      if ((!current || occupied) && staged.size <= MAX_NOTE_BYTES &&
          await retained(pending) && hash(await checkedBytes(temp)) === fingerprint) {
        if (occupied) {
          const names = new Set((await fs.readdir(ctx.root)).map(norm));
          const base = file.slice(0, -3).slice(0, 100);
          let n = 2;
          do {
            pending.file = base + ' (' + n++ + ').md';
          } while (names.has(norm(pending.file)));
          await assertWritable(ctx);
          await atomJson(documentJournal(ctx), pending);
        }
        await publishDocument(ctx, pending, temp, path.join(ctx.root, pending.file), changed, true);
      } else await removeTemp(temp);
    }
    await discardAssets(ctx, pending);
    const note = await published();
    if (note?.fingerprint === fingerprint && details(note).source === id) return note;
    await finishDocument(ctx);
    return null;
  }
  async function create(ctx, input, document = null) {
    const title = typeof input.title === 'string' ? input.title.normalize('NFC').trim() : '';
    const kind = input.kind ?? 'note';
    const text = typeof input.text === 'string' ? input.text.replace(/\r\n?/g, '\n').trim() : '';
    if (!validLabel(title) || /\.md$/i.test(title) || !kinds.includes(kind))
      throw fail('Titre simple requis, sans extension ni caractères réservés.');
    validateBody(text);
    const sub = input.folder || '';
    if (document && sub) throw missing();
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
      ...(document ? Object.entries(document.metadata).map(([k, v]) => k + ': ' + JSON.stringify(v)) : []),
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
    await assertWritable(ctx);
    const dir = await safeSubdir(ctx.root, sub ? sub.split('/') : [], true);
    const conflict = () => fail('Ce titre existe dans ce dossier. Ouvre la note ou utilise un autre titre.', 409);
    if ((await fs.readdir(dir)).some((f) => norm(f) === norm(title + '.md'))) throw conflict();
    if (document) await createDocument(ctx, file, body, document, conflict);
    else await putNew(dir, title + '.md', body, conflict, undefined, () => assertWritable(ctx));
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
    await assertWritable(ctx);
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
      await assertWritable(ctx);
      await fs.rename(dest, held);
      await checkpoint('held');
      if ((await checkedText(held)) !== old.text) throw changed();
      await assertWritable(ctx);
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
    await assertWritable(ctx);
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
    assertWritable,
    recover,
    resumeDocument,
    finishDocument,
    scan,
    read,
    details,
    searchable,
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
