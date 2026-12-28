import path from 'node:path';
import { fail, hash, readAttachment, MAX_ATTACHMENT_BYTES } from './coffre.mjs';
import { checkEmbeds, MAX_NOTE_BYTES } from './fichiers-notes.mjs';
import { getApercu, readApercuBuffer, updateApercu } from './apercus.mjs';
import { assertPrivacy } from './project-context.mjs';
import { fold, withoutSourceLink } from '../public/js/coffre.mjs';
import { noteBody } from '../public/js/obsidian-format.mjs';
const types = { png: 'image/png', jpg: 'image/jpeg', webp: 'image/webp', gif: 'image/gif' };
const asTitle = (s) =>
  s
    .replace(/[\\/:*?"<>|#^[\]\x00-\x1f]/g, ' ')
    .replace(/\s+/g, ' ')
    .replace(/\.md$/i, '')
    .trim()
    .slice(0, 98)
    .replace(/[\s.]+$/, '') || 'Document';
function sniff(bytes) {
  if (bytes.subarray(0, 8).toString('hex') === '89504e470d0a1a0a') return 'png';
  if (bytes.subarray(0, 3).toString('hex') === 'ffd8ff') return 'jpg';
  if (bytes.subarray(0, 4).toString() === 'RIFF' && bytes.subarray(8, 12).toString() === 'WEBP') return 'webp';
  if (/^GIF8[79]a/.test(bytes.subarray(0, 6).toString())) return 'gif';
  throw fail('Format de l’image non reconnu. Le document d’origine est inchangé.');
}
export async function media(disk, id, name) {
  const ctx = await disk.project(id);
  const bytes = await readAttachment(path.join(ctx.root, 'Fichiers'), name);
  if (name.endsWith('.txt')) return { bytes, mime: 'text/plain; charset=utf-8' };
  const ext = sniff(bytes);
  if (!name.endsWith('.' + ext)) throw fail('Extension incorrecte.', 409);
  return { bytes, mime: types[ext] };
}
function prepare(attachments, bytes, suffix = '') {
  if (!bytes.length || bytes.length > MAX_ATTACHMENT_BYTES) throw fail('Taille de la pièce jointe invalide.', 413);
  const file = hash(bytes) + '.' + (suffix || sniff(bytes));
  attachments.set(file, bytes);
  return file;
}
function markdown(attachments, text, folder) {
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
      result += '![[' + folder + '/Fichiers/' + file + ']]' + (label ? '\n\n*' + label + '*' : '');
    } else if (/^https?:\/\//i.test(src)) {
      result += '[' + (label || 'Image distante') + '](' + src + ')';
    } else result += '*Image externe non jointe' + (label ? ' · ' + label : '') + '*';
    last = match.index + match[0].length;
  }
  return result + text.slice(last);
}
const canonical = (s) => s.replace(/\r\n?/g, '\n').trim();
const documentConflict = () => fail('Le livrable ou ses annotations ont changé. Rouvre la révision.', 409);
function provenance(doc, fingerprint, archiveKey) {
  const metadata = {
    'nexus-livrable': doc.id,
    'nexus-document': doc.documentId || doc.id,
    'nexus-revision': doc.revision || 1,
    'nexus-empreinte': fingerprint,
    'nexus-archive': archiveKey,
    'nexus-source': doc.origin?.kind || 'manual',
  };
  if (doc.parentId) metadata['nexus-parent'] = doc.parentId;
  // Pas de chemin de fichier, d'URL distante ni de copie de la conversation.
  for (const id of ['threadId', 'runId', 'messageId', 'environmentId', 'attachmentId']) {
    if (doc.origin?.[id]) metadata['nexus-' + id] = doc.origin[id];
  }
  return metadata;
}
function annotations(notes, legacy = false) {
  if (!notes.length) return [];
  return ['## Mes annotations', ...notes.slice().reverse().map((n) => {
    const excerpt = n.extrait ? '> ' + n.extrait.replace(/\r?\n/g, '\n> ') + '\n\n' : '';
    if (legacy) return excerpt + n.texte;
    const info = [n.auteur, n.le, n.statut === 'traitee' ? 'Traitée' : 'Ouverte'];
    if (n.provenance?.revision) info.push('Reprise de la révision ' + n.provenance.revision);
    if (n.aReplacer) info.push('À replacer');
    if (n.zone) {
      const { x, y, w, h } = n.zone;
      const pct = (v) => +(v * 100).toFixed(2) + ' %';
      info.push('Zone à ' + pct(x) + ', ' + pct(y) + ' · ' + pct(w) + ' × ' + pct(h));
    }
    return '### ' + info.filter(Boolean).join(' · ') + '\n\n' + excerpt + n.texte;
  })];
}
function decisionText(fields) {
  const groups = [
    ['decision', 'Décision'], ['options', 'Options envisagées'], ['raisons', 'Raisons'],
    ['consequences', 'Conséquences'], ['source', 'Source'],
  ];
  return groups.map(([key, title]) => {
    const value = fields?.[key] ?? '';
    if (typeof value !== 'string' || value.includes('\0')) throw fail('Champ de décision invalide.');
    if (key === 'decision' && !value.trim()) throw fail('Renseigne la décision avant de créer la fiche.');
    return '## ' + title + '\n\n' + (value.trim() || 'À préciser');
  }).join('\n\n');
}
function staticPng(value) {
  if (typeof value !== 'string' || value.length > 700000 || !/^[A-Za-z0-9+/]+=*$/.test(value))
    throw fail('Copie statique invalide ou trop grande.', 400);
  const bytes = Buffer.from(value, 'base64');
  if (sniff(bytes) !== 'png' || bytes.length < 45 || bytes.toString('ascii', 12, 16) !== 'IHDR' ||
      ![16, 20].every((pos) => bytes.readUInt32BE(pos) > 0 && bytes.readUInt32BE(pos) <= 1600) ||
      bytes.subarray(-12).toString('hex') !== '0000000049454e44ae426082')
    throw fail('Copie statique PNG invalide.');
  return bytes;
}
export function archiveTools(disk, obsidian, port) {
  const get = (id, q = {}) => obsidian.request(id, 'GET', { searchParams: new URLSearchParams(q) });
  async function assign(b) {
    const c = await disk.project(b.projectId);
    const doc = await getApercu(b.id, { includeContent: false });
    if (doc.projectId || doc.majLe !== b.version)
      throw fail('Le document a déjà changé de projet. Rouvre-le.', 409);
    if (c.p.editPolicy === 'none' || doc.format === 'lot' || doc.lotId)
      throw fail('Document non classable dans ce projet.', 403);
    await disk.assertWritable(c);
    return updateApercu(doc.id, { projectId: c.id }, { version: b.version, projectId: '' });
  }
  async function keep(b, decision) {
    const c = await disk.project(b.projectId), id = c.id;
    if (c.p.editPolicy === 'none') throw fail('Ce projet est en lecture seule.', 403);
    const source = await getApercu(b.id, { includeContent: false });
    if (source.projectId !== id) throw fail('Vérifie le projet du livrable.', 403);
    const { meta: doc, buffer } = await readApercuBuffer(b.id);
    if (doc.projectId !== id) throw fail('Vérifie le projet du livrable.', 403);
    if (doc.format === 'lot' || doc.lotId) throw fail('Les lots restent dans Livrables.', 403);
    const fingerprint = hash(buffer);
    if (doc.fingerprint && doc.fingerprint !== fingerprint) throw fail('La source du livrable a changé.', 409);
    const kind = decision ? 'decision' : 'apercu';
    const folder = disk.settings.folders[id], attachments = new Map();
    const revision = doc.revision || 1;
    const link = '[Revoir le livrable · révision ' + revision + '](http://127.0.0.1:' + port + '/#/livrables/' + doc.id + ')';
    let body;
    if (decision) {
      body = decisionText(b.fields);
    } else if (doc.format === 'image') {
      const file = prepare(attachments, buffer);
      body = [doc.resume, '![[' + folder + '/Fichiers/' + file + ']]'].filter(Boolean).join('\n\n');
    } else if (['html', 'svg'].includes(doc.format)) {
      const file = prepare(attachments, buffer, doc.format + '.txt');
      body = (doc.resume || 'Visuel interactif disponible dans Livrables.') +
        '\n\n[[' + folder + '/Fichiers/' + file + '|Source du visuel en texte]]';
    } else {
      body = markdown(attachments, buffer.toString('utf8') || doc.resume || doc.titre, folder);
      if (
        Buffer.byteLength(body) > 110 * 1024 ||
        /<\s*(?:script|img|iframe|audio|video|style|link|embed|object|source)\b|!\[[^\]]*\]\s*[\[(]/i.test(body)
      ) {
        const file = prepare(attachments, buffer, doc.format + '.txt');
        body = (doc.resume || 'Document conservé en pièce jointe.') +
          '\n\n[[' + folder + '/Fichiers/' + file + '|Lire la source complète]]';
      }
    }
    const key = hash(JSON.stringify([kind, id, doc.id, revision, fingerprint,
      decision ? [b.title, canonical(body)] : doc.notes]));
    const { notes, incomplete } = await get(id);
    const old = notes.filter((n) => n.source === doc.id && n.kind === kind);
    const retain = async () => {
      await disk.assertWritable(c);
      const fresh = await getApercu(doc.id, { includeContent: false });
      if (fresh.projectId !== id || fresh.majLe !== b.version) throw documentConflict();
      if (!fresh.lieAuCoffre || !fresh.epingle)
        await updateApercu(doc.id, { lieAuCoffre: true, epingle: true }, { version: b.version, projectId: id });
    };
    for (const n of old) {
      let same = n.archiveKey === key;
      if (!n.archiveKey && !decision) {
        const original = await get(id, { note: n.file });
        const before = canonical(withoutSourceLink(noteBody(original.text), doc.id));
        const legacy = canonical([body.replace('disponible dans Livrables.', 'disponible dans l’Atelier.'),
          ...annotations(doc.notes, true)].join('\n\n'));
        same = before === legacy;
      }
      if (!same) continue;
      // Un accusé perdu après l'épinglage peut être rejoué avec l'ancienne date.
      if (!doc.lieAuCoffre || !doc.epingle) await retain();
      return { file: n.file, version: n.version, existing: true, assets: attachments.size };
    }
    if (doc.majLe !== b.version) throw documentConflict();
    if (incomplete) throw fail('Inventaire incomplet. Actualise le coffre pour éviter une note en double.', 409);
    if (!decision && old.length && b.separate !== true)
      throw fail('Cette révision est déjà en note. Pour garder les nouvelles annotations, choisis une copie séparée.', 409);
    if (decision && (typeof b.title !== 'string' || !disk.validTitle(b.title.trim())))
      throw fail('Choisis un titre simple pour la fiche de décision.');
    const base = decision ? b.title.trim() : asTitle(doc.titre + (revision > 1 ? ' · révision ' + revision : ''));
    const names = new Set(notes.map((n) => fold(n.title)));
    let title = base, num = 1;
    while (names.has(fold(title))) title = base.slice(0, 100) + ' (' + ++num + ')';
    if (!disk.validTitle(title) || /\.md$/i.test(title)) throw fail('Titre non accepté. Modifie le titre.');
    if (attachments.size && b.includeFiles !== true)
      throw fail('Ce livrable comporte des pièces jointes. Confirme leur copie dans le coffre.', 422);
    if (!decision && doc.format === 'svg' && b.staticPng) {
      const file = prepare(attachments, staticPng(b.staticPng));
      body += '\n\n![[' + folder + '/Fichiers/' + file + ']]';
    }
    const text = [body, ...(decision ? [] : annotations(doc.notes)), link].join('\n\n').trim();
    checkEmbeds(text);
    const metadata = provenance(doc, fingerprint, key);
    if (Buffer.byteLength(text) + Buffer.byteLength(JSON.stringify(metadata)) > MAX_NOTE_BYTES - 1024)
      throw fail('Contenu trop long. Conserve plutôt un extrait.', 413);
    await assertPrivacy(c.p, title + '\n' + text);
    await disk.assertWritable(c);
    const result = await obsidian.fromDocument(id, { kind, title, text }, {
      id: doc.id, version: b.version, pinned: !!doc.lieAuCoffre, metadata, retain, attachments, decision,
    });
    return { ...result, assets: attachments.size };
  }
  return { assign, archive: (b) => keep(b, false), decision: (b) => keep(b, true) };
}
