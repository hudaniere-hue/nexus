import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { identiteServeurT3 } from '../server/t3-config.mjs';
import { lancerDansAtelier } from '../server/t3-lancement.mjs';
import { simulationAtelier } from './aide-atelier.mjs';

const identifiantFil = 'mcp:launch:' + 'a'.repeat(64);
const identifiantTour = 'run:thread:' + encodeURIComponent(identifiantFil) + ':ordinal:1';
const demande = {
  identite:()=> 'simulation-locale',
  serveur:'http://127.0.0.1:53620',port:53620,projectId:'projet',
  title:'Un titre',prompt:'Message privé dans un projet fictif',
  modelSelection:{instanceId:'claudeAgent',model:'claude-sonnet-5-5'},verifier:async () => true,
};
function testeur(lancer = () => ({threadId:'fil'})) {
  const events = [];
  const {runner,transport} = simulationAtelier(lancer,events);
  const commande = runner;
  return {events,options:{...demande,commande,transport}};
}

test('Atelier · lancement supervisé sur le seul serveur local, contrat HTTP et flux SSE T3',async t => {
  const appels = [], actions = [];
  const {runner} = simulationAtelier(null,appels);
  const server = http.createServer(async (req,res) => {
    const {headers} = req;
    const finish = (code = 202) => { res.writeHead(code);res.end(); };
    if (req.url !== '/mcp' || headers.authorization !== 'Bearer test-local-seulement') return finish(403);
    if (req.method === 'DELETE') {
      actions.push('fin');
      return finish(204);
    }
    let text = '';
    req.setEncoding('utf8');
    for await (const chunk of req) text += chunk;
    const {jsonrpc,id,method,params} = JSON.parse(text);
    actions.push(method);
    if (method === 'initialize') {
      res.writeHead(200,{'Content-Type':'application/json; charset=utf-8','mcp-session-id':'outil'});
      return res.end(JSON.stringify({jsonrpc,id,result:{protocolVersion:params.protocolVersion,capabilities:{tools:{}}}}));
    }
    if (headers['mcp-session-id'] !== 'outil' || headers['mcp-protocol-version'] !== '2025-06-18') return finish(400);
    if (method === 'notifications/initialized') return finish();
    actions.push(params);
    res.writeHead(200,{'Content-Type':'text/event-stream; charset=utf-8'});
    res.write(': atelier\r\n\r\ndata: {"jsonrpc":"2.0","method":"notifications/progress"}\r\n\r\n');
    const event = JSON.stringify({jsonrpc,id,result:{structuredContent:{projectId:'projet',threadId:identifiantFil,runId:identifiantTour}}});
    res.write('event: message\ndata: ' + event.slice(0,12));
    res.end(event.slice(12) + '\n\n');
  });
  await new Promise(resolve => server.listen(0,'127.0.0.1',resolve));
  t.after(() => { server.closeAllConnections();server.close(); });
  const port = server.address().port;
  const r = await lancerDansAtelier({...demande,port,serveur:'http://127.0.0.1:' + port,commande:runner});
  assert.deepEqual(r,{threadId:identifiantFil,runId:identifiantTour});
  assert.deepEqual(actions[3].arguments.workspaceStrategy,{type:'root'});
  assert.deepEqual(actions.slice(0,3),['initialize','notifications/initialized','tools/call']);
  assert.equal(actions[3].name,'t3_thread_launch');
  assert.equal(actions[3].arguments.runtimeMode,'approval-required');
  assert.equal(actions[3].arguments.message,demande.prompt);
  assert.ok(actions[3].arguments.clientRequestId);
  assert.ok(!('environmentId' in actions[3].arguments));
  assert.equal(actions.at(-1),'fin');
  assert.equal(appels.length,2);
  assert.deepEqual(appels[0].slice(0,9),['auth','session','issue','--subject','mcp-client','--scope','orchestration:read','--scope','orchestration:operate']);
  assert.ok(appels[0].includes('2m'));
  assert.deepEqual(appels[1],['auth','session','revoke','session-test']);
  assert.ok(!JSON.stringify(appels).includes(demande.prompt));
});

