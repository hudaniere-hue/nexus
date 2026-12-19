// Sur le Mac éphémère, avec le Node du DMG et sans Node dans le PATH.
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

assert.equal(process.platform, 'darwin');
assert.equal(process.env.GITHUB_ACTIONS, 'true');
assert.equal(process.env.NEXUS_PORT, '46280');
const app = process.argv[2];
const base = 'http://127.0.0.1:46280';
const dir = await fs.realpath(await fs.mkdtemp(path.join(process.env.RUNNER_TEMP, 'notes-')));
const project = path.join(dir, 'Projet été');
const vault = path.join(dir, 'Mon coffre');
await fs.mkdir(project);
await fs.mkdir(vault);
await fs.writeFile(path.join(vault, '.DS_Store'), 'Finder');
const api = async (url, body) => {
  const res = await fetch(base + '/api/' + url, {
    method: body ? 'POST' : 'GET',
    headers: { Origin: base, 'Sec-Fetch-Site': 'same-origin', 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  const result = await res.json();
  assert.ok(res.ok, result.error);
  return result;
};
assert.ok((await (await fetch(base + '/guide-obsidian.html')).text()).includes('Ouvrir mes notes'));
const { id } = await api('projects', { name: 'Essai', path: project, editPolicy: 'full' });
const config = await api('notes/configuration');
assert.deepEqual(config.linked, []);
await api('notes/relier', { projectId: id, vault, revision: config.revision });
assert.equal(await fs.readFile(path.join(vault, '.DS_Store'), 'utf8'), 'Finder');
const notes = 'projects/' + id + '/obsidian';
const note = await api(notes, { action: 'creer', title: 'Été', text: 'Note privée' });
assert.match((await api(notes + '?note=' + encodeURIComponent(note.file))).text, /Note privée/);
const cli = (...args) => execFileSync(process.execPath, [path.join(app, 'outils/nexus.mjs'), '--port', '46280', ...args],
  { cwd: project, encoding: 'utf8', env: { PATH: process.env.PATH, HOME: process.env.HOME } });
const context = cli('ici');
assert.ok(context.includes('notes chercher ' + id));
assert.ok(context.split('\n').find(line => line.includes('notes chercher ' + id)).includes(process.execPath));
assert.deepEqual(JSON.parse(cli('notes', 'lister', id)).references, []);
const { resourceReader } = await import(pathToFileURL(path.join(app, 'server/dot/providers.mjs')));
const resources = await resourceReader(process.env.NEXUS_DATA_DIR).gpu({ cooldown: 0 }, { force: true });
assert.equal(resources.workload, '');
assert.equal(resources.block, 'État GPU inconnu');
console.log('DMG · guide, coffre, Finder, CLI embarquée et sonde CPU Apple Silicon vérifiés.');
