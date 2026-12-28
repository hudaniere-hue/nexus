import { simulationAtelier } from './aide-atelier.mjs';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';

/**
 * Tests de l'intégration Atelier T3 dans NEXUS :
 * - Validation stricte des entrées (anti-injection d'options CLI, rejet des projets SSH)
 * - Routes /api/t3/* (etat, connexion, fils, fil, projet, discuter Claude & Antigravity)
 * - Remontée des fils T3 dans GET /api/home (en attente, en cours, compteurs projets)
 */

let tempRoot;
let dataDir;
let projDir;
let t3HomeDir;
let server;
let baseUrl;
let t3Mod;
let calls = [];

const PROJ_LOCAL = 'proj-local-t3';
const PROJ_SSH = 'proj-ssh-t3';

async function apiJson(route, options = {}) {
  const res = await fetch(`${baseUrl}${route}`, {
    headers: { 'Content-Type': 'application/json', ...(options.headers || {}) },
    ...options,
  });
  return { status: res.status, body: await res.json().catch(() => ({})) };
}

before(async () => {
  tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'nexus-t3-test-'));
  dataDir = path.join(tempRoot, 'data');
  projDir = path.join(tempRoot, 'projet-local');
  t3HomeDir = path.join(tempRoot, 't3-home');
  await fs.mkdir(dataDir, { recursive: true });
  await fs.mkdir(projDir, { recursive: true });
  await fs.mkdir(path.join(t3HomeDir, 'userdata'), { recursive: true });
  await fs.writeFile(path.join(t3HomeDir, 'userdata', 'environment-id'), 'env-test-123\n', 'utf8');
  await fs.writeFile(path.join(t3HomeDir, 'userdata', 'settings.json'), JSON.stringify({
    defaultRuntimeMode: 'approval-required',
    providerInstances: { antigravity: { driver: 'antigravity', enabled: true } },
  }), 'utf8');

  process.env.NEXUS_DATA_DIR = dataDir;
  process.env.NEXUS_NO_QUOTA = '1';
  process.env.NEXUS_NO_DRIVE_WATCH = '1';
  process.env.T3CODE_HOME = t3HomeDir;
  process.env.NEXUS_T3_URL = 'http://127.0.0.1:4771';

  await fs.writeFile(path.join(dataDir, 'projects.json'), JSON.stringify([
    {
      id: PROJ_LOCAL,
      name: 'Projet Local',
      path: projDir,
      nodeId: 'local',
      description: 'Projet test',
      tag: 'Essai',
      context: { rules: 'Toujours répondre en français.' },
    },
    {
      id: PROJ_SSH,
      name: 'Projet Distant',
      path: 'C:\\Distant',
      nodeId: 'node-ssh-1',
      description: 'Sur un autre PC',
      tag: 'SSH',
    },
  ]), 'utf8');

  t3Mod = await import('../server/t3.mjs');
  const simulation = simulationAtelier(data => {
    calls.push({ lancement:data });
    return {threadId:'thr-new-99'};
  });
  t3Mod.setT3TestHooks({
    projets:[{id:'p-local',dossier:projDir}], transport:simulation.transport,
    ping: async () => true,
    runner: async (args, input) => {
      calls.push({ args, input });
      if (args[0] === 'auth' && args[1] === 'session') return simulation.runner(args);
      if (args[0] === 'auth' && args[1] === 'pairing') {
        return JSON.stringify({ credential: 'TOK-1234' });
      }
      if (args[0] === 'project' && args[1] === 'add') {
        return JSON.stringify({ ok: true });
      }
      if (args[0] === 'thread' && args[1] === 'list') {
        return JSON.stringify([
          { threadId: 'thr-wait-1', title: 'Valider le patch CSS', status: 'idle', model: 'claude-sonnet-5-5', provider: 'claudeAgent', waitingForInput: true, updatedAt: '2026-12-13T01:00:00.000Z' },
          { threadId: 'thr-run-2', title: 'Audit performance', status: 'running', model: 'gemini-4-neon-high', provider: 'antigravity', waitingForInput: false, updatedAt: '2026-12-13T01:05:00.000Z' },
        ]);
      }
      if (args[0] === 'thread' && args[1] === 'show') {
        return JSON.stringify({ thread: { status: 'idle' }, messages: [{ role: 'assistant', text: 'OK' }] });
      }
      throw new Error(`Commande inattendue : ${args.join(' ')}`);
    },
  });

  const { createNexusServer } = await import('../server/index.mjs');
  server = await createNexusServer();
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  baseUrl = `http://127.0.0.1:${server.address().port}`;
});

