import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createApercu, getApercu, updateApercu } from '../server/apercus.mjs';
import { createDisk, hash } from '../server/coffre.mjs';
import { archiveTools, media } from '../server/documents-notes.mjs';
import { createBindings } from '../server/liaisons-notes.mjs';
import { createMemory } from '../server/memoire-notes.mjs';
import { createNotes } from '../server/notes.mjs';
import { getStoredProjects, saveProjects } from '../server/store.mjs';

const port = 48546;
const absent = (file) => assert.rejects(fs.lstat(file), { code: 'ENOENT' });
const source = (doc) => ({ projectId: doc.projectId, version: doc.majLe, id: doc.id });
const read = (memory) => memory.obsidian.request('alpha', 'GET', { searchParams: new URLSearchParams() });
const command = { action: 'retenir', projectId: 'alpha', title: 'Une méthode', text: 'Mesurer le gain.' };
const html = '<p>Maquette de test</p>';
const attachment = hash(html) + '.html.txt';

async function fixture(t) {
  const tmp = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'nx-publication-')));
  const vault = path.join(tmp, 'Coffre');
  const previous = { NEXUS_DATA_DIR: process.env.NEXUS_DATA_DIR, NEXUS_PORT: process.env.NEXUS_PORT };
  process.env.NEXUS_DATA_DIR = path.join(tmp, 'data');
  process.env.NEXUS_PORT = String(port);
  const bindings = createBindings(port);
  t.after(async () => {
    await bindings.close();
    for (const [k, v] of Object.entries(previous)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    if (path.dirname(tmp) === os.tmpdir() && path.basename(tmp).startsWith('nx-publication-'))
      await fs.rm(tmp, { recursive: true, force: true });
  });
  const projects = ['alpha', 'beta'].map((id) => ({
    id, name: id, path: path.join(tmp, 'Projet-' + id), editPolicy: 'full',
  }));
  for (const p of projects) await fs.mkdir(p.path);
  await saveProjects(projects);
  await bindings.connect({ projectId: 'alpha', vault, revision: 0 });
  const c = await bindings.context('alpha');
  const open = (checkpoint) => {
    const disk = createDisk({ vault, folders: bindings.folders, port, project: bindings.context, checkpoint });
    const memory = createMemory(disk);
    return { disk, memory, docs: archiveTools(disk, memory.obsidian, port) };
  };
  const change = (patch) => saveProjects([{ ...projects[0], ...patch }, projects[1]]);
  return { c, projects, change, bindings, open };
}

test('Fiche épinglée interrompue en lecture seule, puis reprise exacte et privée', async (t) => {
  const { c, open, change } = await fixture(t);
  const doc = await createApercu({ projectId: c.id, titre: 'Plan', contenu: 'Document source' });
  const input = { ...source(doc), title: 'Décision', fields: { decision: 'Choix unique saisi dans le formulaire' } };
  const { docs } = open((stage) => {
    if (stage === 'document-pinned') throw Error('Arrêt simulé');
  });
  await assert.rejects(docs.decision(input), /Arrêt simulé/);
  assert.ok((await getApercu(doc.id)).lieAuCoffre);
  const journal = path.join(c.meta, 'livrable.json');
  // Une interruption peut aussi dater de la version sans manifeste des pièces.
  const legacy = JSON.parse(await fs.readFile(journal, 'utf8'));
  delete legacy.assets;
  delete legacy.decision;
  await fs.writeFile(journal, JSON.stringify(legacy));
  const witness = await fs.readFile(journal, 'utf8');
  const { nonce, file } = JSON.parse(witness);
  const staged = path.join(c.root, '.nexus-' + nonce + '.tmp');
  const text = await fs.readFile(staged, 'utf8');
  assert.ok(text.includes(input.fields.decision));
  const guard = await fs.readFile(c.guard, 'utf8');
  await change({ editPolicy: 'none' });
  for (let i = 0; i < 2; i++) {
    const { memory } = open();
    assert.deepEqual((await read(memory)).notes, []);
    await assert.rejects(memory.tool(command), { statusCode: 403 });
    await absent(path.join(c.root, file));
    assert.equal(await fs.readFile(journal, 'utf8'), witness);
    assert.equal(await fs.readFile(staged, 'utf8'), text);
    assert.equal(await fs.readFile(c.guard, 'utf8'), guard);
  }
  await change({ editPolicy: 'full' });
  const { memory } = open();
  const recovered = await read(memory);
  assert.equal(recovered.notes.length, 1);
  assert.equal(recovered.notes[0].kind, 'decision');
  assert.equal(recovered.notes[0].linked, false);
  assert.deepEqual(recovered.references, []);
  assert.equal(await fs.readFile(path.join(c.root, file), 'utf8'), text);
  assert.equal((await read(memory)).revision, recovered.revision);
  await absent(staged);
  await absent(journal);
});

