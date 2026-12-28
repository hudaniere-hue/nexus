import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { createNexusServer } from '../server/index.mjs';
import { saveProjects } from '../server/store.mjs';
import { addApercuNote, createApercu, getApercu } from '../server/apercus.mjs';
import { createDisk } from '../server/coffre.mjs';
import { createMemory, initializeMemory } from '../server/memoire-notes.mjs';
import { archiveTools } from '../server/documents-notes.mjs';
import { createNoteIndex, noteKey, sourceLink, withoutSourceLink } from '../public/js/coffre.mjs';
import { selectText } from '../public/js/views/notes/ui.mjs';
import { noteAction, updateVisibleNote } from '../public/js/views/notes/carnet.mjs';
import { decisionSheet, staticPreview } from '../public/js/views/notes/livrable.mjs';

let root, vault, server, base;
const env = { ...process.env };
const projects = ['atelier', 'studio', 'bureau'];
const local = (file) => path.join(vault, 'atelier', file);
const original = (doc, opts = {}) => ({ projectId: doc.projectId, version: doc.majLe, id: doc.id, ...opts });
const create = (titre, args = {}) => createApercu({ titre, projectId: 'atelier', contenu: 'Contenu de ' + titre, ...args });
async function start() {
  server = await createNexusServer();
  await new Promise((ok) => server.listen(0, '127.0.0.1', ok));
  base = 'http://127.0.0.1:' + server.address().port;
}
async function stop() {
  server.closeAllConnections();
  await new Promise((ok) => server.close(ok));
  await server.notesClosed;
}
async function call(route, body, auth) {
  const res = await fetch(base + '/api/' + route, {
    method: body ? 'POST' : 'GET',
    headers: { 'Content-Type': 'application/json', ...(auth || { 'Sec-Fetch-Site': 'same-origin', Origin: base }) },
    body: body && JSON.stringify(body),
  });
  const data = await res.json();
  if (!res.ok) throw Object.assign(Error(data.error), { status: res.status });
  return data;
}
const request = (route, body, auth) => call('notes/' + route, body, auth);
const list = (params = {}, id = 'atelier') => call('projects/' + id + '/obsidian?' + new URLSearchParams(params));
const write = (body) => call('projects/atelier/obsidian', body);
const connect = async (projectId, mode) => request('relier', {
  vault, projectId, mode, revision: (await request('configuration')).revision,
});
const disconnect = async (projectId, more = {}) => request('deconnecter', {
  projectId, revision: (await request('configuration')).revision, ...more,
});

before(async () => {
  root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'nx-memoire129-')));
  vault = path.join(root, 'Coffre');
  Object.assign(process.env, {
    NEXUS_DATA_DIR: path.join(root, 'data'), NEXUS_PORT: '48723', NEXUS_NO_DRIVE_WATCH: '1', NEXUS_NO_DOT: '1',
  });
  await start();
  const entries = projects.map((id) => ({ id, name: id, path: path.join(root, 'Projet-' + id) }));
  for (const p of entries) await fs.mkdir(p.path);
  await saveProjects(entries);
  await assert.rejects(connect('atelier', 'automatique'), { status: 400 });
  await assert.rejects(fs.stat(vault), { code: 'ENOENT' });
  await connect('atelier');
  await connect('studio', 'assiste');
  await connect('bureau', 'manuel');
});
after(async () => {
  if (server?.listening) await stop();
  for (const name of ['NEXUS_PORT', 'NEXUS_DATA_DIR', 'NEXUS_NO_DRIVE_WATCH', 'NEXUS_NO_DOT']) {
    if (env[name] === undefined) delete process.env[name];
    else process.env[name] = env[name];
  }
  if (root && path.dirname(root) === os.tmpdir() && path.basename(root).startsWith('nx-memoire129-'))
    await fs.rm(root, { force: true, recursive: true });
});

