import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { readLastResponseFromSqlite, readThreadsFromSqlite } from '../server/t3-projections.mjs';

// Schéma synthétique limité aux colonnes du lecteur. Aucun serveur, historique ou binaire T3.
function fixture(t, legacy = false) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'atelier-projections-'));
  const env = { NEXUS_DATA_DIR: path.join(root, 'donnees'), NEXUS_PORT: '54682', T3CODE_HOME: path.join(root, 'atelier') };
  const saved = new Map(Object.keys(env).map(key => [key, process.env[key]]));
  Object.assign(process.env, env);
  const dbPath = path.join(env.T3CODE_HOME, 'userdata', 'statev2.sqlite');
  fs.mkdirSync(path.dirname(dbPath), { recursive: true });
  const db = new DatabaseSync(dbPath);
  t.after(() => {
    db.close();
    for (const [key, value] of saved) {
      if (value == null) delete process.env[key];
      else process.env[key] = value;
    }
    fs.rmSync(root, { recursive: true, force: true });
  });
  const target = { threadId: 'fil', projectId: 'projet', dossier: path.join(root, 'projet'), environmentId: 'local' };
  db.exec(`
    CREATE TABLE projection_projects (project_id TEXT, title TEXT, workspace_root TEXT, deleted_at TEXT);
    CREATE TABLE orchestration_v2_projection_threads
      (thread_id TEXT, project_id TEXT, payload_json TEXT, deleted_at TEXT, archived_at TEXT);
    CREATE TABLE orchestration_v2_projection_runs (thread_id TEXT, run_id TEXT, status TEXT, ordinal INTEGER);
    CREATE TABLE orchestration_v2_projection_runtime_requests (thread_id TEXT, status TEXT, resolved_at TEXT);
  `);
  if (!legacy) db.exec(`
    ALTER TABLE orchestration_v2_projection_runs ADD COLUMN payload_json TEXT DEFAULT '{}';
    ALTER TABLE orchestration_v2_projection_runs ADD COLUMN completed_at TEXT;
    ALTER TABLE orchestration_v2_projection_runtime_requests ADD COLUMN kind TEXT;
    ALTER TABLE orchestration_v2_projection_runtime_requests ADD COLUMN created_at TEXT;
    CREATE TABLE orchestration_v2_projection_turn_items (turn_item_id TEXT, thread_id TEXT, run_id TEXT,
      ordinal INTEGER, type TEXT, status TEXT, payload_json TEXT, parent_item_id TEXT, node_id TEXT);
    CREATE TABLE orchestration_v2_projection_provider_threads (thread_id TEXT, payload_json TEXT);
    CREATE TABLE orchestration_v2_projection_nodes (thread_id TEXT, run_id TEXT, kind TEXT, status TEXT,
      node_id TEXT, root_node_id TEXT);
    CREATE TABLE orchestration_v2_projection_run_attempts (run_id TEXT, root_node_id TEXT, attempt_ordinal INTEGER, status TEXT);
  `);
  db.prepare("INSERT INTO projection_projects VALUES ('projet', 'Projet', ?, NULL)").run(target.dossier);
  function thread(id, extra = {}, projectId = 'projet') {
    db.prepare('INSERT INTO orchestration_v2_projection_threads VALUES (?, ?, ?, NULL, NULL)')
      .run(id, projectId, JSON.stringify({ id, projectId, title: 'Fil ' + id, ...extra }));
  }
  function run(id, ordinal, status = 'completed', threadId = 'fil') {
    db.prepare('INSERT INTO orchestration_v2_projection_runs (thread_id, run_id, ordinal, status) VALUES (?, ?, ?, ?)')
      .run(threadId, id, ordinal, status);
  }
  function item(ordinal, runId, extra = {}, { type = 'assistant_message', status = 'completed', threadId = 'fil' } = {}) {
    const id = 'i' + ordinal;
    db.prepare('INSERT INTO orchestration_v2_projection_turn_items VALUES (?, ?, ?, ?, ?, ?, ?, NULL, ?)')
      .run(id, threadId, runId, ordinal, type, status,
        JSON.stringify({ id, threadId, runId, status, type, text: 'Réponse ' + ordinal, streaming: false, ...extra }), 'n' + ordinal);
  }
  const answer = (args = {}) => readLastResponseFromSqlite({ ...target, ...args }, dbPath);
  return { db, dbPath, target, thread, run, item, answer };
}

