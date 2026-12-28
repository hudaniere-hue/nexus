import { simulationAtelier } from './aide-atelier.mjs';
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { createNexusServer } from '../server/index.mjs';
import { getProjects, saveProjects } from '../server/store.mjs';
import { splitNexusNote, noteBody } from '../public/js/obsidian-format.mjs';
import { resolveLink } from '../public/js/coffre.mjs';

// Le dossier temporaire de macOS peut passer par /var → /private/var.
// Créer les données de test au chemin physique, sans assouplir les contrôles du coffre.
const tempRoot = await fs.realpath(os.tmpdir());

let root, base, server, folder, vault, meta, initial;
const paths = {};
const human = () => ({ 'Sec-Fetch-Site': 'same-origin', Origin: base });
const agent = { 'X-Nexus-Client': 'nexus-cli' };

const stub = 'studio';
const local = (file) => path.join(folder, file);
const api = async (url, body, method = body ? 'POST' : 'GET', headers = human()) => {
  const r = await fetch(base + url, {
    method,
    headers: { 'Content-Type': 'application/json', ...headers },
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = await r.json().catch(() => ({}));
  if (!r.ok) throw Object.assign(Error(data.error || String(r.status)), { code: r.status });
  return data;
};
const w = (k, b) => api('/api/notes/' + k, b);
const issue = (projectId, cwd = paths[projectId]) => api('/api/notes/session', { cwd, projectId }, 'POST', agent);
const tool = async (action, body = {}, projectId = stub) => {
  const { ticket } = await issue(projectId);
  return api('/api/notes/outil', { ticket, projectId, action, ...body }, 'POST', agent);
};
const cfg = (id = stub) => w('memoire', { projectId: id });
const setMode = async (mode, id = stub) =>
  w('memoire', { projectId: id, revision: (await cfg(id)).revision, mode });
const store = (b, id = stub) => api('/api/projects/' + id + '/obsidian', b);
const read = (p = {}, id = stub) => api('/api/projects/' + id + '/obsidian?' + new URLSearchParams(p));
const cli = async (...args) =>
  (
    await promisify(execFile)(
      process.execPath,
      [
        path.resolve(import.meta.dirname, '../outils/nexus.mjs'),
        '--port',
        String(server.address().port),
        ...args,
      ],
      { windowsHide: true, cwd: paths.studio },
    )
  ).stdout;
const reject = (p, code) => assert.rejects(p, (e) => e.code === code);
const originalEnv = { ...process.env };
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
const config = () => w('configuration');
const connect = async (projectId) => w('relier', { projectId, vault, revision: (await config()).revision });
const disconnect = async (projectId) => w('deconnecter', { projectId, revision: (await config()).revision });
before(async () => {
  root = await fs.mkdtemp(path.join(tempRoot, 'nx-notes-'));
  vault = path.join(root, 'Coffre');
  folder = path.join(vault, 'Studio');
  process.env.NEXUS_NO_DRIVE_WATCH = '1';
  process.env.NEXUS_DATA_DIR = path.join(root, 'data');
  await start();
  initial = [
    { id: 'studio', name: 'Studio' },
    { id: 'terrain', name: 'Terrain', nodeId: 'local' },
    { id: 'autre', name: 'Autre' },
    { id: 'distant', name: 'Distant', nodeId: 'ailleurs' },
    { id: 'prive', name: 'Privé', privacyCheck: { script: 'inconnu.mjs' } },
    { id: 'ferme', name: 'Fermé', editPolicy: 'none' },
  ];
  for (const p of initial) {
    p.path = paths[p.id] = path.join(root, 'Projets', p.name);
    await fs.mkdir(p.path, { recursive: true });
  }
  await saveProjects(initial);
});
after(async () => {
  if (server?.listening) await stop();
  for (const name of ['NEXUS_NO_DRIVE_WATCH', 'NEXUS_PORT', 'NEXUS_DATA_DIR']) {
    if (originalEnv[name] === undefined) delete process.env[name];
    else process.env[name] = originalEnv[name];
  }
  if (root && path.dirname(root) === tempRoot && path.basename(root).startsWith('nx-notes-'))
    await fs.rm(root, { recursive: true, force: true });
});
test('Aucune migration, aucun import et liaison explicite, même pour un ancien projet sans nodeId', async () => {
  const data = process.env.NEXUS_DATA_DIR;
  const before = await fs.readFile(path.join(data, 'projects.json'));
  assert.equal((await api('/api/health')).notes, 1);
  assert.deepEqual((await config()).folders, {});
  await reject(read(), 403);
  await assert.rejects(fs.stat(path.join(data, '.local', 'obsidian')));
  assert.doesNotMatch((await api('/api/projects/studio/context')).preview, /Mémoire Obsidian/);
  for (const id of ['distant', 'prive', 'ferme']) await reject(connect(id), 403);
  await reject(w('relier', { vault: paths.autre, revision: 0, projectId: stub }), 409);
  const destination = path.join(root, 'Destination');
  const redirect = path.join(root, 'Raccourci');
  await fs.mkdir(destination);
  await fs.symlink(destination, redirect, process.platform === 'win32' ? 'junction' : 'dir');
  await reject(w('relier', { vault: redirect, revision: 0, projectId: stub }), 409);
  assert.deepEqual(await fs.readdir(destination), []);
  await fs.mkdir(vault);
  await fs.writeFile(path.join(vault, 'Personnel.md'), 'aucun import');
  await reject(connect(stub), 409);
  vault = path.join(root, 'Autre coffre');
  folder = path.join(vault, 'Studio');
  await connect(stub);
  await connect('terrain');
  const settings = JSON.parse(await fs.readFile(path.join(data, '.local', 'obsidian', 'liaisons.json'), 'utf8'));
  meta = path.join(data, '.local', 'obsidian', settings.projects[0].binding);
  assert.deepEqual(before, await fs.readFile(path.join(data, 'projects.json')));
  assert.equal((await cfg()).mode, 'autonome');
  assert.equal((await cfg('terrain')).mode, 'autonome');
  assert.deepEqual((await tool('lister')).references, []);
  await reject(issue('terrain', paths.studio), 403);
  await reject(api('/api/notes/memoire', { projectId: stub, mode: 'manuel', revision: 0 }, 'POST', agent), 403);
  await reject(api('/api/notes/decision', { projectId: stub }, 'POST', agent), 403);
  await reject(api('/api/notes/boite', null, 'GET', { 'X-Forwarded-Host': 'exemple.test', ...human() }), 403);
  await reject(api('/api/notes/configuration', null, 'GET', agent), 403);
  await reject(api('/api/notes/relier', {}, 'POST', { Origin: 'https://example.org' }), 403);
  await reject(api('/api/projects/studio/obsidian', { action: 'lier' }, 'POST', agent), 403);
  await reject(api('/api/notes/outil', { projectId: stub, action: 'lister' }), 403);
  const { ticket } = await issue(stub);
  for (const projectId of ['terrain', 'studio'])
    await reject(api('/api/notes/outil', { projectId, action: 'lister', ticket }, 'POST', agent), 403);
  await reject(issue('autre'), 403);
  assert.doesNotMatch(
    (await api('/api/projects/studio/context', null, 'GET', { 'X-Forwarded-Host': 'exemple.test' })).preview,
    /Mémoire Obsidian/,
  );
  assert.doesNotMatch(JSON.stringify(await api('/api/state')), /Autre coffre|liaisons\.json/);
});
test('La CLI, les fils, T3 et les missions suivent le même mode sans joindre les notes', async () => {
  const { setMissionStarterForTests } = await import('../server/threads.mjs');
  const { setT3TestHooks } = await import('../server/t3.mjs');
  const captured = [];
  const old = process.env.T3CODE_HOME;
  process.env.T3CODE_HOME = path.join(root, 'T3');
  await fs.mkdir(path.join(root, 'T3', 'userdata'), { recursive: true });
  await fs.writeFile(path.join(root, 'T3', 'userdata', 'environment-id'), 'demo-3322');
  setMissionStarterForTests(async (args) => {
    captured.push(args.projectHeader);
    return { id: 'run-fictif-' + captured.length };
  });
  const simulation = simulationAtelier(data => {
    captured.push(data.message);
    return {threadId:'brouillon-fictif'};
  });
  setT3TestHooks({
    ping: async () => true,
    projets:[{ id:'t3-studio', dossier:paths.studio }], transport:simulation.transport,
    runner: async (args) => {
      if (args[0] === 'auth' && args[1] === 'session') return simulation.runner(args);
      return JSON.stringify(args[1] === 'list' ? [] : { ok: true });
    },
  });
  try {
    const call = async (off = false) => {
      captured.length = 0;
      const body = { projectId: 'studio', noProjectContext: off };
      const mission = await api('/api/run/mission', {
        ...body,
        agent: 'agy',
        nodeId: 'local',
        prompt: 'Essai',
        dryRun: true,
      });
      const heading = mission.entries[0].stdout;
      await api('/api/threads', {
        ...body,
        participants: { a: { agent: 'agy', nodeId: 'local' } },
        text: 'Essai',
      });
      await api('/api/t3/discuter', {
        projet: 'studio',
        texte: 'Essai',
        provider: 'claudeAgent',
        avecContexte: !off,
      });
      assert.equal(captured.length, 2);
      return [heading, ...captured];
    };
    for (const mode of ['manuel', 'assiste', 'autonome']) {
      await setMode(mode);
      for (const context of [...(await call()), await cli('ici')]) {
        assert.ok(context.includes('Mémoire Obsidian du projet studio · ' + mode), mode + ' attendu');
        assert.equal(context.includes('notes retenir studio'), mode !== 'manuel');
        assert.ok(!context.includes(vault));
      }
    }
    for (const context of await call(true)) assert.doesNotMatch(context, /Mémoire Obsidian|notes retenir/);
    await disconnect(stub);
    for (const context of [...(await call()), await cli('ici')])
      assert.doesNotMatch(context, /Mémoire Obsidian|notes retenir/);
  } finally {
    setT3TestHooks();
    setMissionStarterForTests(null);
    if (old === undefined) delete process.env.T3CODE_HOME;
    else process.env.T3CODE_HOME = old;
    if (!(await config()).linked.includes(stub)) await connect(stub);
    if ((await cfg()).mode !== 'autonome') await setMode('autonome');
  }
});
test('Création et lecture par la CLI, instructions du projet, accord par défaut pour les propres fiches IA', async () => {
  const text = 'Tester le point de départ au casque. Voir [[Placement des micros]].';
  const create = JSON.parse(
    await cli('notes', 'retenir', stub, '--auteur', 'Codex de test', '--titre', 'Le point zéro', '--texte', text),
  );
  assert.equal(create.file, 'Mémoire IA/Le point zéro.md');
  assert.ok(create.managed);
  const x = JSON.parse(await cli('notes', 'chercher', stub, '--mot', 'depart'));
  assert.equal(x.matches.length, 1);
  assert.equal(x.matches[0].version, create.version);
  const g = await cli('ici', '--dossier', path.join(root, 'Projets', 'Studio'));
  assert.match(g, /Mémoire Obsidian du projet studio · autonome/);
  assert.match(g, /notes retenir studio/);
  assert.match(g, /notes completer studio/);
  const copy = await tool('lire', { version: create.version });
  assert.equal(copy.text, await fs.readFile(local(create.file), 'utf8'));
  assert.equal(copy.stale, false);
  assert.equal((await tool('retenir', { title: 'Le point zero', text })).statut, 'Déjà conservé');
  await reject(tool('retenir', { title: 'Le point zéro', text: 'une autre version' }), 409);
  await reject(tool('lire', { version: create.version }, 'terrain'), 403);
  assert.equal((await tool('chercher', { query: 'casque' }, 'terrain')).matches.length, 0);
});
test('Un seul ajout concurrent réussit et la version précédente reste dans l’historique', async () => {
  const {
    references: [n],
  } = await tool('lister');
  const results = await Promise.allSettled(
    ['Commentaire A', 'Commentaire B'].map((text) => tool('completer', { version: n.version, text })),
  );
  assert.equal(results.filter((r) => r.status === 'fulfilled').length, 1);
  const after = (await tool('lister')).references[0];
  assert.notEqual(after.version, n.version);
  assert.equal(after.managed, true);
  const { versions } = await read({ versions: n.file });
  assert.equal(versions.length, 1);
  assert.doesNotMatch((await read({ versions: n.file, v: versions[0] })).text, /Commentaire/);
  await reject(tool('lire', { version: n.version }), 403);
});
test('Une modification privée bloque l’IA, la référence reste figée et signalée, le retrait est effectif', async () => {
  const {
    references: [x],
  } = await tool('lister');
  const original = await fs.readFile(local(x.file), 'utf8');
  await fs.appendFile(local(x.file), '\nTest confidentiel uniquement dans le coffre.\n');
  const stale = await tool('lire', { version: x.version });
  assert.equal(stale.stale, true);
  assert.equal(stale.managed, false);
  assert.equal(stale.text, original);
  assert.match(stale.avertissement, /figée/);
  assert.equal((await tool('chercher', { query: 'confidentiel' })).matches.length, 0);
  await reject(tool('completer', { version: x.version, text: 'À rejeter' }), 409);
  const latest = await read({ note: x.file });
  await store({ action: 'lier', file: x.file, version: latest.version, revision: x.version });
  const r = await tool('completer', { version: latest.version, text: 'Demande de précision.' });
  assert.match(r.statut, /relire/);
  assert.match(r.motif, /personnelle/);
  assert.equal((await read({ note: x.file })).text, latest.text);
  await store({ action: 'retirer', version: latest.version });
  await reject(tool('lire', { version: latest.version }), 403);
  await reject(
    w('decision', { action: 'accepter', id: r.id, projectId: stub, seenVersion: latest.version }),
    403,
  );
  await w('decision', { action: 'refuser', id: r.id, projectId: stub });
  assert.equal((await w('boite')).proposals.length, 0);
});
test('Manuel et assisté restent propres au projet, refus ou accord sans doublon', async () => {
  const before = await cfg();
  await setMode('manuel');
  await reject(w('memoire', { projectId: stub, mode: 'assiste', revision: before.revision }), 409);
  const sample = { title: 'Garder une marge de niveau', text: 'Vérifier le souffle dans le silence.' };
  for (const a of ['proposer', 'retenir']) await reject(tool(a, sample), 403);
  assert.equal((await cfg('terrain')).mode, 'autonome');
  await setMode('assiste');
  const first = await tool('retenir', sample);
  assert.equal(first.id, (await tool('retenir', sample)).id);
  assert.equal((await cfg()).pending, 1);
  assert.equal((await tool('lister')).references.length, 0);
  await reject(w('decision', { projectId: 'terrain', id: first.id, action: 'accepter' }), 409);
  const created = await w('decision', { projectId: stub, id: first.id, action: 'accepter', seenVersion: '' });
  assert.ok(created.file);
  await reject(w('decision', { projectId: stub, id: first.id, action: 'accepter', seenVersion: '' }), 409);
  await setMode('autonome');
  const proposal = await tool('proposer', { title: 'Une idée', text: 'Essai à revoir' });
  assert.equal((await cfg()).pending, 1);
  await w('decision', { action: 'refuser', id: proposal.id, projectId: stub });
});
test('Lien au sein du projet seulement', async () => {
  const source = (await tool('lister')).references[0];
  const target = await tool(
    'retenir',
    { title: 'Enregistrer au parc', text: 'Prévoir un deuxième emplacement.' },
    'terrain',
  );
  const b = { version: source.version, targetId: 'terrain', targetVersion: target.version };
  await reject(tool('relier', b), 403);
  const localTarget = await tool('retenir', { title: 'Autre micro', text: 'Une paire.' });
  const link = await tool('relier', {
    version: source.version,
    targetId: stub,
    targetVersion: localTarget.version,
  });
  assert.match((await read({ note: source.file })).text, /\[\[Studio\/Mémoire IA\/Autre micro\|Autre micro\]\]/);
  assert.equal(link.managed, true);
});
test('Dossiers, doublons, historique et référence après un renommage dans le même projet', async () => {
  const n = await store({
    action: 'creer',
    folder: 'Tests/2026',
    title: 'Choix de montage',
    text: 'Garder le silence.',
  });
  const old = await read({ note: n.file });
  const now = await store({
    action: 'enregistrer',
    file: n.file,
    version: old.version,
    text: old.text.replace('Garder', 'Réduire'),
  });
  await store({ action: 'lier', file: n.file, version: now.version });
  const after = 'Tests/2026/Renommer.md';
  await fs.rename(local(n.file), local(after));
  // Obsidian peut ajouter ou réordonner les propriétés de la note.
  const source = await fs.readFile(local(after), 'utf8');
  await fs.writeFile(local(after), source.replace('---\nprojet:', '---\ntags: [atelier]\nprojet:'));
  const result = await read({ note: after });
  assert.equal(result.title, 'Renommer');
  assert.equal(result.revision, now.version);
  assert.equal((await read({ versions: after })).versions.length, 1);
  assert.equal((await tool('lire', { version: now.version })).status, 'renommée');
  await store({ action: 'lier', file: after, version: result.version, revision: now.version });
  await reject(tool('lire', { version: now.version }), 403);
  assert.equal((await tool('lire', { version: result.version })).status, 'à jour');
});
test('Reprise et déconnexion conservent le choix, le Markdown et la configuration du projet', async () => {
  await setMode('assiste', 'terrain');
  await disconnect('terrain');
  await reject(tool('lister', {}, 'terrain'), 403);
  await stop();
  await start();
  assert.equal((await cfg()).mode, 'autonome');
  await connect('terrain');
  assert.equal((await cfg('terrain')).mode, 'assiste');
  await setMode('autonome', 'terrain');
});
test('Contenus sensibles, traversées, sous-dossiers privés et copies altérées', async () => {
  for (const file of [
    '../Terrain/exemple.md',
    'Dossier/../exemple.md',
    'A\\B.md',
    '.obsidian/test.md',
    'A/.private/Nom.md',
  ])
    await reject(read({ note: file }), 404);
  await reject(store({ action: 'creer', title: 'Nulle', folder: '../terrain', text: 'Test' }), 404);
  for (const [text, code] of [
    ['token = exemple-fictif-12345', 403],
    ['![[Contenu privé]]', 400],
    ['[test](javascript:abc)', 400],
  ])
    await reject(tool('retenir', { text, title: 'Test' }), code);
  const a = await tool('retenir', { title: 'Version figée', text: 'Ne pas actualiser sans accord.' });
  await fs.appendFile(path.join(meta, 'copies', a.version + '.md'), 'Modification de test');
  await reject(tool('lire', { version: a.version }), 403);
});

test('Résolution exacte des chemins, homonymes et liens interprojets', () => {
  const rows = [
    { id: 'studio', title: 'Son', file: 'Son.md' },
    { id: 'studio', title: 'Son', folder: 'Notes', file: 'Notes/Son.md' },
    { id: 'terrain', title: 'Son', folder: 'Mer', file: 'Mer/Son.md' },
  ];
  const resolve = (q, src = '', p = 'studio') =>
    resolveLink(q, p, { studio: 'Studio', terrain: 'Terrain' }, rows, src);
  assert.equal(resolve('Son'), rows[0]);
  assert.equal(resolve('Son', 'Notes/Mix.md'), rows[1]);
  assert.equal(resolve('Terrain/Mer/Son#Intro'), rows[2]);
  assert.equal(resolve('Studio/Notes/Son|Test'), rows[1]);
  assert.equal(resolve('Son', '', 'ailleurs'), null);
  assert.equal(resolve('../Terrain/Mer/Son'), null);
});
const pixel = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';
test('Un document sans projet se classe explicitement avant conservation avec son image', async () => {
  const x = await api('/api/apercus', {
    titre: 'Sans projet',
    format: 'markdown',
    contenu: 'Image jointe ![Point](data:image/png;base64,' + pixel + ')',
  });
  assert.equal(x.projectId, '');
  const input = { id: x.id, version: x.majLe, projectId: stub };
  await reject(w('archiver', input), 403);
  const assigned = await w('attribuer', input);
  assert.equal(assigned.projectId, stub);
  await reject(w('attribuer', input), 409);
  await reject(w('archiver', { ...input, version: assigned.majLe }), 422);
  await assert.rejects(fs.stat(local('Fichiers')));
  const arch = await w('archiver', { ...input, version: assigned.majLe, includeFiles: true });
  assert.equal(arch.assets, 1);
  const note = await read({ note: arch.file });
  const file = note.text.match(/!\[\[Studio\/Fichiers\/([a-f0-9]{64}\.png)\]\]/)[1];
  const r = await fetch(base + '/api/notes/media/studio/' + file, { headers: human() });
  assert.equal(r.status, 200);
  assert.equal(r.headers.get('content-type'), 'image/png');
  assert.equal(Buffer.from(await r.arrayBuffer()).toString('base64'), pixel);
  await reject(api('/api/notes/media/terrain/' + file), 404);
  const linked = await api('/api/apercus/' + x.id);
  assert.ok(linked.lieAuCoffre && linked.epingle);
  await reject(api('/api/apercus/' + x.id, { epingle: false }, 'PATCH'), 409);
  await reject(api('/api/apercus/' + x.id, { projectId: 'terrain' }, 'PATCH'), 409);
  const independent = await api('/api/apercus', { titre: 'Indépendant', format: 'markdown', contenu: 'Contenu' });
  const ordinary = await api('/api/apercus/' + independent.id, { lieAuCoffre: true, epingle: false }, 'PATCH');
  assert.ok(!ordinary.lieAuCoffre && !ordinary.epingle);
});
test('HTML joint comme source non exécutée, original épinglé', async () => {
  const html = await api('/api/apercus', {
    titre: 'Abaque HTML',
    format: 'html',
    contenu: '<p>Test</p><script>void 0</script>',
    projectId: stub,
  });
  const h = await w('archiver', { id: html.id, version: html.majLe, projectId: stub, includeFiles: true });
  const page = await read({ note: h.file });
  assert.doesNotMatch(page.text, /<script>/);
  const file = page.text.match(/Fichiers\/([a-f0-9]{64}\.html\.txt)\|/)[1];
  const src = '<p>Test</p><script>void 0</script>';
  assert.equal(await fs.readFile(local('Fichiers/' + file), 'utf8'), src);
  const raw = await fetch(base + '/api/notes/media/studio/' + file, { headers: human() });
  assert.equal(raw.status, 200);
  assert.equal(await raw.text(), src);
  assert.match(raw.headers.get('content-type'), /^text\/plain/);
  assert.equal(raw.headers.get('x-content-type-options'), 'nosniff');
  assert.match(raw.headers.get('content-security-policy'), /sandbox/);
  await reject(api('/api/notes/media/terrain/' + file), 404);
});
test('Une origine IA déclarée dans un fichier personnel ne confère aucun droit', async () => {
  const created = await store({
    action: 'creer',
    kind: 'ia',
    title: 'Idées personnelles',
    text: 'Fiche personnelle.',
  });
  await store({ action: 'lier', file: created.file, version: created.version });
  const proposal = await tool('completer', { version: created.version, text: 'Un complément.' });
  assert.equal(proposal.motif, 'Note personnelle');
  assert.doesNotMatch((await read({ note: created.file })).text, /complément/);
  const outcome = await w('decision', {
    action: 'accepter',
    id: proposal.id,
    projectId: stub,
    seenVersion: created.version,
  });
  assert.equal(outcome.managed, false);
  assert.match((await read({ note: created.file })).text, /complément/);
  assert.equal((await tool('lire', { version: created.version })).stale, true);
});

test('Dupliquer une note ne transfère ni son historique ni son partage', async () => {
  await setMode('autonome');
  const first = await tool('retenir', {
    title: 'Niveaux et témoins',
    text: 'Surveiller le témoin de surcharge.',
  });
  const original = await tool('completer', { version: first.version, text: 'Abaisser le niveau si nécessaire.' });
  const clone = 'Duplicata.md';
  await fs.copyFile(local(first.file), local(clone));
  const copy = await read({ note: clone });
  assert.equal(copy.managed, false);
  assert.equal(copy.revision, '');
  assert.equal((await read()).notes.find((n) => n.file === clone).revision, '');
  assert.equal((await read({ versions: clone })).total, 0);
  assert.equal((await read({ versions: first.file })).total, 1);
  await store({
    action: 'enregistrer',
    file: clone,
    version: copy.version,
    text: copy.text + '\nTravail personnel.',
  });
  assert.equal((await read({ versions: first.file })).total, 1);
  const a = await tool('lire', { version: original.version });
  assert.equal(a.managed, true);
  assert.doesNotMatch(a.text, /personnel/);
  assert.equal((await read({ versions: clone })).total, 1);
});
test('Un lien assisté ne peut plus être approuvé après retrait de la cible', async () => {
  await setMode('autonome', 'terrain');
  const source = await tool('retenir', {
    title: 'Contrôle des suspensions',
    text: 'Conserver deux suspensions par micro.',
  });
  const target = await tool('retenir', {
    title: 'Réparer le câble en sortie',
    text: 'Contrôler la connectique au retour.',
  });
  await setMode('assiste');
  const request = await tool('relier', {
    version: source.version,
    targetId: stub,
    targetVersion: target.version,
  });
  assert.ok(request.id);
  await store({ action: 'retirer', version: target.version });
  await reject(
    w('decision', { action: 'accepter', projectId: stub, id: request.id, seenVersion: source.version }),
    403,
  );
  assert.equal((await read({ note: source.file })).version, source.version);
  await w('decision', { action: 'refuser', projectId: stub, id: request.id, seenVersion: source.version });
  await setMode('autonome');
});

test('Le corps éditable épargne les propriétés, les retours NEXUS et les ajouts faits sous le pied', async () => {
  const n = await store({ action: 'creer', title: 'À éditer', text: 'Seulement ce paragraphe.' });
  const raw = await fs.readFile(local(n.file), 'utf8');
  for (const src of [
    raw,
    raw.replace('projet:', 'tags: [utile]\nprojet:').replaceAll('\n', '\r\n'),
    raw.replace(/^nexus-id: .+\n/m, ''),
  ]) {
    const { prefix, body, suffix } = splitNexusNote(src);
    assert.equal(body, 'Seulement ce paragraphe.');
    assert.equal(prefix + body + suffix, src);
    assert.equal(noteBody(src), body);
  }
  const continued = splitNexusNote(raw + '\nAutre éditeur.');
  assert.equal(continued.body, 'Seulement ce paragraphe.\n\nAutre éditeur.');
  assert.match(continued.suffix, /Revenir au projet/);
  const external = '---\ntags: [atelier]\n---\n# Mon propre Markdown';
  assert.equal(splitNexusNote(external).body, external);
});
test('Une note Windows conserve sa marque UTF-8 et son historique exact', async () => {
  const file = 'Encodage Windows.md',
    src = '\uFEFFPremier paragraphe.\r\n';
  await fs.writeFile(local(file), src, 'utf8');
  const old = await read({ note: file });
  assert.equal(old.text, src);
  const { prefix, body } = splitNexusNote(old.text);
  assert.equal(prefix, '\uFEFF');
  assert.equal(body, 'Premier paragraphe.\r\n');
  const text = prefix + body + 'Second paragraphe.\r\n';
  await store({ action: 'enregistrer', file, version: old.version, text });
  assert.equal(await fs.readFile(local(file), 'utf8'), text);
  const { versions } = await read({ versions: file });
  assert.equal((await read({ versions: file, v: versions[0] })).text, src);
});
test('Les ajouts opposés et les signes se distinguent, seul le bloc identique est dédoublonné', async () => {
  await setMode('autonome');
  let n = await tool('retenir', { title: 'Réglage du limiteur', text: 'Désactiver le limiteur avant la prise.' });
  for (const text of [
    'Activer le limiteur avant la prise.',
    'Niveau +3 dB',
    'Niveau -3 dB',
    'Deux lignes\nà conserver',
  ]) {
    n = await tool('completer', { version: n.version, text });
    assert.equal(n.statut, 'Complément enregistré');
    assert.equal(
      (await tool('completer', { version: n.version, text: text.replaceAll('\n', '\r\n') })).statut,
      'Déjà conservé',
    );
  }
  const { text } = await tool('lire', { version: n.version });
  assert.match(text, /Désactiver le limiteur avant la prise\.\n\nActiver le limiteur/);
  assert.match(text, /Niveau \+3 dB\n\nNiveau -3 dB/);
  assert.equal(text.match(/Revenir au projet/g).length, 1);
});
for (const personal of [false, true])
  test(
    'Plusieurs compléments assistés, contrôle de version et retrait sur ' +
      (personal ? 'note personnelle' : 'fiche IA'),
    async () => {
      await setMode('autonome');
      const source = {
        title: personal ? 'Mon aide-mémoire' : 'Conseils de montage',
        text: personal ? 'Une méthode que je conserve.' : 'Une méthode d’équipe.',
      };
      const n = personal ? await store({ action: 'creer', ...source }) : await tool('retenir', source);
      if (personal) await store({ action: 'lier', file: n.file, version: n.version });
      await setMode('assiste');
      const accept = (p, seenVersion) =>
        w('decision', { action: 'accepter', id: p.id, projectId: stub, seenVersion });
      const proposals = [];
      for (const text of [
        'Ranger les câbles.',
        'Préparer le pied.',
        'Ajuster le niveau.',
        'Encore un contrôle.',
      ]) {
        proposals.push(await tool('completer', { version: n.version, text }));
      }
      const [a, b, c, d] = proposals;
      const first = await accept(a, n.version);
      await reject(accept(b, n.version), 409);
      const second = await accept(b, first.version);
      assert.equal(second.managed, !personal);
      const disk = (await read({ note: n.file })).text;
      assert.match(disk, /Ranger les câbles\.\n\nPréparer le pied\./);
      assert.equal((await read({ versions: n.file })).total, 2);
      const share = personal ? n.version : second.version;
      const shared = await tool('lire', { version: share });
      assert.equal(shared.stale, personal);
      assert.equal(shared.text.includes('Préparer le pied.'), !personal);
      await fs.appendFile(local(n.file), 'Une modification personnelle tardive.');
      await reject(accept(c, second.version), 409);
      await store({ action: 'retirer', version: share });
      await reject(accept(d, second.version), 403);
      for (const p of [c, d]) await w('decision', { action: 'refuser', projectId: stub, id: p.id });
      assert.doesNotMatch((await read({ note: n.file })).text, /Ajuster le niveau/);
      await setMode('autonome');
    },
  );
test('L’avertissement de partage porte sur les liens et inclusions, même sur une note importée', async () => {
  const file = 'Extérieure.md';
  for (const text of ['[Action](obsidian://open)', '![Image](photo.png)']) {
    await fs.writeFile(local(file), text);
    const { version } = await read({ note: file });
    await assert.rejects(store({ action: 'lier', file, version }), /Pour partager cette version/);
  }
  const n = await store({ action: 'creer', title: 'Méthode privée', text: 'Le corps est ordinaire.' });
  const raw = await fs.readFile(local(n.file), 'utf8');
  await fs.writeFile(local(n.file), raw.replace('projet:', 'mot de passe: exemple-synthetique\nprojet:'));
  await reject(store({ action: 'lier', file: n.file, version: (await read({ note: n.file })).version }), 403);
});

test('Une modification depuis un autre éditeur ne remplace ni une saisie récente ni le fichier ouvert', async () => {
  const n = await store({ action: 'creer', title: 'Deux éditeurs', text: 'Sur le disque initial.' });
  const old = await read({ note: n.file });
  await fs.appendFile(local(n.file), '\nDepuis Obsidian');
  await reject(
    store({
      action: 'enregistrer',
      file: n.file,
      version: n.version,
      text: old.text.replace('initial', 'voisin'),
    }),
    409,
  );
  assert.match((await read({ note: n.file })).text, /Depuis Obsidian/);
  assert.equal(
    (await fs.readdir(folder)).some((name) => name.startsWith('.nexus-')),
    false,
  );
});
test('Un dossier caché et une note trop grande ne suspendent pas les créations autonomes sans rapport', async () => {
  await setMode('autonome');
  const big = 'Compte rendu hors format.md';
  await fs.writeFile(local(big), 'A'.repeat(131073));
  await fs.mkdir(local('.cache-atelier'));
  await fs.writeFile(local('.cache-atelier/Ignoree.md'), 'Fichier hors périmètre.');
  const result = await read();
  assert.ok(result.skipped >= 1);
  assert.equal(result.incomplete, false);
  assert.ok(!result.notes.some((n) => n.file === big || n.file.includes('Ignoree')));
  await reject(read({ note: big }), 413);
  await reject(tool('retenir', { title: big.slice(0, -3), text: 'Ne pas remplacer un grand fichier.' }), 409);
  const created = await tool('retenir', {
    title: 'Bruit de scène',
    text: 'Contrôler la ventilation en premier.',
  });
  assert.ok(created.managed);
  const { version } = await tool('completer', { version: created.version, text: 'Vérifier aussi les portes.' });
  const moved = 'Changement de nom.md';
  await fs.rename(local(created.file), local(moved));
  assert.equal((await read({ note: moved })).revision, version);
  assert.equal((await read({ versions: moved })).total, 1);
});
test('Un inventaire tronqué ne peut rompre l’historique d’une note renommée', async () => {
  const n = await tool('retenir', { title: 'Retour en régie', text: 'Limiter les bruits d’ouverture.' });
  const result = await tool('completer', { version: n.version, text: 'Fermer la fenêtre.' });
  const file = 'Vue depuis la régie.md';
  await fs.rename(local(n.file), local(file));
  const tooDeep = local('A/B/C/D/E/F/G/H/I');
  await fs.mkdir(tooDeep, { recursive: true });
  assert.equal((await read()).incomplete, true);
  const raw = await read({ note: file });
  await reject(
    store({ action: 'enregistrer', file, version: raw.version, text: raw.text + '\nPas encore.' }),
    409,
  );
  const proposed = await tool('retenir', {
    title: 'Vérification ultérieure',
    text: 'Contrôler le câblage avant la session.',
  });
  assert.equal(proposed.motif, 'Inventaire incomplet');
  await w('decision', { action: 'refuser', projectId: stub, id: proposed.id });
  await fs.rmdir(tooDeep);
  assert.equal((await read({ note: file })).revision, result.version);
  assert.equal((await read({ versions: file })).total, 1);
  assert.equal((await read({ note: file })).text, raw.text);
});

test('Sources absentes et restaurations de registres ne rétablissent aucun partage retiré', async () => {
  const n = await tool('retenir', { title: 'Fiche retirée', text: 'Détail introuvable ailleurs.' });
  const old = await fs.readFile(local(n.file));
  await fs.unlink(local(n.file));
  await reject(tool('lire', { version: n.version }), 403);
  assert.deepEqual((await tool('chercher', { query: 'introuvable ailleurs' })).matches, []);
  assert.equal(
    (await tool('lister')).references.some((item) => item.version === n.version),
    false,
  );
  await fs.writeFile(local(n.file), old);
  const registry = path.join(meta, 'memoire.json');
  const snapshot = await fs.readFile(registry);
  await store({ action: 'retirer', version: n.version });
  const latest = await fs.readFile(registry);
  await fs.writeFile(registry, snapshot);
  await reject(tool('lire', { version: n.version }), 409);
  await fs.writeFile(registry, latest);
  await reject(tool('lire', { version: n.version }), 403);
});
test('Registre perdu ou illisible en Manuel. Refus de lecture et écriture sans pénaliser les autres projets', async () => {
  await setMode('manuel');
  const file = path.join(meta, 'memoire.json');
  const snapshot = await fs.readFile(file);
  await fs.unlink(file);
  for (const change of [null, 'non json', '{}']) {
    if (change) await fs.writeFile(file, change);
    await reject(tool('lister'), 409);
    await reject(tool('retenir', { title: 'Refus', text: 'Ne pas créer' }), 409);
    assert.ok((await config()).issues.studio);
    assert.equal((await cfg('terrain')).mode, 'autonome');
    assert.ok((await w('boite')).proposals);
    assert.ok((await api('/api/projects/studio/state')).version);
    assert.match((await api('/api/projects/studio/context')).preview, /indisponible/);
  }
  await disconnect(stub);
  await reject(connect(stub), 409);
  await fs.writeFile(file, snapshot);
  await connect(stub);
  assert.equal((await cfg()).mode, 'manuel');
  await setMode('autonome');
});
test('Le changement d’autorisation en cours de travail est vérifié lors de l’écriture', async () => {
  const { ticket } = await issue(stub);
  await api('/api/projects/studio', { editPolicy: 'none' }, 'PUT');
  await reject(
    api(
      '/api/notes/outil',
      { ticket, projectId: stub, action: 'retenir', title: 'Interdit', text: 'Modification' },
      'POST',
      agent,
    ),
    403,
  );
  await reject(store({ action: 'creer', title: 'Interdit', text: 'Modification' }), 403);
  assert.match((await api('/api/projects/studio/context')).preview, /mode manuel/i);
  await api('/api/projects/studio', { editPolicy: 'full' }, 'PUT');
  const before = await cfg();
  const cfgName = 'Projet rebaptisé';
  await api('/api/projects/studio', { name: cfgName }, 'PUT');
  assert.equal((await config()).folders.studio, 'Studio');
  assert.equal((await cfg()).revision, before.revision);
});
test('Un projet protégé sort des outils et des pièces jointes, le retrait global reste autorisé', async () => {
  const before = await fs.readdir(folder);
  for (const script of ['absent.mjs', 'alerte.mjs', 'delai.mjs']) {
    await saveProjects(initial.map((p) => (p.id === stub ? { ...p, privacyCheck: { script } } : p)));
    await reject(tool('lister'), 403);
    await reject(tool('retenir', { title: 'Interdit', text: 'Aucune création' }), 403);
    await reject(w('archiver', { projectId: stub, includeFiles: true }), 403);
    assert.deepEqual(await fs.readdir(folder), before);
  }
  await disconnect(stub);
  await saveProjects(initial);
  await connect(stub);
});
test('Le module se limite à un coffre et un projet et ne donne aucun droit de gestion', async () => {
  const note = await store({ action: 'creer', title: 'Extension locale', text: 'Choix de la sélection.' });
  const { code } = await w('code', { projectId: stub });
  await reject(w('associer', { code, vault: root }), 403);
  const { key, folder: allowed } = await w('associer', { code, vault });
  assert.equal(allowed, 'Studio');
  await reject(w('associer', { code, vault }), 403);
  const auth = { Authorization: 'Bearer ' + key };
  const action = (a, other = {}) =>
    api('/api/notes/extension', { action: a, projectId: stub, file: note.file, ...other }, 'POST', auth);
  await reject(action('memoire', { projectId: 'terrain' }), 403);
  assert.equal((await action('memoire')).project, 'Studio');
  await reject(action('passage', { text: 'Un autre texte' }), 409);
  await action('passage', { text: 'la sélection' });
  assert.equal((await w('boite')).passages.length, 1);
  await reject(api('/api/notes/memoire', { projectId: stub }, 'POST', auth), 403);
  await w('delier', {});
  await reject(action('memoire'), 403);
  assert.equal((await w('boite')).passages.length, 0);
});
test('Un deuxième serveur n’écrit pas dans le même coffre', async () => {
  const { createBindings } = await import('../server/liaisons-notes.mjs');
  const other = createBindings(4518);
  assert.match((await other.info()).issues.studio, /déjà utilisé/);
  await other.close();
  assert.equal((await cfg()).mode, 'autonome');
});
test('Un coffre absent au démarrage ne bloque ni la santé, ni l’état ni la déconnexion', async () => {
  await stop();
  await fs.rename(vault, vault + '-temporaire');
  await start();
  try {
    assert.ok((await api('/api/health')).ok);
    assert.ok((await api('/api/projects/studio/state')).version);
    assert.ok((await config()).issues.studio);
    await reject(tool('lister'), 409);
    await disconnect();
    assert.deepEqual((await config()).linked, []);
  } finally {
    await fs.rename(vault + '-temporaire', vault);
  }
  await connect(stub);
  assert.equal((await cfg()).mode, 'autonome');
});
test('Une suppression de projet déconnecte le coffre et conserve les fichiers Markdown', async () => {
  const n = await store({ action: 'creer', title: 'Après suppression', text: 'Ce fichier reste disponible.' });
  await api('/api/projects/studio', null, 'DELETE');
  await reject(tool('lister'), 403);
  assert.match(await fs.readFile(local(n.file), 'utf8'), /reste disponible/);
  assert.ok((await config()).suspended.includes(stub));
});
