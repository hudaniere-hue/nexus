import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import fsSync from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';

/**
 * Version 1.8.0 de NEXUS : actions du projet (B1), « Préparer un lot » (C2), « Lancer Ollama » (E1).
 * Aucune IA n'est lancée. Les actions sont de petits scripts écrits par le test dans un faux projet ;
 * les lots sont créés dans un faux dossier de lots (NEXUS_LOTS_ROOT) ; Ollama est simulé.
 */

let tempRoot;
let dataDir;
let projectDir;
let lotsDir;
let server;
let baseUrl;
let actions;
let lotPrep;
let localAi;
const PROJECT = 'proj-actions-0001';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function api(route, options = {}) {
  const res = await fetch(`${baseUrl}${route}`, { ...options, headers: { 'Content-Type': 'application/json', ...(options.headers || {}) } });
  return { status: res.status, body: await res.json().catch(() => ({})) };
}
const post = (route, body = {}) => api(route, { method: 'POST', body: JSON.stringify(body) });
const writeActions = (list, projectId = PROJECT) => fs.mkdir(path.join(dataDir, 'projets', projectId), { recursive: true })
  .then(() => fs.writeFile(path.join(dataDir, 'projets', projectId, 'actions.json'), typeof list === 'string' ? list : JSON.stringify({ actions: list }), 'utf8'));
async function waitDone(actionId, ms = 15000) {
  const until = Date.now() + ms;
  for (;;) {
    const r = (await api(`/api/projects/${PROJECT}/actions/${actionId}/resultat`)).body;
    if (!r.enCours && r.resultat) return r.resultat;
    if (Date.now() > until) throw new Error(`action ${actionId} toujours en cours`);
    await sleep(100);
  }
}
const alive = (pid) => { try { process.kill(pid, 0); return true; } catch { return false; } };

before(async () => {
  tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'nexus-v18-'));
  dataDir = path.join(tempRoot, 'data');
  projectDir = path.join(tempRoot, 'projet');
  lotsDir = path.join(tempRoot, 'lots');
  await fs.mkdir(dataDir, { recursive: true });
  await fs.mkdir(path.join(projectDir, 'outils'), { recursive: true });
  await fs.mkdir(lotsDir, { recursive: true });
  process.env.NEXUS_DATA_DIR = dataDir;
  process.env.NEXUS_NO_QUOTA = '1';
  process.env.NEXUS_NO_DRIVE_WATCH = '1';
  process.env.NEXUS_LOTS_ROOT = lotsDir;
  process.env.NEXUS_OLLAMA_URL = 'http://127.0.0.1:11497';
  const w = (name, text) => fs.writeFile(path.join(projectDir, name), text, 'utf8');
  await w('outils/ecrit.mjs', "console.log('ligne 1'); console.error('ligne 2 (erreur)'); console.log('args=' + JSON.stringify(process.argv.slice(2)));\n");
  await w('outils/echoue.mjs', "console.log('avant'); process.exit(3);\n");
  await w('outils/long.mjs', "process.stdout.write('DEBUT\\n' + 'x'.repeat(300 * 1024) + '\\nFIN\\n');\n");
  // Lance un petit-fils qui écrit son numéro de processus, puis attend longtemps.
  await w('outils/dort.mjs', "import { spawn } from 'node:child_process'; import fs from 'node:fs';\nconst c = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 60000)'], { stdio: 'ignore' });\nfs.writeFileSync(process.argv[2], String(c.pid));\nconsole.log('je dors');\nsetTimeout(() => {}, 60000);\n");
  await w('outils/modifie.mjs', "import fs from 'node:fs'; fs.writeFileSync('trace.txt', 'modifié'); console.log('fichier écrit');\n");
  await w('outils/ps.ps1', "Write-Output ('ps ok ' + $args[0])\n");
  await w('package.json', JSON.stringify({ name: 'essai', private: true, scripts: { verifier: "node -e \"console.log('verification ok')\"" } }));
  await w('dehors.txt', 'x');
  await fs.writeFile(path.join(dataDir, 'projects.json'), JSON.stringify([
    { id: PROJECT, name: 'Essai actions', path: projectDir, nodeId: 'local', description: '', tag: 'Projet', editPolicy: 'full', privacyCheck: { script: 'vivants.mjs', label: 'Personnes vivantes citées', alert: 'VIVANT' } },
    { id: 'proj-distant-0002', name: 'Distant', path: 'C:\\ailleurs', nodeId: 'portable', description: '', tag: 'Projet', editPolicy: 'full' },
  ]), 'utf8');
  await w('vivants.mjs', "import fs from 'node:fs';\nconst t = fs.readFileSync(process.argv[2], 'utf8');\nconsole.log(t.includes('Tartempion') ? 'VIVANT cité : Tartempion' : 'Aucune personne vivante citée.');\n");
  actions = await import('../server/project-actions.mjs');
  lotPrep = await import('../server/lot-prep.mjs');
  localAi = await import('../server/local-ai.mjs');
  const { createNexusServer } = await import('../server/index.mjs');
  server = await createNexusServer();
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  baseUrl = `http://127.0.0.1:${server.address().port}`;
});