after(async () => {
  t3Mod?.setT3TestHooks({ runner: null, ping: null });
  if (server) await new Promise((resolve) => server.close(resolve));
  if (tempRoot) await fs.rm(tempRoot, { recursive: true, force: true });
});

describe('Intégration Atelier T3 : sécurité et validation', () => {
  it('refuse un identifiant de fil dangereux (anti-injection d’option CLI)', async () => {
    const r = await apiJson('/api/t3/fil?id=--help');
    assert.equal(r.status, 400);
    assert.match(r.body.error, /invalide/i);
  });

  it('refuse un projet SSH sur /api/t3/fils et /api/t3/discuter', async () => {
    const r1 = await apiJson(`/api/t3/fils?projet=${PROJ_SSH}`);
    assert.equal(r1.status, 400);
    assert.match(r1.body.error, /SSH/i);

    const r2 = await apiJson('/api/t3/discuter', {
      method: 'POST',
      body: JSON.stringify({ projet: PROJ_SSH, texte: 'Bonjour' }),
    });
    assert.equal(r2.status, 400);
    assert.match(r2.body.error, /SSH/i);
  });

  it('refuse un fournisseur ou un modèle malveillant', async () => {
    const r1 = await apiJson('/api/t3/discuter', {
      method: 'POST',
      body: JSON.stringify({ projet: PROJ_LOCAL, texte: 'Salut', provider: 'evil' }),
    });
    assert.equal(r1.status, 400);

    const r2 = await apiJson('/api/t3/discuter', {
      method: 'POST',
      body: JSON.stringify({ projet: PROJ_LOCAL, texte: 'Salut', provider: 'claudeAgent', modele: '--exec' }),
    });
    assert.equal(r2.status, 400);
  });
});

