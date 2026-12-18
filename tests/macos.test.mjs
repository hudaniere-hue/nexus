import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { once } from 'node:events';
import { parseLaunch, inspectPort, macPath } from '../installation/lancer-mac.mjs';
import { matchesMacT3Version, verifyArchive, publishRuntime } from '../installation/t3-mac.mjs';
import { macOllama, copyMacFiles, openFolder } from '../server/bureau.mjs';
import { findComfyPython } from '../server/images.mjs';

test('Mac · port explicite, environnement et paramètres interdits', () => {
  assert.deepEqual(parseLaunch([], {}), { port: 4242, browser: true });
  assert.equal(parseLaunch([], { NEXUS_PORT: '5123' }).port, 5123);
  assert.deepEqual(parseLaunch(['--port', '4321', '--sans-navigateur']), { port: 4321, browser: false });
  for (const arg of ['0', '22', '-1', '65536', '', '4242;open', '42e2', undefined]) {
    assert.throws(() => parseLaunch(['--port', arg]));
  }
  assert.throws(() => parseLaunch(['--lan']));
});

test('Mac · ne pas ouvrir un port occupé par une autre application', async t => {
  let response = { ok: true, app: 'NEXUS' };
  const server = http.createServer((_, res) => res.end(JSON.stringify(response)));
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => server.close());
  const port = server.address().port;
  assert.equal(await inspectPort(port), 'busy');
  response.version = '1.23.1-mac.alpha.1';
  assert.equal(await inspectPort(port), 'nexus');
  response.app = 'autre';
  assert.equal(await inspectPort(port), 'busy');
});

test('Mac · Finder et fichiers avec espaces, accents, guillemets et métacaractères', async () => {
  const calls = [];
  const execute = async (...args) => { calls.push(args); };
  const names = ["/Users/été/L'album/$(test).jpg", '/tmp/-n "image 2".png'];
  await openFolder('/Users/été/Un projet', { platform: 'darwin', execute });
  assert.deepEqual(calls[0].slice(0, 2), ['/usr/bin/open', ['-a', 'Finder', '/Users/été/Un projet']]);
  await copyMacFiles(names, execute);
  assert.equal(calls[1][0], '/usr/bin/osascript');
  assert.deepEqual(calls[1][1].slice(-2), names);
  assert.ok(calls.every(call => !call[2].shell));
  await assert.rejects(copyMacFiles(['-e'], execute));
  await assert.rejects(openFolder('relatif', { platform: 'darwin', execute }));
  await assert.rejects(copyMacFiles(names, async () => { throw Error('annulée'); }), /Finder/);
});

test('Mac · programmes dans le PATH, emplacement personnalisé et absence', () => {
  const env = { PATH: '/opt/homebrew/bin:.:/bin:/bin::relative' };
  const dirs = macPath(env, '/Users/Moi', '/usr/local/bin/node').split(':');
  assert.ok(dirs.includes('/Users/Moi/.local/bin'));
  assert.ok(dirs.includes('/opt/homebrew/bin'));
  assert.ok(dirs.every(s => s.startsWith('/')));
  assert.equal(dirs.length, new Set(dirs).size);
  assert.equal(macOllama('/x/ollama', env, () => true), '/x/ollama');
  assert.equal(macOllama('/x/pas-ollama', env, p => p === '/bin/ollama'), '/bin/ollama');
  assert.equal(macOllama('/x/ollama', env, () => false), '');
});

test('Mac · Python ComfyUI et refus d’une archive T3 altérée', async t => {
  const dir = await mkdtemp(path.join(tmpdir(), 'nexus-mac-é '));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const bin = path.join(dir, '.venv', 'bin');
  await mkdir(bin, { recursive: true });
  const python = path.join(bin, 'python3');
  await writeFile(python, 'fictif');
  assert.equal(findComfyPython(dir, 'darwin'), python);
  assert.equal(findComfyPython(dir, 'win32'), '');
  await assert.rejects(verifyArchive(python), /Empreinte/);
});