test('schéma réduit, un ancien tour actif reste bloquant, une attente orpheline reste visible', async t => {
  const { db, dbPath, thread, run, answer } = fixture(t, true);
  run('ancien', 1, 'running');
  run('dernier', 2);
  assert.equal((await readThreadsFromSqlite(dbPath)).occupe, true);
  db.exec("UPDATE orchestration_v2_projection_runs SET status = 'completed'");
  assert.equal((await readThreadsFromSqlite(dbPath)).occupe, false);
  thread('fil');
  thread('enfant', { lineage: { parentThreadId: 'fil' } });
  thread('orphelin', {}, 'projet-absent');
  db.exec("INSERT INTO orchestration_v2_projection_runtime_requests VALUES ('orphelin', 'pending', NULL)");
  const result = await readThreadsFromSqlite();
  assert.equal(result.incomplet, true);
  assert.equal(result.occupe, true);
  assert.deepEqual(result.items.map(f => f.threadId), ['fil', 'orphelin']);
  assert.equal(result.items[0].latestRunId, 'dernier');
  assert.equal(result.items[1].waitingForInput, true);
  assert.equal(result.items[1].needsApproval, false);
  assert.equal(result.items[1].dossier, '');
  assert.deepEqual(await answer(), { code: 'unsupported' });
});

test('les forks restent visibles, le classement forcé et la date de réveil sont respectés', async t => {
  const { dbPath, thread } = fixture(t);
  const now = Date.parse('2026-03-01T10:00:00Z');
  const until = '2026-03-01T11:00:00Z';
  thread('fil', { settledOverride: 'active', settledAt: '2026-02-01' });
  thread('fork', { lineage: { parentThreadId: 'fil', relationshipToParent: 'fork' }, settledOverride: 'settled' });
  thread('enfant', { lineage: { relationshipToParent: 'subagent' } });
  thread('lateral', { lineage: { relationshipToParent: 'fork', sideChat: true } });
  thread('etape', { lineage: { workflowStep: true } });
  thread('ancien', { settledOverride: false, settledAt: '2026-01-01', snoozedUntil: until });
  thread('clos', { settledAt: '2026-02-01' });
  const result = await readThreadsFromSqlite(dbPath, now);
  assert.equal(result.occupe, false);
  assert.equal(result.incomplet, false);
  assert.deepEqual(result.items.map(f => [f.threadId, f.settled, f.snoozed]), [
    ['fil', false, false], ['fork', true, false], ['ancien', false, true], ['clos', true, false],
  ]);
  assert.equal((await readThreadsFromSqlite(dbPath, Date.parse(until))).items[2].snoozed, false);
});

test('les cinq accords T3, leurs anciennes graphies, les questions et les attentes inconnues', async t => {
  const { db, thread } = fixture(t);
  const add = db.prepare('INSERT INTO orchestration_v2_projection_runtime_requests (thread_id, kind, status) VALUES (?, ?, ?)');
  const approvals = ['command', 'file-read', 'file-change', 'permission', 'mcp-elicitation', 'file_change', 'file_read', 'mcp_elicitation'];
  for (const kind of [...approvals, 'user_input', 'inconnu', 'termine']) {
    thread(kind);
    add.run(kind, kind === 'termine' ? 'command' : kind, kind === 'termine' ? 'resolved' : 'pending');
  }
  thread('compteurs', { pendingApprovalCount: 1, pendingUserInputCount: 1 });
  const result = await readThreadsFromSqlite();
  assert.equal(result.occupe, true);
  for (const f of result.items) {
    assert.equal(f.waitingForInput, f.threadId !== 'termine', f.threadId);
    assert.equal(f.needsApproval, approvals.includes(f.threadId) || f.threadId === 'compteurs', f.threadId);
    assert.equal(f.needsAnswer, ['user_input', 'compteurs'].includes(f.threadId), f.threadId);
  }
});