after(async () => {
  localAi?.setOllamaSpawnerForTests(null);
  if (server) await new Promise((resolve) => server.close(resolve));
  if (tempRoot) await fs.rm(tempRoot, { recursive: true, force: true, maxRetries: 5 });
});

describe('B1 : le fichier d’actions', () => {
  it('absent : la page sait où le créer, avec un exemple ; aucune route ne l’écrit', async () => {
    const r = await api(`/api/projects/${PROJECT}/actions`);
    assert.equal(r.status, 200);
    assert.equal(r.body.absent, true);
    assert.ok(r.body.file.endsWith(path.join('projets', PROJECT, 'actions.json')));
    assert.ok(r.body.exemple.actions.length);
    for (const method of ['PUT', 'POST', 'DELETE']) {
      assert.ok([404, 405].includes((await api(`/api/projects/${PROJECT}/actions`, { method, body: '{}' })).status), method);
    }
    assert.equal(fsSync.existsSync(path.join(dataDir, 'projets', PROJECT, 'actions.json')), false);
  });

  it('mal formé, type inconnu, script npm au nom interdit, hors du projet, doublon, trop d’actions : refusé, aucune action proposée', async () => {
    const cases = [
      ['{ pas du json', /refusé/],
      [JSON.stringify({ autre: [] }), /actions/],
      [[{ id: 'a', label: 'A', type: 'shell', effet: 'lecture' }], /type « shell » inconnu/],
      [[{ id: 'a', label: 'A', type: 'npm', script: 'verifier && calc', effet: 'lecture' }], /nom de script npm invalide/],
      [[{ id: 'a', label: 'A', type: 'npm', script: 'verifier', args: ['--force'], effet: 'lecture' }], /pas d’argument/],
      [[{ id: 'a', label: 'A', type: 'node', file: '../dehors.mjs', effet: 'lecture' }], /dans le dossier du projet/],
      [[{ id: 'a', label: 'A', type: 'node', file: 'outils/ecrit.mjs', cwd: '..', effet: 'lecture' }], /cwd/],
      [[{ id: 'a', label: 'A', type: 'node', file: 'dehors.txt', effet: 'lecture' }], /\.mjs/],
      [[{ id: 'a', label: 'A', type: 'node', file: 'outils/absent.mjs', effet: 'lecture' }], /introuvable/],
      [[{ id: 'a', label: 'A', type: 'programme', file: 'outil.exe', effet: 'lecture' }], /chemin complet/],
      [[{ id: 'a', label: 'A', type: 'node', file: 'outils/ecrit.mjs', effet: 'rien' }], /effet/],
      [[{ id: 'a', label: 'A', type: 'node', file: 'outils/ecrit.mjs', effet: 'lecture', args: ['a\nb'] }], /saut de ligne/],
      [[{ id: 'a', label: 'A', type: 'node', file: 'outils/ecrit.mjs', effet: 'lecture' }, { id: 'a', label: 'B', type: 'node', file: 'outils/ecrit.mjs', effet: 'lecture' }], /deux actions/],
      [[...Array(13).keys()].map((i) => ({ id: `a${i}`, label: 'A', type: 'node', file: 'outils/ecrit.mjs', effet: 'lecture' })), /12 actions au plus/],
    ];
    for (const [content, re] of cases) {
      await writeActions(content);
      const r = (await api(`/api/projects/${PROJECT}/actions`)).body;
      assert.match(r.erreur, re, JSON.stringify(content).slice(0, 80));
      assert.deepEqual(r.actions, []);
      assert.equal((await post(`/api/projects/${PROJECT}/actions/a/lancer`, { confirme: true })).status, 400, 'rien ne se lance');
    }
  });

  it('projet d’un autre PC : pas d’actions', async () => {
    await writeActions([{ id: 'a', label: 'A', type: 'node', file: 'x.mjs', effet: 'lecture' }], 'proj-distant-0002');
    const r = (await api('/api/projects/proj-distant-0002/actions')).body;
    assert.match(r.erreur, /autre PC/);
    assert.equal((await post('/api/projects/proj-distant-0002/actions/a/lancer')).status, 400);
  });
});