test('Atelier · aucun envoi si l’adresse, la session ou la destination ont changé',async () => {
  for (const serveur of ['https://exemple.invalid','http://127.0.0.1:53621','http://127.0.0.1:53620/autre']) {
    const {options,events} = testeur();
    await assert.rejects(lancerDansAtelier({...options,serveur}),/adresse locale/);
    assert.deepEqual(events,[]);
  }
  const {events,options} = testeur();
  await assert.rejects(lancerDansAtelier({...options,verifier:async () => false}),{code:'t3-destination'});
  assert.ok(!events.includes('tools/call'));
  assert.equal(events.at(-2),'fin');
  assert.equal(events.at(-1)[2],'revoke');
  const second = testeur();
  await assert.rejects(lancerDansAtelier({...second.options,commande:async args => {
    const res = await second.options.commande(args);
    return res.replace('orchestration:read','settings:write');
  }}),{code:'t3-session'});
  assert.deepEqual(second.events.map(a => a[2]),['issue','revoke']);
});

test('Atelier · perte de réponse ou signature incorrecte, aucune seconde tentative ni fuite',async () => {
  for (const fn of [
    () => { throw Error('test-local-seulement ' + demande.prompt); },
    () => ({projectId:'autre',threadId:'fil'}),
    () => ({threadId:'fil',runId:null}),
    () => ({threadId:'fil',runId:identifiantTour}),
    () => ({threadId:'--commande'}),
  ]) {
    const {options,events} = testeur(fn);
    await assert.rejects(lancerDansAtelier(options), e => e.code === 't3-incertain' &&
      !e.message.includes('test-local-seulement') && !e.message.includes(demande.prompt));
    assert.equal(events.filter(a => a === 'tools/call').length,1);
    assert.equal(events.at(-1)[2],'revoke');
    assert.ok(!JSON.stringify(events).includes('full-access'));
  }
});
test('Atelier · identité du serveur actif contrôlée avant chaque transmission du jeton',async t=>{
  const home = await mkdtemp(join(tmpdir(),'nx-preuve-instance-'));
  t.after(() => rm(home,{recursive:true,force:true}));
  await mkdir(join(home,'userdata'));
  const conf = {...demande,home};
  const chemin = join(home,'userdata','server-runtime.json');
  const runtime = {version:1,serverVersion:'0.1.16',pid:process.pid,host:'127.0.0.1',port:demande.port,
    origin:demande.serveur,startedAt:new Date().toISOString()};
  const ecrire = patch => writeFile(chemin,JSON.stringify({...runtime,...patch}));
  const identite = () => identiteServeurT3(conf);
  const {events,options} = testeur();
  for (const patch of [{pid:-1},{port:56789},{origin:'http://127.0.0.1:53621'},{host:'0.0.0.0'},
      {startedAt:''},{version:2},{serverVersion:'0.1.17'}]) {
    await ecrire(patch);
    await assert.rejects(lancerDansAtelier({...options,identite}), {code:'t3-destination'});
  }
  assert.equal(events.length,0);
  await ecrire({});
  assert.ok(identite());
  await assert.rejects(lancerDansAtelier({...options,identite, commande:async (...args) => {
    const resultat = await options.commande(...args);
    await ecrire({startedAt:'2026-03-03T20:20:20Z'});
    return resultat;
  }}), {code:'t3-destination'});
  assert.deepEqual(events.map(a=>a[2]),['issue','revoke']);
});

test('Atelier · une option Antigravity doit exister dans le catalogue actif',async ()=>{
  for (const options of [[],[{id:'thinking_level',values:['HIGH','LOW']}],[{id:'thought_level',values:['low','medium']}]]) {
    let recu;
    const {runner,transport} = simulationAtelier(data=>{recu=data;return {threadId:'fil'};},[],options);
    const modelSelection = {instanceId:'antigravity',model:'gemini-4-neon',options:[{id:'thought_level',value:'high'}]};
    const action = lancerDansAtelier({...demande,commande:runner,transport,modelSelection});
    if (options[0]?.id === 'thought_level') {
      await assert.rejects(action,{code:'t3-modele'});
      assert.equal(recu,undefined);
    } else {
      const rep = await action;
      if (options.length) assert.deepEqual(recu.modelSelection.options,[{id:'thinking_level',value:'HIGH'}]);
      else {
        assert.equal(recu.modelSelection.options,undefined);
        assert.match(rep.avertissement,/par défaut/);
      }
    }
  }
});
