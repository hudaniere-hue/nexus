import test from 'node:test';
import assert from 'node:assert/strict';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { tmpdir } from 'node:os';
import fs from 'node:fs/promises';
import { createServer } from 'node:net';
import { once } from 'node:events';
import { demarrerEssai, dossierEssai } from '../outils/essai-129.mjs';
import { dansChromium } from './aide-chromium.mjs';

async function portLibre() {
  const instance = createServer();
  instance.listen(0,'127.0.0.1');
  await once(instance,'listening');
  const port = instance.address().port;
  await new Promise(resolve=>instance.close(resolve));
  return port;
}

test('Démo 1.29 · le coffre par défaut reste hors du code et chaque copie est indépendante', () => {
  const code = dirname(dirname(fileURLToPath(import.meta.url)));
  assert.equal(dossierEssai(),code+'.essai-129');
  assert.equal(dirname(dossierEssai()),dirname(code));
  assert.notEqual(dossierEssai(code+'-bis'),dossierEssai());
});

test('Démo 1.29 · un dossier voisin déjà occupé reste intact', async t => {
  const dir = await fs.realpath(await fs.mkdtemp(join(tmpdir(),'nx-occupe-')));
  t.after(() => fs.rm(dir,{force:true,recursive:true}));
  const fichier = join(dir,'document-existant.txt');
  await fs.writeFile(fichier,'à garder');
  await assert.rejects(demarrerEssai({dir,port:await portLibre()}), /dossier dédié/);
  assert.deepEqual(await fs.readdir(dir),['document-existant.txt']);
  assert.equal(await fs.readFile(fichier,'utf8'),'à garder');
});

test('Démo 1.29 · aucun lancement, projet et coffre dédiés, même document au redémarrage', {timeout:120000}, async t => {
  const original = {...process.env};
  const root = await fs.realpath(await fs.mkdtemp(join(tmpdir(),'nx-essai-')));
  const dir = dossierEssai(join(root,'Copie NEXUS'));
  const port = await portLibre();
  let instance;
  const fermer = async () => {
    const server = instance?.server;
    if (!server?.listening) return;
    server.closeAllConnections();
    await new Promise(resolve=>server.close(resolve));
    await server.notesClosed;
  };
  t.after(async () => {
    await fermer();
    for (const key of Object.keys(process.env)) if (!(key in original)) delete process.env[key];
    Object.assign(process.env,original);
    await fs.rm(root,{force:true,recursive:true,maxRetries:10,retryDelay:200});
  });
  const base = 'http://127.0.0.1:' + port;
  const api = async (target,body,status=200) => {
    const r = await fetch(base + '/api/' + target, {
      method:body ? 'POST' : 'GET', body:body ? JSON.stringify(body) : undefined,
      headers:{'Content-Type':'application/json', Origin:base, 'Sec-Fetch-Site':'same-origin'},
    });
    const data = await r.json();
    assert.equal(r.status,status,target + ' ' + JSON.stringify(data).slice(0,200));
    return data;
  };
  instance = await demarrerEssai({dir,port});
  const id = instance.url.split('/').at(-1);
  assert.ok(id.startsWith('ap-'));
  assert.equal(instance.server.address().address,'127.0.0.1');
  const state = await api('state');
  assert.equal(state.env.essai,true);
  assert.deepEqual(state.runs.map(r=>r.kind),['thread','thread']);
  assert.deepEqual(state.projects.map(p=>p.path),[join(dir,'Projet')]);
  assert.equal(state.skills.length,0);
  assert.ok((await api('notes/configuration')).folders.rivage);
  assert.equal((await api('apercus/'+id)).revision,2);
  assert.equal((await api('apercus/'+id)).notes.length,1);
  for (const route of ['run/duel','threads','t3/discuter','notes/relier','projects','mise-a-jour']) {
    await api(route,{},403);
  }
  await api('apercus',{fichier:'exemple.md'},403);
  if (process.env.NEXUS_TEST_CHROMIUM) {
    // Conserver pour Chrome le profil système de lancement, avec un répertoire utilisateur éphémère.
    for (const key of ['USERPROFILE','HOME','APPDATA','LOCALAPPDATA']) if (original[key]) process.env[key]=original[key];
    await dansChromium(root,async ({appel,lire,attendre,cliquer,photo})=>{
      await appel('Page.navigate',{url:instance.url});
      await attendre('document.querySelector("#ap-stage h1")?.textContent.includes("samedi")');
      await attendre('document.querySelector("#ap-stage canvas")?.width > 0');
      await attendre('document.querySelector("#page-title").textContent.includes("Démo locale")');
      await photo('livrables-essai');
      await cliquer('#lv-compare');
      await attendre('document.querySelector(".lr-comparaison")?.innerText.includes("1 800")');
      await cliquer('#lv-compare');
      await cliquer('#lv-source');
      await attendre('document.activeElement?.dataset.msgId === "rep-1"');
      await lire('location.hash = "#/bibliotheque/essai-1"');
      await attendre('document.querySelector("[data-history-detail]")?.innerText.includes("200 visites")');
    });
  }
  await api('apercus/'+id+'/notes',{texte:'Question conservée'},201);
  await fermer();
  instance = await demarrerEssai({dir,port});
  assert.equal(instance.url,base+'/#/livrables/'+id);
  assert.equal((await api('apercus/'+id)).notes.length,2);
  assert.equal((await api('apercus')).resultats,2);
});
