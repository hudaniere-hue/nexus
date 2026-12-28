import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

let root, store, runner, threads, threadStore, artifacts;
const uuid = '11111111-2222-4333-8444-555555555555';
const ref = '0123456789abcdef';
const answer = 'Voici 🪐\n[TERMINE]';
const html = '  <h1>Été & automne</h1>\r\n<!-- 🦊 -->\n[SUITE_IA]  \r\n';
const now = '2026-07-14T12:00:00.000Z';
const file = (name, text) => ({ name, size: Buffer.byteLength(text), text });

before(async () => {
  root = await fs.mkdtemp(path.join(os.tmpdir(), 'nexus-sources-'));
  Object.assign(process.env, {
    HOME: root, USERPROFILE: root, NEXUS_DATA_DIR: path.join(root, 'essai'), NEXUS_PORT: '48761',
    NEXUS_NO_DRIVE_WATCH: '1', NEXUS_NO_DOT: '1', NEXUS_NO_VEILLEUR: '1', NEXUS_NO_QUOTA: '1',
  });
  assert.equal(os.homedir(), root);
  store = await import('../server/store.mjs');
  runner = await import('../server/runner.mjs');
  threads = await import('../server/threads.mjs');
  threadStore = await import('../server/thread-store.mjs');
  artifacts = await import('../server/artifacts.mjs');
});

after(async () => {
  if (root) await fs.rm(root, { recursive: true, force: true });
});

function fakeSpec(data, remote = false) {
  return {
    nodeId: remote ? 'pc' : 'local', agent: 'agy', artifactRef: ref, threadSession: {},
    cwd: root, bin: process.execPath, args: ['-e', 'process.stdout.write(' + JSON.stringify(data) + ')'],
    encodedOutput: remote, displayCommand: 'node (simulation)',
  };
}

function thread(id, extra = {}) {
  return {
    id, title: 'Fil d’essai', createdAt: now, updatedAt: now, seenAt: now,
    status: 'running', currentTarget: 'b', projectId: 'exemple', messages: [],
    participants: { a: { agent: 'claude', nodeId: 'local' }, b: { agent: 'agy', nodeId: 'local' } },
    sessions: { a: { started: false }, b: { started: false } },
    auto: { active: false, remaining: 0, used: 0 }, ...extra,
  };
}

test('capture locale et flux NXA simulé par deux processus Node, sans autre lecture ni duplication', async () => {
  const brain = path.join(root, '.gemini', 'antigravity-cli', 'brain', uuid);
  await fs.mkdir(path.join(brain, '.system_generated', 'logs'), { recursive: true });
  await fs.writeFile(path.join(brain, '.system_generated', 'logs', 'transcript.jsonl'), artifacts.artifactMarker(ref));
  await fs.writeFile(path.join(brain, 'plan.html'), html);
  await fs.writeFile(path.join(brain, 'ancien.txt'), 'HORS TOUR');
  await fs.utimes(path.join(brain, 'ancien.txt'), new Date(0), new Date(0));
  await fs.writeFile(path.join(brain, 'credentials.json'), 'CONFIDENTIEL');
  const local = await runner.startFakeRunForTests({ id: 'local-1' }, fakeSpec(answer));
  const result = await local.finished;
  const entry = result.entries[0];
  assert.equal(entry.conversationId, uuid);
  assert.equal(entry.stdout.slice(0, entry.answerEnd), answer);
  assert.doesNotMatch(entry.stdout, /HORS TOUR|CONFIDENTIEL|transcript/);
  assert.match(entry.stdout, /=== FICHIERS CRÉÉS PAR GEMINI ===/);
  assert.equal(entry.artifacts.length, 1);
  const [a] = entry.artifacts;
  assert.equal(entry.stdout.slice(a.start, a.end), html);
  assert.equal(JSON.stringify(result).split('automne').length, 2);
  assert.deepEqual((await store.getRunById('local-1')).entries[0], entry);
  const encode = (s) => Buffer.from(s).toString('base64');
  const encoded = [
    'NXO:' + encode(answer), 'NXC:' + uuid, 'NXA:invalide',
    'NXA:' + encode(JSON.stringify({ dir: 'PC', ...file('plan.html', html) })),
    'NXA:' + encode(JSON.stringify(file('../prive.md', 'HORS DOSSIER'))),
  ].join('\r\n');
  const spec = fakeSpec(encoded, true);
  // Une trame hors limite découpée en plusieurs paquets ne doit pas faire perdre la suivante.
  spec.args[1] = 'process.stdout.write("NXA:" + "x".repeat(1800000) + "\\n");' + spec.args[1];
  const remote = await runner.executeSpecForTests('pc-1', spec);
  assert.equal(remote.conversationId, uuid);
  assert.equal(remote.stdout.slice(0, remote.answerEnd), answer);
  assert.equal(remote.artifacts.length, 1);
  const [b] = remote.artifacts;
  assert.notEqual(a.id, b.id);
  assert.equal(remote.stdout.slice(b.start, b.end), html);
  assert.doesNotMatch(remote.stdout, /HORS DOSSIER/);
  await threadStore.addThread(thread('fil-1'));
  await threads.recordTurnResult('fil-1', 'b', 'plan', { ...result, messageId: 'msg-1' });
  const message = (await threads.getThread('fil-1')).messages.at(-1);
  assert.deepEqual(message.artifacts, [a]);
  assert.equal(message.id, 'msg-1');
  assert.equal(message.runId, result.id);
  assert.equal(message.text.slice(a.start, a.end), html);
  assert.equal(message.signal, 'TERMINE', 'le contenu du fichier ne pilote pas le fil');
  assert.doesNotMatch(JSON.stringify(await threadStore.readIndex()), /automne|plan\.html/);
});

