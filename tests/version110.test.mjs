import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { after, before, describe, it } from 'node:test';

/**
 * Version 1.10.0 de NEXUS : tableau des pistes d'un projet (fiche B2) et réflexion de Gemini (fiche D7).
 * Tout est faux : un projet temporaire avec son leads.json, un faux dossier « brain » d'Antigravity dans un HOME temporaire.
 */

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const CONV = '0a1b2c3d-1111-4222-8333-444455556666';
let tempRoot;
let dataDir;
let projectDir;
let server;
let baseUrl;
let tstore;
let thinking;
let board;
const saved = { USERPROFILE: process.env.USERPROFILE, HOME: process.env.HOME };

async function api(route, options = {}) {
  const res = await fetch(`${baseUrl}${route}`, { ...options, headers: { 'Content-Type': 'application/json', ...(options.headers || {}) } });
  return { status: res.status, body: await res.json().catch(() => ({})) };
}
function runTool(args) {
  return new Promise((resolve) => {
    const p = spawn(process.execPath, [path.join(ROOT, 'outils', 'nexus.mjs'), ...args], { env: { ...process.env, NEXUS_PORT: String(server.address().port) } });
    let stdout = '';
    let stderr = '';
    p.stdout.on('data', (d) => { stdout += d; });
    p.stderr.on('data', (d) => { stderr += d; });
    p.on('close', (status) => resolve({ status, stdout, stderr }));
  });
}

const LEADS = [
  { id: 'piste-a', saga: 'durand', title: 'Baptême de Marie', text: 'Chercher le baptême.', status: 'archive_en_ligne', priority: 'haute', persons: ['dupont-marie-1700', 'inconnu-x'], hint: 'AD74, Lully', legacyIds: [] },
  { id: 'piste-b', saga: 'bernard', title: 'Dossier militaire', text: 'Écrire au SHD.', status: 'a_demander', priority: 'haute', persons: [], hint: '', legacyIds: [] },
  { id: 'piste-c', saga: 'martin', title: 'Mariages à Valbourg', text: 'Registres de Valbourg.', status: 'a_verifier', priority: 'moyenne', persons: [], hint: '', legacyIds: [] },
  { id: 'piste-d', saga: 'durand', title: 'Ancienne piste', text: 'Trouvée.', status: 'resolue', priority: 'basse', persons: [], hint: '', legacyIds: [] },
];

function step(at, extra) {
  return JSON.stringify({ step_index: 1, source: 'MODEL', type: 'PLANNER_RESPONSE', status: 'DONE', created_at: at, ...extra });
}

before(async () => {
  tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'nexus-v110-'));
  dataDir = path.join(tempRoot, 'data');
  projectDir = path.join(tempRoot, 'gene');
  await fs.mkdir(dataDir, { recursive: true });
  await fs.mkdir(path.join(projectDir, 'studio', 'data', 'persons'), { recursive: true });
  await fs.writeFile(path.join(projectDir, 'studio', 'data', 'leads.json'), JSON.stringify(LEADS), 'utf8');
  await fs.writeFile(path.join(projectDir, 'studio', 'data', 'persons', 'dupont.json'), JSON.stringify([{ id: 'dupont-marie-1700', given: 'Marie', surname: 'Dupont', birth: { date: '1700-03-02' } }]), 'utf8');
  // Faux journal d'Antigravity : deux étapes pendant le tour, une avant, une sans réflexion, une ligne abîmée.
  const fakeHome = path.join(tempRoot, 'home');
  const logs = path.join(fakeHome, '.gemini', 'antigravity-cli', 'brain', CONV, '.system_generated', 'logs');
  await fs.mkdir(logs, { recursive: true });
  await fs.writeFile(path.join(logs, 'transcript_full.jsonl'), [
    step('2026-12-10T09:00:00.000Z', { thinking: 'Réflexion d’un tour précédent.' }),
    JSON.stringify({ step_index: 2, source: 'USER_EXPLICIT', type: 'USER_INPUT', created_at: '2026-12-10T10:00:00.500Z', content: 'question' }),
    step('2026-12-10T10:00:02.000Z', { thinking: '**Planning** the search in the parish registers.', tool_calls: [{ name: 'search_web', args: {} }] }),
    'pas du JSON',
    step('2026-12-10T10:00:20.000Z', { content: 'réponse sans réflexion' }),
    step('2026-12-10T10:00:40.000Z', { thinking: 'Final check of the dates.' }),
  ].join('\n'), 'utf8');
  process.env.USERPROFILE = fakeHome;
  process.env.HOME = fakeHome;
  process.env.NEXUS_DATA_DIR = dataDir;
  process.env.NEXUS_NO_QUOTA = '1';
  process.env.NEXUS_NO_DRIVE_WATCH = '1';
  process.env.NEXUS_LOTS_ROOT = path.join(tempRoot, 'lots');
  tstore = await import('../server/thread-store.mjs');
  thinking = await import('../server/gemini-thinking.mjs');
  board = await import('../server/project-board.mjs');
  const { createNexusServer } = await import('../server/index.mjs');
  server = await createNexusServer();
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  baseUrl = `http://127.0.0.1:${server.address().port}`;
});