test('relance bloquée par chaque source de travail, même hors des fils affichés', async t => {
  const { db, thread, run } = fixture(t);
  thread('fil');
  thread('cache', { lineage: { relationshipToParent: 'subagent' } });
  run('ancien', 1);
  run('dernier', 2);
  const busy = async () => (await readThreadsFromSqlite()).occupe;
  assert.equal(await busy(), false);
  for (const status of ['preparing', 'queued', 'starting', 'running', 'waiting', 'inconnu']) {
    db.prepare("UPDATE orchestration_v2_projection_runs SET status = ? WHERE run_id = 'ancien'").run(status);
    assert.equal(await busy(), true, status);
  }
  db.exec(`UPDATE orchestration_v2_projection_runs SET status = 'completed',
    payload_json = '{"delegatedCompletion":{"delivery":{"messageId":"m"}}}' WHERE run_id = 'ancien'`);
  assert.equal(await busy(), true);
  db.exec(`UPDATE orchestration_v2_projection_runs SET payload_json = '{"delegatedCompletion":{"delivery":null}}'`);
  assert.equal(await busy(), false);
  const cases = [
    ['provider_threads', `(thread_id, payload_json) VALUES ('cache', '{"pendingBackgroundTasks":[{"kind":"monitor"}]}')`],
    ['nodes', "(thread_id, kind, status) VALUES ('cache', 'root_turn', 'starting')"],
    ['runtime_requests', "(thread_id, kind, status) VALUES ('cache', 'file-change', 'pending')"],
    ...['command_execution', 'dynamic_tool', 'subagent', 'link_request', 'secret_request'].map(type =>
      ['turn_items', `(thread_id, type, status) VALUES ('cache', '${type}', 'waiting')`]),
  ];
  for (const [table, row] of cases) {
    db.exec(`INSERT INTO orchestration_v2_projection_${table} ${row}`);
    assert.equal(await busy(), true, row);
    db.exec(`DELETE FROM orchestration_v2_projection_${table}`);
    assert.equal(await busy(), false, row);
  }
  db.exec('DROP TABLE orchestration_v2_projection_nodes');
  assert.equal(await busy(), true, 'projection récente amputée');
});

test('dernière réponse locale par position, tour précis ou aucune réponse, sans commentaires ni notifications', async t => {
  const { thread, run, item, answer, target } = fixture(t);
  thread('fil', { activeRunId: 'actif' });
  thread('autre');
  run('un', 1);
  run('deux', 2);
  run('actif', 3);
  run('en-cours', 4, 'running');
  run('annule', 5, 'rolled_back');
  run('externe', 6, 'completed', 'autre');
  item(1, 'un');
  item(21, 'deux', { text: '  Texte complet\n', phase: 'final_answer' });
  item(20, 'deux', { text: 'Écrit après la réponse, mais classé avant elle' });
  const excluded = [
    { phase: 'commentary' }, { phase: 'partial_answer' }, { delivery: 'async' }, { streaming: true },
    { isFinal: false }, { visibility: 'inherited' }, { visibility: 'synthetic' }, { parentItemId: 'parent' },
    { textOmitted: true }, { truncated: true }, { textTruncated: true }, { partial: true }, { text: '  ' }, { text: 42 },
  ];
  excluded.forEach((extra, i) => item(30 + i, 'deux', extra));
  item(60, 'deux', {}, { type: 'user_message' });
  item(61, 'deux', {}, { status: 'running' });
  item(62, 'actif');
  item(63, 'en-cours');
  item(64, 'annule');
  item(65, 'externe', {}, { threadId: 'autre' });
  item(66, 'externe'); // Même run_id mais tours et items de fils différents.
  const expected = { code: 'ok', texte: '  Texte complet\n', runId: 'deux', titre: 'Fil fil' };
  assert.deepEqual(await readLastResponseFromSqlite(target), expected);
  assert.deepEqual(await answer({ runId: 'deux' }), expected);
  assert.equal((await answer({ runId: 'un' })).texte, 'Réponse 1');
  for (const runId of ['actif', 'en-cours', 'annule', 'externe', 'absent']) {
    assert.deepEqual(await answer({ runId }), { code: 'none' }, runId);
  }
  assert.doesNotMatch(JSON.stringify(await readThreadsFromSqlite()), /Texte complet|Réponse 1/);
});

test('la réponse d’une tentative remplacée ne vaut pas pour le tour repris', async t => {
  const { db, thread, run, item, answer } = fixture(t);
  thread('fil');
  run('r', 1);
  item(1, 'r');
  db.exec(`
    INSERT INTO orchestration_v2_projection_nodes VALUES ('fil', 'r', 'assistant_message', 'completed', 'n1', 'racine');
    INSERT INTO orchestration_v2_projection_run_attempts VALUES ('r', 'racine', 1, 'superseded');
  `);
  assert.deepEqual(await answer(), { code: 'none' });
  db.exec("INSERT INTO orchestration_v2_projection_run_attempts VALUES ('r', 'racine', 2, 'completed')");
  assert.equal((await answer()).texte, 'Réponse 1');
});