test('Une décision validée sur une source déjà épinglée survit au renommage et à un titre occupé', async (t) => {
  const { c, open, change } = await fixture(t);
  const original = await createApercu({ projectId: c.id, titre: 'Plan', contenu: 'Document source' });
  await open().docs.archive(source(original));
  const doc = await getApercu(original.id);
  const { docs } = open((stage) => {
    if (stage === 'document-pinned') throw Error('Arrêt simulé');
  });
  const input = { ...source(doc), title: 'Choix', fields: { decision: 'Texte irremplaçable du formulaire' } };
  await assert.rejects(docs.decision(input), /Arrêt simulé/);
  await change({ editPolicy: 'none' });
  await updateApercu(doc.id, { titre: 'Titre actualisé' });
  const personal = path.join(c.root, 'Choix.md');
  await fs.writeFile(personal, 'Autre texte personnel.');
  assert.equal((await read(open().memory)).notes.length, 2);
  await change({ editPolicy: 'full' });
  const recovered = await read(open().memory);
  assert.equal(recovered.notes.length, 3);
  assert.equal(await fs.readFile(personal, 'utf8'), 'Autre texte personnel.');
  assert.ok((await fs.readFile(path.join(c.root, 'Choix (2).md'), 'utf8')).includes(input.fields.decision));
  assert.deepEqual(recovered.references, []);
});

for (const modification of ['droits', 'emplacement', 'projet']) {
  test('Création autonome refusée après changement hors file pendant l’inventaire · ' + modification, async (t) => {
    const { c, projects, change, bindings } = await fixture(t);
    const before = await fs.readFile(c.guard, 'utf8');
    const scan = bindings.disk.scan;
    bindings.disk.scan = async (ctx) => {
      const result = await scan(ctx);
      if (modification === 'droits') await change({ editPolicy: 'none' });
      if (modification === 'emplacement') await change({ path: projects[1].path });
      if (modification === 'projet') await change({ id: 'autre' });
      return result;
    };
    await assert.rejects(bindings.memory.tool(command), { statusCode: 403 });
    assert.deepEqual(await fs.readdir(c.root), []);
    assert.deepEqual(await fs.readdir(c.meta), ['memoire.json']);
    assert.equal(await fs.readFile(c.guard, 'utf8'), before);
  });
}

