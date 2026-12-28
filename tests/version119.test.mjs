import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import { after, before, describe, it } from 'node:test';

/**
 * Version 1.19.0 : garde-fou de T3, relais et pont, projet affiché, mémoire des projets protégée.
 * T3 est remplacé par un petit faux serveur : aucun vrai T3, aucune IA, aucun port du vrai NEXUS.
 */

const ROOT = path.resolve(import.meta.dirname, '..');
const OUTIL = path.join(ROOT, 'outils', 'nexus.mjs');
let temp; let dataDir; let home; let server; let base; let t3; let gardien; let relais;
const ports = {};
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (fn, ms = 15000) => { const end = Date.now() + ms; while (Date.now() < end) { if (await fn()) return true; await wait(40); } return false; };
const freePort = () => new Promise((resolve) => { const s = http.createServer().listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => resolve(port)); }); });
const api = async (route, options = {}) => {
  const r = await fetch(`${base}${route}`, { ...options, headers: { 'Content-Type': 'application/json', ...(options.headers || {}) } });
  return { status: r.status, body: await r.json().catch(() => ({})) };
};
const put = (route, body) => api(route, { method: 'PUT', body: JSON.stringify(body) });
const post = (route, body) => api(route, { method: 'POST', body: JSON.stringify(body) });
const get = (port, route, headers = {}) => new Promise((resolve, reject) => {
  http.get({ host: '127.0.0.1', port, path: route, headers: { host: `127.0.0.1:${port}`, ...headers } }, (res) => {
    let body = ''; res.on('data', (d) => { body += d; }); res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body }));
  }).on('error', reject);
});
const outil = (args, { cwd = temp, env = {} } = {}) => new Promise((resolve) => {
  const child = execFile(process.execPath, [OUTIL, '--port', String(server.address().port), ...args], { cwd, env: { ...process.env, CLAUDECODE: '', ...env }, encoding: 'utf8' }, (err, out, stderr) => resolve({ code: err?.code || 0, text: out + stderr }));
  child.stdin?.end();
});

// Faux T3 : mode lu dans un fichier à chaque demande (ok | muet), ou arrêt immédiat au lancement (meurt).
const FAUX = `import http from 'node:http';import fs from 'node:fs';import path from 'node:path';
const home=process.env.T3CODE_HOME, port=Number(process.argv[process.argv.indexOf('--port')+1]);
const mode=()=>{try{return fs.readFileSync(path.join(home,'mode'),'utf8').trim()}catch{return 'ok'}};
if(mode()==='meurt')process.exit(1);
fs.writeFileSync(path.join(home,'env.json'),JSON.stringify(Object.keys(process.env)));
http.createServer((q,r)=>{if(mode()==='muet')return;r.writeHead(200,{'content-type':'text/html','x-frame-options':'DENY','content-security-policy':"default-src 'self'; frame-ancestors 'none'"});r.end('<html><head><title>T3</title></head></html>')})
.listen(port,'127.0.0.1',()=>fs.writeFileSync(path.join(home,'userdata','server-runtime.json'),JSON.stringify({pid:process.pid,port})));`;
const mode = (m) => fs.writeFile(path.join(home, 'mode'), m);
const pidT3 = async () => JSON.parse(await fs.readFile(path.join(home, 'userdata', 'server-runtime.json'), 'utf8')).pid;