test('Mac · coffre Obsidian, notes visibles et réglages exclus de la lecture et des sauvegardes', async t => {
  const { readProjectDoc, listProjectDir } = await import('../server/apercus.mjs');
  const { createSnapshot } = await import('../server/snapshots.mjs');
  const root = await mkdtemp(path.join(tmpdir(), 'mac-notes-'));
  const previous = process.env.NEXUS_DATA_DIR;
  process.env.NEXUS_DATA_DIR = path.join(root, 'data');
  t.after(async () => {
    if (previous === undefined) delete process.env.NEXUS_DATA_DIR;
    else process.env.NEXUS_DATA_DIR = previous;
    await rm(root, { recursive: true, force: true });
  });
  const project = { id: 'notes', name: 'Essai', nodeId: 'local', path: path.join(root, "Coffre d'été"), editPolicy: 'none' };
  const names = ['Été.md', '.obsidian/plugins/essai/data.json', '.trash/Ancienne.md', '.DS_Store', '._Été.md'];
  for (const name of names) {
    const file = path.join(project.path, name);
    await mkdir(path.dirname(file), { recursive: true });
    await writeFile(file, '# Une note de test');
  }
  const folder = await listProjectDir(project);
  assert.deepEqual(folder.entrees.map(e => e.nom.normalize('NFC')), ['Été.md']);
  assert.equal((await readProjectDoc(project, 'Été.md')).contenu, '# Une note de test');
  for (const name of names.slice(1)) await assert.rejects(readProjectDoc(project, name));
  const snapshot = await createSnapshot(project);
  assert.equal(snapshot.fileCount, 1);
});

test('Mac · T3 doit annoncer la version stable attendue, avec ou sans préfixe v', () => {
  for (const version of ['0.1.16', 't3 v0.1.16\n', 'T3 Code 0.1.16 (arm64)']) assert.ok(matchesMacT3Version(version));
  for (const other of ['0.1.160', '0.1.16-nightly', 'v0.1.17', '10.1.16', '']) assert.equal(matchesMacT3Version(other), false);
});

test('Mac · choix indicatif du modèle selon la mémoire unifiée, sans masquer le choix manuel', async () => {
  const { suggestForMemory } = await import('../server/local-ai.mjs');
  const choices = [{ name: 'petit', sizeGo: 2 }, { name: 'grand', sizeGo: 8 }];
  assert.equal(suggestForMemory(choices, 8 * 1024 ** 3), 'petit');
  assert.equal(suggestForMemory(choices, 24 * 1024 ** 3), 'grand');
  assert.equal(suggestForMemory(choices, 0), 'grand');
  assert.equal(choices.length, 2);
});

test('Mac · notes des seules préversions plus récentes, sans mélanger la base Windows', async () => {
  const { notesDepuis } = await import('../server/mise-a-jour.mjs');
  const text = ['1.23.1-mac.beta.1', '1.23.1-mac.alpha.10', '1.23.1-mac.alpha.9', '1.23.1', '1.23.0']
    .map(v => '## ' + v + '\n- Essai de ' + v).join('\n');
  const notes = notesDepuis(text, '1.23.1-mac.alpha.9');
  assert.match(notes, /beta\.1/);
  assert.match(notes, /alpha\.10/);
  assert.doesNotMatch(notes, /alpha\.9/);
  assert.doesNotMatch(notes, /## 1\.23\.1\n/);
});

test('Mac · choix de dossier local, annulation et refus distant', async () => {
  const { chooseMacFolder } = await import('../server/bureau.mjs');
  const execute = async () => ({ stdout: "/Users/Moi/Coffre d'été/\n" });
  const options = { local: true, platform: 'darwin', execute };
  assert.deepEqual(await chooseMacFolder(options), { path: "/Users/Moi/Coffre d'été" });
  assert.deepEqual(await chooseMacFolder({ ...options, execute: async () => ({stdout:'\n'}) }), { path: '' });
  await assert.rejects(chooseMacFolder({ ...options, local: false }), err => err.statusCode === 403);
  await assert.rejects(chooseMacFolder({ ...options, platform: 'win32' }), err => err.statusCode === 501);
});

test('Mac · T3 conserve son interface et ses bibliothèques sans écraser une installation existante', async t => {
  const root = await mkdtemp(path.join(tmpdir(), 'mac-runtime-'));
  t.after(() => rm(root, { force: true, recursive: true }));
  const dir = path.join(root, '0.1.16');
  const stage = path.join(root, 'stage');
  await mkdir(path.join(stage, 'lib'), { recursive: true });
  await writeFile(path.join(stage, 't3'), 'exécutable fictif');
  await writeFile(path.join(stage, 'lib', 'interface.html'), 'interface fictive');
  await publishRuntime(stage, dir);
  assert.equal(await readFile(path.join(dir, 'lib', 'interface.html'), 'utf8'), 'interface fictive');
  assert.equal((await readFile(path.join(dir, '.install-complete'), 'utf8')).trim(), '0.1.16');
  await mkdir(stage);
  await writeFile(path.join(stage, 't3'), 'autre fichier');
  await assert.rejects(publishRuntime(stage, dir));
  assert.equal(await readFile(path.join(dir, 't3'), 'utf8'), 'exécutable fictif');
});
