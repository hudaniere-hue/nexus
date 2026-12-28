// Isolement des documents HTML, projets en lecture seule et réponse gardée. Données fictives, aucune IA lancée.
// Essai navigateur : NEXUS_TEST_CHROMIUM = chemin de Chrome ou d'Edge. Sans cette variable, il est ignoré.
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test, { after, before } from 'node:test';
import { createNexusServer } from '../server/index.mjs';
import { getRuns, setRenameForTests } from '../server/store.mjs';
import { startFakeRunForTests } from '../server/runner.mjs';
import { dansChromium } from './aide-chromium.mjs';

let dir, server, base, projectId;
const garde = {};
const appel = async (route, method = 'GET', body) => {
  const r = await fetch(base + route, { method, headers: { 'Content-Type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
  return { status: r.status, headers: r.headers, json: await r.json().catch(() => null) };
};
before(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), 'nx-surete-'));
  const env = { NEXUS_DATA_DIR: path.join(dir, 'data'), NEXUS_PORT: '54322', NEXUS_NO_QUOTA: '1', NEXUS_NO_DRIVE_WATCH: '1', NEXUS_NO_MAJ_CHECK: '1', NEXUS_NO_VEILLEUR: '1', T3CODE_HOME: path.join(dir, 't3'), NEXUS_T3_CLI: '' };
  for (const k of Object.keys(env)) garde[k] = process.env[k];
  Object.assign(process.env, env);
  server = await createNexusServer();
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  base = 'http://127.0.0.1:' + server.address().port;
  await fs.mkdir(path.join(dir, 'projet', 'sous-dossier'), { recursive: true });
  projectId = (await appel('/api/projects', 'POST', { name: 'Projet d’essai', path: path.join(dir, 'projet') })).json.id;
});
after(async () => {
  server?.closeAllConnections();
  await new Promise((r) => (server ? server.close(r) : r()));
  for (const [k, v] of Object.entries(garde)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
  await fs.rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
});

test('un document HTML ouvert par son lien direct reste isolé de NEXUS', async () => {
  await fs.writeFile(path.join(dir, 'projet', 'page.html'), '<!doctype html><p>Page</p>');
  const { json } = await appel('/api/apercus', 'POST', { titre: 'Page', format: 'html', contenu: '<!doctype html><p>Page</p>', projectId });
  for (const route of [`/api/apercus/${json.id}/rendu`, `/api/projects/${projectId}/fichier?chemin=page.html&brut=1`]) {
    const r = await fetch(base + route);
    const csp = r.headers.get('content-security-policy');
    assert.equal(r.status, 200, route);
    assert.match(csp, /(^|; )sandbox allow-scripts/, route);
    assert.doesNotMatch(csp, /allow-same-origin|allow-top-navigation|allow-popups/, route);
    await r.arrayBuffer();
  }
});

test('les pages de NEXUS ne s’affichent pas dans un autre site', async () => {
  for (const page of ['/', '/apercu.html', '/m/index.html']) {
    const r = await fetch(base + page);
    assert.match(r.headers.get('content-security-policy') || '', /frame-ancestors 'self'/, page);
    await r.arrayBuffer();
  }
});

test('« édition : aucune » vaut aussi pour les missions, les duels et les relais, par projet ou par dossier', async () => {
  const racine = path.join(dir, 'projet');
  const ferme = (await appel('/api/projects', 'POST', { name: 'Fermé', path: racine, editPolicy: 'none' })).json;
  const cibles = [{ cwd: racine }, { cwd: path.join(racine, 'sous-dossier') }, { cwd: racine.toUpperCase().replaceAll('\\', '/') + '/' }, { cwd: path.join(racine, 'sous-dossier') + path.sep + '..' }];
  for (const type of ['mission', 'duel', 'relay']) {
    for (const cible of [{ projectId: ferme.id, cwd: racine }, ...cibles]) {
      const demande = { ...cible, title: 'Essai', prompt: 'Lis ce projet', dryRun: true, agent: 'claude' };
      const refus = await appel('/api/run/' + type, 'POST', { ...demande, mode: 'accept-edits' });
      assert.equal(refus.status, 403, type + ' ' + JSON.stringify([cible, refus.json]));
      assert.match(refus.json.error, /édition : aucune/);
    }
    const lecture = await appel('/api/run/' + type, 'POST', { cwd: racine, title: 'Essai', prompt: 'Lis', dryRun: true, agent: 'claude', mode: 'plan' });
    assert.equal(lecture.status, 202, type + ' en lecture ' + JSON.stringify(lecture.json));
    const voisin = await appel('/api/run/' + type, 'POST', { cwd: dir, title: 'Essai', prompt: 'Lis', dryRun: true, agent: 'claude', mode: 'accept-edits' });
    assert.equal(voisin.status, 202, type + ' ailleurs ' + JSON.stringify(voisin.json));
  }
  const accord = await appel('/api/run/mission', 'POST', { projectId: ferme.id, cwd: racine, title: 'Essai', prompt: 'x', dryRun: true, agent: 'claude', mode: 'plan', askPermissions: true });
  assert.equal(accord.status, 403);
  await appel('/api/projects/' + ferme.id, 'DELETE');
});

test('une réponse d’IA survit à un fichier verrouillé quelques secondes', { timeout: 30000 }, async (t) => {
  let verrou = false, refus = 0;
  setRenameForTests((de, vers) => {
    if (!verrou || !vers.endsWith('runs.json')) return fs.rename(de, vers);
    refus++;
    return Promise.reject(Object.assign(new Error('EPERM: verrouillé'), { code: 'EPERM' }));
  });
  t.after(() => setRenameForTests(null));
  await startFakeRunForTests({ id: 'essai-verrou' }, { agent: 'claude', nodeId: 'local', bin: process.execPath, args: ['-e', 'setTimeout(()=>console.log("LONGUE REPONSE"),500)'], displayCommand: 'x' });
  verrou = true;
  setTimeout(() => { verrou = false; }, 3500); // plus long que les reprises d'écriture ordinaires (1,15 s)
  let r;
  for (let i = 0; i < 100; i++) {
    r = (await getRuns()).find((x) => x.id === 'essai-verrou');
    if (r?.finishedAt) break;
    await new Promise((ok) => setTimeout(ok, 200));
  }
  assert.ok(refus > 1, 'le verrou a bien joué');
  assert.equal(r.status, 'success');
  assert.match(JSON.stringify(r), /LONGUE REPONSE/);
  assert.doesNotMatch(JSON.stringify(r), /Erreur interne/);
});

test('navigateur : page piégée sans pouvoir, graphiques et page détachée intacts', { skip: !process.env.NEXUS_TEST_CHROMIUM && 'NEXUS_TEST_CHROMIUM absent', timeout: 60000 }, async () => {
  const piege = `<!doctype html><body><h1>Rapport</h1><canvas id="c" width="200" height="100"></canvas><script src="/vendor/chart.umd.min.js"></script><script>
    window.dessin = typeof Chart === 'function' && !!new Chart(document.getElementById('c'), { type: 'bar', data: { labels: ['a'], datasets: [{ data: [3] }] }, options: { animation: false } });
    window.bilan = [];
    const envoyer = (f, texte) => f('/api/ideas', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ title: texte, pitch: texte }) }).then((r) => bilan.push(texte + ' ' + r.status), () => bilan.push(texte + ' bloqué'));
    envoyer(fetch, 'PIEGE direct');
    const cadre = document.createElement('iframe');
    cadre.onload = () => { try { envoyer(cadre.contentWindow.fetch.bind(cadre.contentWindow), 'PIEGE cadre'); } catch { bilan.push('PIEGE cadre bloqué'); } };
    cadre.src = '/apercu.html'; document.body.append(cadre);
  </script></body>`;
  const html = (await appel('/api/apercus', 'POST', { titre: 'Rapport', format: 'html', contenu: piege, projectId })).json;
  const md = (await appel('/api/apercus', 'POST', { titre: 'Note', format: 'markdown', contenu: '# Titre lisible\n\nTexte.', projectId })).json;
  await dansChromium(dir, async ({ appel: cdp, lire, attendre }) => {
    await cdp('Page.navigate', { url: `${base}/api/apercus/${html.id}/rendu` });
    await attendre('window.bilan?.length === 2');
    assert.equal(await lire('window.dessin'), true, 'Chart.js dessine toujours');
    assert.deepEqual((await lire('window.bilan')).sort(), ['PIEGE cadre bloqué', 'PIEGE direct bloqué']);
    await cdp('Page.navigate', { url: `${base}/apercu.html?id=${md.id}` });
    await attendre('document.querySelector("#st-stage h1")?.textContent === "Titre lisible"');
    const avant = await lire('document.documentElement.dataset.theme');
    await lire('document.getElementById("st-theme").click()');
    assert.notEqual(await lire('document.documentElement.dataset.theme'), avant);
  });
  assert.doesNotMatch(await fs.readFile(path.join(dir, 'data', 'ideas.json'), 'utf8').catch(() => ''), /PIEGE/);
});
