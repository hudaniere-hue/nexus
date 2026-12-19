import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { id } from './dot-fixture.mjs';
import { getProjects } from '../server/store.mjs';
import { readReply } from '../server/dot/session.mjs';
import { activityRows } from '../server/dot/board.mjs';

test('V5 · lecture T3 bornée au dernier message terminé du projet et du tour, sans écriture', async (t) => {
  const p = (await getProjects()).find((r) => r.id === id);
  assert.match(process.env.T3CODE_HOME, /nexus-dot-missions-[a-zA-Z0-9]+[\\/]t3$/);
  const folder = join(process.env.T3CODE_HOME, 'userdata');
  await mkdir(folder, { recursive: true });
  const db = new DatabaseSync(join(folder, 'statev2.sqlite'));
  t.after(() => db.close());
  db.exec(`CREATE TABLE projection_projects(project_id,workspace_root,deleted_at);
    CREATE TABLE orchestration_v2_projection_threads(thread_id,project_id,payload_json,deleted_at,archived_at);
    CREATE TABLE orchestration_v2_projection_runs(thread_id,run_id,ordinal);
    CREATE TABLE orchestration_v2_projection_messages(message_id,thread_id,run_id,role,streaming,created_at,payload_json);
    INSERT INTO orchestration_v2_projection_threads VALUES('test','t3','{}',NULL,NULL);
    INSERT INTO orchestration_v2_projection_runs VALUES('test','tour',1);`);
  db.prepare("INSERT INTO projection_projects VALUES('t3',?,NULL)").run(p.path);
  const add = db.prepare("INSERT INTO orchestration_v2_projection_messages VALUES(?,'test','tour',?,?,?,?)");
  const [row] = activityRows({
    fils: [{ id: 'test', runId: 'tour', projetId: id, modele: 'gpt-6.3-astra', enCours: true }],
  });
  const before = () => db.prepare('PRAGMA data_version').get().data_version;
  const version = before();
  add.run(1, 'assistant', 0, 1, JSON.stringify({ text: 'a'.repeat(6500) + ' Fin du point.' }));
  assert.equal((await readReply(row)).length, 6000);
  assert.match(await readReply(row), /Fin du point/);
  assert.equal(await readReply({ ...row, project: 'autre' }), '');
  assert.equal(await readReply({ ...row, runId: 'précédent' }), '');
  add.run(2, 'user', 0, 2, JSON.stringify({ text: 'Une question' }));
  assert.equal(await readReply(row), '');
  add.run(3, 'assistant', 1, 3, JSON.stringify({ text: 'Encore en cours' }));
  assert.equal(await readReply(row), '');
  db.exec('UPDATE orchestration_v2_projection_messages SET streaming=0');
  assert.equal(await readReply(row), 'Encore en cours');
  db.exec("INSERT INTO orchestration_v2_projection_runs VALUES('test','autre',2)");
  assert.equal(await readReply(row), '');
  db.exec(
    'DELETE FROM orchestration_v2_projection_runs WHERE ordinal=2; UPDATE orchestration_v2_projection_threads SET archived_at=1',
  );
  assert.equal(await readReply(row), '');
  assert.equal(before(), version);
});