describe('B1 : lancer une action', () => {
  before(async () => {
    await writeActions([
      { id: 'ecrit', label: 'Écrire trois lignes', type: 'node', file: 'outils/ecrit.mjs', args: ['un', 'deux mots'], effet: 'lecture' },
      { id: 'echoue', label: 'Échouer', type: 'node', file: 'outils/echoue.mjs', effet: 'lecture' },
      { id: 'long', label: 'Sortie longue', type: 'node', file: 'outils/long.mjs', effet: 'lecture' },
      { id: 'dort', label: 'Dormir', type: 'node', file: 'outils/dort.mjs', args: [path.join(tempRoot, 'petit-fils.txt')], effet: 'lecture', delaiSec: 2 },
      { id: 'dort-long', label: 'Dormir longtemps', type: 'node', file: 'outils/dort.mjs', args: [path.join(tempRoot, 'petit-fils-2.txt')], effet: 'lecture', delaiSec: 600 },
      { id: 'modifie', label: 'Écrire un fichier', type: 'node', file: 'outils/modifie.mjs', effet: 'modifie' },
      { id: 'npm', label: 'Vérifier (npm)', type: 'npm', script: 'verifier', effet: 'lecture', distant: true },
      { id: 'ps', label: 'PowerShell', type: 'powershell', file: 'outils/ps.ps1', args: ['bonjour'], effet: 'lecture' },
    ]);
  });

  it('liste : commande affichée, effet, jamais lancée', async () => {
    const r = (await api(`/api/projects/${PROJECT}/actions`)).body;
    assert.equal(r.erreur, '');
    const a = r.actions.find((x) => x.id === 'ecrit');
    assert.equal(a.apercu, `node ${path.join('outils', 'ecrit.mjs')} un "deux mots"`);
    assert.equal(a.effet, 'lecture');
    assert.equal(a.dernier, null);
    assert.equal(r.actions.find((x) => x.id === 'npm').apercu, 'npm run verifier');
  });

  it('lancée : sortie et erreurs gardées, résultat et dernier lancement ; rien du corps n’atteint la commande', async () => {
    const r = await post(`/api/projects/${PROJECT}/actions/ecrit/lancer`, { args: ['--pirate'], cmd: 'calc.exe', file: 'C:\\Windows\\System32\\calc.exe' });
    assert.equal(r.status, 202);
    const res = await waitDone('ecrit');
    assert.equal(res.ok, true);
    assert.equal(res.code, 0);
    assert.match(res.sortie, /ligne 1/);
    assert.match(res.sortie, /ligne 2 \(erreur\)/);
    assert.match(res.sortie, /args=\["un","deux mots"\]/, 'seulement les arguments du fichier');
    const list = (await api(`/api/projects/${PROJECT}/actions`)).body;
    assert.equal(list.actions.find((x) => x.id === 'ecrit').dernier.ok, true);
  });

  it('échec : code de sortie gardé', async () => {
    await post(`/api/projects/${PROJECT}/actions/echoue/lancer`);
    const res = await waitDone('echoue');
    assert.equal(res.ok, false);
    assert.equal(res.code, 3);
    assert.match(res.sortie, /avant/);
  });

  it('« modifie » : refusée sans confirmation (code « confirmation-requise »), lancée avec', async () => {
    const r = await post(`/api/projects/${PROJECT}/actions/modifie/lancer`, {});
    assert.equal(r.status, 400);
    assert.equal(r.body.code, 'confirmation-requise');
    assert.equal(fsSync.existsSync(path.join(projectDir, 'trace.txt')), false);
    assert.equal((await post(`/api/projects/${PROJECT}/actions/modifie/lancer`, { confirme: 'oui' })).status, 400, 'seulement true');
    assert.equal((await post(`/api/projects/${PROJECT}/actions/modifie/lancer`, { confirme: true })).status, 202);
    assert.equal((await waitDone('modifie')).ok, true);
    assert.equal(fsSync.readFileSync(path.join(projectDir, 'trace.txt'), 'utf8'), 'modifié');
  });

  it('une seule action à la fois par projet ; « Arrêter » arrête l’action et son petit-fils', async () => {
    const pidFile = path.join(tempRoot, 'petit-fils-2.txt');
    assert.equal((await post(`/api/projects/${PROJECT}/actions/dort-long/lancer`)).status, 202);
    const second = await post(`/api/projects/${PROJECT}/actions/ecrit/lancer`);
    assert.equal(second.status, 409);
    assert.match(second.body.error, /déjà en cours/);
    for (let i = 0; i < 50 && !fsSync.existsSync(pidFile); i++) await sleep(100);
    const grandchild = Number(fsSync.readFileSync(pidFile, 'utf8'));
    assert.ok(alive(grandchild));
    const list = (await api(`/api/projects/${PROJECT}/actions`)).body;
    assert.equal(list.enCours.action, 'dort-long');
    assert.equal((await post(`/api/projects/${PROJECT}/actions/dort-long/arreter`)).status, 200);
    const res = await waitDone('dort-long');
    assert.equal(res.arretee, true);
    assert.equal(res.ok, false);
    for (let i = 0; i < 50 && alive(grandchild); i++) await sleep(100);
    assert.equal(alive(grandchild), false, 'le petit-fils est arrêté aussi');
    assert.equal((await post(`/api/projects/${PROJECT}/actions/dort-long/arreter`)).status, 409, 'plus rien à arrêter');
  });

  it('délai dépassé : l’action et son petit-fils sont arrêtés', async () => {
    const pidFile = path.join(tempRoot, 'petit-fils.txt');
    await post(`/api/projects/${PROJECT}/actions/dort/lancer`);
    const res = await waitDone('dort', 20000);
    assert.equal(res.delaiDepasse, true);
    assert.equal(res.ok, false);
    assert.match(res.erreur, /Délai dépassé \(2 s\)/);
    const grandchild = Number(fsSync.readFileSync(pidFile, 'utf8'));
    for (let i = 0; i < 50 && alive(grandchild); i++) await sleep(100);
    assert.equal(alive(grandchild), false);
  });

  it('sortie longue : début et fin gardés, 200 Ko au plus', async () => {
    await post(`/api/projects/${PROJECT}/actions/long/lancer`);
    const res = await waitDone('long');
    assert.equal(res.ok, true);
    assert.equal(res.tronquee, true);
    assert.ok(res.sortie.startsWith('DEBUT'));
    assert.ok(res.sortie.trimEnd().endsWith('FIN'));
    assert.ok(res.sortie.length <= 200 * 1024 + 200, String(res.sortie.length));
  });

  it('npm (par cmd.exe, nom de script contrôlé) et PowerShell : lancés pour de vrai', async () => {
    await post(`/api/projects/${PROJECT}/actions/npm/lancer`);
    const npm = await waitDone('npm', 60000);
    assert.equal(npm.ok, true, npm.sortie);
    assert.match(npm.sortie, /verification ok/);
    await post(`/api/projects/${PROJECT}/actions/ps/lancer`);
    const ps = await waitDone('ps', 60000);
    assert.equal(ps.ok, true, ps.sortie);
    assert.match(ps.sortie, /ps ok bonjour/);
  });

  it('par Tailscale : refusé, sauf action « distant » en lecture seule', async () => {
    const project = { id: PROJECT, path: projectDir, nodeId: 'local' };
    await assert.rejects(actions.launchAction(project, 'ecrit', { remote: true }), (err) => err.statusCode === 403);
    await assert.rejects(actions.launchAction(project, 'modifie', { remote: true, confirme: true }), (err) => err.statusCode === 403);
    const ok = await actions.launchAction(project, 'npm', { remote: true });
    assert.equal(ok.lancee, true);
    await actions.waitAction(PROJECT);
  });

  it('journal : les 20 derniers lancements, 20 Ko de sortie chacun au plus', async () => {
    for (let i = 0; i < 14; i++) {
      await post(`/api/projects/${PROJECT}/actions/ecrit/lancer`);
      await actions.waitAction(PROJECT);
    }
    const journal = JSON.parse(await fs.readFile(path.join(dataDir, 'projets', PROJECT, 'actions-journal.json'), 'utf8'));
    assert.equal(journal.length, 20);
    assert.ok(journal.every((e) => e.sortie.length <= 20 * 1024 + 100));
    assert.ok(new Date(journal[0].at) >= new Date(journal[19].at), 'le plus récent en tête');
  });
});