test('Un changement de projet en file attend la publication en cours et précède la commande suivante', async (t) => {
  const { c, bindings } = await fixture(t);
  await bindings.close();
  const notes = createNotes({
    getPort: () => port, readBodyJson: async (req) => req.body, sendJson: (_, status, result) => result,
  });
  const run = (route, body) => notes.handle({
    method: 'POST', headers: { host: '127.0.0.1:' + port, 'x-nexus-client': 'test' }, body,
  }, { setHeader() {} }, new URL('http://127.0.0.1:' + port + '/api/notes/' + route));
  const session = () => run('session', { projectId: c.id, cwd: c.p.path });
  const first = await session(), second = await session();
  const started = Promise.withResolvers(), proceed = Promise.withResolvers();
  const readdir = fs.readdir;
  t.mock.method(fs, 'readdir', async (dir, opts) => {
    if (dir === c.root && opts?.withFileTypes) {
      started.resolve();
      await proceed.promise;
    }
    return readdir(dir, opts);
  });
  try {
    const write = run('outil', { ...command, ...first });
    await Promise.race([started.promise, write.then(() => assert.fail('Inventaire non atteint'))]);
    let entered = false;
    const revoke = notes.withProjectChange(async () => {
      entered = true;
      const projects = await getStoredProjects();
      projects[0].editPolicy = 'none';
      await saveProjects(projects);
      assert.match(await fs.readFile(path.join(c.root, 'Mémoire IA', command.title + '.md'), 'utf8'), /Mesurer/);
    });
    const refused = assert.rejects(run('outil', { ...command, ...second, title: 'Après', text: 'Autre méthode.' }),
      { statusCode: 403 });
    await Promise.resolve();
    assert.equal(entered, false);
    proceed.resolve();
    const [result] = await Promise.all([write, revoke, refused]);
    assert.equal(result.managed, true);
    assert.deepEqual(await fs.readdir(path.join(c.root, 'Mémoire IA')), [command.title + '.md']);
    await notes.withProjectChange((detach) => detach(c.id));
    await assert.rejects(session(), { statusCode: 403 });
  } finally {
    proceed.resolve();
    await notes.close();
  }
});

test('HTML réaffecté juste avant épinglage, aucune pièce ni note ne reste dans le projet initial', async (t) => {
  const { c, open } = await fixture(t);
  const doc = await createApercu({ projectId: c.id, titre: 'Plan', format: 'html', contenu: html });
  const before = await fs.readFile(c.guard, 'utf8');
  const folder = path.join(c.root, 'Fichiers');
  const { disk, docs } = open(async (stage) => {
    if (stage !== 'document-staged') return;
    await absent(folder);
    assert.ok((await fs.readdir(c.meta)).some((name) => name.endsWith('.tmp')));
    await updateApercu(doc.id, { projectId: 'beta' });
  });
  await assert.rejects(docs.archive({ ...source(doc), includeFiles: true }), { statusCode: 409 });
  const fresh = await getApercu(doc.id);
  assert.equal(fresh.projectId, 'beta');
  assert.ok(!fresh.lieAuCoffre && !fresh.epingle);
  assert.deepEqual(await fs.readdir(c.root), []);
  assert.deepEqual(await fs.readdir(c.meta), ['memoire.json']);
  assert.equal(await fs.readFile(c.guard, 'utf8'), before);
  await assert.rejects(media(disk, c.id, attachment), { statusCode: 404 });
});

test('HTML épinglé, reprise des pièces avant la note et impossibilité de réaffecter la source', async (t) => {
  const { c, open, change } = await fixture(t);
  const doc = await createApercu({ projectId: c.id, titre: 'Plan', format: 'html', contenu: html });
  const { docs } = open(async (stage) => {
    if (stage !== 'document-pinned') return;
    await assert.rejects(updateApercu(doc.id, { projectId: 'beta' }), { statusCode: 409 });
    await change({ editPolicy: 'none' });
  });
  await assert.rejects(docs.archive({ ...source(doc), includeFiles: true }), { statusCode: 403 });
  assert.deepEqual((await read(open().memory)).notes, []);
  await absent(path.join(c.root, 'Fichiers'));
  await change({ editPolicy: 'full' });
  const { memory, disk } = open();
  const result = await read(memory);
  assert.deepEqual(result.notes.map((n) => n.file), ['Plan.md']);
  assert.deepEqual(result.references, []);
  assert.equal((await media(disk, c.id, attachment)).bytes.toString(), html);
  assert.deepEqual(await fs.readdir(path.join(c.root, 'Fichiers')), [attachment]);
  assert.deepEqual(await fs.readdir(c.meta), ['memoire.json']);
});

