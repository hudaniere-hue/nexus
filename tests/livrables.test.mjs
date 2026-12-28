import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { createNexusServer } from '../server/index.mjs';
import { listFonds, fondsDir } from '../server/fonds.mjs';
import { fondCarteRunning } from '../server/gpu-lock.mjs';
import { createApercu, getApercu, addApercuNote, listApercus, saveApercuToProject, apercusEvents } from '../server/apercus.mjs';
import { familyId, rotation } from '../server/livrables.mjs';

let dir, server, base, projectId;
const request = async (route, method = 'GET', body, expected) => {
  const r = await fetch(base + route, {
    method, headers: { 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const result = await r.json();
  if (expected) assert.equal(r.status, expected, JSON.stringify(result));
  else assert.ok(r.ok, r.status + ' ' + JSON.stringify(result));
  return result;
};
const create = (b, code) => request('/api/apercus', 'POST', { projectId, ...b }, code);
const patch = (id, b, code) => request('/api/apercus/' + id, 'PATCH', b, code);
const notes = (id, b, code) => request('/api/apercus/' + id + '/notes', 'POST', b, code);

before(async () => {
  dir = await fs.mkdtemp(join(tmpdir(), 'nx-liv-'));
  Object.assign(process.env, {
    NEXUS_DATA_DIR: join(dir, 'fixture'), NEXUS_PORT: '54321',
    NEXUS_NO_QUOTA: '1', NEXUS_NO_DRIVE_WATCH: '1', NEXUS_NO_MAJ_CHECK: '1',
    T3CODE_HOME: join(dir, 'simulation'), NEXUS_T3_CLI: '',
  });
  server = await createNexusServer();
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  base = 'http://127.0.0.1:' + server.address().port;
  const path = join(dir, 'projet');
  await fs.mkdir(path);
  projectId = (await request('/api/projects', 'POST', { name: 'Projet de test', path })).id;
});
after(async () => {
  if (server) {
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
  }
  if (dir) await fs.rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
});

test('Livrables · même format au dépôt texte et avec un fichier', async () => {
  for (const [ext, format] of Object.entries({md:'markdown', html:'html', svg:'svg', csv:'text', js:'code', txt:'text'})) {
    const name = 'document.' + ext;
    const file = join(dir, name);
    await fs.writeFile(file, 'test');
    const drop = await create({ sourcePath: name, contenu: 'test', format: '' });
    const direct = await create({ fichier: file });
    assert.equal(drop.format, format);
    assert.equal(direct.format, format);
    assert.equal(drop.fingerprint, direct.fingerprint);
    assert.notEqual(drop.documentId, direct.documentId);
  }
  assert.equal((await create({ contenu:'test', format:'md', sourcePath:'test.html' })).format, 'markdown');
  assert.equal((await create({ contenu:'test' })).format, 'markdown');
  await create({ contenu:'test', sourcePath:'test.png' }, 400);
});

test('Livrables · origine stable, versions explicites, annotations reportées, validation unique', async () => {
  const origin = { kind: 't3', threadId: 'fil1', runId: 'r1', environmentId:'env' };
  const b = { titre:'Maquette', contenu:'un passage dans la maquette', origin };
  const v1 = await create(b);
  assert.equal(v1.documentId, v1.id);
  assert.equal((await create(b)).id, v1.id);
  assert.notEqual((await create({ ...b, origin: { ...origin, threadId:'fil2' } })).id, v1.id);
  assert.notEqual((await create({ ...b, origin: { ...origin, environmentId:'env2' } })).id, v1.id);
  const a = await notes(v1.id, { texte:'Agrandir', extrait:'passage' });
  assert.equal(a.note.statut, 'ouverte');
  const z = await notes(v1.id, { texte:'Déplacer', zone:{x:.5,y:.25,w:.2,h:.25} });
  await notes(v1.id, { texte:'Invalide', zone:{x:.95,y:.8,w:.2,h:.2} }, 400);
  const d = await notes(v1.id, { texte:'Traité' });
  const url = '/api/apercus/' + v1.id + '/notes/' + d.note.id;
  await request(url, 'PATCH', {statut:'traitee', version:z.apercu.majLe}, 409);
  await request(url, 'PATCH', {statut:'traitee', version:d.apercu.majLe});
  await patch(v1.id, {valide:true});
  await create({titre:'Test', contenu:'test', projectId:'ailleurs', parentId:v1.id}, 409);
  const p = { titre:'Nouvelle maquette', parentId:v1.id, contenu:'nouveau passage lisible', origin:{...origin,runId:'r2'} };
  const [v2, retry] = await Promise.all([create(p),create(p)]);
  assert.equal(v2.id, retry.id);
  assert.equal(v2.revision,2);
  assert.equal(v2.notes.length,2);
  assert.equal(v2.notes.find(n=>n.provenance.id===a.note.id).aReplacer,false);
  assert.ok(v2.notes.find(n=>n.provenance.id===z.note.id).aReplacer);
  assert.equal((await getApercu(v1.id)).notes.length,3);
  assert.equal(v2.documentId,v1.documentId);
  assert.equal(v2.parentId,v1.id);
  await create({ ...p, contenu:'conflit de révision' },409);
  await patch(v2.id, {valide:true});
  assert.equal((await getApercu(v1.id)).valide,false);
  await request('/api/apercus/'+v2.id,'DELETE',undefined,409);
  await request('/api/apercus/'+v1.id,'DELETE',undefined,409);
  await patch(v2.id, {projectId:'autre'},409);
  const v3=await create({ ...p, parentId:v2.id, contenu:'V3', reporterNotes:false });
  assert.equal(v3.notes.length,0);
  assert.equal((await request('/api/apercus?document='+v1.id+'&filtre=approved')).apercus[0].id,v2.id);
  const first = await request('/api/apercus?fil=fil1&environnement=env&origine=t3&limit=2&compact=1');
  assert.equal(first.resultats,3);
  assert.equal(first.suite,2);
  assert.equal(first.apercus[0].id,v3.id);
  assert.equal(first.apercus[1].ouvertes,2);
  assert.ok(!('notes' in first.apercus[0]));
  const last = await request('/api/apercus?document='+v1.id+'&limit=2&offset='+first.suite);
  assert.equal(last.apercus[0].id,v1.id);
  assert.equal(last.suite,null);
  assert.equal((await request('/api/apercus?document='+v1.id+'&recent=1')).resultats,1);
});

test('Livrables · une source disparue reste non lue, accusé idempotent sans nouvelle version', async () => {
  const a=await create({ contenu:'A' });
  const file=join(process.env.NEXUS_DATA_DIR,'apercus',a.id+a.ext);
  await fs.unlink(file);
  await request('/api/apercus/'+a.id+'?lu=1','GET',undefined,404);
  assert.equal((await getApercu(a.id,{includeContent:false})).lu,false);
  const autre=await create({ contenu:'autre' });
  assert.equal((await patch(autre.id,{lu:true})).majLe,autre.majLe);
});

test('Livrables · 60 créations dans B préservent les annotations dans A et notifient les retraits', async t => {
  const events=[];
  const onChange=ev=>events.push(ev);
  apercusEvents.on('change',onChange);
  t.after(()=>apercusEvents.off('change',onChange));
  const sauve=await createApercu({projectId:'a',contenu:'note'});
  await addApercuNote(sauve.id,{ texte:'indispensable' });
  const ancien=await createApercu({projectId:'a',contenu:'temporaire'});
  for(let i=0;i<60;i++)await createApercu({projectId:'b',contenu:'B '+i});
  assert.equal((await getApercu(sauve.id)).notes.length,1);
  assert.ok(events.some(e=>e.type==='deleted'&&e.id===ancien.id));
  assert.equal((await listApercus({projectId:'b'})).resultats,60);
  assert.equal(familyId({id:'ancien'}),'ancien');
  const old = [{id:'ap-0001',notes:[{texte:'ancien'}]},{id:'ap-0002',gardes:[{}]}];
  assert.equal(rotation(old,0).kept.length,2);
});

test('Livrables · sauvegardes homonymes simultanées sans écrasement', async () => {
  const project={id:projectId};
  const items=await Promise.all(['un','deux'].map(contenu=>createApercu({projectId,titre:'Commun',contenu})));
  const out=await Promise.all(items.map(a=>saveApercuToProject(a.id,project)));
  assert.notEqual(out[0].fichier.nom,out[1].fichier.nom);
  assert.deepEqual(await Promise.all(out.map(a=>fs.readFile(a.fichier.chemin,'utf8'))),['un','deux']);
});

test('Livrables · CLI compatible et publication dans un fil puis sa révision', async () => {
  const cli = fileURLToPath(new URL('../outils/nexus.mjs', import.meta.url));
  const call = async (...argv) => JSON.parse((await promisify(execFile)(process.execPath,[
    cli,'--port',String(server.address().port),'--json',...argv
  ])).stdout);
  const v1=await call('presenter','--projet',projectId,'--fil','abc','--titre','Audit','--texte','Version 1');
  const v2=await call('presenter','--projet',projectId,'--parent',v1.id,'--texte','Version 2');
  assert.equal(v2.revision,2);
  assert.equal(v2.origin.threadId,'abc');
  assert.equal((await call('apercu','liste','--fil','abc','--limit','1')).apercus[0].id,v2.id);
  const natif = await call('presenter','--projet',projectId,'--fil','t3-abc','--origine','t3','--tour','run-88',
    '--message','m-8','--environnement','local','--projet-t3','t3-rivage','--piece','a-56','--texte','Document T3');
  assert.deepEqual(natif.origin,{kind:'t3', threadId:'t3-abc',runId:'run-88',environmentId:'local',
    messageId:'m-8',attachmentId:'a-56',projetT3:'t3-rivage'});
});

test('GPU · filtrer le tableau de B conserve le travail GPU de A', async () => {
  const id='fond-1700000000000-abcdef';
  const file=join(fondsDir(),id+'.json');
  await fs.mkdir(fondsDir(),{recursive:true});
  const s={id,projectId:'a',status:'en-cours',pid:process.pid,carte:true,startedAt:new Date().toISOString(),label:'Actif dans A'};
  await fs.writeFile(file,JSON.stringify(s));
  assert.equal((await listFonds()).enCours.length,1);
  assert.equal((await listFonds({projectId:'b'})).enCours.length,0);
  assert.equal(fondCarteRunning(),s.label);
  await fs.writeFile(file,JSON.stringify({...s,status:'termine'}));
  await listFonds({projectId:'b'});
  assert.equal(fondCarteRunning(),'');
});
test('Livrables · une seule validation réussit lorsque deux fenêtres partent de la même référence', async () => {
  const v1 = await create({ titre: 'Choix', contenu: 'Premier choix' });
  const v2 = await create({ titre: 'Choix', contenu: 'Second choix', parentId: v1.id });
  const codes = await Promise.all([v1,v2].map(async doc => {
    const r = await fetch(base + '/api/apercus/' + doc.id, {
      method:'PATCH', headers:{ 'Content-Type':'application/json' },
      body: JSON.stringify({ valide:true, version:doc.majLe, referenceId:'' }),
    });
    await r.json();
    return r.status;
  }));
  assert.deepEqual(codes.slice().sort(), [200,409]);
  const winner = codes[0] === 200 ? v1 : v2;
  const other = winner === v1 ? v2 : v1;
  assert.equal((await getApercu(winner.id)).valide, true);
  await patch(other.id, { valide:true, referenceId: winner.id, version:other.majLe });
  assert.equal((await getApercu(winner.id)).valide, false);
  assert.equal((await getApercu(other.id)).valide, true);
});

test('Livrables · une ancienne confirmation ne peut pas effacer une remarque modifiée ni son document', async () => {
  const doc = await create({ contenu:'À commenter' });
  const a = await notes(doc.id, { texte:'premier avis' });
  const url = '/api/apercus/' + doc.id;
  const note = url + '/notes/' + a.note.id;
  const ancien = '?version=' + encodeURIComponent(a.apercu.majLe);
  const updated = await request(note, 'PATCH', { texte:'avis corrigé', version:a.apercu.majLe });
  await request(note + ancien, 'DELETE', undefined, 409);
  await request(url + ancien, 'DELETE', undefined, 409);
  assert.equal((await getApercu(doc.id)).notes[0].texte,'avis corrigé');
  await request(note + '?version=' + encodeURIComponent(updated.majLe),'DELETE');
  assert.equal((await getApercu(doc.id)).notes.length, 0);
});

test('Livrables · aucun rapprochement implicite ne peut transformer un lot en texte', async () => {
  const origin = { kind:'run', runId:'run-lot' };
  const doc = await createApercu({ projectId, lotId:'lot-unique', origin });
  await assert.rejects(createApercu({ projectId, contenu:'autre contenu', origin }), /lot/);
  assert.equal((await getApercu(doc.id)).format,'lot');
});

test('Livrables · une modification manuelle conserve la cible B sans remplacer le résultat IA', async () => {
  const origin = { kind:'nexus', threadId:'fil-2', messageId:'message-11', runId:'run-2', slot:'b', attachmentId:'fichier-1' };
  const publication = { titre:'Résultat B', contenu:'réponse initiale', origin };
  const v1 = await create(publication);
  const v2 = await create({ contenu:'nouvelle version', parentId:v1.id });
  assert.deepEqual(v2.origin, { ...origin, repriseDe:v1.id });
  assert.equal((await create(publication)).id, v1.id);
  const fichier = await create({ sourcePath:'dossier/fiche.md', contenu:'info', origin:{kind:'file'} });
  const importee = await create({ contenu:'amélioré', sourcePath:'téléchargement.md', parentId:fichier.id });
  assert.equal(importee.sourcePath, 'dossier/fiche.md');
  const natif = { contenu: 'Présentation finale', origin:{kind:'t3', threadId:'f', projectId, projetT3:'p', environmentId:'local', runId:'r'} };
  const local = await create(natif);
  assert.equal((await create({ ...natif, origin:{ ...natif.origin, messageId:'dernier' } })).id, local.id);
});

test('Livrables · ouvrir un PNG sauvegardé retrouve le document et ses remarques', async () => {
  const contenuB64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';
  const image = await create({ titre:'Graphique', format:'png', contenuB64 });
  await notes(image.id, { texte:'à conserver' });
  const { fichier } = await saveApercuToProject(image.id,{id:projectId});
  const route = '/api/projects/' + projectId + '/documents/' + encodeURIComponent(fichier.nom) + '/livrable';
  const doc = await request(route,'POST',{});
  assert.equal(doc.id,image.id);
  assert.equal(doc.notes[0].texte,'à conserver');
  assert.equal((await fs.readFile(fichier.chemin)).toString('base64'),contenuB64);
});
