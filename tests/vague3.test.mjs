import assert from 'node:assert/strict';
import { ecrireFils, lireFils } from './aide-fils.mjs';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';

/**
 * Vague 3 de l'audit du 09/12/2026 : conversation avec une seule IA, deuxième IA ajoutée plus tard,
 * effort par tour (A4) ; durées habituelles ; accueil « Reprendre » (A3) ; contrôles avant envoi.
 * Aucune IA n'est lancée : le lancement d'un tour est remplacé.
 */

let tempRoot;
let dataDir;
let projDir;
let server;
let baseUrl;
let threads;
let stats;
let calls;

const PROJECT = 'proj-essai-0003';

const writeJson = (name, data) => (name === 'threads.json' ? ecrireFils(dataDir, data) : fs.writeFile(path.join(dataDir, name), JSON.stringify(data), 'utf8'));
const readJson = async (name) => (name === 'threads.json' ? lireFils(dataDir) : JSON.parse(await fs.readFile(path.join(dataDir, name), 'utf8')));
async function apiJson(route, options = {}) {
  const res = await fetch(`${baseUrl}${route}`, { headers: { 'Content-Type': 'application/json', ...(options.headers || {}) }, ...options });
  return { status: res.status, body: await res.json().catch(() => ({})), size: Number(res.headers.get('content-length')) || 0 };
}
const post = (route, body) => apiJson(route, { method: 'POST', body: JSON.stringify(body) });
const answer = (id, slot, text, extra = {}) => threads.recordTurnResult(id, slot, 'plan', {
  id: `run-${slot}-${Math.random().toString(16).slice(2, 8)}`,
  status: 'success',
  entries: [{ status: 'success', stdout: text, stderr: '', exitCode: 0, conversationId: `conv-${slot}`, durationMs: 1000, ...extra }],
});
const ONE = { a: { agent: 'agy', nodeId: 'local', model: 'gemini-4-neon', effort: 'high' } };

function run(id, agent, effort, sec, extra = {}) {
  return {
    id, kind: 'mission', title: `Demande ${id}`, createdAt: '2026-12-01T10:00:00.000Z', status: 'success', dryRun: false,
    entries: [{ slot: 'A', label: `${agent.toUpperCase()} (Ce PC) · modèle par défaut (${effort})`, agent, status: 'success', durationMs: sec * 1000, stdout: 'x'.repeat(5000) }],
    ...extra,
  };
}

before(async () => {
  tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'nexus-vague3-'));
  dataDir = path.join(tempRoot, 'data');
  projDir = path.join(tempRoot, 'projet');
  await fs.mkdir(dataDir, { recursive: true });
  await fs.mkdir(projDir, { recursive: true });
  await fs.writeFile(path.join(projDir, 'REGLES.md'), '# Règles\n', 'utf8');
  process.env.NEXUS_DATA_DIR = dataDir;
  process.env.NEXUS_NO_QUOTA = '1';
  process.env.NEXUS_NO_DRIVE_WATCH = '1';
  await writeJson('projects.json', [
    { id: PROJECT, name: 'Essai', path: projDir, nodeId: 'local', description: '', tag: 'Projet', editPolicy: 'full', context: { files: [{ path: 'REGLES.md', role: 'Règles', when: 'always' }, { path: 'absent.md', role: '', when: 'always' }], rules: 'Réponds en français.' } },
    { id: 'proj-vide-0004', name: 'Vide', path: projDir, nodeId: 'local', description: '', tag: 'Projet', editPolicy: 'none' },
  ]);
  threads = await import('../server/threads.mjs');
  stats = await import('../server/stats.mjs');
  const { createNexusServer } = await import('../server/index.mjs');
  server = await createNexusServer();
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  baseUrl = `http://127.0.0.1:${server.address().port}`;
  calls = [];
  threads.setMissionStarterForTests(async (args) => { calls.push(args); return { id: `thread-run-${calls.length}`, status: 'running' }; });
});

after(async () => {
  threads?.setMissionStarterForTests(null);
  if (server) await new Promise((resolve) => server.close(resolve));
  if (tempRoot) await fs.rm(tempRoot, { recursive: true, force: true });
});