test('bornes par fichier, cumul, nombre, confidentialité et identifiants par slot', () => {
  const { artifactOutput, ARTIFACT_MAX_FILE_BYTES: max, ARTIFACT_MAX_FILES: count } = artifacts;
  const output = (files, slot = 'A') => artifactOutput('', { dir: 'origine', files }, 'duel-123', slot);
  const source = file('un.md', 'Contenu');
  const first = output([source, source]);
  assert.equal(first.answerEnd, 0);
  assert.equal(first.artifacts.length, 1);
  assert.equal(first.artifacts[0].id, output([source]).artifacts[0].id);
  assert.notEqual(first.artifacts[0].id, output([source], 'B').artifacts[0].id);
  const invalid = output([
    file('C:\\absolu.md', 'hors'), file('a/../b.txt', 'hors'), file('.system_generated/a.md', 'hors'),
    file('.env', 'hors'), file('oauth_creds.json', 'hors'), file('mot.txt', 'hors\0'),
    file('photo.png', 'hors'), { name: 'faux.md', size: 1, text: 'é'.repeat(max) },
    file('vide.md', '    '), source,
  ]);
  assert.doesNotMatch(invalid.stdout, /hors|ééé/);
  assert.deepEqual(invalid.artifacts.map(f => f.name), ['un.md']);
  const many = output(Array.from({ length: count + 2 }, (_, i) => file(`page-${i}.svg`, 'image')));
  assert.equal(many.artifacts.length, count);
  const big = output(Array.from({ length: 4 }, (_, i) => file(`page-${i}.txt`, 'x'.repeat(max))));
  assert.equal(big.artifacts.length, 3);
  assert.match(big.stdout, /fichier non affiché/);
  assert.equal(artifacts.formatArtifacts(null), '');
});

test('redémarrage entre run et fil, une seule réponse et aucun tour automatique', async () => {
  let launched = 0;
  threads.setNextTurnLauncherForTests(() => { launched++; });
  const run = {
    id: 'thread-run-repris', kind: 'thread', threadId: 'fil-repris', threadSlot: 'b', threadMode: 'ask',
    messageId: 'msg-repris', projectId: 'exemple', status: 'success', finishedAt: now,
    entries: [{ slot: 'A', agent: 'agy', status: 'success', conversationId: uuid,
      ...artifacts.artifactOutput('[SUITE_IA]', { files: [file('plan.html', html)] }, 'thread-run-repris', 'A') }],
  };
  await store.appendOrUpdateRun(run);
  for (const id of [run.threadId, 'fil-sans-lien']) {
    await threadStore.addThread(thread(id, { currentRunId: run.id, auto: { active: true, used: 1, remaining: 3 } }));
  }
  assert.equal(await threads.recoverThreads(), 2);
  assert.equal(await threads.recoverThreads(), 0);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(launched, 0);
  const saved = await threads.getThread(run.threadId);
  assert.equal(saved.auto.active, false);
  assert.equal(saved.currentRunId, '');
  assert.equal(saved.messages.length, 1);
  assert.equal(saved.messages[0].id, run.messageId);
  assert.equal(saved.messages[0].at, now);
  assert.deepEqual(saved.messages[0].artifacts, run.entries[0].artifacts);
  assert.equal((await threads.getThread('fil-sans-lien')).messages.length, 0);
});