test('vérifier le rattachement, le fil, le tour et les identités JSON avant de retourner du texte', async t => {
  const { db, thread, run, item, answer, target } = fixture(t);
  thread('fil', { environmentId: 'local' });
  run('r', 1);
  item(1, 'r');
  const mismatch = { code: 'mismatch' };
  for (const args of [
    { threadId: 'autre' }, { projectId: 'autre' }, { environmentId: 'autre' }, { runId: "x' OR 1=1" },
    { dossier: path.dirname(target.dossier) }, { dossier: path.join(target.dossier, 'sous-dossier') },
  ]) assert.deepEqual(await answer(args), mismatch);
  const replace = db.prepare('UPDATE orchestration_v2_projection_turn_items SET payload_json = ?');
  for (const key of ['id', 'projectId', 'threadId', 'sourceThreadId', 'environmentId', 'runId', 'workspaceRoot']) {
    replace.run(JSON.stringify({ [key]: 'autre', text: 'Ne doit pas sortir' }));
    assert.deepEqual(await answer(), mismatch, key);
  }
  replace.run('{"text":"Message vérifié"}');
  db.exec(`UPDATE orchestration_v2_projection_runs SET payload_json = '{"threadId":"autre"}'`);
  assert.deepEqual(await answer(), mismatch);
  db.exec(`UPDATE orchestration_v2_projection_runs SET payload_json = '{}'`);
  assert.equal((await answer()).code, 'ok');
  db.exec("UPDATE projection_projects SET deleted_at = '2026-03-01'");
  assert.deepEqual(await answer(), mismatch);
});

test('4 Mio UTF-8 sont conservés sans coupe, un octet de plus est refusé sans revenir à un autre texte', async t => {
  const { thread, run, item, answer } = fixture(t);
  thread('fil');
  run('r', 1);
  item(1, 'r');
  const text = 'a\0' + 'é'.repeat(2 * 1024 * 1024 - 1);
  item(2, 'r', { text });
  const result = await answer();
  assert.equal(result.code, 'ok');
  assert.equal(result.texte.length, text.length);
  assert.ok(result.texte === text);
  item(3, 'r', { text: text + '!' });
  assert.deepEqual(await answer(), { code: 'too_large' });
});

test('base absente ou illisible, schéma inconnu et absence de réponse ne se confondent pas', async t => {
  const { db, dbPath, target, thread, answer } = fixture(t);
  const absent = path.join(path.dirname(dbPath), 'absente.sqlite');
  assert.equal(await readThreadsFromSqlite(absent), null);
  assert.deepEqual(await readLastResponseFromSqlite(target, absent), { code: 'unavailable' });
  assert.equal(fs.existsSync(absent), false);
  thread('fil');
  const before = fs.readFileSync(dbPath);
  assert.deepEqual(await answer(), { code: 'none' });
  assert.equal((await readThreadsFromSqlite(dbPath)).occupe, false);
  assert.ok(fs.readFileSync(dbPath).equals(before));
  db.exec('DROP TABLE orchestration_v2_projection_turn_items');
  assert.deepEqual(await answer(), { code: 'unsupported' });
  db.exec("UPDATE orchestration_v2_projection_threads SET payload_json = 'invalide'");
  assert.equal(await readThreadsFromSqlite(dbPath), null);
  assert.deepEqual(await answer(), { code: 'unavailable' });
});
test('le service NEXUS lit la réponse locale vérifiée et ne tente aucune CLI si le tour est absent ou incomplet', async t => {
  const { thread, run, item, target, dbPath } = fixture(t);
  const t3 = await import('../server/t3.mjs');
  fs.writeFileSync(path.join(path.dirname(dbPath), 'environment-id'), target.environmentId);
  t3.setT3TestHooks({ runner: async () => { throw Error('Appel CLI inattendu'); } });
  t.after(() => t3.setT3TestHooks());
  thread('fil');
  run('bon', 1);
  item(1, 'bon');
  run('suite', 2, 'running');
  item(2, 'suite');
  const projet = { id: 'local-nexus', path: target.dossier };
  const rep = await t3.lireReponseT3(projet, 'fil', { environmentId: 'local' });
  assert.equal(rep.texte, 'Réponse 1');
  assert.equal(rep.projectId, 'projet');
  assert.equal(rep.runId, 'bon');
  for (const runId of ['suite', 'absent']) {
    await assert.rejects(t3.lireReponseT3(projet, 'fil', { runId }), { statusCode: 409, message: /complète/ });
  }
});
test('T3 · l’identifiant encodé du tour est conservé depuis SQLite jusqu’au lecteur',async t => {
  const {thread,run,item,answer} = fixture(t);
  const threadId = 'mcp:launch:' + 'b'.repeat(64);
  const runId = 'run:thread:' + encodeURIComponent(threadId) + ':ordinal:1';
  thread(threadId);
  run(runId,1,'completed',threadId);
  item(1,runId,{}, {threadId});
  assert.equal((await answer({threadId,runId})).runId,runId);
  assert.equal((await answer({threadId})).texte,'Réponse 1');
  assert.equal((await answer({threadId,runId:runId.replace('%3A','%2F')})).code,'mismatch');
});