describe('A4 : conversation avec une seule IA', () => {
  let id;

  it('se crée sans deuxième IA, et la demande part sans cadre « discussion entre… »', async () => {
    const res = await post('/api/threads', { title: 'Seule', text: 'Que sait-on de ce village ?', participants: ONE });
    assert.equal(res.status, 202);
    id = res.body.thread.id;
    const t = res.body.thread;
    assert.deepEqual(Object.keys(t.participants), ['a']);
    assert.deepEqual(Object.keys(t.sessions), ['a']);
    assert.equal(t.status, 'running');
    assert.equal(calls.length, 1);
    assert.equal(calls[0].prompt, '[Conversation NEXUS « Seule » avec l’utilisateur. Réponds en français.]\n\nQue sait-on de ce village ?');
    assert.equal(calls[0].effort, 'high');
    assert.equal(calls[0].mode, 'plan');
    assert.ok(!calls[0].prompt.startsWith('-'));
  });

  it('apparaît dans la liste avec une seule IA', async () => {
    const list = (await apiJson('/api/threads')).body;
    const s = list.find((x) => x.id === id);
    assert.equal(s.participants.b, undefined);
    assert.equal(s.unread, false, 'un tour en cours n’est pas « à lire »');
  });

  it('refuse ce qui demande deux IA', async () => {
    assert.equal((await post('/api/threads', { text: 'x', participants: ONE, autoTurns: 2 })).status, 400);
    assert.equal((await post('/api/threads', { text: 'x', participants: ONE, target: 'b' })).status, 400);
    await answer(id, 'a', 'Première réponse de Gemini.');
    const toB = await post(`/api/threads/${id}/turn`, { target: 'b', text: 'Et toi ?' });
    assert.equal(toB.status, 400);
    assert.match(toB.body.error, /n’a qu’une IA/);
    const auto = await post(`/api/threads/${id}/turn`, { target: 'a', text: 'Continuez', autoTurns: 2 });
    assert.equal(auto.status, 400);
    assert.match(auto.body.error, /deux IA/);
    const t = (await apiJson(`/api/threads/${id}`)).body;
    assert.equal(t.status, 'idle');
    assert.equal(t.messages.length, 2, 'aucun message ajouté par les demandes refusées');
  });

  it('tour suivant : la conversation est reprise, sans en-tête de discussion à deux', async () => {
    const res = await post(`/api/threads/${id}/turn`, { target: 'a', text: 'Précise la date.' });
    assert.equal(res.status, 202);
    const c = calls.at(-1);
    assert.equal(c.prompt, '[Conversation NEXUS « Seule » : suite]\n\nPrécise la date.');
    assert.deepEqual(c.threadSession, { id: 'conv-a', resume: true });
    await answer(id, 'a', 'En 1701.');
  });

  it('effort par tour : accepté pour Gemini en cours de conversation (vérifié avec Antigravity le 10/12), et pour Claude', async () => {
    const res = await post(`/api/threads/${id}/turn`, { target: 'a', text: 'Encore', effort: 'low' });
    assert.equal(res.status, 202);
    assert.equal(calls.at(-1).effort, 'low');
    assert.deepEqual(calls.at(-1).threadSession, { id: 'conv-a', resume: true }, 'la même conversation est reprise');
    assert.equal((await apiJson(`/api/threads/${id}`)).body.participants.a.effort, 'low', 'le nouvel effort est gardé');
    await answer(id, 'a', 'Voilà.');

    const claude = await post('/api/threads', { title: 'Avec Claude', text: 'Bonjour', participants: { a: { agent: 'claude', nodeId: 'local', effort: 'low' } } });
    assert.equal(claude.status, 202);
    assert.equal(calls.at(-1).effort, 'low');
    await answer(claude.body.thread.id, 'a', 'Bonjour.', { conversationId: '' });
    const next = await post(`/api/threads/${claude.body.thread.id}/turn`, { target: 'a', text: 'Creuse', effort: 'xhigh' });
    assert.equal(next.status, 202);
    assert.equal(calls.at(-1).effort, 'xhigh');
    assert.equal(next.body.thread.participants.a.effort, 'xhigh', 'gardé pour les tours suivants');
    await answer(claude.body.thread.id, 'a', 'Fait.', { conversationId: '' });
    const bad = await post(`/api/threads/${claude.body.thread.id}/turn`, { target: 'a', text: 'Encore', effort: 'énorme' });
    assert.equal(bad.status, 202, 'un effort inconnu est ignoré');
    assert.equal(calls.at(-1).effort, 'xhigh');
    await answer(claude.body.thread.id, 'a', 'Fini.', { conversationId: '' });
  });

  it('« Demander l’avis d’une autre IA » : B est ajoutée et reçoit toute la conversation', async () => {
    const before = calls.length;
    const res = await post(`/api/threads/${id}/participants`, { participant: { agent: 'claude', nodeId: 'local', effort: 'medium' }, kind: 'avis' });
    assert.equal(res.status, 202);
    const t = res.body.thread;
    assert.equal(t.participants.b.agent, 'claude');
    assert.ok(t.sessions.b.id, 'Claude reçoit un identifiant de session');
    assert.equal(t.sessions.b.started, false);
    assert.ok(t.attachNames.b);
    assert.equal(calls.length, before + 1);
    const c = calls.at(-1);
    assert.match(c.prompt, /^\[Fil NEXUS « Seule »\] Tu participes à une discussion entre l’utilisateur, toi \(Claude \(/);
    assert.match(c.prompt, /--- Message de l’utilisateur ---\nQue sait-on de ce village \?/);
    assert.match(c.prompt, /--- Réponse de Gemini \([^)]*\) ---\nPremière réponse de Gemini\./);
    assert.match(c.prompt, /Donne ton propre avis sur la demande ci-dessus/);
    assert.equal(c.mode, 'plan');
    assert.equal(c.agent, 'claude');
    // Une deuxième fois : refusé.
    await answer(id, 'b', 'Mon avis : d’accord.', { conversationId: '' });
    const again = await post(`/api/threads/${id}/participants`, { participant: { agent: 'claude', nodeId: 'local' } });
    assert.equal(again.status, 409);
  });

  it('après l’ajout, la première IA reçoit la réponse de la deuxième', async () => {
    const res = await post(`/api/threads/${id}/turn`, { target: 'a', text: 'Qu’en dis-tu ?' });
    assert.equal(res.status, 202);
    const c = calls.at(-1);
    assert.match(c.prompt, /^\[Fil NEXUS « Seule » : suite de la discussion\]/);
    assert.match(c.prompt, /--- Réponse de Claude \([^)]*\) ---\nMon avis : d’accord\./);
    assert.match(c.prompt, /--- Message de l’utilisateur ---\nQu’en dis-tu \?/);
    await answer(id, 'a', 'D’accord aussi.');
  });

  it('« Faire relire » : consigne de relecture, une réponse longue part en fichier joint', async () => {
    const long = `Début. ${'Texte long. '.repeat(1500)}`;
    const res = await post('/api/threads', { title: 'À relire', text: 'Rédige le rapport.', participants: ONE });
    const tid = res.body.thread.id;
    const early = await post(`/api/threads/${tid}/participants`, { participant: { agent: 'claude', nodeId: 'local' }, kind: 'relire' });
    assert.equal(early.status, 409, 'pas pendant un tour');
    await answer(tid, 'a', long);
    const ok = await post(`/api/threads/${tid}/participants`, { participant: { agent: 'claude', nodeId: 'local' }, kind: 'relire' });
    assert.equal(ok.status, 202);
    const c = calls.at(-1);
    assert.match(c.prompt, /Relis la dernière réponse de Gemini/);
    assert.equal(c.extraFiles.length, 1, 'la réponse longue est jointe en entier');
    assert.equal(c.extraFiles[0].text, long.trim());
    assert.match(c.prompt, /Elle est en entier dans le fichier joint/);
    await answer(tid, 'b', 'Relu.', { conversationId: '' });
  });

  it('refuse d’ajouter le pilote ou Gemini Drive, ou avant toute réponse', async () => {
    const res = await post('/api/threads', { title: 'Neuve', text: 'Question', participants: ONE });
    const tid = res.body.thread.id;
    assert.equal((await post(`/api/threads/${tid}/participants`, { participant: { agent: 'pilot' } })).status, 400);
    assert.equal((await post(`/api/threads/${tid}/participants`, { participant: { agent: 'gdrive' } })).status, 400);
    await threads.stopThread(tid);
    await threads.recordTurnResult(tid, 'a', 'plan', { id: 'run-x', status: 'cancelled', entries: [{ status: 'cancelled', stdout: '', stderr: '' }] });
    const t = (await readJson('threads.json')).find((x) => x.id === tid);
    t.messages = t.messages.filter((m) => m.author === 'user');
    const all = await readJson('threads.json');
    await writeJson('threads.json', all.map((x) => (x.id === tid ? t : x)));
    const none = await post(`/api/threads/${tid}/participants`, { participant: { agent: 'claude', nodeId: 'local' } });
    assert.equal(none.status, 400);
    assert.match(none.body.error, /première réponse/);
  });

  it('« Consigner » marche avec une seule IA', async () => {
    const res = await post('/api/threads', { title: 'Du projet', text: 'Question du projet', projectId: PROJECT, participants: ONE });
    const tid = res.body.thread.id;
    assert.match(calls.at(-1).projectHeader, /contexte fourni par NEXUS/);
    await answer(tid, 'a', 'Réponse à consigner.');
    const draft = await post(`/api/threads/${tid}/consigner`, {});
    assert.equal(draft.status, 202);
    assert.equal(draft.body.slot, 'a');
  });

  it('« Demander mon accord » dès la création : Claude sur ce PC seulement', async () => {
    assert.equal((await post('/api/threads', { text: 'x', participants: ONE, askPermissions: true })).status, 400);
    assert.equal((await post('/api/threads', { text: 'x', projectId: 'proj-vide-0004', participants: { a: { agent: 'claude', nodeId: 'local' } }, askPermissions: true })).status, 403);
    const n = (await readJson('threads.json')).length;
    const ok = await post('/api/threads', { text: 'Télécharge la page', participants: { a: { agent: 'claude', nodeId: 'local' } }, askPermissions: true });
    assert.equal(ok.status, 202);
    assert.equal(calls.at(-1).askPermissions, true);
    assert.equal((await readJson('threads.json')).length, n + 1, 'les demandes refusées n’ont créé aucun fil');
    await answer(ok.body.thread.id, 'a', 'Fait.', { conversationId: '' });
  });

  it('une demande de plus de 60 000 caractères est refusée au lieu d’être tronquée', async () => {
    const res = await post('/api/threads', { text: 'x'.repeat(60001), participants: ONE });
    assert.equal(res.status, 400);
    assert.match(res.body.error, /trop longue/);
  });

  it('reprise au démarrage : un fil à une IA resté « en cours » repasse en attente', async () => {
    const res = await post('/api/threads', { title: 'Coupé', text: 'Question', participants: ONE });
    const n = await threads.recoverThreads();
    assert.ok(n >= 1);
    const t = (await apiJson(`/api/threads/${res.body.thread.id}`)).body;
    assert.equal(t.status, 'waiting_human');
  });

  it('les fils à deux IA marchent comme avant', async () => {
    const res = await post('/api/threads', { title: 'À deux', text: 'Bonjour', participants: { a: { agent: 'agy', nodeId: 'local' }, b: { agent: 'claude', nodeId: 'local' } }, target: 'b' });
    assert.equal(res.status, 202);
    assert.deepEqual(Object.keys(res.body.thread.participants), ['a', 'b']);
    assert.equal(calls.at(-1).agent, 'claude');
    assert.match(calls.at(-1).prompt, /^\[Fil NEXUS « À deux »\] Tu participes à une discussion entre l’utilisateur, toi \(Claude/);
    await answer(res.body.thread.id, 'b', 'Bonjour.', { conversationId: '' });
  });
});

describe('Durées habituelles', () => {
  it('calcule médiane et 9 fois sur 10 par IA et par effort (fonction pure)', () => {
    const runs = [];
    [100, 120, 140, 160, 180, 200, 220, 240, 260, 1000].forEach((s, i) => runs.push(run(`m-${i}`, 'agy', 'medium', s)));
    runs.push(run('x-1', 'agy', 'xhigh', 800), run('x-2', 'agy', 'xhigh', 900));
    runs.push(run('d-1', 'agy', 'medium', 5, { dryRun: true }));
    runs.push({ ...run('e-1', 'agy', 'medium', 9999), entries: [{ agent: 'agy', label: 'AGY (Ce PC) · modèle par défaut (medium)', status: 'error', durationMs: 9999000 }] });
    runs.push({ ...run('n-1', 'claude', 'low', 30), entries: [{ agent: 'claude', effort: 'max', label: 'CLAUDE (Ce PC) · Opus 5.5 (low)', status: 'success', durationMs: 30000 }] });
    runs.push({ ...run('o-1', 'agy', 'medium', 50), entries: [{ agent: 'agy', label: 'AGY (Ce PC) · Orchestrator (Neon)', status: 'success', durationMs: 50000 }] });
    const items = stats.computeDurationStats(runs);
    const medium = items.find((x) => x.agent === 'agy' && x.effort === 'medium');
    assert.deepEqual(medium, { agent: 'agy', effort: 'medium', count: 10, medianSec: 190, p90Sec: 260, few: false });
    const xhigh = items.find((x) => x.effort === 'xhigh');
    assert.equal(xhigh.count, 2);
    assert.equal(xhigh.few, true);
    assert.equal(xhigh.medianSec, 850);
    assert.ok(items.find((x) => x.agent === 'claude' && x.effort === 'max'), 'l’effort noté dans la réponse prime sur le libellé');
    assert.equal(items.length, 3, 'échecs, simulations et modèles sans effort ne comptent pas');
  });

  it('GET /api/stats/durees lit l’historique et les archives', async () => {
    const before = await readJson('runs.json').catch(() => []);
    await writeJson('runs.json', [run('r-1', 'agy', 'medium', 100), run('r-2', 'agy', 'medium', 200), run('r-3', 'agy', 'medium', 300)]);
    await fs.mkdir(path.join(dataDir, 'archives'), { recursive: true });
    await fs.writeFile(path.join(dataDir, 'archives', 'runs-2026-11.jsonl'), `${JSON.stringify(run('r-4', 'agy', 'medium', 400))}\n${JSON.stringify(run('r-5', 'agy', 'medium', 500))}\n${JSON.stringify(run('r-1', 'agy', 'medium', 100))}\n`, 'utf8');
    const res = await apiJson('/api/stats/durees?force=1');
    assert.equal(res.status, 200);
    const medium = res.body.items.find((x) => x.agent === 'agy' && x.effort === 'medium');
    assert.equal(medium.count, 5, 'une demande présente aux deux endroits ne compte qu’une fois');
    assert.equal(medium.medianSec, 300);
    assert.equal(medium.few, false);
    await writeJson('runs.json', before);
    await fs.rm(path.join(dataDir, 'archives', 'runs-2026-11.jsonl'));
    stats.resetStatsCacheForTests();
  });

  it('une demande lancée garde son effort dans l’historique', async () => {
    const res = await post('/api/run/mission', { prompt: 'Question', agent: 'agy', nodeId: 'local', effort: 'high', dryRun: true });
    assert.equal(res.status, 202);
    assert.equal(res.body.entries[0].effort, 'high');
  });
});

describe('A3 : accueil « Reprendre »', () => {
  const base = (id, extra = {}) => ({
    id, title: `Fil ${id}`, status: 'idle', createdAt: '2026-12-09T10:00:00.000Z', updatedAt: new Date().toISOString(), projectId: '',
    timeoutSec: 0, context: '', attachments: null, attachNames: { a: 'nexus-att-0123456789abcdef' },
    participants: { a: { agent: 'agy', nodeId: 'local', nodeName: 'Ce PC', model: '', effort: 'medium', cwd: '' } },
    sessions: { a: { id: 'conv', started: true } }, auto: { active: false, remaining: 0, used: 0 }, currentRunId: '', currentTarget: '', lastNote: '',
    seenAt: '2026-12-09T12:00:00.000Z',
    messages: [
      { id: 'msg-1', author: 'user', target: 'a', text: 'Question', at: '2026-12-09T10:00:00.000Z' },
      { id: 'msg-2', author: 'a', text: 'R'.repeat(40000), status: 'success', at: '2026-12-09T11:00:00.000Z' },
    ],
    ...extra,
  });

  before(async () => {
    const recent = new Date().toISOString();
    const old = new Date(Date.now() - 30 * 24 * 3600 * 1000).toISOString();
    await writeJson('threads.json', [
      base('thread-lu-000001', { projectId: PROJECT }),
      base('thread-nonlu-000002', { projectId: PROJECT, messages: [{ id: 'm1', author: 'user', text: 'Q', at: '2026-12-09T10:00:00.000Z' }, { id: 'm2', author: 'a', text: 'R'.repeat(40000), status: 'success', at: recent }] }),
      base('thread-coupe-000003', { status: 'waiting_human', partial: { slot: 'a', messageId: 'msg-2' }, lastNote: 'Réponse coupée par le délai' }),
      base('thread-attente-000004', { status: 'waiting_human', lastNote: 'Les IA attendent ta décision ([BESOIN_HUMAIN]).' }),
      base('thread-vieux-000005', { status: 'waiting_human', updatedAt: old, lastNote: 'Vieille attente' }),
      base('thread-drive-000006', {
        status: 'running', drive: { slot: 'a', tag: 'T1', answerName: 'reponse-T1', folder: 'essai', startedAt: recent },
        participants: { a: { agent: 'gdrive', nodeId: 'gdrive', nodeName: 'Google Drive', model: '', effort: '', cwd: '' }, b: { agent: 'claude', nodeId: 'local', nodeName: 'Ce PC', model: '', effort: 'medium', cwd: '' } },
        sessions: { a: { id: '', started: false }, b: { id: 'x', started: false } },
      }),
      base('thread-encours-000007', { status: 'running', currentRunId: 'thread-run-live', currentTarget: 'a', projectId: PROJECT }),
    ]);
    await writeJson('runs.json', [
      { id: 'thread-run-live', kind: 'thread', threadId: 'thread-encours-000007', title: 'Fil · Fil thread-encours-000007 · Gemini', createdAt: recent, status: 'running', dryRun: false, entries: [{ slot: 'A', agent: 'agy', effort: 'medium', label: 'AGY (Ce PC) · modèle par défaut (medium)', status: 'running', stdout: '' }] },
      ...[100, 120, 140, 160, 180, 200].map((s, i) => run(`h-${i}`, 'agy', 'medium', s)),
    ]);
    stats.resetStatsCacheForTests();
    await fetch(`${baseUrl}/api/projects/${PROJECT}/state`, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ etat: '## Où on en est\nVague 3 à l’essai.\nTout va bien.\n\n## Prochaines étapes\nVague 4 : la file d’attente.' }) });
  });

  it('GET /api/home : ce qui t’attend, dans l’ordre, sans les vieilles attentes', async () => {
    const res = await apiJson('/api/home');
    assert.equal(res.status, 200);
    const types = res.body.attend.map((x) => `${x.type}:${x.threadId}`);
    assert.deepEqual(types, ['drive:thread-drive-000006', 'partielle:thread-coupe-000003', 'reponse:thread-nonlu-000002', 'attente:thread-attente-000004']);
    const rep = res.body.attend.find((x) => x.type === 'reponse');
    assert.equal(rep.detail, 'Gemini a répondu');
    assert.equal(rep.projectId, PROJECT);
    assert.match(res.body.attend.find((x) => x.type === 'attente').detail, /attendent ta décision/);
  });

  it('« Ignorer » : la conversation quitte « Ce qui t’attend », reste dans la liste, et revient si elle bouge', async () => {
    const types = async () => (await apiJson('/api/home')).body.attend.map((x) => `${x.type}:${x.threadId}`);
    assert.deepEqual((await post('/api/threads/thread-attente-000004/ignorer', {})).body, { id: 'thread-attente-000004', ignored: true });
    assert.equal((await post('/api/threads/thread-coupe-000003/ignorer', {})).status, 200);
    assert.deepEqual(await types(), ['drive:thread-drive-000006', 'reponse:thread-nonlu-000002']);
    const row = (await apiJson('/api/threads')).body.find((t) => t.id === 'thread-attente-000004');
    assert.equal(row.ignored, true);
    assert.equal(row.status, 'waiting_human', 'rien d’autre ne change dans la conversation');
    // Annuler : elle revient.
    await post('/api/threads/thread-coupe-000003/ignorer', { ignorer: false });
    assert.deepEqual(await types(), ['drive:thread-drive-000006', 'partielle:thread-coupe-000003', 'reponse:thread-nonlu-000002']);
    // Quelque chose bouge dans une conversation ignorée (date de mise à jour plus récente) : elle est rappelée de nouveau.
    const list = await lireFils(dataDir);
    list.find((t) => t.id === 'thread-attente-000004').updatedAt = new Date(Date.now() + 5000).toISOString();
    await ecrireFils(dataDir, list);
    assert.deepEqual(await types(), ['drive:thread-drive-000006', 'partielle:thread-coupe-000003', 'reponse:thread-nonlu-000002', 'attente:thread-attente-000004']);
    assert.equal((await post('/api/threads/thread-inconnu-999999/ignorer', {})).status, 404);
  });

  it('GET /api/home : ce qui tourne, avec la durée habituelle', async () => {
    const res = await apiJson('/api/home');
    assert.equal(res.body.enCours.length, 1);
    const live = res.body.enCours[0];
    assert.equal(live.threadId, 'thread-encours-000007');
    assert.equal(live.title, 'Fil thread-encours-000007', 'le titre de la conversation, pas celui de la demande');
    assert.equal(live.projectId, PROJECT);
    assert.equal(live.agent, 'agy');
    assert.equal(live.effort, 'medium');
    assert.deepEqual(live.typicalSec, [150, 200]);
  });

  it('GET /api/home : les projets avec leur état en deux parties', async () => {
    const res = await apiJson('/api/home');
    const p = res.body.projets.find((x) => x.id === PROJECT);
    assert.equal(p.etat, 'Vague 3 à l’essai. Tout va bien.');
    assert.equal(p.prochaine, 'Vague 4 : la file d’attente.');
    assert.equal(p.filsActifs, 3);
    assert.equal(p.contexte.files, 2);
    assert.equal(res.body.projets[0].id, PROJECT, 'le projet qui bouge est en premier');
    const vide = res.body.projets.find((x) => x.id === 'proj-vide-0004');
    assert.equal(vide.etat, '');
    assert.equal(vide.readOnly, true);
  });

  it('GET /api/home reste léger : aucun texte de réponse', async () => {
    const res = await fetch(`${baseUrl}/api/home`);
    const text = await res.text();
    assert.ok(text.length < 30 * 1024, `${text.length} octets`);
    assert.ok(!text.includes('RRRRRRRRRR'));
  });

  it('ouvrir un fil dans la page (« ?vu=1 ») le marque lu ; une lecture par l’API ne le fait pas', async () => {
    await apiJson('/api/threads/thread-nonlu-000002');
    assert.ok((await apiJson('/api/home')).body.attend.some((x) => x.threadId === 'thread-nonlu-000002'), 'toujours à lire');
    const seen = await apiJson('/api/threads/thread-nonlu-000002?vu=1');
    assert.equal(seen.status, 200);
    assert.equal(seen.body.messages.length, 2);
    assert.ok(seen.body.seenAt > '2026-12-09T12:00:00.000Z');
    assert.ok(!(await apiJson('/api/home')).body.attend.some((x) => x.threadId === 'thread-nonlu-000002'));
    assert.equal((await apiJson('/api/threads/thread-inconnu-999999?vu=1')).status, 404);
  });

  it('au démarrage, les fils d’avant la vague 3 (sans « seenAt ») sont considérés comme lus', async () => {
    const list = await readJson('threads.json');
    delete list.find((x) => x.id === 'thread-lu-000001').seenAt;
    await writeJson('threads.json', list);
    assert.ok((await apiJson('/api/home')).body.attend.some((x) => x.threadId === 'thread-lu-000001'), 'sans date de lecture : à lire');
    await threads.recoverThreads();
    assert.ok(!(await apiJson('/api/home')).body.attend.some((x) => x.threadId === 'thread-lu-000001'));
  });
});