after(async () => {
  process.env.USERPROFILE = saved.USERPROFILE;
  process.env.HOME = saved.HOME;
  if (server) await new Promise((resolve) => server.close(resolve));
  if (tempRoot) await fs.rm(tempRoot, { recursive: true, force: true, maxRetries: 5 });
});

describe('B2 : tableau des pistes d’un projet', () => {
  let projectId;
  it('projet avec un leads.json (un niveau plus bas) : pistes, comptes, noms des personnes ; rien n’est écrit', async () => {
    const created = await api('/api/projects', { method: 'POST', body: JSON.stringify({ name: 'Mémoires d’essai', path: projectDir }) });
    assert.ok([200, 201].includes(created.status), JSON.stringify(created.body));
    projectId = created.body.id || created.body.project?.id;
    const before = await fs.readFile(path.join(projectDir, 'studio', 'data', 'leads.json'), 'utf8');
    const r = await api(`/api/projects/${projectId}/pistes`);
    assert.equal(r.status, 200);
    assert.equal(r.body.available, true);
    assert.match(r.body.source, /studio[\\/]data[\\/]leads\.json$/);
    assert.equal(r.body.counts.total, 4);
    assert.equal(r.body.counts.priority.haute, 2);
    assert.equal(r.body.counts.status.resolue, 1);
    const a = r.body.pistes.find((p) => p.id === 'piste-a');
    assert.deepEqual(a.persons, [{ id: 'dupont-marie-1700', name: 'Marie Dupont (1700)' }, { id: 'inconnu-x', name: 'inconnu-x' }]);
    assert.equal(await fs.readFile(path.join(projectDir, 'studio', 'data', 'leads.json'), 'utf8'), before);
    const files = await fs.readdir(path.join(projectDir, 'studio', 'data'));
    assert.deepEqual(files.sort(), ['leads.json', 'persons']);
  });

  it('fichier modifié : relu (pas de vieux cache) ; fichier abîmé : raison claire', async () => {
    const file = path.join(projectDir, 'studio', 'data', 'leads.json');
    await fs.writeFile(file, JSON.stringify(LEADS.slice(0, 2)), 'utf8');
    const later = new Date(Date.now() + 5000);
    await fs.utimes(file, later, later);
    assert.equal((await api(`/api/projects/${projectId}/pistes`)).body.counts.total, 2);
    await fs.writeFile(file, '{ abîmé', 'utf8');
    const bad = (await api(`/api/projects/${projectId}/pistes`)).body;
    assert.equal(bad.available, false);
    assert.match(bad.reason, /illisible/);
    await fs.writeFile(file, JSON.stringify(LEADS), 'utf8');
  });

  it('projet sans pistes : « pas de tableau », sans erreur ; projet inconnu : 404', async () => {
    const other = await fs.mkdtemp(path.join(tempRoot, 'vide-'));
    const created = await api('/api/projects', { method: 'POST', body: JSON.stringify({ name: 'Sans pistes', path: other }) });
    const id = created.body.id || created.body.project?.id;
    const r = await api(`/api/projects/${id}/pistes`);
    assert.equal(r.status, 200);
    assert.equal(r.body.available, false);
    assert.equal((await api('/api/projects/inconnu-123/pistes')).status, 404);
  });

  it('texte de « Travailler cette piste » : titre, état, indice, personnes, consigne de prudence', () => {
    const text = board.pisteDemandeText({ ...LEADS[0], persons: [{ id: 'dupont-marie-1700', name: 'Marie Dupont (1700)' }] });
    assert.match(text, /Piste de recherche « Baptême de Marie » \(piste-a ; branche durand ; Archive en ligne ; priorité haute\)/);
    assert.match(text, /Indice : AD74, Lully/);
    assert.match(text, /Marie Dupont \(1700\) \[dupont-marie-1700\]/);
    assert.match(text, /ne devine pas un nom ou une date/);
  });

  it('outil : nexus.mjs projet pistes (ouvertes par défaut, filtres, une piste)', async () => {
    const all = await runTool(['projet', 'pistes', projectId]);
    assert.equal(all.status, 0, all.stderr);
    assert.equal(all.stdout.trim().split('\n').length, 3, 'la résolue est cachée');
    assert.match(all.stdout.split('\n')[0], /^piste-[ab]\thaute/);
    const prio = await runTool(['projet', 'pistes', projectId, '--priorite', 'moyenne']);
    assert.deepEqual(prio.stdout.trim().split('\n').map((l) => l.split('\t')[0]), ['piste-c']);
    const one = await runTool(['projet', 'pistes', projectId, '--id', 'piste-a']);
    assert.match(one.stdout, /Baptême de Marie[\s\S]*Indice : AD74/);
  });
});