test('Une pièce modifiée bloque l’épinglage, une pièce identique est réutilisée sans remplacement', async (t) => {
  const { c, open } = await fixture(t);
  const folder = path.join(c.root, 'Fichiers');
  const file = path.join(folder, attachment);
  await fs.mkdir(folder);
  await fs.writeFile(file, 'Contenu personnel.');
  const doc = await createApercu({ projectId: c.id, titre: 'Plan', format: 'html', contenu: html });
  const { docs } = open();
  const input = { ...source(doc), includeFiles: true };
  await assert.rejects(docs.archive(input), { statusCode: 409 });
  assert.equal(await fs.readFile(file, 'utf8'), 'Contenu personnel.');
  assert.ok(!(await getApercu(doc.id)).lieAuCoffre);
  assert.deepEqual(await fs.readdir(c.meta), ['memoire.json']);
  await fs.writeFile(file, html);
  const before = await fs.lstat(file, { bigint: true });
  await docs.archive(input);
  const after = await fs.lstat(file, { bigint: true });
  assert.equal(after.ino, before.ino);
  assert.equal(after.mtimeNs, before.mtimeNs);
  assert.deepEqual(await fs.readdir(folder), [attachment]);
  assert.deepEqual(await fs.readdir(c.meta), ['memoire.json']);
});

test('Reprise entre deux pièces, la note devient visible une fois les deux copies vérifiées', async (t) => {
  const { c, open } = await fixture(t);
  const images = ['GIF89a-test-1', 'GIF89a-test-2'];
  const contenu = images.map((v) => '![](data:image/gif;base64,' + Buffer.from(v).toString('base64') + ')').join('\n');
  const doc = await createApercu({ projectId: c.id, titre: 'Rapport', format: 'markdown', contenu });
  const { docs } = open((stage) => {
    if (stage === 'document-asset') throw Error('Arrêt simulé');
  });
  await assert.rejects(docs.archive({ ...source(doc), includeFiles: true }), /Arrêt simulé/);
  const folder = path.join(c.root, 'Fichiers');
  const names = images.map((v) => hash(v) + '.gif');
  assert.deepEqual(await fs.readdir(folder), [names[0]]);
  await absent(path.join(c.root, 'Rapport.md'));
  const { memory } = open();
  assert.equal((await read(memory)).notes.length, 1);
  assert.deepEqual((await fs.readdir(folder)).sort(), names.slice().sort());
  for (const [i, name] of names.entries()) {
    assert.equal(await fs.readFile(path.join(folder, name), 'utf8'), images[i]);
    assert.ok((await fs.readFile(path.join(c.root, 'Rapport.md'), 'utf8')).includes(name));
  }
  assert.deepEqual(await fs.readdir(c.meta), ['memoire.json']);
});

test('Une collision tardive laisse la pièce personnelle intacte et permet de terminer après son déplacement', async (t) => {
  const { c, open } = await fixture(t);
  const folder = path.join(c.root, 'Fichiers');
  const file = path.join(folder, attachment);
  const doc = await createApercu({ projectId: c.id, titre: 'Plan', format: 'html', contenu: html });
  const { docs } = open(async (stage) => {
    if (stage !== 'document-pinned') return;
    await fs.mkdir(folder);
    await fs.writeFile(file, 'Conserver ce texte.');
  });
  await assert.rejects(docs.archive({ ...source(doc), includeFiles: true }), { statusCode: 409 });
  assert.equal(await fs.readFile(file, 'utf8'), 'Conserver ce texte.');
  await absent(path.join(c.root, 'Plan.md'));
  await fs.rename(file, path.join(folder, 'Personnel.txt'));
  assert.equal((await read(open().memory)).notes.length, 1);
  assert.equal(await fs.readFile(file, 'utf8'), html);
  assert.equal(await fs.readFile(path.join(folder, 'Personnel.txt'), 'utf8'), 'Conserver ce texte.');
  assert.deepEqual(await fs.readdir(c.meta), ['memoire.json']);
});
