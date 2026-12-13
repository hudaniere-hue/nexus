import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import fsSync from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { after, before, describe, it } from 'node:test';

/**
 * Version 1.11.0 de NEXUS : travaux de fond (fiche B5). Aucune IA, aucune carte graphique : de petits scripts node
 * écrits par le test dans un faux projet. Les travaux tournent VRAIMENT détachés (programme fond-runner.mjs).
 */

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
let tempRoot;
let dataDir;
let projectDir;
let server;
let baseUrl;
let fonds;
let actions;
let images;
let gpuLock;
const PROJECT = 'proj-fonds-0001';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const alive = (pid) => { try { process.kill(pid, 0); return true; } catch { return false; } };

async function api(route, options = {}) {
  const res = await fetch(`${baseUrl}${route}`, { ...options, headers: { 'Content-Type': 'application/json', ...(options.headers || {}) } });
  return { status: res.status, body: await res.json().catch(() => ({})) };
}
const post = (route, body = {}) => api(route, { method: 'POST', body: JSON.stringify(body) });
const writeActions = (list) => fs.mkdir(path.join(dataDir, 'projets', PROJECT), { recursive: true })
  .then(() => fs.writeFile(path.join(dataDir, 'projets', PROJECT, 'actions.json'), JSON.stringify({ actions: list }), 'utf8'));
const launch = (actionId) => post(`/api/projects/${PROJECT}/actions/${actionId}/lancer`, {});
async function startServer() {
  const { createNexusServer } = await import('../server/index.mjs');
  server = await createNexusServer();
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  baseUrl = `http://127.0.0.1:${server.address().port}`;
}
async function waitFor(fn, ms = 15000) {
  const until = Date.now() + ms;
  for (;;) {
    const v = await fn();
    if (v) return v;
    if (Date.now() > until) throw new Error('attente dépassée');
    await sleep(100);
  }
}

const ACTIONS = [
  { id: 'lent', label: 'Compter lentement', type: 'node', file: 'outils/lent.mjs', args: ['5', '0'], effet: 'lecture', fond: true },
  { id: 'rate', label: 'Échouer', type: 'node', file: 'outils/lent.mjs', args: ['2', '4'], effet: 'lecture', fond: true },
  { id: 'entrainer', label: 'Entraîner (carte)', type: 'node', file: 'outils/dort.mjs', args: ['pid-entrainer.txt'], effet: 'modifie', fond: true, carte: true },
  { id: 'entrainer2', label: 'Autre entraînement (carte)', type: 'node', file: 'outils/lent.mjs', args: ['1', '0'], effet: 'lecture', fond: true, carte: true },
  { id: 'trop-long', label: 'Trop long', type: 'node', file: 'outils/dort.mjs', args: ['pid-delai.txt'], effet: 'lecture', fond: true, delaiSec: 2 },
  { id: 'ordinaire', label: 'Action ordinaire', type: 'node', file: 'outils/lent.mjs', args: ['1', '0'], effet: 'lecture' },
];

before(async () => {
  tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'nexus-v111-'));
  dataDir = path.join(tempRoot, 'data');
  projectDir = path.join(tempRoot, 'projet');
  await fs.mkdir(dataDir, { recursive: true });
  await fs.mkdir(path.join(projectDir, 'outils'), { recursive: true });
  process.env.NEXUS_DATA_DIR = dataDir;
  process.env.NEXUS_NO_QUOTA = '1';
  process.env.NEXUS_NO_DRIVE_WATCH = '1';
  process.env.NEXUS_OLLAMA_URL = 'http://127.0.0.1:11496';
  const w = (name, text) => fs.writeFile(path.join(projectDir, name), text, 'utf8');
  // Écrit N lignes (une toutes les 100 ms), puis sort avec le code demandé.
  await w('outils/lent.mjs', "const n = Number(process.argv[2]); const code = Number(process.argv[3]);\nlet i = 0; const t = setInterval(() => { i += 1; console.log('ligne ' + i + ' sur ' + n + (process.env.MIOPEN_FIND_MODE ? ' MIOPEN=' + process.env.MIOPEN_FIND_MODE : '')); if (i >= n) { clearInterval(t); process.exit(code); } }, 100);\n");
  // Lance un petit-fils qui écrit son numéro de processus, puis attend longtemps (écrit une ligne par seconde).
  await w('outils/dort.mjs', "import { spawn } from 'node:child_process'; import fs from 'node:fs';\nconst c = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 120000)'], { stdio: 'ignore' });\nfs.writeFileSync(process.argv[2], String(c.pid));\nconsole.log('je travaille, MIOPEN=' + (process.env.MIOPEN_FIND_MODE || 'non'));\nsetInterval(() => console.log('toujours là'), 1000);\n");
  await fs.writeFile(path.join(dataDir, 'projects.json'), JSON.stringify([
    { id: PROJECT, name: 'Essai fonds', path: projectDir, nodeId: 'local', description: '', tag: 'Projet', editPolicy: 'full' },
  ]), 'utf8');
  await writeActions(ACTIONS);
  fonds = await import('../server/fonds.mjs');
  actions = await import('../server/project-actions.mjs');
  images = await import('../server/images.mjs');
  gpuLock = await import('../server/gpu-lock.mjs');
  images.setGpuProbeForTests(async () => ({ procs: [], dedicatedBytes: 1024 ** 3 }));
  await startServer();
});

