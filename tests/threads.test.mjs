import assert from 'node:assert/strict';
import { ecrireFils, lireFils } from './aide-fils.mjs';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';

let tempRoot;
let dataDir;
let projDir;
let server;
let baseUrl;
let threads;
let buildCommandSpec;

const UUID = '11111111-2222-4333-8444-555555555555';

function seedThread(overrides = {}) {
  return {
    id: 'thread-1-aaaaaa',
    title: 'Essai',
    status: 'idle',
    createdAt: '2026-12-04T10:00:00.000Z',
    updatedAt: '2026-12-04T10:00:00.000Z',
    projectId: '',
    timeoutSec: 60,
    context: '',
    attachments: null,
    attachNames: { a: 'nexus-att-0123456789abcdef', b: 'nexus-att-fedcba9876543210' },
    participants: {
      a: { agent: 'agy', nodeId: 'local', nodeName: 'Ce PC', model: '', effort: 'low', cwd: '' },
      b: { agent: 'claude', nodeId: 'local', nodeName: 'Ce PC', model: '', effort: 'low', cwd: '' },
    },
    sessions: { a: { id: '', started: false }, b: { id: UUID, started: false } },
    auto: { active: false, remaining: 0, used: 0 },
    currentRunId: '',
    currentTarget: '',
    lastNote: '',
    messages: [],
    ...overrides,
  };
}

async function writeThreads(list) {
  await ecrireFils(dataDir, list);
}
async function readThreadsFile() {
  return lireFils(dataDir);
}

async function apiJson(route, options = {}) {
  const res = await fetch(`${baseUrl}${route}`, {
    headers: { 'Content-Type': 'application/json', ...(options.headers || {}) },
    ...options,
  });
  return { status: res.status, body: await res.json().catch(() => ({})) };
}

before(async () => {
  tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'nexus-fils-'));
  dataDir = path.join(tempRoot, 'data');
  projDir = path.join(tempRoot, 'projet');
  await fs.mkdir(dataDir, { recursive: true });
  await fs.mkdir(projDir, { recursive: true });
  process.env.NEXUS_DATA_DIR = dataDir;
  await fs.writeFile(path.join(dataDir, 'nodes.json'), JSON.stringify([
    { id: 'local', name: 'Ce PC', type: 'local', remoteOs: 'windows', defaultCwd: '', agents: ['agy', 'claude'], lastCheck: null },
    { id: 'node-linux', name: 'Serveur', type: 'ssh', sshAlias: 'srv', remoteOs: 'linux', defaultCwd: '', agents: ['agy', 'claude'], lastCheck: null },
    { id: 'node-portable', name: 'Portable', type: 'ssh', sshAlias: 'portable', remoteOs: 'windows', defaultCwd: 'C:\\Users\\x\\NEXUS', agents: ['agy'], lastCheck: null },
  ]), 'utf8');
  await fs.writeFile(path.join(dataDir, 'projects.json'), JSON.stringify([
    { id: 'proj-libre', name: 'Libre', path: projDir, nodeId: 'local', tag: 'Projet' },
    { id: 'proj-verrou', name: 'Verrouillé', path: projDir, nodeId: 'local', tag: 'Projet', editPolicy: 'none' },
  ]), 'utf8');
  threads = await import('../server/threads.mjs');
  ({ buildCommandSpec } = await import('../server/runner.mjs'));
  const { createNexusServer } = await import('../server/index.mjs');
  server = await createNexusServer();
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  baseUrl = `http://127.0.0.1:${server.address().port}`;
});

after(async () => {
  if (server) await new Promise((resolve) => server.close(resolve));
  if (tempRoot) await fs.rm(tempRoot, { recursive: true, force: true });
});