before(async () => {
  temp = await fs.mkdtemp(path.join(os.tmpdir(), 'nexus-119-'));
  dataDir = path.join(temp, 'data'); home = path.join(temp, 't3');
  for (const d of [dataDir, home, path.join(temp, 'un', 'sous'), path.join(temp, 'lecture'), path.join(temp, 'perso')]) await fs.mkdir(d, { recursive: true });
  await fs.mkdir(path.join(home, 'userdata'), { recursive: true });
  await fs.writeFile(path.join(home, 'userdata', 'environment-id'), 'env-1');
  const cli = path.join(temp, 'faux-t3.mjs');
  await fs.writeFile(cli, FAUX);
  const controle = path.join(temp, 'perso', 'controle.mjs');
  await fs.writeFile(controle, `import fs from 'node:fs';const t=process.argv.slice(2).map(f=>{return fs.readFileSync(f,'utf8')}).join(' ');if(/SECRET/.test(t)){console.log('ALERTE mot interdit');process.exit(1)}console.log('rien');`);
  await fs.writeFile(path.join(dataDir, 'projects.json'), JSON.stringify([
    { id: 'un', name: 'Un', path: path.join(temp, 'un'), nodeId: 'local' },
    { id: 'lecture', name: 'Lecture', path: path.join(temp, 'lecture'), nodeId: 'local', context: { editPolicy: 'none' }, editPolicy: 'none' },
    { id: 'perso', name: 'Perso', path: path.join(temp, 'perso'), nodeId: 'local', privacyCheck: { script: controle, label: 'contrôle', alert: 'ALERTE' } },
  ]));
  ports.t3 = await freePort(); ports.relais = await freePort();
  Object.assign(process.env, { NEXUS_DATA_DIR: dataDir, NEXUS_NO_QUOTA: '1', NEXUS_NO_DRIVE_WATCH: '1', T3CODE_HOME: home, NEXUS_T3_CLI: cli, NEXUS_T3_PORT: String(ports.t3), NEXUS_T3_RELAIS_PORT: String(ports.relais), CLAUDE_ESSAI: 'x' });
  delete process.env.NEXUS_T3_URL; delete process.env.NEXUS_T3_SERVER_URL;
  t3 = await import('../server/t3.mjs');
  gardien = await import('../server/t3-gardien.mjs');
  relais = await import('../server/t3-relais.mjs');
  const { createNexusServer } = await import('../server/index.mjs');
  server = await createNexusServer();
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${server.address().port}`;
});
after(async () => {
  await mode('ok');
  await gardien.stopT3Guard({ fermerT3: true });
  await new Promise((r) => { server.close(r); server.closeAllConnections?.(); });
  await fs.rm(temp, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
});

describe('Garde-fou de T3', () => {
  const options = { veilleMs: 60, attenteMs: 60, muetMax: 400, relancesMax: 3, fenetreMs: 60000, pauseMs: 60000 };
  const etat = () => gardien.t3GardienEtat().etat;

  it('lance T3, prépare des réglages prudents, et ne lui donne pas les variables de Claude', async () => {
    assert.equal(await gardien.startT3Guard({ port: server.address().port, options }), true);
    assert.ok(await until(() => etat() === 'pret'));
    assert.equal(JSON.parse(await fs.readFile(path.join(home, 'userdata', 'settings.json'), 'utf8')).defaultRuntimeMode, 'approval-required');
    const keys = JSON.parse(await fs.readFile(path.join(home, 'env.json'), 'utf8'));
    assert.ok(!keys.some((k) => k.startsWith('CLAUDE')) && keys.includes('NEXUS_PORT'));
    assert.ok(!keys.includes('NEXUS_T3_CONHOST') && !keys.includes('NEXUS_T3_ARGS') && !keys.includes('NEXUS_T3_CWD'), 'aucune variable temporaire du lanceur ne fuite dans T3');
    assert.equal(gardien.quoteWinArg('serve'), 'serve');
    assert.equal(gardien.quoteWinArg('C:\\Program Files\\nodejs\\node.exe'), '"C:\\Program Files\\nodejs\\node.exe"');
    assert.equal(gardien.quoteWinArg('a"b\\'), '"a\\"b\\\\"');
    assert.equal((await api('/api/health')).body.t3, 'pret');
  });
  it('T3 tué : relancé tout seul', async () => {
    const old = await pidT3();
    process.kill(old);
    assert.ok(await until(async () => etat() === 'pret' && (await pidT3()) !== old));
  });
  it('NEXUS s’arrête puis revient : T3 continue, et il est retrouvé sans être relancé', async () => {
    const old = await pidT3();
    await gardien.stopT3Guard();
    process.kill(old, 0); // lève une erreur s'il est mort
    await gardien.startT3Guard({ port: server.address().port, options });
    assert.equal(etat(), 'pret');
    assert.equal(await pidT3(), old);
    assert.equal(gardien.t3GardienEtat().relances, 0);
  });
  it('T3 figé : un seul retard est toléré, puis fermé et relancé après muetMax', { timeout: 60000 }, async () => {
    const old = await pidT3();
    await assert.rejects(gardien.relancerT3(), { statusCode: 409, code: 't3-occupe' });
    assert.equal(await pidT3(), old, 'sans inventaire, le gardien refuse une relance sans confirmation');
    const { DatabaseSync } = await import('node:sqlite');
    const db = new DatabaseSync(path.join(home, 'userdata', 'statev2.sqlite'));
    db.exec(`
      CREATE TABLE projection_projects (project_id TEXT, title TEXT, workspace_root TEXT, deleted_at TEXT);
      CREATE TABLE orchestration_v2_projection_threads (thread_id TEXT, project_id TEXT, payload_json TEXT, deleted_at TEXT, archived_at TEXT);
      CREATE TABLE orchestration_v2_projection_runs (thread_id TEXT, run_id TEXT, status TEXT, ordinal INTEGER);
      CREATE TABLE orchestration_v2_projection_runtime_requests (thread_id TEXT, status TEXT, resolved_at TEXT);
      INSERT INTO orchestration_v2_projection_runs VALUES ('externe', 'r', 'running', 1);
    `);
    await assert.rejects(gardien.relancerT3(), { statusCode: 409, code: 't3-occupe' });
    db.exec("UPDATE orchestration_v2_projection_runs SET status='completed'");
    db.close();
    // 1. Retard isolé avec echecsAvantMuet = 2 : T3 reste « pret » au premier passage, puis reprend sans alerte.
    await gardien.stopT3Guard();
    await gardien.startT3Guard({ port: server.address().port, options: { ...options, muetMax: 4000, sondeTimeoutMs: 120, echecsAvantMuet: 2 } });
    assert.equal(etat(), 'pret');
    await mode('muet');
    await wait(200);
    assert.equal(etat(), 'pret', 'un seul échec de sonde ne déclare pas T3 muet');
    await mode('ok');
    await wait(150);
    assert.equal(etat(), 'pret');
    assert.equal(await pidT3(), old);

    // 2. Vrai gel durable : passe à « muet », puis fermé et relancé.
    await gardien.stopT3Guard();
    await gardien.startT3Guard({ port: server.address().port, options });
    await mode('muet');
    assert.ok(await until(() => etat() === 'muet', 20000));
    assert.ok(await until(() => { try { process.kill(old, 0); return false; } catch { return true; } }, 30000));
    await mode('ok');
    assert.ok(await until(async () => etat() === 'pret' && (await pidT3()) !== old, 20000));
  });
  it('pannes à répétition : pause, puis « Relancer » repart', { timeout: 60000 }, async () => {
    await mode('meurt');
    process.kill(await pidT3());
    assert.ok(await until(() => etat() === 'pause', 20000));
    assert.ok(gardien.t3GardienEtat().pauseJusqua);
    await mode('ok');
    await wait(400);
    assert.equal(etat(), 'pause', 'la pause est respectée');
    await gardien.relancerT3();
    assert.ok(await until(() => etat() === 'pret'));
  });
});

describe('Relais et pont', () => {
  it('ouvre T3 dans la page NEXUS seulement, avec le pont', async () => {
    const r = await get(ports.relais, '/', { accept: 'text/html' });
    assert.equal(r.status, 200);
    assert.equal(r.headers['x-frame-options'], undefined);
    const port = server.address().port;
    assert.equal(r.headers['content-security-policy'], `default-src 'self'; frame-ancestors http://127.0.0.1:${port} http://localhost:${port}`);
    assert.match(r.body, /<head><script src="\/__nexus\/pont\.js">/);
  });
  it('autorise les deux parents d’un aperçu HTML T3 sans lui ajouter le pont', async () => {
    const port = server.address().port;
    const asset = '/api/assets/fixture.A-a_01/Mon%20apercu.html?inline';
    const headers = { accept: 'text/html', 'sec-fetch-mode': 'navigate', 'sec-fetch-dest': 'iframe' };
    const r = await get(ports.relais, asset, headers);
    assert.equal(r.status, 200);
    assert.equal(r.headers['content-security-policy'], `default-src 'self'; frame-ancestors 'self' http://127.0.0.1:${port} http://localhost:${port}`);
    assert.equal(r.body, (await get(ports.t3, asset, headers)).body);
    assert.doesNotMatch(r.body, /__nexus/);
    const page = await get(ports.relais, '/draft/essai?next=' + asset, headers);
    assert.match(page.body, /__nexus/);
    assert.doesNotMatch(page.headers['content-security-policy'], /frame-ancestors 'self'/);
  });
  it('refuse un autre nom d’hôte, une autre origine, et une écriture sans origine', async () => {
    assert.equal((await get(ports.relais, '/', { host: 'mechant.example' })).status, 403);
    assert.equal((await get(ports.relais, '/', { origin: 'http://mechant.example' })).status, 403);
    assert.equal((await get(ports.relais, '/', { 'sec-fetch-site': 'cross-site', 'sec-fetch-mode': 'cors' })).status, 403);
    assert.equal((await fetch(`http://127.0.0.1:${ports.relais}/api`, { method: 'POST', body: 'x' })).status, 403);
  });
  it('T3 absent : page d’attente qui se recharge', async () => {
    const r = relais.createT3Relay({ port: 0, cible: await freePort(), nexusPort: 1 });
    await new Promise((ok) => r.listen(0, '127.0.0.1', ok));
    const a = await get(r.address().port, '/', { accept: 'text/html' });
    assert.equal(a.status, 503);
    assert.match(a.body, /http-equiv="refresh"/);
    await r.closeNow();
  });
  it('nouveau fil : brouillon dans le bon projet, repris ensuite, sans toucher aux autres', async () => {
    const url = relais.nouveauFilPath({ projetT3: 'p-2', environnement: 'env-1', dossier: 'C:\\Deux', mode: 'approval-required' });
    const page = await get(ports.relais, url, { accept: 'text/html' });
    const code = page.body.match(/<script>([\s\S]*)<\/script>/)[1];
    const KEY = 't3code:composer-drafts:v1';
    const visit = (store, search = url.slice(url.indexOf('?'))) => {
      let to = '';
      vm.runInNewContext(code, { URLSearchParams, crypto: globalThis.crypto, localStorage: { getItem: (k) => store[k] ?? null, setItem: (k, v) => { store[k] = v; } }, location: { search, replace: (x) => { to = x; } } });
      return to;
    };
    const other = { threadId: 't', environmentId: 'env-1', projectId: 'p-1', runtimeMode: 'full-access' };
    const store = { [KEY]: JSON.stringify({ version: 9, state: { draftsByThreadKey: { a: { prompt: 'texte à garder' } }, draftThreadsByThreadKey: { a: other }, logicalProjectDraftThreadKeyByLogicalProjectKey: { x: 'a' } } }) };
    const to = visit(store);
    const { state } = JSON.parse(store[KEY]);
    const id = to.replace('/draft/', '');
    assert.equal(state.draftThreadsByThreadKey[id].projectId, 'p-2');
    assert.equal(state.draftThreadsByThreadKey[id].runtimeMode, 'approval-required');
    assert.deepEqual(state.draftsByThreadKey[id], { prompt:'', attachments:[], runtimeMode:'approval-required' });
    assert.deepEqual(state.draftThreadsByThreadKey.a, other);
    assert.equal(state.draftsByThreadKey.a.prompt, 'texte à garder');
    assert.equal(visit(store), to, 'le même brouillon est repris');
    state.draftThreadsByThreadKey[id].runtimeMode = 'full-access';
    state.draftsByThreadKey[id] = { prompt:'À relire', attachments:[{id:'piece'}], runtimeMode:'auto-accept-edits' };
    store[KEY] = JSON.stringify({version:9,state});
    assert.equal(visit(store,'?projet=p-2&env=env-1&mode=full-access'),to);
    const repris = JSON.parse(store[KEY]).state;
    // Un brouillon repris garde le mode choisi dans T3 : NEXUS ne le change ni dans un sens ni dans l’autre.
    assert.equal(repris.draftThreadsByThreadKey[id].runtimeMode,'full-access');
    assert.deepEqual(repris.draftsByThreadKey[id],{prompt:'À relire',attachments:[{id:'piece'}],runtimeMode:'auto-accept-edits'});
    assert.deepEqual(repris.draftThreadsByThreadKey.a, other);
    // Brouillon né dans T3 et classé par dépôt Git : il est repris, sans recevoir une seconde clé qui ferait perdre son projet.
    const git = { threadId: 'tg', environmentId: 'env-1', projectId: 'p-2', logicalProjectKey: 'github.com/moi/deux', runtimeMode: 'full-access' };
    const parGit = { [KEY]: JSON.stringify({ version: 9, state: { draftsByThreadKey: {}, draftThreadsByThreadKey: { g: git }, logicalProjectDraftThreadKeyByLogicalProjectKey: { 'github.com/moi/deux': 'g' } } }) };
    assert.equal(visit(parGit), '/draft/g');
    const apres = JSON.parse(parGit[KEY]).state;
    assert.deepEqual(apres.logicalProjectDraftThreadKeyByLogicalProjectKey, { 'github.com/moi/deux': 'g' });
    assert.equal(apres.draftThreadsByThreadKey.g.projectId, 'p-2');
    assert.equal(apres.draftThreadsByThreadKey.g.runtimeMode, 'full-access');
    // Rien de réglé dans T3 : aucun mode écrit, T3 applique son défaut.
    const sans = {}; const brouillon = visit(sans, '?projet=p-3&env=env-1&mode=').replace('/draft/', '');
    assert.equal('runtimeMode' in JSON.parse(sans[KEY]).state.draftThreadsByThreadKey[brouillon], false);
    assert.equal('runtimeMode' in JSON.parse(sans[KEY]).state.draftsByThreadKey[brouillon], false);
    assert.equal(visit({}).startsWith('/draft/'), true, 'navigateur neuf');
    const unknown = { [KEY]: JSON.stringify({ version: 10, state: {} }) };
    assert.equal(visit(unknown), '/', 'format inconnu : accueil de T3, rien d’écrit');
    assert.equal(unknown[KEY], JSON.stringify({ version: 10, state: {} }));
    assert.equal(visit({}, '?projet=%3Cscript%3E&env=env-1'), '/');
  });
  it('les fils ouverts par NEXUS suivent le réglage de T3', async () => {
    const h = path.join(temp, 'mode-t3');
    await fs.mkdir(path.join(h, 'userdata'), { recursive: true });
    assert.equal(t3.modeAccord(h, 'p'), 'approval-required');
    await fs.writeFile(path.join(h, 'userdata', 'settings.json'), JSON.stringify({ defaultRuntimeMode: 'full-access', projectSettingsOverrides: { 'env:p': { defaultRuntimeMode: 'approval-required' } } }));
    // Dot ouvre ses fils sans mode explicite : lui dire le vrai réglage de T3, comme en 1.26.
    assert.equal(t3.modeAccord(h, 'autre', 'env'), 'full-access');
    assert.equal(t3.modeAccord(h, 'p', 'env'), 'approval-required');
    assert.deepEqual(t3.accordProjet(h, 'p', 'env'), { mode: 'approval-required', origine: 'projet', ajuste: false });
    assert.deepEqual(t3.accordProjet(h, 'p', 'autre'), { mode: 'full-access', origine: 'global', ajuste: false });
    await fs.writeFile(path.join(h, 'userdata', 'settings.json'), JSON.stringify({ defaultRuntimeMode:'full-access',
      projectSettingsOverrides:{ p:{defaultRuntimeMode:'approval-required'}, 'env:p':{defaultRuntimeMode:'full-access'} } }));
    assert.deepEqual(t3.accordProjet(h, 'p', 'env'), { mode:'approval-required', origine:'projet', ajuste:false });
  });
});