test('Index par inventaire, 3 000 titres, homonymes, références inverses et retrait d’un projet', () => {
  const row = (id, file, links = []) => ({
    id, file, links, key: noteKey(id, file), title: file.split('/').at(-1).slice(0, -3),
    folder: file.split('/').slice(0, -1).join('/'),
  });
  const folders = { a: 'Atelier', b: 'Studio' };
  const a = row('a', 'Mer/Écho.md'), b = row('a', 'Lac/Écho.md'), c = row('b', 'Écho.md');
  const click = row('a', 'Mer/Mix.md', ['Écho#début', 'Écho|autre', 'Studio/Écho', 'Mix', 'Inconnu']);
  let visits = 0;
  const rows = Array.from({ length: 3000 }, (_, i) => ({
    ...row('a', 'Piste ' + i + '.md'),
    get links() { visits++; return ['Piste ' + ((i + 1) % 3000), 'Mer/Écho']; },
  }));
  const index = createNoteIndex(folders, [a, b, c, click, ...rows]);
  assert.equal(index.resolve('Écho', 'a', 'Mix.md'), null);
  assert.equal(index.resolve('e\u0301cho.MD', 'a', 'Mer/Mix.md'), a);
  assert.equal(index.resolve('Atelier/Lac/Écho#fin', 'b'), b);
  assert.equal(index.resolve('Écho', 'b'), c);
  assert.equal(index.resolve('Echo', 'a'), null);
  assert.equal(index.resolve('../Mer/Écho', 'a'), null);
  assert.deepEqual(index.neighbours(click), { outbound: [a, c], inbound: [], missing: ['Inconnu'] });
  assert.equal(index.neighbours(a).inbound.length, 3001);
  for (const r of rows) assert.equal(index.neighbours(r).inbound.length, 1);
  assert.equal(visits, 3000);
  const refreshed = createNoteIndex({ a: 'Atelier' }, [a, click]);
  assert.equal(refreshed.resolve('Écho', 'a'), a);
  assert.deepEqual(refreshed.neighbours(click).missing, ['Studio/Écho', 'Inconnu']);
});

test('Autonome par défaut, choix initial, reconnexion et révision des badges sans modifier le Markdown', async () => {
  const config = await request('configuration');
  assert.deepEqual(config.modes, { atelier: 'autonome', studio: 'assiste', bureau: 'manuel' });
  await disconnect('studio');
  await assert.rejects(connect('studio', 'autonome'), { status: 409 });
  assert.equal((await connect('studio')).modes.studio, 'assiste');
  const n = await write({ action: 'creer', title: 'Visible', text: '[[Avant]]' });
  const state = await list();
  await write({ ...n, action: 'lier' });
  const shared = await list();
  assert.ok(shared.revision > state.revision);
  assert.equal(shared.notes.find((r) => r.file === n.file).revision, n.version);
  await write({ action: 'retirer', version: n.version });
  const after = await list();
  const row = after.notes.find((r) => r.file === n.file);
  assert.equal(row.revision, '');
  assert.equal(row.version, n.version);
  assert.ok(after.revision > shared.revision);
  const src = await fs.readFile(local(n.file), 'utf8');
  await fs.writeFile(local(n.file), src.replace('[[Avant]]', '[[Après]]'));
  assert.deepEqual((await list({ q: 'apres' })).notes[0].links, ['Après']);
  assert.equal((await list({ q: 'Avant' })).notes.length, 0);
});

test('Une erreur de déconnexion, une association concurrente ou un autre projet préservent les passages', async () => {
  const n = await write({ action: 'creer', title: 'Sélection', text: 'Tout le texte.' });
  const { code } = await request('code', { projectId: 'atelier' });
  const { key } = await request('associer', { code, vault });
  const auth = { Authorization: 'Bearer ' + key };
  const push = () => request('extension', { action: 'passage', projectId: 'atelier', file: n.file, text: 'Tout' }, auth);
  await push();
  const first = (await request('boite')).passages[0];
  await assert.rejects(disconnect('atelier', { revision: -1 }), { status: 409 });
  await assert.rejects(disconnect('inconnu'), { status: 403 });
  await assert.rejects(disconnect(null), { status: 403 });
  await assert.rejects(request('code', { projectId: 'bureau' }), { status: 409 });
  await assert.rejects(request('extension', { action: 'deconnecter', projectId: 'studio' }, auth), { status: 403 });
  await disconnect('studio');
  assert.deepEqual((await request('boite')).passages, [first]);
  await push();
  await assert.rejects(disconnect('atelier', { passages: [first.id] }), { status: 409 });
  const all = (await request('boite')).passages;
  assert.equal(all.length, 2);
  await disconnect('atelier', { passages: all.map((p) => p.id) });
  await assert.rejects(push(), { status: 403 });
  assert.deepEqual((await request('boite')).passages, []);
  await connect('atelier');
  await connect('studio');
});

