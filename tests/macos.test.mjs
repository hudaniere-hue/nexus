import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { once } from 'node:events';
import { parseLaunch, inspectPort, macPath } from '../installation/lancer-mac.mjs';
import { matchesMacT3Version, verifyArchive } from '../installation/t3-mac.mjs';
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
