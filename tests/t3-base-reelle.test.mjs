// Formes réellement présentes dans une base T3 utilisée : fils délégués « …%3A… » et sous-agents au repos.
import assert from 'node:assert/strict';import fs from 'node:fs';import os from 'node:os';import path from 'node:path';import test from 'node:test';import {DatabaseSync} from 'node:sqlite';
import {readThreadsFromSqlite} from '../server/t3-projections.mjs';
test('fils délégués et sous-agents au repos : inventaire complet, T3 au repos', async (t) => {
  const d=fs.mkdtempSync(path.join(os.tmpdir(),'nx-reel-'));t.after(()=>fs.rmSync(d,{recursive:true,force:true}));const f=path.join(d,'s.sqlite');const db=new DatabaseSync(f);
  db.exec("CREATE TABLE projection_projects(project_id,title,workspace_root,deleted_at);CREATE TABLE orchestration_v2_projection_threads(thread_id,project_id,payload_json,deleted_at,archived_at);CREATE TABLE orchestration_v2_projection_runs(thread_id,run_id,status,ordinal,completed_at,payload_json);CREATE TABLE orchestration_v2_projection_turn_items(thread_id,type,status);CREATE TABLE orchestration_v2_projection_runtime_requests(thread_id,kind,status,created_at,resolved_at);CREATE TABLE orchestration_v2_projection_nodes(kind,run_id,status);CREATE TABLE orchestration_v2_projection_provider_threads(payload_json);");
  db.prepare('INSERT INTO projection_projects VALUES(?,?,?,NULL)').run('p','P',d);
  const id='thread:delegated-task:command%3Amcp%3A11111111-2222-4333-8444-000000000000%3Adelegate-task%3A11111111-2222-4333-8444-000000000001';assert.ok(id.length>120);
  const fil=(i,l)=>db.prepare('INSERT INTO orchestration_v2_projection_threads VALUES(?,?,?,NULL,NULL)').run(i,'p',JSON.stringify({id:i,projectId:'p',title:'x',lineage:l}));
  fil('parent',{});fil(id,{parentThreadId:'parent',relationshipToParent:'subagent'});
  for(const i of ['parent',id])db.prepare('INSERT INTO orchestration_v2_projection_runs VALUES(?,?,?,1,?,?)').run(i,'r-'+i.length,'completed','2026-12-25T10:00:00Z','{}');
  db.prepare('INSERT INTO orchestration_v2_projection_turn_items VALUES(?,?,?)').run('parent','subagent','idle');db.close();
  const r=await readThreadsFromSqlite(f);assert.ok(r,'une base réelle ne doit pas être rejetée');assert.equal(r.incomplet,false);assert.deepEqual(r.items.map(x=>x.threadId),['parent']);assert.equal(r.occupe,false);
});