describe('D7 : la réflexion de Gemini', () => {
  it('lecture du journal : seulement les étapes du tour, avec les outils appelés ; lignes abîmées ignorées', async () => {
    const r = await thinking.geminiThinking({ conversationId: CONV, from: Date.parse('2026-12-10T10:00:00Z'), to: Date.parse('2026-12-10T10:01:00Z') });
    assert.equal(r.available, true);
    assert.equal(r.file, 'transcript_full.jsonl');
    assert.deepEqual(r.steps.map((s) => s.text), ['**Planning** the search in the parish registers.', 'Final check of the dates.']);
    assert.deepEqual(r.steps[0].tools, ['search_web']);
  });

  it('identifiant douteux ou journal absent : raison claire, aucun fichier lu hors du dossier', async () => {
    assert.equal((await thinking.geminiThinking({ conversationId: '../../etc', from: 0, to: Date.now() })).available, false);
    const missing = await thinking.geminiThinking({ conversationId: '99999999-1111-4222-8333-444455556666', from: 0, to: Date.now() });
    assert.match(missing.reason, /introuvable/);
    const none = await thinking.geminiThinking({ conversationId: CONV, from: Date.parse('2026-12-11T00:00:00Z'), to: Date.parse('2026-12-11T01:00:00Z') });
    assert.match(none.reason, /pas noté de réflexion/);
  });

  it('par l’API, depuis une réponse de conversation ; refus pour Claude ; outil fil reflexion', async () => {
    const at = '2026-12-10T10:00:45.000Z';
    await tstore.addThread({
      id: 'thread-110-aaaaaa', title: 'Essai réflexion', status: 'idle', createdAt: at, updatedAt: at, projectId: '',
      participants: { a: { agent: 'agy', nodeId: 'local', nodeName: 'Ce PC', model: 'gemini-4-neon', effort: 'medium', cwd: '' }, b: { agent: 'claude', nodeId: 'local', nodeName: 'Ce PC', model: '', effort: 'medium', cwd: '' } },
      sessions: { a: { id: CONV, started: true }, b: { id: '11111111-2222-4333-8444-555555555555', started: true } },
      auto: { active: false, remaining: 0, used: 0 }, currentRunId: '', currentTarget: '', lastNote: '',
      messages: [
        { id: 'msg-u1', author: 'user', target: 'a', text: 'Question', at: '2026-12-10T10:00:00.000Z' },
        { id: 'msg-a1', author: 'a', runId: 'r1', conv: CONV, status: 'success', mode: 'plan', signal: '', durationMs: 44000, text: 'Réponse', at },
        { id: 'msg-b1', author: 'b', runId: 'r2', status: 'success', mode: 'plan', signal: '', durationMs: 1000, text: 'Avis', at: '2026-12-10T10:02:00.000Z' },
      ],
    });
    const r = await api('/api/threads/thread-110-aaaaaa/reflexion?msg=msg-a1');
    assert.equal(r.status, 200);
    assert.equal(r.body.steps.length, 2);
    const claude = await api('/api/threads/thread-110-aaaaaa/reflexion?msg=msg-b1');
    assert.equal(claude.body.available, false);
    assert.match(claude.body.reason, /Gemini/);
    assert.equal((await api('/api/threads/thread-110-aaaaaa/reflexion?msg=msg-u1')).status, 404);
    const tool = await runTool(['fil', 'reflexion', 'thread-110-aaaaaa', '--message', 'msg-a1']);
    assert.equal(tool.status, 0, tool.stderr);
    assert.match(tool.stdout, /puis search_web ---\n\*\*Planning\*\*[\s\S]*Final check/);
  });

  it('nouvelle réponse de Gemini : l’identifiant de sa conversation est gardé dans le message (conv)', async () => {
    const src = await fs.readFile(path.join(ROOT, 'server', 'threads.mjs'), 'utf8');
    assert.match(src, /conv: entry\.conversationId/);
  });
});
