// Défauts confirmés par le contre-audit de la 1.29. Données fictives, aucune IA.
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test, { after, before } from 'node:test';
import { createNexusServer } from '../server/index.mjs';
import { SANDBOX_HTML_CSP, saveApercuToProject } from '../server/apercus.mjs';
import { runHistory } from '../server/historique.mjs';
import { getRuns, saveRuns, setRenameForTests } from '../server/store.mjs';
import { startFakeRunForTests } from '../server/runner.mjs';
import { textesDesFormulaires } from '../public/js/texte-en-attente.mjs';

let dir, server, base, projectId;
const appel = async (route, method = 'GET', body) => {
  const r = await fetch(base + route, { method, headers: { 'Content-Type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
  return { status: r.status, headers: r.headers, json: await r.json().catch(() => null) };
};
const garde = {};
before(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), 'nx-130-'));
  const env = { NEXUS_DATA_DIR: path.join(dir, 'data'), NEXUS_PORT: '54322', NEXUS_NO_QUOTA: '1', NEXUS_NO_DRIVE_WATCH: '1', NEXUS_NO_MAJ_CHECK: '1', T3CODE_HOME: path.join(dir, 't3'), NEXUS_T3_CLI: '' };
  for (const k of Object.keys(env)) garde[k] = process.env[k];
  Object.assign(process.env, env);
  server = await createNexusServer();
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  base = 'http://127.0.0.1:' + server.address().port;
  await fs.mkdir(path.join(dir, 'projet'));
  projectId = (await appel('/api/projects', 'POST', { name: 'Projet d’essai', path: path.join(dir, 'projet') })).json.id;
});
after(async () => {
  server?.closeAllConnections();
  await new Promise((r) => (server ? server.close(r) : r()));
  for (const [k, v] of Object.entries(garde)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
  await fs.rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
});

test('un livrable HTML ouvert par son lien direct reste isolé de NEXUS', async () => {
  const { json } = await appel('/api/apercus', 'POST', { titre: 'Page', format: 'html', contenu: '<!doctype html><script>fetch("/api/ideas")</script>', projectId });
  const r = await fetch(`${base}/api/apercus/${json.id}/rendu`);
  const csp = r.headers.get('content-security-policy');
  assert.equal(r.status, 200);
  assert.match(csp, /(^|; )sandbox allow-scripts/);
  assert.doesNotMatch(csp, /allow-same-origin|allow-top-navigation|allow-popups/);
  assert.equal(SANDBOX_HTML_CSP.split('; ')[0].startsWith('sandbox '), true);
  await r.arrayBuffer();
});

test('les pages de NEXUS ne s’affichent pas dans un autre site', async () => {
  for (const page of ['/', '/apercu.html']) {
    const r = await fetch(base + page);
    assert.match(r.headers.get('content-security-policy') || '', /frame-ancestors 'self'/, page);
    await r.arrayBuffer();
  }
});

test('la page détachée d’un livrable n’importe que des fonctions qui existent', async () => {
  const html = await fs.readFile(new URL('../public/apercu.html', import.meta.url), 'utf8');
  const imports = [...html.matchAll(/import\s*\{([^}]+)\}\s*from\s*['"]([^'"]+)['"]/g)];
  assert.ok(imports.length);
  for (const [, noms, source] of imports) {
    const texte = await fs.readFile(new URL('../public/' + source.replace(/^\.?\//, ''), import.meta.url), 'utf8');
    for (const nom of noms.split(',').map((s) => s.trim().split(/\s+as\s+/)[0]).filter(Boolean)) {
      assert.match(texte, new RegExp(`export\\s+(?:async\\s+)?(?:function|const|let|class)\\s+${nom}\\b|export\\s*\\{[^}]*\\b${nom}\\b`), `${nom} dans ${source}`);
    }
  }
});

test('un document gardé avant la 1.29 retrouve son original au lieu de se dupliquer', async () => {
  const { json: original } = await appel('/api/apercus', 'POST', { titre: 'Étude', format: 'markdown', contenu: '# Étude', projectId });
  const { nom } = (await saveApercuToProject(original.id, { id: projectId })).fichier;
  // Forme des données 1.26 : pas d'empreinte.
  const index = path.join(dir, 'data', 'apercus', 'index.json');
  const brut = JSON.parse(await fs.readFile(index, 'utf8'));
  const liste = Array.isArray(brut) ? brut : brut.items || Object.values(brut);
  for (const x of liste) delete x.fingerprint;
  await fs.writeFile(index, JSON.stringify(brut));
  const route = `/api/projects/${projectId}/documents/${encodeURIComponent(nom)}/livrable`;
  const ids = [];
  for (let i = 0; i < 3; i++) ids.push((await appel(route, 'POST', {})).json.id);
  assert.deepEqual(ids, [original.id, original.id, original.id]);
});

test('« édition : aucune » vaut aussi pour les missions, les duels et les relais', async () => {
  const ferme = (await appel('/api/projects', 'POST', { name: 'Fermé', path: path.join(dir, 'projet'), editPolicy: 'none' })).json;
  await appel('/api/projects/' + ferme.id, 'PUT', { editPolicy: 'none' });
  for (const type of ['mission', 'duel', 'relay']) {
    const demande = { projectId: ferme.id, title: 'Essai', prompt: 'Lis ce projet', dryRun: true, agent: 'claude' };
    const refus = await appel('/api/run/' + type, 'POST', { ...demande, mode: 'accept-edits' });
    assert.equal(refus.status, 403, type + ' ' + JSON.stringify(refus.json));
    assert.match(refus.json.error, /édition : aucune/);
    const lecture = await appel('/api/run/' + type, 'POST', { ...demande, mode: 'plan' });
    assert.notEqual(lecture.status, 403, type + ' en lecture');
  }
  const accord = await appel('/api/run/mission', 'POST', { projectId: ferme.id, title: 'Essai', prompt: 'x', dryRun: true, agent: 'claude', mode: 'plan', askPermissions: true });
  assert.equal(accord.status, 403);
});

test('une archive illisible ne cache que son mois', async (t) => {
  const run = (id, createdAt) => ({ id, kind: 'mission', title: id, status: 'success', createdAt, entries: [] });
  await saveRuns([]);
  const archives = path.join(dir, 'data', 'archives');
  await fs.mkdir(archives, { recursive: true });
  await fs.writeFile(path.join(archives, 'runs-2026-10.jsonl'), JSON.stringify(run('octobre', '2026-10-03T10:00:00.000Z')) + '\n');
  await fs.writeFile(path.join(archives, 'runs-2026-11.jsonl'), JSON.stringify(run('novembre', '2026-11-03T10:00:00.000Z')) + '\n');
  const ouvrir = fs.open;
  t.mock.method(fs, 'open', (f, ...reste) => (String(f).includes('2026-11')
    ? Promise.reject(Object.assign(new Error('EBUSY ' + f), { code: 'EBUSY' })) : ouvrir(f, ...reste)));
  const page = await runHistory();
  assert.deepEqual(page.rows.map((r) => r.id), ['octobre']);
  assert.deepEqual(page.indisponibles, ['2026-11']);
  assert.doesNotMatch(JSON.stringify(page), /archives|EBUSY/);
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

test('la page sait ce qui serait perdu en rechargeant, sans en exposer le texte', () => {
  const vide = { title: '', text: '', pieces: { context: '', files: [] } };
  const ui = { requestDrafts: { simple: new Map([['a', { ...vide }]]), advanced: new Map() }, threadReplies: new Map([['f', '  ']]), projectFiches: {} };
  assert.deepEqual(textesDesFormulaires(ui), []);
  ui.requestDrafts.simple.get('a').text = 'SECRET de Rivage';
  ui.threadReplies.set('f', 'réponse');
  ui.projectFiches.p = { server: { state: { etat: 'avant' } }, draft: { etat: 'après', journalText: '' } };
  const l = textesDesFormulaires(ui);
  assert.equal(l.length, 3);
  assert.doesNotMatch(l.join(), /SECRET|réponse$|après/);
  ui.projectFiches.p = { server: { state: { etatVide: true, etat: '', modele: 'modèle' } }, draft: { etat: 'modèle', journalText: '' } };
  assert.equal(textesDesFormulaires(ui).length, 2, 'un modèle intact n’est pas une saisie');
});