describe('Contrôles avant envoi', () => {
  const check = (body) => post('/api/demande/controle', body);

  it('tout est bon : rien n’est lancé, aucun fil créé', async () => {
    const n = (await readJson('threads.json')).length;
    const c = calls.length;
    const res = await check({ text: 'Une demande simple.', participants: { a: { agent: 'claude', nodeId: 'local' } } });
    assert.equal(res.status, 200);
    assert.equal(res.body.ok, true);
    assert.equal(res.body.attention, false);
    assert.deepEqual(res.body.checks.map((x) => x.id), ['longueur', 'machine']);
    assert.equal(res.body.checks[0].detail, 'bonne (19 caractères)');
    assert.equal((await readJson('threads.json')).length, n);
    assert.equal(calls.length, c);
  });

  it('bloque une demande vide, trop longue, ou une machine inconnue', async () => {
    let res = await check({ text: '  ', participants: ONE });
    assert.equal(res.body.ok, false);
    assert.equal(res.body.checks[0].etat, 'bloquant');
    res = await check({ text: 'x'.repeat(60001), participants: ONE });
    assert.equal(res.body.ok, false);
    res = await check({ text: 'x', participants: { a: { agent: 'agy', nodeId: 'node-absent' } } });
    assert.equal(res.body.ok, false);
    assert.equal(res.body.checks.find((x) => x.id === 'machine').etat, 'bloquant');
    res = await check({ text: 'x', projectId: 'proj-inconnu', participants: ONE });
    assert.equal(res.body.ok, false);
  });

  it('prévient pour un fichier de contexte introuvable, sans bloquer', async () => {
    const res = await check({ text: 'Question', projectId: PROJECT, participants: ONE });
    assert.equal(res.body.ok, true);
    assert.equal(res.body.attention, true);
    const c = res.body.checks.find((x) => x.id === 'contexte');
    assert.equal(c.etat, 'attention');
    assert.match(c.detail, /introuvable : absent\.md/);
    const sans = await check({ text: 'Question', projectId: PROJECT, noProjectContext: true, participants: ONE });
    assert.ok(!sans.body.checks.some((x) => x.id === 'contexte'));
  });

  it('Gemini : quota et demandes en cours sont contrôlés', async () => {
    const res = await check({ text: 'Question', participants: ONE });
    const ids = res.body.checks.map((x) => x.id);
    assert.ok(ids.includes('quota') && ids.includes('file'));
    assert.equal(res.body.checks.find((x) => x.id === 'file').detail, 'elle part tout de suite');
    // Vague 4 : la file d'attente range les demandes. Une longue tourne déjà : la suivante attendra, sans alerte.
    const queue = await import('../server/queue.mjs');
    queue.resetQueueForTests();
    const first = await queue.acquire({ runId: 'mission-1-aaaaaa', agent: 'agy', effort: 'high' });
    const two = await check({ text: 'Question', participants: ONE });
    assert.equal(two.body.checks.find((x) => x.id === 'file').etat, 'ok');
    assert.match(two.body.checks.find((x) => x.id === 'file').detail, /attendra son tour \(la prochaine à partir\)/);
    // Une demande courte, elle, part tout de suite.
    const short = await check({ text: 'Question', participants: { a: { ...ONE.a, effort: 'low' } } });
    assert.equal(short.body.checks.find((x) => x.id === 'file').detail, 'elle part tout de suite');
    // File en pause (quota épuisé) : la page demande une confirmation.
    queue.pauseLane('agy', Date.now() + 3600000, 'quota');
    const paused = await check({ text: 'Question', participants: ONE });
    assert.equal(paused.body.checks.find((x) => x.id === 'file').etat, 'attention');
    assert.equal(paused.body.attention, true);
    assert.equal(paused.body.ok, true);
    first.release();
    queue.resetQueueForTests();
  });
});