describe('Projet affiché dans T3', () => {
  before(() => t3.setT3TestHooks({ runner: async () => ({ code: 0, stdout: '[]', stderr: '' }), ping: async () => true, projets: [
    { id: 't3-un', titre: 'Un', dossier: path.join(temp, 'un') }, { id: 't3-hors', titre: 'Ailleurs', dossier: 'C:\\Ailleurs' }, { id: 't3-lecture', titre: 'Lecture', dossier: path.join(temp, 'lecture') },
  ] }));
  after(() => t3.setT3TestHooks({}));
  it('un brouillon donne le projet NEXUS ; un projet inconnu de NEXUS est dit, pas deviné', async () => {
    assert.equal((await api('/api/t3/affiche?projetT3=t3-un')).body.projetId, 'un');
    const hors = (await api('/api/t3/affiche?projetT3=t3-hors')).body;
    assert.equal(hors.projetId, '');
    assert.equal(hors.nom, 'Ailleurs');
  });
  it('projet sans fil : adresse d’un nouveau fil dans CE projet', async () => {
    const r = await post('/api/t3/projet', { projet: 'un' });
    assert.equal(r.status, 200);
    assert.match(r.body.nouveau, /^\/__nexus\/nouveau\?projet=t3-un&env=env-1/);
  });
  it('projet en lecture seule : refusé', async () => {
    assert.equal((await post('/api/t3/projet', { projet: 'lecture' })).status, 403);
    assert.equal((await post('/api/t3/discuter', { projet: 'lecture', texte: 'x', provider: 'claudeAgent' })).status, 403);
  });
});