describe('Vague 5 : fils', () => {
  it('parseSignal : balise des 2 dernières lignes, variantes tolérées', () => {
    const { parseSignal } = threads;
    assert.equal(parseSignal('Réponse.\n\n[SUITE_IA]'), 'SUITE_IA');
    assert.equal(parseSignal('Réponse.\n[ besoin humain ]\n'), 'BESOIN_HUMAIN');
    assert.equal(parseSignal('Fini.\n[TERMINÉ]'), 'TERMINE');
    assert.equal(parseSignal('[TERMINE]\nligne 2\nligne 3'), '');
    assert.equal(parseSignal('Pas de balise.'), '');
  });

  it('buildTurnPrompt : en-tête au premier tour, messages depuis le dernier tour, consigne auto', () => {
    const t = seedThread({
      messages: [
        { author: 'user', text: 'Question initiale' },
        { author: 'a', text: 'Réponse de Gemini' },
        { author: 'user', text: 'Précision' },
      ],
    });
    const forB = threads.buildTurnPrompt(t, 'b', { auto: true });
    assert.match(forB, /^\[Fil NEXUS « Essai »\]/);
    assert.match(forB, /Message de l’utilisateur ---\nQuestion initiale/);
    assert.match(forB, /Réponse de Gemini \(Ce PC\) ---\nRéponse de Gemini/);
    assert.match(forB, /\[SUITE_IA\]/);
    t.sessions.a.started = true;
    const forA = threads.buildTurnPrompt(t, 'a');
    assert.ok(forA.startsWith('[Fil NEXUS « Essai » : suite de la discussion]'));
    assert.doesNotMatch(forA, /Tu participes|Question initiale|SUITE_IA/);
    assert.match(forA, /Précision/);
    // Réponse trop longue : tronquée avant d'être transmise
    t.messages.push({ author: 'b', text: 'x'.repeat(threads.HANDOFF_MAX_CHARS + 500) });
    t.sessions.a.started = true;
    assert.match(threads.buildTurnPrompt(t, 'a'), /tronquée par NEXUS : 500 caractères/);
    // Rien de nouveau pour b
    assert.equal(threads.buildTurnPrompt(t, 'b'), '');
  });

  it('buildCommandSpec : reprise de session (Claude --session-id / --resume, Gemini --conversation)', () => {
    const local = { id: 'local', name: 'Ce PC', type: 'local', agents: ['agy', 'claude'] };
    const c1 = buildCommandSpec({ agent: 'claude', node: local, prompt: 'x', threadSession: { id: UUID, resume: false } });
    assert.deepEqual(c1.args.slice(c1.args.indexOf('--session-id'), c1.args.indexOf('--session-id') + 2), ['--session-id', UUID]);
    const c2 = buildCommandSpec({ agent: 'claude', node: local, prompt: 'x', threadSession: { id: UUID, resume: true } });
    assert.ok(c2.args.includes('--resume') && !c2.args.includes('--session-id'));
    const g1 = buildCommandSpec({ agent: 'agy', node: local, prompt: 'x', threadSession: { id: '', resume: false } });
    assert.ok(g1.artifactRef, 'référence ajoutée pour retrouver la conversation');
    assert.ok(!g1.args.includes('--conversation'));
    const g2 = buildCommandSpec({ agent: 'agy', node: local, prompt: 'x', threadSession: { id: UUID, resume: true } });
    assert.equal(g2.args[g2.args.indexOf('--conversation') + 1], UUID);
    // Question qui commence par des tirets : jamais lue comme une option (bug du 04/12)
    const dash = buildCommandSpec({ agent: 'claude', node: local, prompt: '--- Réponse de Gemini ---', threadSession: { id: UUID, resume: true } });
    assert.deepEqual(dash.args.slice(-2), ['--', '--- Réponse de Gemini ---']);
    const dashG = buildCommandSpec({ agent: 'agy', node: local, prompt: '--- x', mode: 'accept-edits' });
    assert.ok(dashG.args[0].startsWith('--print=--- x'));
    assert.throws(() => buildCommandSpec({ agent: 'agy', node: local, prompt: 'x', threadSession: { id: 'pas-un-uuid', resume: true } }), /invalide/);
    assert.throws(() => buildCommandSpec({ agent: 'agy', node: local, prompt: 'x', threadSession: { id: '', resume: true } }), /inconnu/);
    const linux = { id: 'l', name: 'L', type: 'ssh', sshAlias: 'srv', remoteOs: 'linux', agents: ['agy'] };
    assert.throws(() => buildCommandSpec({ agent: 'agy', node: linux, prompt: 'x', threadSession: { id: '', resume: false } }), /Fils : pris en charge/);
    const portable = { id: 'p', name: 'P', type: 'ssh', sshAlias: 'portable', remoteOs: 'windows', agents: ['agy'], defaultCwd: '' };
    const r = buildCommandSpec({ agent: 'agy', node: portable, prompt: 'x', threadSession: { id: UUID, resume: true } });
    const script = Buffer.from(r.upload.text.split('\n')[0], 'base64').toString('utf8');
    assert.match(script, new RegExp(`conversation = '${UUID}'`));
    assert.match(script, /NXC:/);
  });

  it('POST /api/threads refuse une IA non prise en charge ou un message vide', async () => {
    const base = { text: 'Bonjour', participants: { a: { agent: 'agy', nodeId: 'local' }, b: { agent: 'claude', nodeId: 'local' } } };
    let r = await apiJson('/api/threads', { method: 'POST', body: JSON.stringify({ ...base, participants: { a: { agent: 'claude', nodeId: 'node-portable' }, b: base.participants.b } }) });
    assert.equal(r.status, 400);
    r = await apiJson('/api/threads', { method: 'POST', body: JSON.stringify({ ...base, participants: { a: { agent: 'agy', nodeId: 'node-linux' }, b: base.participants.b } }) });
    assert.equal(r.status, 400);
    assert.match(r.body.error, /Fils : pris en charge/);
    r = await apiJson('/api/threads', { method: 'POST', body: JSON.stringify({ ...base, text: '  ' }) });
    assert.equal(r.status, 400);
  });

  it('porte d’édition : confirmation, jamais en automatique, projet « aucune », dossier connu', async () => {
    await writeThreads([seedThread({ projectId: 'proj-verrou' })]);
    const turn = (body) => apiJson('/api/threads/thread-1-aaaaaa/turn', { method: 'POST', body: JSON.stringify({ target: 'b', text: 'Modifie', ...body }) });
    let r = await turn({ mode: 'accept-edits' });
    assert.equal(r.status, 400);
    assert.match(r.body.error, /confirmation/);
    r = await turn({ mode: 'accept-edits', confirmEdit: true });
    assert.equal(r.status, 403);
    assert.match(r.body.error, /édition : aucune/);
    await writeThreads([seedThread({ projectId: 'proj-libre' })]);
    r = await turn({ mode: 'accept-edits', confirmEdit: true, autoTurns: 3 });
    assert.equal(r.status, 400);
    assert.match(r.body.error, /échange automatique/);
    r = await turn({ mode: 'accept-edits', confirmEdit: true });
    assert.equal(r.status, 400, 'pas de dossier connu pour Claude sans projet sur sa machine');
    assert.match(r.body.error, /choisis à la création du fil un projet/);
    // Aucun message enregistré par une demande refusée
    assert.equal((await readThreadsFile())[0].messages.length, 0);
  });

  it('un seul tour à la fois ; rien à transmettre sans message', async () => {
    await writeThreads([seedThread({ status: 'running' })]);
    let r = await apiJson('/api/threads/thread-1-aaaaaa/turn', { method: 'POST', body: JSON.stringify({ target: 'a', text: 'x' }) });
    assert.equal(r.status, 409);
    await writeThreads([seedThread()]);
    r = await apiJson('/api/threads/thread-1-aaaaaa/turn', { method: 'POST', body: JSON.stringify({ target: 'a' }) });
    assert.equal(r.status, 400);
    assert.match(r.body.error, /Rien de nouveau/);
  });

  it('fin de tour : session retenue, échange automatique enchaîné puis mis en pause', async () => {
    const launched = [];
    threads.setNextTurnLauncherForTests((id, target) => { launched.push(target); });
    await writeThreads([seedThread({ status: 'running', auto: { active: true, remaining: 2, used: 0 }, messages: [{ author: 'user', text: 'Go' }] })]);
    await threads.recordTurnResult('thread-1-aaaaaa', 'a', 'plan', { id: 'run-1', entries: [{ status: 'success', exitCode: 0, stdout: 'Avis A\n[SUITE_IA]', conversationId: UUID }] });
    await new Promise((r) => setImmediate(r));
    let t = (await readThreadsFile())[0];
    assert.deepEqual(t.sessions.a, { id: UUID, started: true });
    assert.equal(t.status, 'idle');
    assert.deepEqual(launched, ['b']);
    assert.equal(t.messages.at(-1).signal, 'SUITE_IA');
    // Tour suivant : plafond atteint malgré [SUITE_IA] → pause
    t.status = 'running';
    await writeThreads([t]);
    await threads.recordTurnResult('thread-1-aaaaaa', 'b', 'plan', { id: 'run-2', entries: [{ status: 'success', exitCode: 0, stdout: 'Avis B\n[SUITE_IA]', conversationId: UUID }] });
    t = (await readThreadsFile())[0];
    assert.equal(t.status, 'waiting_human');
    assert.equal(t.auto.active, false);
    assert.match(t.lastNote, /Plafond/);
    assert.equal(t.sessions.b.started, true);
    assert.deepEqual(launched, ['b']);
    // [BESOIN_HUMAIN] et [TERMINE]
    for (const [stdout, status] of [['Question ?\n[BESOIN_HUMAIN]', 'waiting_human'], ['Fini.\n[TERMINE]', 'done'], ['Sans balise', 'waiting_human']]) {
      await writeThreads([seedThread({ status: 'running', auto: { active: true, remaining: 3, used: 0 } })]);
      await threads.recordTurnResult('thread-1-aaaaaa', 'a', 'plan', { id: 'r', entries: [{ status: 'success', exitCode: 0, stdout }] });
      assert.equal((await readThreadsFile())[0].status, status, stdout);
    }
    // Erreur (permission refusée…) : pause, session Gemini non retenue
    await writeThreads([seedThread({ status: 'running', auto: { active: true, remaining: 3, used: 0 } })]);
    await threads.recordTurnResult('thread-1-aaaaaa', 'a', 'plan', { id: 'r', entries: [{ status: 'error', exitCode: 0, stdout: '', stderr: 'permission refusée', conversationId: '' }] });
    t = (await readThreadsFile())[0];
    assert.equal(t.status, 'waiting_human');
    assert.equal(t.sessions.a.started, false);
    assert.match(t.messages.at(-1).text, /permission refusée/);
    // Arrêt
    await writeThreads([seedThread({ status: 'running' })]);
    await threads.recordTurnResult('thread-1-aaaaaa', 'a', 'plan', { id: 'r', entries: [{ status: 'cancelled', exitCode: -1, stdout: '' }] });
    assert.equal((await readThreadsFile())[0].status, 'stopped');
    assert.deepEqual(launched, ['b']);
  });

  it('redémarrage : un fil resté « en cours » repasse en attente ; stop et suppression', async () => {
    await writeThreads([seedThread({ status: 'running', auto: { active: true, remaining: 2, used: 1 }, currentRunId: 'thread-x' })]);
    assert.equal(await threads.recoverThreads(), 1);
    const t = (await readThreadsFile())[0];
    assert.equal(t.status, 'waiting_human');
    assert.equal(t.auto.active, false);
    assert.match(t.lastNote, /redémarré/);
    const list = await apiJson('/api/threads');
    assert.equal(list.status, 200);
    assert.equal(list.body[0].id, 'thread-1-aaaaaa');
    const stop = await apiJson('/api/threads/thread-1-aaaaaa/stop', { method: 'POST', body: '{}' });
    assert.equal(stop.status, 200);
    assert.equal(stop.body.thread.status, 'stopped');
    const del = await apiJson('/api/threads/thread-1-aaaaaa', { method: 'DELETE' });
    assert.equal(del.status, 200);
    assert.equal((await apiJson('/api/threads/thread-1-aaaaaa')).status, 404);
  });
});

import { clampTimeout, TIMEOUT_MAX_SEC } from '../server/limits.mjs';
describe('délai par tour (06/12)', () => {
  it('borné entre 15 s et 1 h, valeur par défaut si absent', () => {
    assert.equal(TIMEOUT_MAX_SEC, 3600);
    assert.equal(clampTimeout(5000, 300), 3600);
    assert.equal(clampTimeout(1800, 300), 1800);
    assert.equal(clampTimeout(1, 300), 15);
    assert.equal(clampTimeout(undefined, 300), 300);
    assert.equal(clampTimeout('1200', 300), 1200);
  });
});