test('réaffectation du projet ou de sa machine, ni édition ni commandes dans l’ancien dossier', async t => {
  const id = 'ancien-fil';
  const p = { agent: 'claude', nodeId: 'local', cwd: path.join(root, 'ancien') };
  await threadStore.addThread(thread(id, { status: 'idle', participants: { a: p }, noProjectContext: true }));
  await store.saveNodes([{ id: 'local', name: 'Essai', type: 'local', agents: ['claude'] }]);
  const calls = [];
  threads.setMissionStarterForTests(async args => { calls.push(args); return { id: 'essai' }; });
  t.after(() => threads.setMissionStarterForTests(null));
  for (const projects of [[], [{ id: 'exemple', path: path.join(root, 'nouveau') }], [{ id: 'exemple', path: p.cwd, nodeId: 'autre' }]]) {
    await store.saveProjects(projects);
    for (const request of [{ mode: 'accept-edits', confirmEdit: true }, { askPermissions: true }]) {
      await assert.rejects(threads.runTurn(id, { target: 'a', text: 'Action', ...request }), { statusCode: 409 });
    }
  }
  assert.equal(calls.length, 0);
  assert.equal((await threads.getThread(id)).messages.length, 0);
  await store.saveProjects([{ id: 'exemple', path: p.cwd }]);
  await threads.runTurn(id, { target: 'a', text: 'Action', mode: 'accept-edits', confirmEdit: true });
  assert.equal(calls[0].cwd, p.cwd);
  assert.equal(calls[0].threadSlot, 'a');
  await calls[0].onFinished({ id: 'essai', entries: [{ status: 'success', stdout: 'Fin' }] });
  // Réaffectation alors qu'un tour autorisé était dans la file. Le nœud factice ne doit pas démarrer.
  await threadStore.updateThread(id, fil => { fil.projectId = 'nouveau'; });
  await assert.rejects(runner.executeSpecForTests('attente', {
    ...fakeSpec('Aucune exécution'), agent: 'claude', artifactRef: '',
    threadWrite: { projectId: 'exemple', threadId: id, threadSlot: 'a', cwd: p.cwd },
  }), /destination de ce tour a changé/);
});

test('historique HTTP sur boucle locale, 41e résultat, archive, dernière ligne, 404 et export', async t => {
  const { createNexusServer } = await import('../server/index.mjs');
  const server = await createNexusServer();
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(async () => {
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
    await server.notesClosed;
  });
  const base = `http://127.0.0.1:${server.address().port}/api/runs/`;
  const runs = Array.from({ length: store.MAX_RUNS + 2 }, (_, i) => ({
    id: `run-${i}`, kind: 'mission', title: 'Essai ' + i, status: 'success', createdAt: now,
    entries: [{ slot: 'A', status: 'success', stdout: 'Réponse ' + i }],
  }));
  await store.saveRuns(runs);
  assert.equal((await (await fetch(base + 'run-40')).json()).id, 'run-40');
  const old = runs.at(-1);
  await store.appendArchive('runs', [{ ...old, title: 'Dernière copie' }]);
  const archive = path.join(process.env.NEXUS_DATA_DIR, 'archives', 'runs-2026-07.jsonl');
  await fs.appendFile(archive, `{"id":"${old.id}",\n`);
  const result = await (await fetch(base + old.id)).json();
  assert.equal(result.title, 'Dernière copie');
  assert.equal(result.entries[0].stdout, old.entries[0].stdout);
  assert.ok(result.archivedAt);
  const res = await fetch(base + old.id + '/export', { method: 'POST', headers: { 'Content-Type': 'application/json' } });
  assert.equal(res.status, 201);
  assert.equal((await fetch(base + 'run-inconnu')).status, 404);
  await assert.rejects(store.getRunById('../autre'), { statusCode: 400 });
});