describe('Intégration Atelier T3 : routes et Accueil', () => {
  it('GET /api/t3/etat remonte la disponibilité et les providers activés', async () => {
    const r = await apiJson('/api/t3/etat');
    assert.equal(r.status, 200);
    assert.equal(r.body.disponible, true);
    assert.equal(r.body.environmentId, 'env-test-123');
    assert.deepEqual(r.body.providers.map((p) => p.id), ['claudeAgent', 'antigravity']);
  });

  it('POST /api/t3/connexion renvoie un lien de pairing propre', async () => {
    const r = await apiJson('/api/t3/connexion', { method: 'POST', body: '{}' });
    assert.equal(r.status, 200);
    assert.equal(r.body.url, 'http://127.0.0.1:4771/pair#token=TOK-1234');
  });

  it('POST /api/t3/discuter injecte le contexte NEXUS et gère Claude + Antigravity', async () => {
    calls = [];
    const r1 = await apiJson('/api/t3/discuter', {
      method: 'POST',
      body: JSON.stringify({ projet: PROJ_LOCAL, texte: 'Corrige le bouton', provider: 'claudeAgent', modele: 'claude-sonnet-5-5', effort: 'high' }),
    });
    assert.equal(r1.status, 200);
    assert.equal(r1.body.id, 'thr-new-99');
    assert.equal(r1.body.page, 'http://127.0.0.1:4771/env-test-123/thr-new-99');
    const start1 = calls.find(c => c.lancement)?.lancement;
    assert.equal(start1.runtimeMode,'approval-required');
    assert.equal(start1.projectId,'p-local');
    assert.deepEqual(start1.modelSelection,{instanceId:'claudeAgent',model:'claude-sonnet-5-5',options:[{id:'effort',value:'high'}]});
    assert.match(start1.message, /Toujours répondre en français/);
    assert.match(start1.message, /projet consigner proj-local-t3/);
    assert.ok(calls.every(c => !c.args?.includes('Corrige le bouton')));
    assert.equal(calls.filter(c => c.lancement).length,1);

    calls = [];
    const r2 = await apiJson('/api/t3/discuter', {
      method: 'POST',
      body: JSON.stringify({ projet: PROJ_LOCAL, texte: 'Analyse le module', provider: 'antigravity', modele: 'gemini-4-neon', effort: 'high', avecContexte: false }),
    });
    assert.equal(r2.status, 200);
    const start2 = calls.find(c => c.lancement)?.lancement;
    assert.deepEqual(start2.modelSelection,{instanceId:'antigravity',model:'gemini-4-neon',options:[{id:'thought_level',value:'high'}]});
    assert.equal(start2.message,'Analyse le module');

    calls = [];
    const r3 = await apiJson('/api/t3/discuter', {
      method: 'POST',
      body: JSON.stringify({ projet: PROJ_LOCAL, texte: 'Planifie', provider: 'antigravity', modele: 'gemini-pro-orchestrator-neon', effort: 'medium', avecContexte: false }),
    });
    assert.equal(r3.status, 200);
    const start3 = calls.find(c => c.lancement)?.lancement;
    assert.deepEqual(start3.modelSelection,{instanceId:'antigravity',model:'gemini-pro-orchestrator-neon'});

    calls = [];
    const legacy = await apiJson('/api/t3/discuter', {
      method: 'POST',
      body: JSON.stringify({ projet: PROJ_LOCAL, texte: 'Reprise', provider: 'antigravity', modele: 'gemini-4-hydrogen', effort: 'xhigh', avecContexte: false }),
    });
    assert.equal(legacy.body.modele, 'gemini-helium');
    const start = calls.find(c => c.lancement)?.lancement;
    assert.deepEqual(start.modelSelection,{instanceId:'antigravity',model:'gemini-helium',options:[{id:'thought_level',value:'xhigh'}]});
  });

  it('GET /api/home remonte les fils T3 en attente, en cours et les compteurs projet', async () => {
    t3Mod.invalidateT3Cache();
    const r = await apiJson('/api/home');
    assert.equal(r.status, 200);
    assert.equal(r.body.t3.disponible, true);
    assert.equal(r.body.t3.enAttente, 1);
    assert.equal(r.body.t3.enCours, 1);
    assert.ok(r.body.attend.some((it) => it.type === 't3_accord' && it.t3Id === 'thr-wait-1'));
    assert.ok(r.body.enCours.some((it) => it.kind === 't3' && it.t3Id === 'thr-run-2'));
    const proj = r.body.projets.find((p) => p.id === PROJ_LOCAL);
    assert.equal(proj.t3Fils, 2);
    assert.equal(proj.t3Attend, 1);
  });

  it('1.21.0 : un fil « Clos » quitte l’accueil, un fil « Reporté » va dans sa sous-section', async () => {
    t3Mod.setT3TestHooks({
      ping: async () => true,
      runner: async (args) => {
        if (args[0] === 'thread' && args[1] === 'list') {
          return JSON.stringify([
            { threadId: 'thr-ok-1', title: 'Fil normal', status: 'idle', providerInstanceId: 'claudeAgent', waitingForInput: true, settled: false, snoozed: false, updatedAt: '2026-12-14T10:00:00.000Z' },
            { threadId: 'thr-clos-2', title: 'Fil clos qui attend', status: 'idle', providerInstanceId: 'claudeAgent', waitingForInput: true, settled: true, settledAt: '2026-12-14T09:00:00.000Z', snoozed: false, updatedAt: '2026-12-14T11:00:00.000Z' },
            { threadId: 'thr-clos-3', title: 'Fil clos qui travaille', status: 'running', providerInstanceId: 'claudeAgent', waitingForInput: false, settled: true, snoozed: false, updatedAt: '2026-12-14T11:30:00.000Z' },
            { threadId: 'thr-rep-4', title: 'Reporté qui travaille', status: 'running', providerInstanceId: 'antigravity', waitingForInput: false, settled: false, snoozed: true, snoozedUntil: '2026-12-16T08:00:00.000Z', updatedAt: '2026-12-14T09:30:00.000Z' },
            { threadId: 'thr-rep-5', title: 'Reporté à demain', status: 'idle', providerInstanceId: 'claudeAgent', waitingForInput: false, settled: false, snoozed: true, snoozedUntil: '2026-12-15T08:00:00.000Z', updatedAt: '2026-12-14T08:00:00.000Z' },
            { threadId: 'thr-rep-6', title: 'Reporté sans heure', status: 'idle', providerInstanceId: 'claudeAgent', waitingForInput: false, settled: false, snoozed: true, snoozedUntil: null, updatedAt: '2026-12-14T07:00:00.000Z' },
          ]);
        }
        throw new Error(`Commande inattendue : ${args.join(' ')}`);
      },
    });
    const r = await apiJson('/api/home');
    assert.equal(r.status, 200);
    const t3Ids = (list) => list.filter((it) => it.t3Id).map((it) => it.t3Id);
    assert.deepEqual(t3Ids(r.body.attend), ['thr-ok-1'], 'seul le fil normal t’attend');
    assert.deepEqual(t3Ids(r.body.enCours), [], 'ni le clos ni le reporté ne sont « en cours »');
    assert.equal(r.body.t3.total, 1);
    assert.equal(r.body.t3.enAttente, 1);
    assert.equal(r.body.t3.enCours, 0);
    assert.equal(r.body.t3.clos, 2);
    assert.deepEqual(r.body.t3.recents.map((f) => f.id), ['thr-ok-1']);
    assert.deepEqual(r.body.t3.reportes.map((f) => f.id), ['thr-rep-5', 'thr-rep-4', 'thr-rep-6'], 'le plus tôt réveillé d’abord, sans heure à la fin');
    assert.equal(r.body.t3.reportes[0].reveil, '2026-12-15T08:00:00.000Z');
    assert.equal(r.body.t3.reportes[1].enCours, true, 'un reporté qui travaille le dit dans sa sous-section');
    const proj = r.body.projets.find((p) => p.id === PROJ_LOCAL);
    assert.equal(proj.t3Fils, 1);
    assert.equal(proj.t3Attend, 1);
    assert.equal(proj.lastActivityAt >= '2026-12-14T11:30:00.000Z', true, 'l’activité du projet compte aussi les fils clos');
  });

  it('1.21.0 : sous-section « Reportés » de l’accueil (affichage, repli, heure de retour)', async () => {
    const { reportesHtml, reveilText } = await import('../public/js/views/dashboard.mjs');
    assert.equal(reportesHtml([], {}), '');
    const now = new Date('2026-12-14T10:00:00').getTime();
    assert.equal(reveilText('', now), 'revient quand T3 le réveillera');
    assert.equal(reveilText(new Date(now - 60000).toISOString(), now), 'réveil imminent');
    assert.match(reveilText(new Date('2026-12-14T17:40:00').toISOString(), now), /^revient à 17 h 40$/);
    assert.match(reveilText(new Date('2026-12-15T09:05:00').toISOString(), now), /^revient le 15\/12 à 09 h 05$/);
    const f = (id, extra = {}) => ({ id, titre: `Fil <${id}>`, projetId: PROJ_LOCAL, page: 'http://x/', reveil: '', ...extra });
    const three = reportesHtml([f('a'), f('b', { enCours: true }), f('c')], { [PROJ_LOCAL]: 'Projet Local' });
    assert.match(three, /<details[^>]*id="home-reportes"[^>]* open>/, 'ouverte jusqu’à 3 fils');
    assert.match(three, /Fil &lt;a&gt;/, 'titre échappé');
    assert.match(three, /travaille/);
    assert.match(three, /Projet Local · revient quand T3 le réveillera/);
    const four = reportesHtml([f('a'), f('b'), f('c'), f('d')], {});
    assert.doesNotMatch(four, /<details[^>]* open>/, 'repliée au-delà de 3');
    assert.match(reportesHtml([f('a'), f('b'), f('c'), f('d')], {}, { open: true }), /<details[^>]* open>/, 'ton choix est gardé');
  });

  it('GET /api/home se dégrade proprement quand T3 est arrêté', async () => {
    t3Mod.setT3TestHooks({ ping: async () => false, runner: async () => { throw new Error('offline'); } });
    const r = await apiJson('/api/home');
    assert.equal(r.status, 200);
    assert.equal(r.body.t3.disponible, false);
    assert.equal(r.body.t3.total, 0);
  });
});

