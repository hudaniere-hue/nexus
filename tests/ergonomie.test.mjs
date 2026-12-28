import test from 'node:test';
import assert from 'node:assert/strict';
import { formDraft, useDraft, discardSent, copyParts, touchDraft, targetChanged, describeParts } from '../public/js/brouillons.mjs';
import { presetDemande } from '../public/js/views/demande.mjs';
import { filterCommands, navAliases } from '../public/js/commandes.mjs';
import { projectsForSelection } from '../public/js/views/projects.mjs';
import { localToolsCheck } from '../public/js/node-agents.mjs';
import { testSshNode } from '../server/runner.mjs';
import { bindNoteSearch } from '../public/js/views/notes/recherche.mjs';

import { threadTimeoutSelection } from '../public/js/models.mjs';

test('Échanges · le choix de cinq minutes reste distinct des anciens délais automatiques', () => {
  assert.equal(threadTimeoutSelection({timeoutSec:300}),0);
  assert.equal(threadTimeoutSelection({timeoutSec:300,timeoutExplicit:true}),300);
  assert.equal(threadTimeoutSelection({timeoutSec:0,timeoutExplicit:false}),0);
  assert.equal(threadTimeoutSelection({timeoutSec:600}),600);
});

const context = () => ({
  ui:{}, state:{ projects:[
    { id:'rive', name:'Rive', path:'/dossier/rive', tag:'Lecture' },
    { id:'parc', name:'Parc', path:'/dossier/parc', tag:'Archives' },
  ]},
});

test('Brouillons · destinations et formulaires ont chacun leurs pièces et leurs contrôles', () => {
  const ctx = context(), {ui} = ctx;
  const a = useDraft(ui, formDraft(ctx, 'rive'));
  Object.assign(a,{title:'A',text:'Question',rights:'ask',confirmed:true,checks:{ok:true}});
  a.pieces.context = 'Contrat';
  a.pieces.files.push({name:'Note.txt',size:3,b64:'YWJj'});
  for (const [id,advanced] of [['',false],['parc',false],['rive',true],['',true]]) {
    const b = useDraft(ui, formDraft(ctx,id,advanced), advanced);
    assert.deepEqual(b.pieces, {context:'',files:[]});
    assert.equal(b.text,'');
    assert.notEqual(b.pieces,a.pieces);
  }
  assert.equal(useDraft(ui,formDraft(ctx,'rive')),a);
  assert.match(describeParts(a), /contexte ajouté · 1 fichier joint · Note.txt/);
  assert.equal(a.confirmed,false);
  assert.equal(a.checks,null);
  assert.equal(ui.threadContext.files.length,0);
});

test('Brouillons · la copie se limite aux choix, sans transporter les autorisations', () => {
  const ctx=context(), a=formDraft(ctx,'rive'), b=formDraft(ctx,'parc');
  Object.assign(a,{text:'Plan',title:'Question',rights:'ask',nodeId:'autre',localTools:['web']});
  a.pieces = {context:'Privé',files:[{name:'privé.txt'},{name:'public.txt'}]};
  assert.equal(copyParts(a,b,{question:true,context:false,files:[1]}),true);
  assert.equal(b.text,'Plan');
  assert.equal(b.title,'Question');
  assert.deepEqual(b.pieces,{context:'', files:[{name:'public.txt'}]});
  assert.equal(b.rights,'plan');
  assert.equal(b.nodeId,undefined);
  assert.equal(b.localTools,undefined);
  b.pieces.files[0].name='modification';
  assert.equal(a.pieces.files[1].name,'public.txt');
  b.busy=true;
  assert.equal(copyParts(a,b,{files:[]}),false);
  assert.equal(copyParts(a,a,{files:[]}),false);
});

test('Brouillons · un envoi tardif préserve la saisie suivante et la destination courante', () => {
  const ctx=context(), a=useDraft(ctx.ui,formDraft(ctx,'rive'));
  const sent=a.revision;
  a.text='Autre idée';
  touchDraft(a);
  assert.equal(discardSent(ctx.ui,a,sent),false);
  assert.equal(formDraft(ctx,'rive').text,'Autre idée');
  const b=useDraft(ctx.ui,formDraft(ctx,'parc'));
  assert.equal(discardSent(ctx.ui,a,a.revision),true);
  assert.equal(ctx.ui.demande,b);
  assert.equal(formDraft(ctx,'rive').text,'');
  assert.equal(discardSent(ctx.ui,a,a.revision),false);
});