describe('Mémoire des projets', () => {
  it('une version dépassée n’écrase pas la plus récente, et l’ancienne est gardée', async () => {
    const v0 = (await api('/api/projects/un/state')).body.version;
    assert.equal(v0, 'vide');
    const a = await put('/api/projects/un/state', { etat: 'Version A', base: v0 });
    assert.equal(a.status, 200);
    const b = await put('/api/projects/un/state', { etat: 'Version B', base: v0 });
    assert.equal(b.status, 409);
    assert.equal(b.body.code, 'etat-change');
    assert.match((await api('/api/projects/un/state')).body.etat, /Version A/);
    assert.equal((await put('/api/projects/un/state', { etat: 'Version C', base: a.body.version })).status, 200);
    assert.equal((await api('/api/projects/un/etats')).body.versions.length, 1);
  });
  it('confidentialité : contrôlée par le serveur, pour l’état et le journal', async () => {
    for (const r of [await put('/api/projects/perso/state', { etat: 'un SECRET' }), await post('/api/projects/perso/journal', { text: 'un SECRET', author: 'IA' })]) {
      assert.equal(r.status, 409);
      assert.equal(r.body.code, 'confidentialite');
    }
    assert.equal((await put('/api/projects/perso/state', { etat: 'rien de grave' })).status, 200);
    assert.equal((await post('/api/projects/perso/journal', { text: 'un SECRET', author: 'Toi', force: true })).status, 201);
  });
  it('outil des IA : --version exigé, projet reconnu depuis un sous-dossier et une copie de travail Git', async () => {
    const etat = path.join(temp, 'etat.md');
    await fs.writeFile(etat, 'Écrit par l’outil');
    const refused = await outil(['projet', 'etat', 'un', '--ecrire', etat]);
    assert.notEqual(refused.code, 0);
    const { version } = (await api('/api/projects/un/state')).body;
    const ok = await outil(['projet', 'etat', 'un', '--ecrire', etat, '--version', version]);
    assert.equal(ok.code, 0, ok.text);
    assert.match((await api('/api/projects/un/state')).body.etat, /Écrit par l’outil/);
    assert.match((await outil(['ici'], { cwd: path.join(temp, 'un', 'sous') })).text, /un/);
    const copie = path.join(temp, 'ailleurs', 'copie');
    await fs.mkdir(copie, { recursive: true });
    await fs.mkdir(path.join(temp, 'un', '.git', 'worktrees', 'copie'), { recursive: true });
    await fs.writeFile(path.join(temp, 'un', '.git', 'worktrees', 'copie', 'commondir'), '../..');
    await fs.writeFile(path.join(copie, '.git'), `gitdir: ${path.join(temp, 'un', '.git', 'worktrees', 'copie')}`);
    const r = await outil(['ici'], { cwd: copie });
    assert.equal(r.code, 0, r.text);
  });
});