describe('C2 : préparer un lot', () => {
  let src;
  before(async () => {
    src = path.join(tempRoot, 'images-source');
    await fs.mkdir(src, { recursive: true });
    for (let i = 1; i <= 23; i++) await fs.writeFile(path.join(src, `vue-${i}.jpg`), `image ${i}`);
    await fs.writeFile(path.join(src, 'notes.txt'), 'pas une image');
    await fs.mkdir(path.join(src, 'sous-dossier'));
    await fs.writeFile(path.join(src, 'sous-dossier', 'cachee.jpg'), 'x');
  });
  const body = (extra = {}) => ({ id: 'MA2', titre: 'Album 1950 : portraits', projectId: PROJECT, sourceDir: src, consigne: { source: 'Album de 1950.', contexte: 'Paul Martin, fermier.', cherche: 'Les portraits datés.', format: 'Un acte par ligne.', synthese: 'Liste des enfants.' }, ...extra });

  it('aperçu (essai) : paquets 10, 10, 3 dans l’ordre naturel, consigne complète, RIEN n’est écrit', async () => {
    const r = await post('/api/lots/preparer', body({ essai: true }));
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.essai, true);
    assert.equal(r.body.dossierNom, 'MA2-album-1950-portraits');
    assert.deepEqual(r.body.paquets.map((p) => [p.nom, p.images.length]), [['lot-01', 10], ['lot-02', 10], ['lot-03', 3]]);
    assert.deepEqual(r.body.paquets[0].images.slice(0, 3), ['vue-1.jpg', 'vue-2.jpg', 'vue-3.jpg']);
    assert.equal(r.body.paquets[0].images[9], 'vue-10.jpg', 'vue-2 avant vue-10');
    const c = r.body.consigne;
    assert.match(c, /^# Lot MA2 — Album 1950 : portraits\n/);
    assert.match(c, /Mode d’envoi : je t’envoie cette consigne, puis les 3 paquets \(`lot-01` à `lot-03`, 23 images en tout\)/);
    for (const h of ['## Source', '## Contexte', '## Ce que tu cherches', '## Format', '## Synthèse finale', '## Règles']) assert.ok(c.includes(h), h);
    assert.match(c, /\[illisible\]/, 'règles par défaut');
    assert.match(r.body.confidentialite.output, /Aucune personne vivante/);
    assert.deepEqual(await fs.readdir(lotsDir), [], 'rien d’écrit dans le dossier des lots');
    assert.ok(!(await api('/api/lots')).body.lots.some((l) => l.id === 'MA2'));
  });

  it('création : images COPIÉES par paquets, consigne écrite, lot inscrit « à envoyer » avec sa consigne ; source intacte', async () => {
    const r = await post('/api/lots/preparer', body());
    assert.equal(r.status, 201, JSON.stringify(r.body));
    const dir = path.join(lotsDir, 'MA2-album-1950-portraits');
    assert.deepEqual((await fs.readdir(dir)).sort(), ['consigne.md', 'lot-01', 'lot-02', 'lot-03']);
    assert.deepEqual((await fs.readdir(path.join(dir, 'lot-03'))).sort(), ['vue-21.jpg', 'vue-22.jpg', 'vue-23.jpg']);
    assert.equal(await fs.readFile(path.join(dir, 'consigne.md'), 'utf8'), r.body.consigne);
    assert.equal((await fs.readdir(src)).length, 25, 'la source est intacte');
    const lot = (await api('/api/lots')).body.lots.find((l) => l.id === 'MA2');
    assert.equal(lot.status, 'prepare');
    assert.equal(lot.images, 23);
    assert.equal(lot.packets, 3);
    assert.equal(lot.projectId, PROJECT);
    assert.equal(lot.prep.consigne.cherche, 'Les portraits datés.');
  });

  it('refus : identifiant déjà pris, dossier existant (intact), source introuvable ou relative, sans « ce que tu cherches »', async () => {
    assert.equal((await post('/api/lots/preparer', body())).status, 409);
    const other = path.join(lotsDir, 'MA3-deja-la');
    await fs.mkdir(other);
    await fs.writeFile(path.join(other, 'a-moi.txt'), 'à moi');
    const r = await post('/api/lots/preparer', body({ id: 'MA3', titre: 'Déjà là' }));
    assert.equal(r.status, 409);
    assert.match(r.body.error, /existe déjà/);
    assert.deepEqual(await fs.readdir(other), ['a-moi.txt'], 'rien touché');
    assert.equal((await post('/api/lots/preparer', body({ id: 'MA4', sourceDir: path.join(tempRoot, 'absent') }))).status, 400);
    assert.equal((await post('/api/lots/preparer', body({ id: 'MA4', sourceDir: 'images' }))).status, 400);
    assert.equal((await post('/api/lots/preparer', body({ id: 'MA4', consigne: { source: 'x' } }))).status, 400);
    assert.equal((await post('/api/lots/preparer', body({ id: 'MA 4' }))).status, 400);
    assert.equal((await post('/api/lots/preparer', body({ id: 'MA4', parPaquet: 0 }))).status, 400);
  });

  it('sans image : lot « texte », consigne seule', async () => {
    const r = await post('/api/lots/preparer', { id: 'X9', titre: 'Questions en attente', consigne: { cherche: 'Réponds aux questions.' } });
    assert.equal(r.status, 201, JSON.stringify(r.body));
    assert.deepEqual(await fs.readdir(path.join(lotsDir, 'X9-questions-en-attente')), ['consigne.md']);
    assert.match(r.body.consigne, /seulement cette consigne, sans image/);
    assert.equal((await api('/api/lots')).body.lots.find((l) => l.id === 'X9').kind, 'texte');
  });

  it('poids : avertit pour une image de plus de 7 Mo et un paquet de plus de 40 Mo, sans bloquer', async () => {
    const heavy = path.join(tempRoot, 'lourdes');
    await fs.mkdir(heavy);
    for (let i = 1; i <= 5; i++) await fs.writeFile(path.join(heavy, `p${i}.png`), Buffer.alloc(Math.round(8.5 * 1024 * 1024)));
    const r = await post('/api/lots/preparer', { id: 'H1', titre: 'Lourd', sourceDir: heavy, parPaquet: 5, consigne: { cherche: 'x' }, essai: true });
    assert.equal(r.status, 200);
    assert.equal(r.body.avertissements.filter((w) => w.startsWith('Image lourde')).length, 5);
    assert.equal(r.body.avertissements.filter((w) => w.startsWith('Paquet lourd')).length, 1);
  });

  it('plus de 60 images : la consigne demande une réponse en plusieurs messages', () => {
    const paquets = [...Array(7).keys()].map((i) => ({ nom: `lot-0${i + 1}`, images: Array(10).fill('a.jpg') }));
    assert.match(lotPrep.buildConsigne({ id: 'B9', titre: 'T', paquets, fields: { cherche: 'x' } }), /réponds en plusieurs messages/);
  });

  it('par Tailscale : refusé ; dossier des lots absent : l’aperçu prévient, la création refuse', async () => {
    await assert.rejects(lotPrep.prepareLot(body({ id: 'T1' }), { remote: true }), (err) => err.statusCode === 403);
    const saved = process.env.NEXUS_LOTS_ROOT;
    process.env.NEXUS_LOTS_ROOT = path.join(tempRoot, 'drive-absent', 'lots');
    try {
      const pv = await post('/api/lots/preparer', body({ id: 'T2', essai: true }));
      assert.equal(pv.status, 200);
      assert.ok(pv.body.avertissements.some((w) => /introuvable/.test(w)));
      assert.equal((await post('/api/lots/preparer', body({ id: 'T2' }))).status, 409);
      assert.equal(fsSync.existsSync(path.join(tempRoot, 'drive-absent')), false, 'rien créé');
    } finally {
      process.env.NEXUS_LOTS_ROOT = saved;
    }
  });
});