describe('Outil nexus.mjs : commande « ici » et contrôle de confidentialité', () => {
  const outilPath = path.resolve(import.meta.dirname, '..', 'outils', 'nexus.mjs');
  const runOutil = (args, { cwd = projDir, input = '' } = {}) => new Promise((resolve) => {
    const port = String(server.address().port);
    const p = spawn(process.execPath, [outilPath, '--port', port, ...args], { cwd, windowsHide: true });
    let stdout = '';
    let stderr = '';
    p.stdout.on('data', (d) => { stdout += d; });
    p.stderr.on('data', (d) => { stderr += d; });
    p.on('close', (code) => resolve({ code: code ?? 1, stdout, stderr }));
    p.stdin.end(input);
  });

  it('« ici » détecte le projet depuis sa racine ou un sous-dossier, et reste silencieux hors projet', async () => {
    const subDir = path.join(projDir, 'sous', 'dossier');
    await fs.mkdir(subDir, { recursive: true });

    const r1 = await runOutil(['ici'], { cwd: subDir });
    assert.equal(r1.code, 0);
    assert.match(r1.stdout, /Projet NEXUS : Projet Local \(id : proj-local-t3\)/);
    assert.match(r1.stdout, /Toujours répondre en français/);
    assert.match(r1.stdout, /projet etat proj-local-t3 --ecrire -/);

    const rJson = await runOutil(['ici', '--json'], { cwd: subDir });
    assert.equal(rJson.code, 0);
    const parsed = JSON.parse(rJson.stdout);
    assert.equal(parsed.found, true);
    assert.equal(parsed.project.id, PROJ_LOCAL);

    const rOut = await runOutil(['ici'], { cwd: tempRoot });
    assert.equal(rOut.code, 0);
    assert.equal(rOut.stdout.trim(), 'Hors projet NEXUS.');
  });

  it('bloque l’écriture d’état ou de journal si privacyCheck lève une alerte, sauf --forcer', async () => {
    const checkScript = path.join(projDir, 'check-privacy.mjs');
    await fs.writeFile(checkScript, `
      import fs from 'node:fs';
      const txt = fs.readFileSync(process.argv[2], 'utf8');
      if (/Jean Dupont/i.test(txt)) console.log('ALERTE VIVANT : Jean Dupont');
      else console.log('OK');
    `, 'utf8');
    const up = await apiJson(`/api/projects/${PROJ_LOCAL}`, {
      method: 'PUT',
      body: JSON.stringify({ privacyCheck: { script: 'check-privacy.mjs', label: 'Personnes vivantes', alert: 'VIVANT' } }),
    });
    assert.equal(up.status, 200);

    // 1. Texte sensible sans --forcer -> bloqué
    const blocked = await runOutil(['projet', 'etat', PROJ_LOCAL, '--ecrire', '-'], { input: '## Où on en est\nContact : Jean Dupont\n' });
    assert.equal(blocked.code, 1);
    assert.match(blocked.stderr, /contrôle de confidentialité/i);
    assert.match(blocked.stderr, /--forcer/);
    const stAfterBlock = await apiJson(`/api/projects/${PROJ_LOCAL}/state`);
    assert.equal(stAfterBlock.body.etatVide, true, 'rien ne doit être écrit en cas d’alerte');

    // 2. Texte propre -> accepté
    const okWrite = await runOutil(['projet', 'etat', PROJ_LOCAL, '--ecrire', '-'], { input: '## Où on en est\nAtelier T3 opérationnel.\n\n## Prochaines étapes\nTester en réel.\n' });
    assert.equal(okWrite.code, 0);
    const stAfterOk = await apiJson(`/api/projects/${PROJ_LOCAL}/state`);
    assert.match(stAfterOk.body.etat, /Atelier T3 opérationnel/);

    // 3. Journal sensible -> bloqué sans --forcer, accepté avec --forcer
    const jBlocked = await runOutil(['projet', 'consigner', PROJ_LOCAL, '--texte', 'Mention de Jean Dupont']);
    assert.equal(jBlocked.code, 1);
    const jForced = await runOutil(['projet', 'consigner', PROJ_LOCAL, '--texte', 'Mention de Jean Dupont', '--forcer', '--auteur', 'Antigravity']);
    assert.equal(jForced.code, 0);
    const stJournal = await apiJson(`/api/projects/${PROJ_LOCAL}/state`);
    assert.equal(stJournal.body.journalTotal, 1);
    assert.match(stJournal.body.journal[0].title, /Antigravity/);
  });

  it('« projet journal » filtre/pagine et « projet reponses » liste et lit les réponses gardées', async () => {
    const { saveProjectAnswer } = await import('../server/project-context.mjs');
    const c1 = await runOutil(['projet', 'consigner', PROJ_LOCAL, '--texte', 'Réglage mémoire T3 terminé.', '--auteur', 'Gemini']);
    assert.equal(c1.code, 0);
    const search = await runOutil(['projet', 'journal', PROJ_LOCAL, '--chercher', 'memoire', '--n', '5']);
    assert.equal(search.code, 0);
    assert.match(search.stdout, /Réglage mémoire T3 terminé/);
    assert.ok(!search.stdout.includes('Jean Dupont'));

    const saved = await saveProjectAnswer(PROJ_LOCAL, { title: 'Note architecture', text: 'Contenu gardé pour reprise.', author: 'Gemini' });
    const listAns = await runOutil(['projet', 'reponses', PROJ_LOCAL]);
    assert.equal(listAns.code, 0);
    assert.ok(listAns.stdout.includes(saved.name));
    assert.match(listAns.stdout, /Note architecture/);

    const readAns = await runOutil(['projet', 'reponses', PROJ_LOCAL, '--lire', saved.name]);
    assert.equal(readAns.code, 0);
    assert.match(readAns.stdout, /Contenu gardé pour reprise/);
  });
});