describe('Alertes T3 et snapshot', () => {
  it('erreur de T3 : la cause est gardée, pas la pile d’appels (projet déjà connu de T3)', () => {
    const raw = `[13:22:10.294] ERROR (#2): ProjectAlreadyExistsError: An active project already exists for 'C:\\x'.\n${'    at f (file:///C:/long/chemin/binCli.mjs:1:2)\n'.repeat(20)}`;
    assert.equal(t3.t3ErrorText(raw), "ProjectAlreadyExistsError: An active project already exists for 'C:\\x'.");
  });
  it('annonce une réponse finie ou échouée une seule fois, même très courte', async () => {
    const { t3Event } = await import('../public/js/turn-watch.mjs');
    const now = { statut: 'completed', runId: 'r2', maj: new Date().toISOString() };
    assert.equal(t3Event({ enCours: true, runId: 'r2' }, now), 'fini');
    assert.equal(t3Event({ runId: 'r1' }, now), 'fini');
    assert.equal(t3Event({ runId: 'r2' }, now), '');
    assert.equal(t3Event({ enCours: true, runId: 'r2' }, { ...now, statut: 'interrupted' }), '');
    assert.equal(t3Event({ enCours: true, runId: 'r2' }, { ...now, attend: true }), 'attend');
    assert.equal(t3Event(undefined, { ...now, maj: '2026-01-01' }), '');
  });
  it('un snapshot dit ce qu’il laisse de côté', async () => {
    await fs.writeFile(path.join(temp, 'un', 'gros.txt'), Buffer.alloc(3 * 1024 * 1024));
    await fs.writeFile(path.join(temp, 'un', 'petit.txt'), 'x');
    const r = await post('/api/projects/un/snapshots', { label: 'essai' });
    assert.match(r.body.incomplet || '', /1 fichier de plus de 2 Mo/);
  });
});