after(async () => {
  images?.setGpuProbeForTests(null);
  // Rien ne doit rester lancé : on arrête ce qui tournerait encore.
  for (const f of (await fonds.listFonds({ limit: 0 }).catch(() => ({ enCours: [] }))).enCours) await fonds.stopFond(f.id).catch(() => {});
  if (server) await new Promise((resolve) => server.close(resolve));
  if (tempRoot) await fs.rm(tempRoot, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
});

describe('B5 : déclaration des actions de fond', () => {
  it('« fond » et « carte » sont lus ; carte sans fond, délai hors bornes : fichier refusé', async () => {
    const r = await api(`/api/projects/${PROJECT}/actions`);
    assert.equal(r.status, 200);
    const lent = r.body.actions.find((a) => a.id === 'lent');
    assert.deepEqual([lent.fond, lent.carte, lent.delaiSec], [true, false, 0], 'travail de fond : sans délai par défaut');
    assert.deepEqual([r.body.actions.find((a) => a.id === 'entrainer').carte, r.body.actions.find((a) => a.id === 'ordinaire').fond], [true, false]);
    const project = { id: PROJECT, path: projectDir, nodeId: 'local' };
    for (const [bad, re] of [
      [{ ...ACTIONS[5], carte: true }, /« carte » ne sert qu’à un travail de fond/],
      [{ ...ACTIONS[0], delaiSec: 8 * 24 * 3600 }, /entre 1 et 604800/],
      [{ ...ACTIONS[5], delaiSec: 0 }, /entre 1 et 1800/],
      [{ ...ACTIONS[0], fond: 'oui' }, /« fond » vaut true ou false/],
    ]) {
      await writeActions([bad]);
      const loaded = await actions.loadActions(project);
      assert.match(loaded.erreur, re);
    }
    await writeActions(ACTIONS);
  });
});

describe('B5 : lancer, suivre, finir', () => {
  it('lancé détaché : identifiant aussitôt, journal relu, « terminé » avec le code 0 ; la fiche montre le dernier lancement', async () => {
    const r = await launch('lent');
    assert.equal(r.status, 202);
    assert.match(r.body.fond, /^fond-\d{13}-[0-9a-f]{6}$/);
    const id = r.body.fond;
    const list = (await api(`/api/projects/${PROJECT}/actions`)).body.actions.find((a) => a.id === 'lent');
    assert.equal(list.fondEnCours?.id, id, 'en cours dans la fiche');
    assert.equal((await launch('lent')).status, 409, 'une seule fois la même action');
    const done = await fonds.waitFond(id, 20000);
    assert.equal(done.status, 'fini');
    assert.equal(done.exitCode, 0);
    const detail = (await api(`/api/fonds/${id}?lignes=3`)).body;
    assert.equal(detail.journal.split('\n').length, 3);
    assert.match(detail.journal, /Fin : fini \(code 0\)/);
    const full = (await api(`/api/fonds/${id}/journal`)).body;
    assert.match(full.texte, /Lancement : node outils/);
    assert.match(full.texte, /ligne 1 sur 5[\s\S]*ligne 5 sur 5/);
    assert.ok(!/MIOPEN/.test(full.texte), 'pas de réglage de carte pour un travail sans carte');
    const after = (await api(`/api/projects/${PROJECT}/actions`)).body.actions.find((a) => a.id === 'lent');
    assert.equal(after.fondEnCours, null);
    assert.equal(after.dernierFond.status, 'fini');
  });

  it('échec : code de sortie gardé ; une action ordinaire n’est pas bloquée par un travail de fond', async () => {
    const id = (await launch('rate')).body.fond;
    const ord = await launch('ordinaire');
    assert.equal(ord.status, 202, 'action ordinaire en même temps');
    assert.equal(ord.body.fond, undefined);
    const done = await fonds.waitFond(id, 20000);
    assert.deepEqual([done.status, done.exitCode], ['echec', 4]);
    await actions.waitAction(PROJECT);
  });

  it('délai dépassé : la commande ET ce qu’elle a lancé sont arrêtés', async () => {
    const id = (await launch('trop-long')).body.fond;
    const pidFile = path.join(projectDir, 'pid-delai.txt');
    const grandChild = Number(await waitFor(async () => fsSync.existsSync(pidFile) && fsSync.readFileSync(pidFile, 'utf8')));
    const done = await fonds.waitFond(id, 20000);
    assert.equal(done.status, 'delai-depasse');
    assert.match(done.erreur, /Délai dépassé \(2 s\)/);
    await waitFor(async () => !alive(grandChild), 10000);
  });
});

describe('B5 : carte graphique, redémarrage de NEXUS, arrêt', () => {
  let id;
  let grandChild;
  it('travail « carte » : MIOPEN réglé ; images et IA locale refusées ; un seul à la fois', async () => {
    const r = await post(`/api/projects/${PROJECT}/actions/entrainer/lancer`, { confirme: true });
    assert.equal(r.status, 202);
    id = r.body.fond;
    const pidFile = path.join(projectDir, 'pid-entrainer.txt');
    grandChild = Number(await waitFor(async () => fsSync.existsSync(pidFile) && fsSync.readFileSync(pidFile, 'utf8')));
    await waitFor(async () => /MIOPEN=FAST/.test((await api(`/api/fonds/${id}`)).body.journal));
    assert.equal(gpuLock.fondCarteRunning(), 'Entraîner (carte)');
    assert.match((await images.gpuBlockersForText()).join(' '), /Travail de fond en cours sur la carte graphique : « Entraîner \(carte\) »/, 'IA locale refusée');
    const gpu = await images.gpuStatus({ force: true });
    assert.ok(gpu.reasons.some((x) => /Travail de fond en cours/.test(x)));
    images.setImageCommandForTests({ python: process.execPath, script: path.join(projectDir, 'outils', 'lent.mjs'), prefixArgs: [] });
    const img = await post('/api/images', { prompt: 'Essai', force: true });
    images.setImageCommandForTests(null);
    assert.equal(img.status, 409, 'image refusée même avec « Lancer quand même »');
    assert.match(img.body.error, /Un travail de fond occupe la carte graphique/);
    const second = await launch('entrainer2');
    assert.equal(second.status, 409);
    assert.match(second.body.error, /déjà prise par le travail de fond « Entraîner \(carte\) »/);
  });

  it('NEXUS redémarre : le travail continue et il est retrouvé', async () => {
    await new Promise((resolve) => server.close(resolve));
    gpuLock.resetGpuLockForTests();
    await startServer();
    const list = (await api('/api/fonds')).body;
    assert.equal(list.enCours.length, 1);
    assert.equal(list.enCours[0].id, id);
    assert.equal(gpuLock.fondCarteRunning(), 'Entraîner (carte)', 'la carte est de nouveau réservée après le redémarrage');
    const home = (await api('/api/home')).body;
    assert.equal(home.fonds?.[0]?.id, id, 'l’accueil le montre');
    const queue = (await api('/api/queue')).body;
    assert.equal(queue.fonds.enCours[0].id, id, 'la page File et quota aussi');
    assert.ok(alive(grandChild));
  });

  it('« Arrêter » : la commande et ce qu’elle a lancé ; statut « arrêté » ; la carte est libérée', async () => {
    const r = await post(`/api/fonds/${id}/arreter`);
    assert.equal(r.status, 200);
    assert.equal(r.body.status, 'arrete');
    await waitFor(async () => !alive(grandChild), 10000);
    await api('/api/fonds');
    assert.equal(gpuLock.fondCarteRunning(), '');
    assert.deepEqual(await images.gpuBlockersForText(), []);
    assert.equal((await post(`/api/fonds/${id}/arreter`)).status, 409, 'déjà arrêté');
    assert.match((await api(`/api/fonds/${id}`)).body.journal, /Arrêt demandé dans NEXUS[\s\S]*Fin : arrete/);
  });
});

describe('B5 : survie et rangement', () => {
  const fake = async (id, patch) => {
    await fs.mkdir(path.join(dataDir, 'fonds'), { recursive: true });
    await fs.writeFile(path.join(dataDir, 'fonds', `${id}.json`), JSON.stringify({ id, projectId: PROJECT, actionId: 'lent', label: 'Faux', apercu: 'node x', carte: false, status: 'en-cours', startedAt: new Date(Date.now() - 3600e3).toISOString(), ...patch }));
    await fs.writeFile(path.join(dataDir, 'fonds', `${id}.log`), 'ligne\n');
  };
  it('au démarrage : programme disparu → « interrompu » ; PID réutilisé par un autre programme → « interrompu » aussi', async () => {
    await fake('fond-1700000000001-aaaaaa', { pid: 999999 });
    // Ce PID existe (le test lui-même) mais il a été créé bien après la date notée : ce n'est pas notre programme.
    await fake('fond-1700000000002-bbbbbb', { pid: process.pid, runnerStartedAt: '2020-01-01T00:00:00.000Z' });
    const r = await fonds.recoverFonds();
    assert.ok(r.interrompus >= 2);
    for (const id of ['fond-1700000000001-aaaaaa', 'fond-1700000000002-bbbbbb']) {
      const d = (await api(`/api/fonds/${id}`)).body;
      assert.equal(d.status, 'interrompu', id);
      assert.match(d.erreur, /s’est arrêté sans rien dire/);
    }
  });

  it('travaux finis depuis plus de 30 jours : rangés dans data/fonds/anciens', async () => {
    const old = new Date(Date.now() - 40 * 864e5).toISOString();
    await fake('fond-1600000000000-cccccc', { status: 'fini', startedAt: old, finishedAt: old });
    await fonds.recoverFonds();
    assert.ok(fsSync.existsSync(path.join(dataDir, 'fonds', 'anciens', 'fond-1600000000000-cccccc.json')));
    assert.ok(!fsSync.existsSync(path.join(dataDir, 'fonds', 'fond-1600000000000-cccccc.json')));
    assert.equal((await api('/api/fonds/fond-1600000000000-cccccc')).status, 404);
  });

  it('depuis Tailscale : lancer et arrêter refusés ; identifiant trafiqué refusé', async () => {
    const project = { id: PROJECT, path: projectDir, nodeId: 'local', editPolicy: 'full' };
    await assert.rejects(actions.launchAction(project, 'lent', { remote: true }), (e) => e.statusCode === 403);
    await assert.rejects(fonds.stopFond('fond-1700000000001-aaaaaa', { remote: true }), (e) => e.statusCode === 403);
    assert.equal((await api('/api/fonds/..%2Fsettings')).status >= 400, true);
    assert.equal((await api('/api/fonds/fond-inconnu')).status, 404);
  });

  it('outil : « fond liste » et « fond journal »', async () => {
    const run = (args) => new Promise((resolve) => {
      const c = spawn(process.execPath, [path.join(ROOT, 'outils', 'nexus.mjs'), ...args, '--port', String(server.address().port)], { windowsHide: true });
      let out = '';
      let err = '';
      c.stdout.on('data', (d) => { out += d; });
      c.stderr.on('data', (d) => { err += d; });
      c.on('close', (code) => resolve({ code, out, err }));
    });
    const liste = await run(['fond', 'liste']);
    assert.equal(liste.code, 0, liste.err);
    assert.match(liste.out, /fond-\d{13}-[0-9a-f]{6}\tarrêté\tproj-fonds-0001\/entrainer\tEntraîner \(carte\)/);
    const lancer = await run(['projet', 'action', PROJECT, 'lent']);
    assert.equal(lancer.code, 0, lancer.err);
    const id = lancer.out.trim();
    assert.match(id, /^fond-\d{13}-[0-9a-f]{6}$/);
    const suivre = await run(['fond', 'journal', id, '--suivre']);
    assert.equal(suivre.code, 0, suivre.err);
    assert.match(suivre.out, /ligne 5 sur 5/);
    assert.match(suivre.err, /Compter lentement : terminé/);
  });
});