describe('Résilience sous forte charge (SQLite direct & détection des outils)', () => {
  it('lit les fils directement dans statev2.sqlite sans lancer t3.exe, en ignorant les sous-tâches déléguées', async () => {
    const { DatabaseSync } = await import('node:sqlite');
    const dbPath = path.join(t3HomeDir, 'userdata', 'statev2.sqlite');
    const db = new DatabaseSync(dbPath);
    db.exec(`
      CREATE TABLE projection_projects (project_id TEXT, title TEXT, workspace_root TEXT, deleted_at TEXT);
      CREATE TABLE orchestration_v2_projection_threads (thread_id TEXT, project_id TEXT, payload_json TEXT, deleted_at TEXT, archived_at TEXT);
      CREATE TABLE orchestration_v2_projection_runs (thread_id TEXT, run_id TEXT, status TEXT, ordinal INTEGER);
      CREATE TABLE orchestration_v2_projection_runtime_requests (thread_id TEXT, status TEXT, resolved_at TEXT);
    `);
    db.prepare('INSERT INTO projection_projects VALUES (?, ?, ?, NULL)').run('p-local', 'Projet Local', projDir);
    db.prepare('INSERT INTO orchestration_v2_projection_threads VALUES (?, ?, ?, NULL, NULL)').run(
      'thr-sql-1',
      'p-local',
      JSON.stringify({
        id: 'thr-sql-1',
        projectId: 'p-local',
        title: 'Fil lu par SQLite',
        providerInstanceId: 'antigravity',
        modelSelection: { instanceId: 'antigravity', model: 'gemini-4-carbon' },
        createdAt: '2026-12-14T22:00:00.000Z',
        updatedAt: '2026-12-14T23:00:00.000Z',
      }),
    );
    db.prepare('INSERT INTO orchestration_v2_projection_threads VALUES (?, ?, ?, NULL, NULL)').run(
      'thr-child-ignored',
      'p-local',
      JSON.stringify({
        id: 'thr-child-ignored',
        projectId: 'p-local',
        title: 'Sous-tâche déléguée',
        lineage: { parentThreadId: 'thr-sql-1' },
        updatedAt: '2026-12-14T23:01:00.000Z',
      }),
    );
    db.prepare('INSERT INTO orchestration_v2_projection_runs VALUES (?, ?, ?, ?)').run('thr-sql-1', 'run-1', 'completed', 1);
    db.prepare('INSERT INTO orchestration_v2_projection_runs VALUES (?, ?, ?, ?)').run('thr-sql-1', 'run-2', 'running', 2);
    db.prepare('INSERT INTO orchestration_v2_projection_runtime_requests VALUES (?, ?, NULL)').run('thr-sql-1', 'pending');
    db.close();

    // En désactivant le runner de test, t3.mjs lit statev2.sqlite sans aucun appel CLI.
    t3Mod.setT3TestHooks({ runner: null, ping: async () => true });
    const r = await apiJson('/api/t3/fils?force=1');
    assert.equal(r.status, 200);
    assert.equal(r.body.disponible, true);
    assert.deepEqual(r.body.fils.map((f) => f.id), ['thr-sql-1']);
    assert.equal(r.body.fils[0].runId, 'run-2');
    assert.equal(r.body.fils[0].attend, true, 'une demande d’accord en attente remonte waitingForInput');
    assert.equal(r.body.fils[0].enCours, false, 'attend prend le pas sur enCours');

    const aff = await apiJson('/api/t3/affiche?fil=thr-sql-1');
    assert.equal(aff.status, 200);
    assert.equal(aff.body.projetId, PROJ_LOCAL);
  });

  it('detectEnvironment garde un outil déjà vu « Prêt » lors d’un timeout ponctuel (swap)', async () => {
    const { detectEnvironment, setProbeToolForTests } = await import('../server/config.mjs');
    try {
      setProbeToolForTests(async (bin) => ({ available: true, version: `${bin}-1.0` }));
      const first = await detectEnvironment({ force: true });
      assert.equal(first.tools.agy.available, true);
      assert.equal(first.tools.claude.available, true);
      assert.equal(first.tools.codex.version, 'codex-1.0');

      // Simulation d'un pic de swap : agy et claude dépassent le délai (transient: true).
      setProbeToolForTests(async (bin) => (
        bin === 'agy' || bin === 'claude' || bin === 'codex'
          ? { available: false, version: 'Délai dépassé', transient: true }
          : { available: true, version: `${bin}-1.0` }
      ));
      const second = await detectEnvironment({ force: true });
      assert.equal(second.tools.agy.available, true, 'agy reste Prêt malgré le timeout passager');
      assert.equal(second.tools.claude.available, true, 'claude reste Prêt malgré le timeout passager');
      assert.equal(second.tools.agy.version, 'agy-1.0');
      assert.deepEqual(second.tools.codex, first.tools.codex);
    } finally {
      setProbeToolForTests(null);
    }
  });
});
