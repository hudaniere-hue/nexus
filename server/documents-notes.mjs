import fs from 'node:fs/promises';
import path from 'node:path';
import { fail, ensure, hash } from './coffre.mjs';
import { directory, checkEmbeds, MAX_NOTE_BYTES } from './fichiers-notes.mjs';
import { getApercu, readApercuBuffer, updateApercu } from './apercus.mjs';
import { assertPrivacy } from './project-context.mjs';
import { fold } from '../public/js/coffre.mjs';
const types = { png: 'image/png', jpg: 'image/jpeg', webp: 'image/webp', gif: 'image/gif' };
const asTitle = (s) =>
  s
    .replace(/[\\/:*?"<>|#^[\]\x00-\x1f]/g, ' ')
    .replace(/\s+/g, ' ')
    .replace(/\.md$/i, '')
    .trim()
    .slice(0, 98)
    .replace(/[\s.]+$/, '') || 'Document';
const limit = 15 * 1024 * 1024;
function sniff(bytes) {
  if (bytes.subarray(0, 8).toString('hex') === '89504e470d0a1a0a') return 'png';
  if (bytes.subarray(0, 3).toString('hex') === 'ffd8ff') return 'jpg';
  if (bytes.subarray(0, 4).toString() === 'RIFF' && bytes.subarray(8, 12).toString() === 'WEBP') return 'webp';
  if (/^GIF8[79]a/.test(bytes.subarray(0, 6).toString())) return 'gif';
  throw fail('Format de l’image non reconnu. Le document d’origine est inchangé.');
}
async function validated(dir, name) {
  await directory(dir).catch(() => {
    throw fail('Dossier des pièces jointes inaccessible.', 404);
  });
  const target = path.join(dir, name);
  const st = await fs.lstat(target).catch(() => null);
  if (!st?.isFile() || st.nlink !== 1 || st.size > limit || path.relative(target, await fs.realpath(target)))
    throw fail('Pièce jointe absente ou inaccessible.', 404);
  const bytes = await fs.readFile(target);
  if (!name.startsWith(hash(bytes) + '.'))
    throw fail('Pièce jointe modifiée. Vérifie le fichier dans Obsidian.', 409);
  return bytes;
}
export async function media(disk, id, name) {
  if (!/^[a-f0-9]{64}\.(?:png|jpg|gif|webp|(?:html|svg|markdown|text|code)\.txt)$/.test(name))
    throw fail('Nom de pièce jointe refusé.', 404);
  const ctx = await disk.project(id);
  const bytes = await validated(path.join(ctx.root, 'Fichiers'), name);
  if (name.endsWith('.txt')) return { bytes, mime: 'text/plain; charset=utf-8' };
  const ext = sniff(bytes);
  if (!name.endsWith('.' + ext)) throw fail('Extension incorrecte.', 409);
  return { bytes, mime: types[ext] };
}
function prepare(attachments, bytes, suffix = '') {
  if (!bytes.length || bytes.length > limit) throw fail('Taille de la pièce jointe invalide.', 413);
  const file = hash(bytes) + '.' + (suffix || sniff(bytes));
  attachments.set(file, bytes);
  return file;
}
async function persist(ctx, file, bytes) {
  const folder = await ensure(path.join(ctx.root, 'Fichiers'));
  await fs.writeFile(path.join(folder, file), bytes, { flag: 'wx' }).catch((e) => {
    if (e.code !== 'EEXIST') throw e;
  });
  await validated(folder, file);
  return file;
}
function markdown(attachments, text, folder, assets) {
  const pattern = /!\[([^\]\n]*)\]\(\s*(?:<([^>\n]+)>|([^\s\n]+?))(?:\s+"[^"\n]*")?\s*\)/g;
  let result = '',
    last = 0,
    count = 0;
  for (const match of text.matchAll(pattern)) {
    if (++count > 40) throw fail('Trop d’images intégrées dans ce rapport.', 413);
    const src = match[2] || match[3],
      label = match[1].slice(0, 180);
    result += text.slice(last, match.index);
    const inline = src.match(/^data:image\/(?:jpeg|png|gif|webp);base64,([A-Za-z0-9+/]+=*)$/i);
    if (inline) {
      const file = prepare(attachments, Buffer.from(inline[1], 'base64'));
      assets.push(file);
      result += '![[' + folder + '/Fichiers/' + file + ']]' + (label ? '\n\n*' + label + '*' : '');
    } else if (/^https?:\/\//i.test(src)) {
      result += '[' + (label || 'Image distante') + '](' + src + ')';
    } else result += '*Image externe non jointe' + (label ? ' · ' + label : '') + '*';
    last = match.index + match[0].length;
  }
  return result + text.slice(last);
}
export function archiveTools(disk, obsidian, port) {
  const get = (id, q = {}) => obsidian.request(id, 'GET', { searchParams: new URLSearchParams(q) });
  async function assign(b) {
    const c = await disk.project(b.projectId);
    const doc = await getApercu(b.id);
    if (doc.projectId || doc.majLe !== b.version)
      throw fail('Le document a déjà changé de projet. Rouvre-le.', 409);
    if (c.p.editPolicy === 'none' || doc.format === 'lot' || doc.lotId)
      throw fail('Document non classable dans ce projet.', 403);
    return updateApercu(doc.id, { projectId: c.id }, { version: b.version, projectId: '' });
  }
  async function archive(b) {
    const c = await disk.project(b.projectId),
      id = c.id;
    const doc = await getApercu(b.id);
    if (doc.projectId !== id) throw fail('Vérifie le projet du document.', 403);
    if (doc.majLe !== b.version) throw fail('Les annotations ont changé. Rouvre le document.', 409);
    const folder = disk.settings.folders[id],
      assets = [];
    const { notes } = await get(id);
    const old = notes.filter((n) => n.source === doc.id);
    if (c.p.editPolicy === 'none' || doc.format === 'lot' || doc.lotId)
      throw fail('Les lots et les projets en lecture seule restent dans Aperçus.', 403);
    const attachments = new Map();
    let body;
    if (doc.format === 'image') {
      const { buffer } = await readApercuBuffer(doc.id);
      const file = prepare(attachments, buffer);
      assets.push(file);
      body = [doc.resume, '![[' + folder + '/Fichiers/' + file + ']]'].filter(Boolean).join('\n\n');
    } else if (['html', 'svg'].includes(doc.format)) {
      const { buffer } = await readApercuBuffer(doc.id);
      const file = prepare(attachments, buffer, doc.format + '.txt');
      assets.push(file);
      body =
        (doc.resume || 'Visuel interactif disponible dans l’Atelier.') +
        '\n\n[[' +
        folder +
        '/Fichiers/' +
        file +
        '|Source du visuel en texte]]';
    } else {
      body = markdown(attachments, doc.contenu || doc.resume || doc.titre, folder, assets);
      if (
        Buffer.byteLength(body) > 110 * 1024 ||
        /<\s*(?:script|img|iframe|audio|video|style|link|embed|object|source)\b|!\[[^\]]*\]\s*[\[(]/i.test(body)
      ) {
        const { buffer } = await readApercuBuffer(doc.id);
        const file = prepare(attachments, buffer, doc.format + '.txt');
        assets.push(file);
        body =
          (doc.resume || 'Document conservé en pièce jointe.') +
          '\n\n[[' +
          folder +
          '/Fichiers/' +
          file +
          '|Lire la source complète]]';
      }
    }
    const remarks = doc.notes
      .slice()
      .reverse()
      .map((n) => (n.extrait ? '> ' + n.extrait.replace(/\r?\n/g, '\n> ') + '\n\n' : '') + n.texte);
    const text = [
      body,
      ...(remarks.length ? ['## Mes annotations', ...remarks] : []),
      '[Revoir dans l’Atelier](http://127.0.0.1:' + port + '/#/discussion/' + id + '/' + doc.id + ')',
    ]
      .join('\n\n')
      .trim();
    // Le drapeau épinglé est compris par les versions antérieures lors d'un retour arrière.
    const retain = async () => {
      if (!doc.lieAuCoffre) await updateApercu(doc.id, { lieAuCoffre: true, epingle: true });
    };
    for (const n of old) {
      const original = await get(id, { note: n.file });
      if (original.text.includes('\n' + text + '\n')) {
        await retain();
        return { file: n.file, existing: true, assets: assets.length };
      }
    }
    if (old.length && !b.separate)
      throw fail('Cette note existe déjà. Tu peux conserver la version récente séparément.', 409);
    const base = asTitle(doc.titre),
      names = new Set(notes.map((n) => fold(n.title)));
    let title = base,
      num = 1;
    while (names.has(fold(title))) title = base + ' (' + ++num + ')';
    checkEmbeds(text);
    if (Buffer.byteLength(text) > MAX_NOTE_BYTES - 1024)
      throw fail('Contenu trop long. Conserve plutôt un extrait.', 413);
    await assertPrivacy(c.p, title + '\n' + text);
    if (attachments.size && !b.includeFiles)
      throw fail('Ce document comporte des pièces jointes. Confirme leur copie dans le coffre.', 422);
    const fresh = await getApercu(doc.id);
    if (fresh.projectId !== id || fresh.majLe !== b.version)
      throw fail('Le document a changé entre-temps. Rouvre-le.', 409);
    await disk.project(id);
    for (const [name, bytes] of attachments) await persist(c, name, bytes);
    const result = await obsidian.request(id, 'POST', null, { action: 'creer', kind: 'apercu', title, text });
    await retain();
    return { ...result, assets: assets.length };
  }
  return { assign, archive };
}