test('Archivage idempotent après changement de port, métadonnées réordonnées et modification privée', async () => {
  const origin = { kind: 't3', threadId: 'fil-a', environmentId: 'machine-b', messageId: 'message-c', attachmentId: 'piece-d' };
  const first = await create('Carnet', { origin });
  const { apercu } = await addApercuNote(first.id, { texte: 'Garder la marge.', extrait: 'Contenu', auteur: 'Test' });
  const input = original(apercu);
  const n = await request('archiver', input);
  const archive = await list({ note: n.file });
  assert.equal(archive.source, first.id);
  assert.equal(archive.kind, 'apercu');
  assert.equal(archive.sourceRevision, 1);
  assert.equal(archive.linked, false);
  assert.ok(archive.text.includes('nexus-threadId: "fil-a"'));
  assert.ok(archive.text.includes('nexus-empreinte: "' + first.fingerprint + '"'));
  assert.ok(archive.text.includes('#/livrables/' + first.id));
  assert.match(archive.text, /Test · .+ · Ouverte\n\n> Contenu\n\nGarder la marge/);
  const edited = archive.text.replace('projet:', 'tags: [utile]\nprojet:').replace('Contenu de Carnet', 'Version privée')
    .replace(/\[Revoir le livrable.+\n/, '').replaceAll('\n', '\r\n');
  const moved = 'Nouveau titre.md';
  await fs.rename(local(n.file), local(moved));
  await fs.writeFile(local(moved), edited);
  await stop();
  await start();
  const again = await request('archiver', input);
  assert.equal(again.existing, true);
  assert.equal(again.file, moved);
  assert.equal((await list({ note: moved })).source, first.id);
  assert.equal(await fs.readFile(local(moved), 'utf8'), edited);
  const more = await addApercuNote(first.id, { texte: 'Autre remarque.' });
  await assert.rejects(request('archiver', input), { status: 409 });
  await assert.rejects(request('archiver', original(more.apercu)), { status: 409 });
  const separate = await request('archiver', original(more.apercu, { separate: true }));
  assert.notEqual(separate.file, moved);
  const next = await create('Carnet', { contenu: 'Deuxième version.', parentId: first.id });
  const revised = await request('archiver', original(next));
  const result = await list({ note: revised.file });
  assert.equal(result.source, next.id);
  assert.equal(result.sourceRevision, 2);
  assert.ok(result.text.includes('nexus-document: "' + first.id + '"'));
  assert.ok(result.text.includes('nexus-parent: "' + first.id + '"'));
  assert.ok((await getApercu(next.id)).lieAuCoffre);
});

test('L’ancien lien Atelier fonctionne sur un port différent sans réécriture du Markdown', async () => {
  const doc = await create('Ancien lien');
  const link = '[Revoir dans l’Atelier](http://127.0.0.1:4123/#/discussion/atelier/' + doc.id + ')';
  const text = doc.contenu || 'Contenu de Ancien lien';
  const legacy = await write({ action: 'creer', kind: 'apercu', title: 'Lien ancien', text: text + '\n\n' + link });
  const again = await request('archiver', original(doc));
  assert.equal(again.file, legacy.file);
  assert.equal(again.existing, true);
  assert.equal(sourceLink(link).id, doc.id);
  assert.equal(withoutSourceLink(text + '\n\n' + link, doc.id), text);
  assert.ok((await list({ note: legacy.file })).text.includes(link));
});

test('Fiche privée et modifiable dans les trois modes, contrôle de la source et idempotence', async () => {
  for (const projectId of projects) {
    const doc = await create('Comparaison', { projectId, contenu: 'Ce texte ne doit pas être repris.' });
    const fields = { decision: 'Solution A', options: 'A ou B', raisons: 'Résultat du test', consequences: 'Régler le gain', source: 'Essai 2' };
    const req = original(doc, { title: 'Choix du jour', fields, share: true });
    const send = (payload) => request('fiche-decision', payload);
    await assert.rejects(send({ ...req, fields: { decision: ' ' } }), { status: 400 });
    await assert.rejects(send({ ...req, projectId: projectId === 'atelier' ? 'studio' : 'atelier' }), { status: 403 });
    await assert.rejects(send({ ...req, version: 'périmée' }), { status: 409 });
    await assert.rejects(send({ ...req, fields: { decision: '<script>code</script>' } }), { status: 400 });
    assert.ok(!(await getApercu(doc.id)).lieAuCoffre);
    const n = await send(req);
    assert.equal((await send(req)).existing, true);
    const note = await list({ note: n.file }, projectId);
    assert.equal(note.kind, 'decision');
    assert.equal(note.linked, false);
    assert.equal(note.revision, '');
    assert.equal(note.source, doc.id);
    assert.doesNotMatch(note.text, /Ce texte ne doit pas être repris/);
    for (const value of Object.values(fields)) assert.ok(note.text.includes(value));
    assert.equal((await list({ references: 1 }, projectId)).references.length, 0);
    const kept = await request('archiver', original(await getApercu(doc.id)));
    assert.notEqual(kept.file, n.file);
  }
});

test('Copie SVG inerte, PNG facultatif et accord explicite pour les fichiers', async () => {
  const doc = await create('Dessin', { format: 'svg', contenu: '<svg><script>alert(1)</script></svg>' });
  const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';
  await assert.rejects(request('archiver', original(doc, { staticPng: png })), { status: 422 });
  await assert.rejects(request('archiver', original(doc, { includeFiles: true, staticPng: 'YWJj' })), { status: 400 });
  const result = await request('archiver', original(doc, { includeFiles: true, staticPng: png }));
  const n = await list({ note: result.file });
  assert.equal(result.assets, 2);
  assert.match(n.text, /Fichiers\/[a-f0-9]{64}\.svg\.txt/);
  assert.match(n.text, /!\[\[atelier\/Fichiers\/[a-f0-9]{64}\.png\]\]/);
  assert.doesNotMatch(n.text, /<script/);
  assert.equal(await staticPreview('<!DOCTYPE svg><svg/>'), '');
});

test('Passage sélectionné ou note entière sans coupe, avertissement de liaison sans création de fiche', async () => {
  const text = 'contenu'.repeat(8000) + ' · fin';
  const old = globalThis.window, document = globalThis.document;
  try {
    const calls = [];
    const w = { current: { id: 'atelier', title: 'Source', text }, compose: (...args) => calls.push(args) };
    globalThis.document = { querySelector: () => ({ contains: () => true }) };
    globalThis.window = { getSelection: () => ({ toString: () => text }) };
    assert.equal(selectText({ contains: () => true }), text);
    await noteAction(w, 'n-to-t3');
    globalThis.window.getSelection = () => ({ isCollapsed: true });
    await noteAction(w, 'n-to-t3');
    assert.deepEqual(calls, Array(2).fill(['Depuis « Source »\n\n' + text, 'atelier']));
  } finally {
    if (old === undefined) delete globalThis.window;
    else globalThis.window = old;
    if (document === undefined) delete globalThis.document;
    else globalThis.document = document;
  }
  const result = decisionSheet({ ctx: { state: {} }, notice: (s) => s }, { id: 'ap-test', projectId: 'atelier' });
  assert.match(result, /Relier à Obsidian/);
});

test('Une révision de partage ou un changement de mode actualise les badges en cours de saisie', async () => {
  const old = globalThis.document;
  const tag = { dataset: {} }, mode = {}, warning = {};
  const ui = {
    '.nv-note-top .nc-access': tag, '.nc-tools .nc-mode span:not(.nv-i)': mode, '.nc-edit-warning': warning,
  };
  const w = {
    full: true, isEditing: () => true, draftFor: () => ({ version: 'v1' }), prefs: { file: 'Note.md' },
    priorList: 1, inventory: 2, modeLabel: 'Manuel', selected: { version: 'v1', revision: 'v1', linked: true },
    paint: () => assert.fail('Le brouillon doit rester ouvert'),
  };
  try {
    globalThis.document = { querySelector: (q) => ui[q] };
    await updateVisibleNote(w);
    assert.equal(tag.dataset.access, 'shared');
    assert.equal(warning.hidden, false);
    assert.match(mode.textContent, /Manuel/);
    w.inventory++;
    w.modeLabel = 'Assisté';
    w.selected = { version: 'v1', revision: '', linked: false };
    await updateVisibleNote(w);
    assert.equal(tag.dataset.access, 'private');
    assert.equal(warning.hidden, true);
    assert.match(mode.textContent, /Assisté/);
  } finally {
    if (old === undefined) delete globalThis.document;
    else globalThis.document = old;
  }
});

for (const name of ['document-staged', 'document-pinned', 'document-installed', 'conflit']) {
  test('Reprise après arrêt forcé du processus · ' + name, async () => {
    const stage = name === 'conflit' ? 'document-pinned' : name;
    const parent = path.join(root, name);
    const ctx = {
      id: 'atelier', root: path.join(parent, 'Atelier'), meta: path.join(parent, 'meta'),
      binding: randomUUID(), guard: path.join(parent, 'guard.json'), p: { id: 'atelier', name: 'Atelier' },
    };
    await fs.mkdir(ctx.root, { recursive: true });
    await fs.mkdir(ctx.meta);
    await initializeMemory(ctx);
    const doc = await create(name);
    const options = { vault: parent, folders: { atelier: 'Atelier' }, port: 48723 };
    const url = (f) => JSON.stringify(new URL('../server/' + f + '.mjs', import.meta.url).href);
    const code = [
      'import {createDisk} from ' + url('coffre'),
      'import {createMemory} from ' + url('memoire-notes'),
      'import {archiveTools} from ' + url('documents-notes'),
      'const ctx=' + JSON.stringify(ctx),
      'const disk=createDisk({...'+ JSON.stringify(options) + ',project:async()=>ctx,checkpoint:async s=>{if(s==="' + stage + '")process.exit(51)}})',
      'await archiveTools(disk,createMemory(disk).obsidian,48723).archive(' + JSON.stringify(original(doc)) + ')',
    ].join(';\n');
    const result = spawnSync(process.execPath, ['--input-type=module', '-e', code], {
      windowsHide: true, encoding: 'utf8', timeout: 15000,
    });
    assert.equal(result.status, 51, result.stderr);
    const conflict = path.join(ctx.root, 'conflit.md');
    if (name === 'conflit') await fs.writeFile(conflict, 'Texte personnel à préserver.');
    const disk = createDisk({ ...options, project: async () => ctx });
    const memory = createMemory(disk);
    const read = () => memory.obsidian.request('atelier', 'GET', { searchParams: new URLSearchParams() });
    assert.equal((await read()).notes.length, stage === 'document-staged' ? 0 : 1);
    const retry = name === 'conflit' ? await getApercu(doc.id) : doc;
    const kept = await archiveTools(disk, memory.obsidian, 48723).archive(original(retry));
    if (name === 'conflit') {
      assert.equal(await fs.readFile(conflict, 'utf8'), 'Texte personnel à préserver.');
      assert.notEqual(kept.file, 'conflit.md');
      assert.equal((await read()).notes.length, 2);
    } else {
      assert.equal((await read()).notes.length, 1);
      assert.deepEqual(await fs.readdir(ctx.root), [kept.file]);
    }
    assert.equal((await read()).references.length, 0);
    assert.ok((await getApercu(doc.id)).epingle);
    await assert.rejects(fs.stat(path.join(ctx.meta, 'livrable.json')), { code: 'ENOENT' });
  });
}
