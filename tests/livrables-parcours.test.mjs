import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, dirname, basename } from 'node:path';
import { dansChromium } from './aide-chromium.mjs';

const executable = process.env.NEXUS_TEST_CHROMIUM;
test('Parcours Livrables, de la réponse à la décision privée, sans T3 ni IA', {
  skip: !executable && 'Définir NEXUS_TEST_CHROMIUM pour ce test', timeout:120000,
}, async t => {
  const root = await fs.realpath(await fs.mkdtemp(join(tmpdir(), 'nx-parcours-129-')));
  const vault = join(root, 'Coffre'), projet = join(root, 'Projet'), data = join(root, 'fixture');
  const env = {...process.env};
  let server;
  t.after(async () => {
    if (server?.listening) {
      server.closeAllConnections();
      await new Promise(resolve => server.close(resolve));
      await server.notesClosed;
    }
    process.env = env;
    if (dirname(root) === tmpdir() && basename(root).startsWith('nx-parcours-129-')) {
      await fs.rm(root, {force:true,recursive:true,maxRetries:8,retryDelay:200});
    }
  });
  await fs.mkdir(projet);
  await fs.mkdir(join(root,'Studio'));
  Object.assign(process.env, {
    HOME:root, USERPROFILE:root, NEXUS_DATA_DIR:data, NEXUS_PORT:'56239', T3CODE_HOME:join(root,'simulation'),
    NEXUS_T3_CLI:'', NEXUS_NO_QUOTA:'1', NEXUS_NO_DRIVE_WATCH:'1', NEXUS_NO_MAJ_CHECK:'1',
    NEXUS_NO_DOT:'1', NEXUS_NO_VEILLEUR:'1',
  });
  const {setProbeToolForTests} = await import('../server/config.mjs');
  setProbeToolForTests(async () => ({available:false,version:''}));
  const {createNexusServer} = await import('../server/index.mjs');
  const {saveProjects} = await import('../server/store.mjs');
  const {createApercu, getApercu} = await import('../server/apercus.mjs');
  const {ecrireFils} = await import('./aide-fils.mjs');
  server = await createNexusServer();
  // La page d’accueil et les jauges sont hors de ce scénario. Toute commande est interdite.
  const [handler] = server.listeners('request');
  const interdites = [];
  server.removeListener('request', handler);
  server.on('request',(req,res) => {
    const path = req.url.split('?')[0];
    const stub = { '/api/gdrive':{available:false,folders:[]}, '/api/home':{}, '/api/quota':{}, '/api/t3/etat':{configure:false,disponible:false},
      '/api/t3/fils':[], '/api/permissions':[] };
    if (Object.hasOwn(stub,path)) {
      res.writeHead(200,{'Content-Type':'application/json'});
      return res.end(JSON.stringify(stub[path]));
    }
    if (/^\/api\/(run\/|t3\/|threads\/.*\/(send|reply|tour|envoyer))/.test(path)) {
      interdites.push(path);
      res.writeHead(403);
      return res.end('{}');
    }
    return handler(req,res);
  });
  await new Promise(resolve => server.listen(0,'127.0.0.1',resolve));
  const base = 'http://127.0.0.1:' + server.address().port;
  const api = async (path, body) => {
    const r = await fetch(base + '/api/' + path,{method:body?'POST':'GET',headers:{'Content-Type':'application/json',Origin:base,'Sec-Fetch-Site':'same-origin'},body:body && JSON.stringify(body)});
    const result = await r.json();
    assert.ok(r.ok,JSON.stringify(result));
    return result;
  };
  await saveProjects([{id:'atlas',name:'Atlas',path:projet},{id:'studio',name:'Studio',path:join(root,'Studio')}]);
  await api('notes/relier',{vault,projectId:'atlas',revision:(await api('notes/configuration')).revision});
  const now = new Date().toISOString();
  const texte = '# Rapport de lancement\n\nNous retenons le scénario progressif.\n\n## Étapes\n\n- Essai pilote\n- Validation\n\n## Planning\n\n| Étape | Durée |\n| --- | --- |\n| Pilote | 12 jours |\n| Bilan | 2 jours |';
  const fil = {id:'fil-atlas',title:'Préparation du lancement',projectId:'atlas',createdAt:now,updatedAt:now,seenAt:now,
    status:'idle', participants:{a:{agent:'claude',nodeId:'local',cwd:projet}}, sessions:{a:{started:false}},
    messages:[{id:'msg-rep',author:'a',text:texte,runId:'run-1',at:now,status:'success'}],
    auto:{active:false,remaining:0,used:0}};
  await ecrireFils(data,[fil]);
  const archive = {
    id:'mission-archive-1', title:'Bilan des essais', type:'mission', projectId:'atlas', status:'success',
    prompt:'Préparer le bilan', createdAt:now, startedAt:now, finishedAt:now, archivedAt:now,
    entries:[{ agent:'claude', label:'Essai', status:'success', displayCommand:'simulation', durationMs:10,
      stdout:'# Bilan archivé\n\nLa phase pilote est terminée.', stderr:'' }],
  };
  await fs.mkdir(join(data,'archives'),{recursive:true});
  await fs.writeFile(join(data,'archives','runs-2026-03.jsonl'),JSON.stringify(archive)+'\n');
  const autre = await createApercu({projectId:'studio',titre:'Autre projet',contenu:'Une autre réponse'});
  const doc = await createApercu({projectId:'atlas',titre:'Plan de lancement',contenu:texte,
    origin:{kind:'nexus',threadId:fil.id,runId:'run-1',messageId:'msg-rep',slot:'A'}});
  process.env.USERPROFILE = env.USERPROFILE || root;
  process.env.HOME = env.HOME || root;
  await dansChromium(root,async ({appel,lire,attendre,cliquer,saisir,photo,taille}) => {
    await appel('Page.navigate',{url:base + '/#/livrables/' + doc.id});
    await attendre('document.querySelector("#ap-stage h1")?.textContent.includes("Rapport de lancement")');
    await attendre('document.querySelector("#ap-history-list")?.innerText.includes("Autre projet")');
    await attendre('!document.querySelector("#nc-archive").hidden');
    await photo('livrables-bureau');
    await taille(1280,720);
    await cliquer('#ap-notes-btn');
    await attendre('!document.querySelector("#ap-notes-drawer").hidden && document.querySelector("#ap-history").hidden');
    assert.ok(await lire('document.querySelector("#ap-stage").clientHeight >= 200'));
    await saisir('#ap-note-input','Préciser le coût du pilote');
    await cliquer('#ap-note-save');
    await attendre('document.querySelector("#ap-notes-list")?.innerText.includes("coût du pilote")');
    assert.equal((await getApercu(doc.id)).lu,true);
    assert.equal((await getApercu(autre.id)).lu,false);
    await photo('livrables-annotations');
    await cliquer('#ap-notes-close');
    assert.equal(await lire('document.activeElement.id'),'ap-notes-btn');
    assert.equal(await lire('document.querySelector("#ap-history").hidden'), false);
    await taille(1366,820);
    await cliquer('#lv-add');
    await cliquer('.lv-dialog details summary');
    await saisir('.lv-dialog textarea', texte.replace('12 jours','14 jours') + '\n\n**Budget** · 1 800 €');
    await cliquer('.lv-dialog [data-paste]');
    await attendre('!document.querySelector(".lv-dialog[open]") && document.querySelector("#ap-stage").innerText.includes("Budget")');
    const v2 = await lire('location.hash.split("/").at(-1)');
    assert.notEqual(v2, doc.id);
    assert.equal((await getApercu(v2)).notes[0].texte,'Préciser le coût du pilote');
    await cliquer('#lv-compare');
    await attendre('document.querySelector(".lr-comparaison")?.innerText.includes("Budget")');
    await photo('livrables-comparaison');
    await cliquer('#lv-compare');
    await attendre('document.querySelector("#ap-stage h1")');
    await cliquer('#lv-approve');
    await attendre('document.querySelector("#lv-approve").getAttribute("aria-pressed") === "true"');
    await cliquer('#ap-save-btn');
    await cliquer('#lv-decision');
    await saisir('.nv-dialog [name=decision]','Valider le pilote sur quatorze jours');
    await photo('livrables-decision');
    await cliquer('.nv-dialog [type=submit]');
    await attendre('!document.querySelector(".nv-dialog[open]")');
    const notes = await api('projects/atlas/obsidian');
    assert.ok(notes.notes.some(n => n.file.includes('Plan de lancement')),JSON.stringify(notes.notes.map(n => n.file)));
    await attendre('document.querySelector("#nc-panel [data-do=n-source]")?.getClientRects().length');
    await attendre('document.querySelector("#nc-panel").innerText.includes("Valider le pilote sur quatorze jours")');
    await photo('livrables-apres-decision');
    await cliquer('#nc-panel [data-do=n-source]');
    await attendre('document.querySelector("#ap-stage h1")?.getClientRects().length && location.hash.endsWith("' + v2 + '")');
    await cliquer('#ap-history-btn');
    await taille(390,844);
    await attendre('document.querySelector("#ap-stage h1")?.getClientRects().length');
    await photo('livrables-mobile');
    assert.equal(await lire('document.documentElement.scrollWidth <= innerWidth'), true);
    await cliquer('#ap-toc-btn');
    await attendre('document.querySelector("#ap-toc-btn").getAttribute("aria-expanded") === "true" && document.querySelector("#ap-toc button")?.getClientRects().length');
    await cliquer('#ap-toc .lvl-2');
    await attendre('document.querySelector("#ap-toc").hidden && document.activeElement.matches("#ap-stage h2")');
    await cliquer('#ap-history-btn');
    await cliquer('#ap-history-list [data-ap-open="' + v2 + '"]');
    await attendre('document.activeElement.id === "ap-doc-title" && document.querySelector("#ap-stage h1")?.getClientRects().length');
    await cliquer('#ap-notes-btn');
    assert.ok(await lire('document.querySelector("#ap-stage").clientHeight >= 230'));
    await cliquer('#ap-notes-close');
    await cliquer('#ap-save-btn');
    await attendre('!document.querySelector("#ap-save-menu").hidden');
    assert.ok(await lire('document.querySelector("#ap-save-menu").getBoundingClientRect().left >= 0'));
    await cliquer('#ap-save-btn');
    await taille(1366,820);
    await cliquer('#lv-corrections');
    await attendre('document.querySelector(".lv-dialog textarea")?.value.includes("coût du pilote")');
    await cliquer('.lv-dialog [data-prepare]');
    await attendre('document.querySelector("#thread-reply")?.value.includes("coût du pilote")');
    assert.equal(await lire('document.activeElement.id'),'thread-reply');
    assert.equal((await api('threads/fil-atlas')).messages.length,1);
    const f10 = async () => {
      for (const type of ['keyDown','keyUp']) {
        await appel('Input.dispatchKeyEvent',{type,key:'F10',code:'F10',windowsVirtualKeyCode:121});
      }
    };
    assert.equal(await lire('window.dispatchEvent(new KeyboardEvent("keydown",{key:"F10",shiftKey:true,cancelable:true}))'),true);
    await f10();
    await attendre('document.querySelector("#ap-stage h1")?.getClientRects().length && location.hash.endsWith("' + v2 + '")');
    await attendre('document.querySelector("#lv-scope-thread").getAttribute("aria-pressed") === "true"');
    assert.equal(await lire('document.querySelector("#ap-history-list").innerText.includes("Autre projet")'),false);
    // Bloquer la réponse sans minuterie pour vérifier que les boutons du fil
    // précédent ne sont jamais exposés le temps de récupérer les messages.
    await lire(`window.fetchFil = window.fetch;
      window.fetch = async (...args) => {
        if (String(args[0]) === '/api/threads') await new Promise(resolve => window.debloquerFil = resolve);
        return window.fetchFil(...args);
      }; true`);
    await f10();
    await attendre('location.hash === "#/fils/fil-atlas" && !!window.debloquerFil');
    assert.equal(await lire('!!document.querySelector("[data-livrables-msg=msg-rep]")?.getClientRects().length'),false);
    await lire('window.fetch = window.fetchFil; window.debloquerFil()');
    await attendre('location.hash === "#/fils/fil-atlas" && document.querySelector("#thread-reply")?.value.includes("coût du pilote")');
    await cliquer('[data-livrables-msg=msg-rep] [data-livrable=answer]');
    await attendre('document.querySelector("#ap-stage h1")?.getClientRects().length && location.hash.endsWith("' + doc.id + '")');
    await cliquer('#lv-source');
    await attendre('document.activeElement.dataset.msgId === "msg-rep"');
    await photo('livrables-source');
    assert.equal(await lire('document.querySelector("#thread-reply").value.includes("coût du pilote")'), true);
    const svg = await createApercu({titre:'Schéma du pilote',format:'svg',auteur:'Toi',
      contenu:'<svg xmlns="http://www.w3.org/2000/svg" width="300" height="160"><rect width="300" height="160" fill="#4895ac"/><circle cx="150" cy="80" r="52" fill="white"/></svg>'});
    await lire('location.hash = "#/livrables/' + svg.id + '"');
    await cliquer('#lv-classer');
    await saisir('.lv-dialog select','atlas');
    await cliquer('.lv-dialog [data-assign]');
    await attendre('!document.querySelector(".lv-dialog[open]") && !document.querySelector("#nc-archive").hidden');
    assert.equal((await getApercu(svg.id)).projectId, 'atlas');
    await cliquer('#ap-save-btn');
    await cliquer('#nc-archive');
    await cliquer('#nc-files');
    await cliquer('.nv-dialog [type=submit]');
    await attendre('!document.querySelector(".nv-dialog[open]") && document.querySelector("#nc-panel [data-do=n-source]")?.getClientRects().length');
    await attendre('document.querySelector("#nc-panel img")?.naturalWidth > 0');
    await photo('livrables-dessin');
    assert.equal((await getApercu(svg.id)).lieAuCoffre,true);
    await lire('location.hash = "#/discussion/atlas/' + v2 + '"');
    await attendre('location.hash === "#/livrables/' + v2 + '" && document.querySelector("#ap-stage")?.innerText.includes("1 800")');
    await lire('location.hash = "#/discussion/atlas/' + autre.id + '"');
    await attendre('document.querySelector("#ap-stage")?.innerText.includes("n’appartient plus au projet")');
    assert.equal((await getApercu(autre.id)).lu,false);
    await lire('location.hash = "#/bibliotheque/mission-archive-1"');
    await attendre('document.querySelector("[data-history-detail]")?.innerText.includes("Bilan archivé")');
    await cliquer('[data-livrables-entry] [data-livrable=answer]');
    await attendre('document.querySelector("#ap-stage h1")?.textContent.includes("Bilan archivé")');
    const ancienId = await lire('location.hash.split("/").at(-1)');
    assert.equal((await getApercu(ancienId)).origin.runId, archive.id);
    await cliquer('#lv-source');
    await attendre('document.activeElement?.hasAttribute("data-history-detail") && location.hash.endsWith("mission-archive-1")');
    const md = await api('runs/' + archive.id + '/export',{});
    assert.match(await fs.readFile(md.filePath,'utf8'), /La phase pilote est terminée/);
    await lire('location.hash = "#/bibliotheque/mission-absente"');
    await attendre('document.querySelector("[data-history-detail] [role=alert]")?.innerText.includes("mission-absente")');
  });
  assert.deepEqual(interdites,[]);
});
