import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { runHistory, runsBeyondRecent } from '../server/historique.mjs';
import { appendArchive, saveRuns, getRunById, saveProjects, saveNodes } from '../server/store.mjs';
import { createThread } from '../server/threads.mjs';

async function temp(t) {
  const prior = process.env.NEXUS_DATA_DIR;
  const dir = await fs.mkdtemp(join(tmpdir(),'nx-historique-'));
  process.env.NEXUS_DATA_DIR=dir;
  t.after(async()=>{
    if (prior === undefined) delete process.env.NEXUS_DATA_DIR;
    else process.env.NEXUS_DATA_DIR=prior;
    await fs.rm(dir,{recursive:true,force:true,maxRetries:5,retryDelay:100});
  });
  return dir;
}

const run=(i,year=2026) => ({
  id:'essai-'+i, kind:'mission', title:'Étude '+i, projectId:i%2 ? 'parc' : 'rivage',
  createdAt:new Date(Date.UTC(year,6,12,12,0,-i)).toISOString(), status:'success',
  context:'secret', prompt:'secret', attachments:{id:'secret'},
  entries:[{stdout:'secret', stderr:'secret', displayCommand:'secret', agent:'agy'}],
});

test('Historique · la 41e demande se découvre, les mois suivants se parcourent par 40 résumés', async t=>{
  await temp(t);
  const items=Array.from({length:126},(_,i)=>run(i,i>122 ? 2024 : 2026));
  await saveRuns(items);
  assert.equal(await runsBeyondRecent(items),true);
  const first=await runHistory({limit:500});
  assert.equal(first.rows.length,40);
  assert.equal(first.after,'essai-39');
  assert.equal(JSON.stringify(first).includes('secret'),false);
  // Une arrivée en tête entre les pages ne répète pas la dernière ligne.
  await saveRuns([run(-1),...items.slice(0,120)]);
  const second=await runHistory({after:first.after});
  assert.equal(second.rows[0].id,'essai-40');
  const third=await runHistory({after:second.after});
  const fourth=await runHistory({after:third.after});
  assert.deepEqual(fourth.rows.map(r=>r.id),items.slice(120).map(r=>r.id));
  assert.ok(fourth.rows.every(r=>r.archivedAt));
  assert.equal(fourth.after,'');
  assert.equal(JSON.stringify(fourth).includes('secret'),false);
  const all=[first,second,third,fourth].flatMap(page=>page.rows);
  assert.deepEqual(all.map(r=>r.id),items.map(r=>r.id));
  assert.equal((await getRunById('essai-125')).entries[0].stdout,'secret');
  assert.equal((await runHistory({after:'supprime'})).expired,true);
});

test('Historique · sélection par titre et nom de projet, doublons, lignes altérées et actualisation du mois', async t=>{
  const dir=await temp(t);
  await saveRuns([run(4)]);
  assert.equal(await runsBeyondRecent([run(4)]),false);
  await appendArchive('runs',[{...run(4),title:'Ancien résumé'},run(8),run(9)]);
  assert.equal(await runsBeyondRecent([run(4)]),true);
  await fs.appendFile(join(dir,'archives','runs-2026-07.jsonl'),'{incomplet\nnull\n{"id":"../refus"}\n');
  const q = {q:'etude   ETE',projects:[{id:'rivage',name:'Rivage · Été'}]};
  const a=await runHistory(q);
  assert.equal(a.skipped,3);
  assert.deepEqual(a.rows.map(r=>r.title),['Étude 4','Étude 8']);
  assert.ok(!a.rows[0].archivedAt);
  assert.equal((await runHistory({projectId:'parc'})).rows[0].id,'essai-9');
  assert.deepEqual((await runHistory({q:'ancien résumé'})).rows,[]);
  await appendArchive('runs',[{...run(8),title:'Révision finale'}]);
  assert.deepEqual((await runHistory(q)).rows.map(r=>r.id),['essai-4']);
  const revised=await runHistory({q:'revision'});
  assert.equal(revised.rows[0].title,(await getRunById('essai-8')).title);
  assert.equal(JSON.stringify(revised).includes('secret'),false);
  assert.equal((await runHistory({q:'secret'})).rows.length,0);
  assert.equal((await runHistory({limit:1})).after,'essai-4');
});

test('Historique · une archive seule reste accessible et les caches sont isolés par dossier', async t=>{
  const dir=await temp(t);
  await saveRuns([]);
  await appendArchive('runs',[run(9)]);
  const a=await runHistory();
  assert.equal(a.rows.length,1);
  assert.ok(a.rows[0].archivedAt);
  process.env.NEXUS_DATA_DIR=join(dir,'second');
  await fs.mkdir(process.env.NEXUS_DATA_DIR);
  await saveRuns([]);
  assert.deepEqual((await runHistory()).rows,[]);
  await appendArchive('runs',[run(8)]);
  assert.equal((await runHistory()).rows[0].id,'essai-8');
});

test('Envoi · la destination déplacée est rejetée avant les pièces ou la préparation du fil', async t=>{
  const dir=await temp(t);
  await saveNodes([]);
  await saveProjects([{id:'parc',name:'Parc',path:dir}]);
  for (const expectedProject of [{path:dir,nodeId:'portable'},{path:join(dir,'autre'),nodeId:'local'}]) {
    await assert.rejects(createThread({projectId:'parc',expectedProject}),error=>error.statusCode===409 && /chang/.test(error.message));
  }
  assert.deepEqual((await fs.readdir(dir)).sort(),['nodes.json','projects.json']);
});
