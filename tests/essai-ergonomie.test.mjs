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

test('Démo des parcours · trois projets, exemples modifiables sans doublon et aucun appel réel', {timeout:140000}, async t => {
  const original = {...process.env};
  const root = await fs.realpath(await fs.mkdtemp(join(tmpdir(),'nx-essai-')));
  const code = join(root,'Copie NEXUS');
  const dir = dossierEssai(code,true);
  assert.notEqual(dir,dossierEssai(code));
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
  for (let essai=0; essai<2; essai++) {
    instance = await demarrerEssai({dir,port,ergonomie:true});
    assert.equal(instance.url,base+'/#/demande/rivage');
    assert.equal(instance.server.address().address,'127.0.0.1');
    const state = await api('state');
    assert.ok(state.env.essai);
    assert.deepEqual(state.projects.map(p=>p.id).sort(),['jardin','rivage','soleil']);
    assert.ok(state.projects.every(p=>dirname(p.path)===dir));
    assert.equal(state.runs.length,40);
    assert.ok(state.runsMore);
    const suite = await api('history?after='+state.runs.at(-1).id);
    assert.deepEqual(suite.rows.map(r=>r.id),['exemple-38','bilan-littoral']);
    assert.equal((await api('history?q=evaluation')).rows[0].title,'Évaluation trimestrielle');
    assert.equal((await api('queue')).fonds.derniers[0].projectId,'jardin');
    assert.equal((await api('images/ia-locale')).available,false);
    assert.equal((await api('t3/etat')).configure,false);
    assert.equal((await api('apercus')).resultats,2);
    for (const route of ['demande/controle','threads','t3/discuter','notes/relier','projects','mise-a-jour','images/ia-locale']) {
      await api(route,{},403);
    }
    const {createBindings} = await import('../server/liaisons-notes.mjs');
    await fermer();
    const liaisons = createBindings(port);
    try {
      await liaisons.load();
      const dossier=await liaisons.context('rivage');
      const notes = await liaisons.disk.scan(dossier);
      assert.equal(notes.files.length,3);
      const note = notes.files.find(f=>f.file==='Budget 2027.md');
      assert.ok(note);
      const fichier=join(dossier.root,note.file);
      const body=await fs.readFile(fichier,'utf8');
      if (!essai) await fs.writeFile(fichier,body+'\nUn ajout personnel de démonstration.\n');
      else assert.match(body,/ajout personnel de démonstration/);
    } finally {await liaisons.close();}
  }
  await assert.rejects(demarrerEssai({dir,port}), /dossier dédié/);
  if (!process.env.NEXUS_TEST_CHROMIUM) return;
  instance = await demarrerEssai({dir,port,ergonomie:true});
  for (const key of ['USERPROFILE','HOME','APPDATA','LOCALAPPDATA']) if (original[key]) process.env[key]=original[key];
  await dansChromium(root,async ({appel,lire,attendre,cliquer,saisir,photo,erreurs})=>{
    await appel('Page.navigate',{url:instance.url});
    await attendre('document.querySelector("#dm-files") && document.querySelectorAll("[data-dm-project]").length === 4');
    await saisir('#dm-text','Une demande fictive');
    await cliquer('[data-dm-project=jardin]');
    assert.equal(await lire('document.querySelector("#dm-text").value'),'');
    await cliquer('[data-dm-project=rivage]');
    assert.equal(await lire('document.querySelector("#dm-text").value'),'Une demande fictive');
    await lire('location.hash = "#/bibliotheque"');
    await attendre('document.querySelector("#lib-more")');
    await saisir('#lib-query','evaluation');
    await attendre('document.querySelector("[data-open-run=bilan-littoral]")');
    await cliquer('[data-open-run=bilan-littoral]');
    await attendre('document.querySelector("[data-history-detail]").innerText.includes("14 sites")');
    await photo('exemple-historique');
    await lire('location.hash = "#/connaissances/rivage"');
    await attendre('document.querySelector(".nv-explorer input[type=search]")');
    await saisir('.nv-explorer input[type=search]','permanences');
    await attendre('document.querySelector(".nv-notes-list .nv-result")?.innerText.includes("Bilan du pilote")');
    assert.deepEqual(erreurs,[]);
  });
});