describe('E1 : « Lancer Ollama »', () => {
  let fakeExe;
  let spawned;
  before(async () => {
    fakeExe = path.join(tempRoot, 'Ollama', process.platform === 'darwin' ? 'ollama' : 'ollama.exe');
    await fs.mkdir(path.dirname(fakeExe), { recursive: true });
    await fs.writeFile(fakeExe, 'faux', { mode: 0o755 });
    const settings = JSON.parse(await fs.readFile(path.join(dataDir, 'settings.json'), 'utf8'));
    await fs.writeFile(path.join(dataDir, 'settings.json'), JSON.stringify({ ...settings, ollamaExe: fakeExe }), 'utf8');
    spawned = [];
    // Faux Ollama : « lancé », il répond sur le port de NEXUS_OLLAMA_URL ; « arrêté », il se tait.
    localAi.setOllamaSpawnerForTests((exe, args, opts) => {
      const srv = http.createServer((req, res) => { res.setHeader('Content-Type', 'application/json'); res.end(JSON.stringify({ models: [{ name: 'petit:9b', size: 6e9 }] })); });
      const child = { pid: 0, exitCode: null, signalCode: null, handlers: {}, on(ev, fn) { this.handlers[ev] = fn; return this; }, kill() { this.signalCode = 'SIGTERM'; srv.close(); srv.closeAllConnections?.(); this.handlers.exit?.(null, 'SIGTERM'); } };
      spawned.push({ exe, args, host: opts.env.OLLAMA_HOST, child });
      setTimeout(() => srv.listen(11497, '127.0.0.1'), 300);
      return child;
    });
  });

  it('Ollama arrêté : la page sait que NEXUS peut le lancer ; lancé, il répond et la liste des modèles revient', async () => {
    const before1 = (await api('/api/images/ia-locale')).body;
    assert.equal(before1.available, false);
    assert.equal(before1.canLaunch, true);
    assert.equal(before1.launchedByNexus, false);
    const r = await post('/api/images/ia-locale/lancer');
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.available, true);
    assert.equal(r.body.lance, true);
    assert.equal(r.body.launchedByNexus, true);
    assert.deepEqual(r.body.models.map((m) => m.name), ['petit:9b']);
    assert.equal(spawned.length, 1);
    assert.equal(spawned[0].exe, fakeExe);
    assert.deepEqual(spawned[0].args, ['serve']);
    assert.equal(spawned[0].host, '127.0.0.1:11497', 'à l’adresse qu’utilise NEXUS');
  });

  it('déjà lancé : rien n’est relancé', async () => {
    const r = await post('/api/images/ia-locale/lancer');
    assert.equal(r.body.deja, true);
    assert.equal(spawned.length, 1);
  });

  it('« Arrêter » : seulement celui que NEXUS a lancé ; ensuite, refus (celui qui tourne serait le tien)', async () => {
    assert.equal((await post('/api/images/ia-locale/arreter')).status, 200);
    await sleep(200);
    assert.equal((await api('/api/images/ia-locale')).body.available, false);
    const again = await post('/api/images/ia-locale/arreter');
    assert.equal(again.status, 409);
    assert.match(again.body.error, /n’a pas lancé/);
  });

  it('par Tailscale : refusé', async () => {
    await assert.rejects(localAi.startOllama({ remote: true }), (err) => err.statusCode === 403);
    assert.throws(() => localAi.stopOllama({ remote: true }), (err) => err.statusCode === 403);
  });
});