test('Brouillons · une piste ne reprend aucune pièce et le refus protège le texte initial', t => {
  const ctx=context();
  const a=useDraft(ctx.ui,formDraft(ctx,'rive'));
  a.text='Début';
  a.pieces.files.push({name:'Exemple.txt'});
  a.pieces.context='Contexte initial';
  const restore=Object.getOwnPropertyDescriptor(globalThis,'confirm');
  t.after(()=>{if(restore) Object.defineProperty(globalThis,'confirm',restore); else delete globalThis.confirm;});
  globalThis.confirm=()=>false;
  assert.equal(presetDemande(ctx,'rive',{text:'Autre piste'}),false);
  assert.equal(a.text,'Début');
  assert.equal(a.pieces.files.length,1);
  globalThis.confirm=()=>true;
  assert.equal(presetDemande(ctx,'rive',{text:'Autre piste'}),true);
  assert.equal(a.pieces.files.length,0);
  assert.equal(a.pieces.context,'');
  assert.equal(presetDemande(ctx,'parc',{appendContext:'Résultat'}),true);
  assert.equal(a.pieces.context,'');
  assert.equal(ctx.ui.demande.pieces.context,'Résultat');
});

test('Projets · destination directe, filtre compatible, dossier déplacé et référence absente', () => {
  const ctx=context(), {projects}=ctx.state;
  const ui={projectTagFilter:'Lecture',selectedProjectId:'rive'};
  assert.deepEqual(projectsForSelection(projects,ui),[projects[0]]);
  ui.selectedProjectId='parc';
  assert.equal(projectsForSelection(projects,ui).length,2);
  assert.equal(ui.projectTagFilter,'');
  ui.selectedProjectId='inconnu';
  projectsForSelection(projects,ui);
  assert.equal(ui.selectedProjectId,'inconnu');
  const a=formDraft(ctx,'rive');
  assert.equal(targetChanged(a,projects),false);
  assert.equal(targetChanged(a,[]),true);
  assert.equal(targetChanged(a,[{...projects[0],nodeId:'portable'}]),true);
  assert.equal(targetChanged(a,[{...projects[0],path:'/autre'}]),true);
  assert.equal(targetChanged(formDraft(ctx,''),[]),false);
});

test('Palette · les noms de pages et leurs alias passent avant les missions, accents facultatifs', () => {
  const items = [{label:'Prompt Studio',badge:'Mission'},
    ...Object.entries(navAliases).map(([id,names]) => ({label:id,id,names}))];
  for (const [term,id] of [['Studio','images'],['IMAGES','images'],['echanges','threads'],['Échanges','threads'],
    ['fils','threads'],['demande   ponctuelle','demande'],['apercu','livrables'],['memoire','obsidian']]) {
    assert.equal(filterCommands(items,term)[0]?.id,id,term);
  }
  assert.equal(filterCommands(items,'inconnu').length,0);
  assert.equal(filterCommands(items,'')[0],items[0]);
});

test('Machines · le test local et la carte utilisent les mêmes disponibilités sans contacter SSH', async () => {
  for (const agy of [true,false]) for (const claude of [true,false]) {
    const env={host:'Laboratoire',tools:{agy:{available:agy},claude:{available:claude}}};
    const check = await testSshNode({id:'local',type:'local'},env);
    assert.deepEqual(check.tools,{agy,claude});
    assert.deepEqual(check,localToolsCheck(env));
  }
});

test('Obsidian · une réponse périmée ou un dialogue fermé ne peut pas ouvrir une note', async t => {
  const before = Object.getOwnPropertyDescriptor(globalThis,'document');
  t.after(()=>{ if(before) Object.defineProperty(globalThis,'document',before); else delete globalThis.document; });
  const dialog={open:true}, input={value:'ancienne',isConnected:true,closest:()=>dialog}, scope={};
  globalThis.document={activeElement:input};
  const calls=[], rendered=[], opened=[];
  const list={isConnected:true,setAttribute(){},removeAttribute(){},querySelector(){return {click:()=>opened.push(rendered.at(-1))}}};
  bindNoteSearch(input, scope, list, {
    read: value=>new Promise((resolve,reject)=>calls.push({value,resolve,reject})),
    render: rows=>rendered.push(rows),
  });
  const enter=()=>input.onkeydown({key:'Enter',preventDefault(){}});
  input.value='récente';
  input.oninput();
  enter();
  assert.deepEqual(calls.map(c=>c.value),['ancienne','récente']);
  calls[1].resolve('récente');
  await Promise.resolve();
  calls[0].resolve('ancienne');
  await Promise.resolve();
  assert.deepEqual(rendered,['récente']);
  assert.deepEqual(opened,['récente']);
  enter();
  scope.onchange();
  calls[2].reject(new Error('Ancienne réponse'));
  calls[3].resolve('nouveau périmètre');
  await Promise.resolve();
  assert.deepEqual(opened,['récente']);
  assert.deepEqual(rendered,['récente','nouveau périmètre']);
  enter();
  dialog.open=false;
  calls[4].resolve('dialogue fermé');
  await Promise.resolve();
  assert.deepEqual(opened,['récente']);
});
