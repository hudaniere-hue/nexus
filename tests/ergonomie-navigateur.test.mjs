import test from 'node:test';
import assert from 'node:assert/strict';
import { mesurer } from './aide-ergonomie.mjs';

test('Ergonomie NEXUS · parcours dans un Chromium vierge, projets et réponses fictifs', {
  skip: !process.env.NEXUS_TEST_CHROMIUM && 'Définir NEXUS_TEST_CHROMIUM pour ce test',
  timeout: 240000,
}, async t => mesurer(async ({go,cliquer,saisir,lire,attendre,tick,pause,taille,api,doubles,essais,id,photo})=>{
  const { getRuns,saveRuns,appendArchive } = await import('../server/store.mjs');
  const more = Array.from({length:39},(_,i)=>({
    id:'precedent-'+i, title:'Synthèse des séances '+i, projectId:'jardin', kind:'mission',
    createdAt:new Date(Date.UTC(2025,5,10,14,0,-i)).toISOString(), status:'success', durationMs:3000,
    entries:[{status:'success',agent:'agy',stdout:'Sortie fictive '+i}], prompt:'Consigne fictive '+i,
  }));
  await saveRuns([...(await getRuns()),...more]);
  await appendArchive('runs',[{...more[0],id:'archive-demo',title:'Évaluation trimestrielle',
    projectId:'soleil',createdAt:'2024-01-15T12:00:00Z'}]);
  const recent = await api('state');
  assert.equal(recent.runs.length,40);
  assert.equal(recent.runsMore,true);
  assert.ok(!JSON.stringify(recent.runs).includes('Sortie fictive'));
  const all=await api('history?after='+recent.runs.at(-1).id);
  assert.deepEqual(all.rows.map(r=>r.id),['precedent-38','archive-demo']);
  assert.ok(!JSON.stringify(all).includes('fictive'));
  const active = () => lire('document.activeElement?.id');
  const button = sel => lire('document.querySelector('+JSON.stringify(sel)+')?.innerText');
  const value = sel => lire('document.querySelector('+JSON.stringify(sel)+')?.value');
  const escape = () => tick('Escape',27);
  const enter = () => tick('Enter',13);
  const palette = () => tick('k',75,2);
  const focus = sel=>lire('document.querySelector('+JSON.stringify(sel)+').focus()');
  const delay = (pattern,ms) => lire(`window.baseFetch = window.fetch;
    window.fetch = async (...args) => {
      if (String(args[0]).includes(${JSON.stringify(pattern)})) {
        window.delayed = true;
        await new Promise(resolve=>setTimeout(resolve,${ms}));
      }
      return window.baseFetch(...args);
    }; true`);
  const reset = ()=>lire('window.fetch=window.baseFetch; window.delayed=false; true');
  await go('demande/rivage',1440,900);
  await lire('window.confirmed=[];window.confirm=text=>{confirmed.push(text);return false};true');
  await t.test('La question, le contexte et deux fichiers sont isolés, y compris sans projet', async()=>{
    await saisir('#dm-text','Préparer le compte rendu');
    await lire('document.querySelector("#dm-context").closest("details").open=true');
    await saisir('#dm-context','Contexte réservé à Rivage');
    await lire(`(()=>{
      const f=document.querySelector('#dm-files'),dt=new DataTransfer();
      for(const name of ['Budget.txt','Programme.txt']) dt.items.add(new File(['Fictif'],name,{type:'text/plain'}));
      f.files=dt.files; f.dispatchEvent(new Event('change',{bubbles:true}));
    })()`);
    await attendre('document.querySelector("#dm-summary").textContent.includes("2 fichiers joints")');
    assert.match(await button('#dm-summary'),/contexte ajouté.*Budget\.txt, Programme\.txt/);
    await cliquer('[data-dm-project=jardin]');
    await saisir('#dm-text','Autre projet');
    await cliquer('[data-dm-project=""]');
    assert.equal(await value('#dm-text'),'');
    assert.equal(await value('#dm-context'),'');
    await cliquer('[data-dm-project=jardin]');
    assert.equal(await value('#dm-text'),'Autre projet');
    assert.doesNotMatch(await button('#dm-files-list'),/Budget/);
    await cliquer('[data-dm-project=rivage]');
    assert.equal(await value('#dm-text'),'Préparer le compte rendu');
    assert.equal(await value('#dm-context'),'Contexte réservé à Rivage');
    await cliquer('#dm-copy');
    await saisir('#dm-copy-project','soleil');
    assert.equal(await lire('document.querySelectorAll("[data-copy-file]:checked,#dm-copy-context:checked").length'),0);
    await cliquer('[data-copy-file="1"]');
    await photo('ergonomie-copie');
    await cliquer('#dm-copy-apply');
    assert.equal(await lire('location.hash'),'#/demande/soleil');
    assert.match(await button('#dm-summary'),/1 fichier joint · Programme\.txt/);
    assert.doesNotMatch(await button('#dm-summary'),/Budget|contexte ajouté/);
    assert.equal(await value('#dm-context'),'');
    await cliquer('[data-dm-project=rivage]');
    assert.match(await button('#dm-summary'),/2 fichiers joints/);
  });
  await t.test('Une lecture de pièce tardive revient au bon brouillon et n’écrase jamais le suivant',async()=>{
    await cliquer('[data-dm-project=jardin]');
    await lire(`(()=>{
      const read=FileReader.prototype.readAsDataURL;
      FileReader.prototype.readAsDataURL=function(file){
        window.finishFile=()=>read.call(this,file);
      };
      try {
        const f=document.querySelector('#dm-files'),dt=new DataTransfer();
        dt.items.add(new File(['Annexe fictive'],'Annexe.txt',{type:'text/plain'}));
        f.files=dt.files; f.dispatchEvent(new Event('change',{bubbles:true}));
      } finally { FileReader.prototype.readAsDataURL=read; }
    })()`);
    assert.ok(await lire('document.querySelector("#dm-send").disabled && document.querySelector("#dm-copy").disabled'));
    await cliquer('[data-dm-project=rivage]');
    await lire('window.finishFile();true');
    await pause(120);
    assert.doesNotMatch(await button('#dm-summary'),/Annexe/);
    await cliquer('[data-dm-project=jardin]');
    await attendre('document.querySelector("#dm-summary").textContent.includes("Annexe.txt")');
    assert.equal(await value('#dm-text'),'Autre projet');
    assert.ok(!await lire('document.querySelector("#dm-send").disabled'));
    await cliquer('[data-dm-project=rivage]');
  });
  await t.test('Le changement de formulaire est explicite dans les deux sens',async()=>{
    await cliquer('#dm-old-form');
    await cliquer('#dm-copy-context');
    await cliquer('[data-copy-file="0"]');
    await cliquer('#dm-copy-apply');
    await attendre('document.querySelector("#thread-text")?.value === "Préparer le compte rendu"');
    assert.equal(await value('#thread-project'),'rivage');
    assert.equal(await value('#thread-context'),'Contexte réservé à Rivage');
    assert.match(await button('#thread-parts'),/1 fichier joint · Budget/);
    assert.match(await button('#thread-parts'),/Premier destinataire.*Autre IA.*Relais manuel/);
    await saisir('#thread-timeout','300');
    assert.match(await button('#thread-parts'),/5 min au plus par tour/);
    await saisir('#thread-timeout','0');
    assert.match(await button('#thread-parts'),/Délai automatique/);
    assert.ok(await lire('document.querySelector("#thread-project").getBoundingClientRect().top < document.querySelector("#thread-a-agent").getBoundingClientRect().top'));
    assert.equal(await lire('!!document.querySelector("#thread-new-btn")'),false);
    await taille(390,844);
    await attendre('document.querySelector("#thread-to-simple").getClientRects().length');
    assert.equal(await lire('document.querySelector("#thread-ask-btn").getClientRects().length'),0);
    await taille(1440,900);
    await attendre('!document.querySelector("#thread-to-simple").getClientRects().length');
    await saisir('#thread-project','jardin');
    assert.equal(await value('#thread-text'),'');
    assert.equal(await value('#thread-context'),'');
    await saisir('#thread-text','Texte à deux IA');
    await saisir('#thread-project','rivage');
    assert.equal(await value('#thread-text'),'Préparer le compte rendu');
    await cliquer('#thread-ask-btn');
    assert.match(await button('#dm-copy-note'),/remplacés/);
    await cliquer('#dm-advanced-only');
    await attendre('document.querySelector("#dm-summary")?.textContent.includes("2 fichiers joints")');
    await cliquer('[data-dm-project=jardin]');
    assert.equal(await value('#dm-text'),'Autre projet');
  });
  await t.test('Une modification ou un départ pendant le contrôle annule l’envoi',async()=>{
    await go('demande/rivage',1440,900);
    await lire(`window.baseFetch=window.fetch; window.transmis=[];
      window.fetch=async (path,options)=>{
        if(path==='/api/demande/controle') {
          await new Promise(r=>window.finishCheck=r);
          return Response.json({ok:true,attention:false,checks:[]});
        }
        if(path==='/api/threads' && options?.method==='POST') {
          transmis.push(JSON.parse(options.body));
          return Response.json({thread:{id:'fil-rivage'}});
        }
        return window.baseFetch(path,options);
      }; true`);
    try {
      await cliquer('#dm-send');
      await attendre('!!window.finishCheck');
      await saisir('#dm-text','Nouvelle rédaction');
      await lire('window.finishCheck();window.finishCheck=null;true');
      await attendre('!document.querySelector("#dm-send").disabled');
      assert.deepEqual(await lire('transmis'),[]);
      await cliquer('#dm-send');
      await attendre('!!window.finishCheck');
      await cliquer('[data-dm-project=jardin]');
      await lire('window.finishCheck();true');
      await pause(120);
      assert.deepEqual(await lire('transmis'),[]);
      assert.equal(await value('#dm-text'),'Autre projet');
    } finally {await reset();}
  });
  await t.test('Studio conserve le choix local et nomme chaque fournisseur avant envoi',async()=>{
    await lire('localStorage.setItem("nexus.images.reformuler","local")');
    await go('images',1440,900);
    await cliquer('#img-improve');
    await attendre('document.querySelector("#img-local-check") && !document.querySelector("#img-local-check").disabled');
    assert.equal(await value('#img-improve-agent'),'local');
    assert.ok(await lire('document.querySelector("#img-improve-go").disabled'));
    await lire('document.querySelector("#img-improve-go").scrollIntoView({block:"center",behavior:"instant"})');
    await photo('preuve-studio');
    doubles['/api/images/ia-locale']={available:true,rewriteModel:'Modèle de démonstration'};
    await cliquer('#img-local-check');
    await attendre('!document.querySelector("#img-improve-go").disabled');
    assert.match(await button('#img-improve-go'),/sur ce PC/);
    doubles['/api/images/ia-locale']={available:false,models:[]};
    await cliquer('#img-local-check');
    await attendre('!document.querySelector("#img-local-check").disabled');
    assert.ok(await lire('document.querySelector("#img-improve-go").disabled'));
    assert.equal(await value('#img-improve-agent'),'local');
    await saisir('#img-improve-agent','agy');
    assert.match(await button('#img-improve-go'),/Gemini/);
    await saisir('#img-improve-agent','claude');
    assert.match(await button('#img-improve-go'),/Claude/);
    await saisir('#img-improve-agent','local');
    await attendre('!document.querySelector("#img-local-check").disabled');
    assert.equal(await lire('localStorage.getItem("nexus.images.reformuler")'),'local');
  });
  await t.test('La fiche demandée prime sur un filtre incompatible et reste au clavier',async()=>{
    await go('projets/rivage',1440,900);
    await cliquer('#proj-tag-filter [data-tag-value="Lecture"]');
    await go('cockpit',1440,900);
    assert.equal(await lire('document.querySelectorAll("[data-home-t3-open],[data-home-t3-new],#home-new-t3").length'),0);
    assert.equal(await lire('document.querySelectorAll(".ux-atelier-absent button").length'),1);
    await cliquer('[data-home-project=jardin]');
    await attendre('location.hash === "#/projets/jardin" && document.activeElement.id === "pf-etat"');
    assert.equal(await value('#proj-quick'),'jardin');
    await saisir('#pf-etat','Texte non enregistré de Jardin');
    await pause(500);
    assert.equal(await value('#pf-etat'),'Texte non enregistré de Jardin');
    assert.equal(await active(),'pf-etat');
    await focus('[data-open-project=soleil]');
    await enter();
    await attendre('location.hash === "#/projets/soleil" && document.querySelector("[data-select-proj=soleil].selected")');
    await cliquer('[data-del-proj=soleil]');
    assert.match(await lire('confirmed.at(-1)'),/Observatoire/);
    await cliquer('#proj-tag-filter [data-tag-value="Lecture"]');
    await palette();
    await saisir('#palette-input','Fiche projet : Jardin');
    await enter();
    await attendre('document.querySelector("#proj-quick")?.value === "jardin" && location.hash === "#/projets/jardin"');
    assert.equal(await value('#pf-etat'),'Texte non enregistré de Jardin');
    await cliquer('[data-proj-section=journal]');
    await attendre('document.activeElement.id === "pf-journal-text" && document.querySelector("#proj-journal").open');
    await cliquer('[data-proj-section=consignes]');
    await attendre('document.activeElement.id === "pf-rules" && document.querySelector("#proj-contexte").open');
  });
  await t.test('Un seul trajet pour le travail de fond, Précédent retourne à la file',async()=>{
    const file=await api('queue'),now=new Date().toISOString();
    file.fonds={enCours:[],derniers:[{label:'Suivi du projet',projectId:'jardin',id:'fond-1700000000000-abcdef',status:'success',startedAt:now,finishedAt:now,dureeMs:3800}]};
    doubles['/api/queue']=file;
    await go('file',1440,900);
    await lire('window.trajet=[];window.addEventListener("hashchange",e=>trajet.push(e.newURL.split("#")[1]));true');
    await cliquer('[data-q-fond-project=jardin]');
    await attendre('document.activeElement.id === "proj-actions"');
    assert.deepEqual(await lire('trajet'),['/projets/jardin']);
    await lire('history.back()');
    await attendre('location.hash === "#/file" && document.querySelector("#q-history")');
  });
  await t.test('Machines et projets ne remplacent pas la page suivante à l’arrivée des données',async()=>{
    for (const [view,url] of [['flotte','/tailscale/peers'],['projets/rivage','/snapshots']]) {
      await delay(url,view==='flotte'?1800:3000);
      try {
        await go(view,1440,900,'clair',80);
        if(view==='projets/rivage') await cliquer('#btn-refresh-snaps');
        await attendre('window.delayed');
        await go('bibliotheque/essai-1',1440,900,'clair',90);
        await pause(view==='flotte'?2000:3200);
        assert.equal(await button('#page-title'),'Historique');
        assert.equal(await lire('!!document.querySelector("[data-history-detail]") && !document.querySelector("#btn-add-project,#btn-add-node")'),true);
      } finally {await reset();}
    }
  });
  await t.test('Le poste local ne propose aucun test SSH et partage son diagnostic avec la barre',async()=>{
    await go('flotte',1440,900);
    assert.equal(await lire('!!document.querySelector("[data-test-node=local]")'),false);
    essais.env.tools.claude.available=false;
    await cliquer('#check-local-tools');
    await attendre('document.querySelector("#status-claude").textContent === "Absent" && document.querySelector("#view-container").innerText.includes("claude ✗")');
    assert.match(await button('#view-container'),/agy ✓/);
    await taille(320,700);
    await lire('document.querySelector(".ux-fleet .card code").textContent="C:/"+("Z".repeat(180))');
    await attendre('[...document.querySelectorAll(".ux-fleet,.ux-fleet .card,.ux-fleet .grid-2")].every(e=>e.scrollWidth<=e.clientWidth+1)');
    assert.ok(await lire('document.querySelector(".ux-fleet .card code").getBoundingClientRect().right<=innerWidth'));
    await taille(1440,900);
    essais.env.tools.claude.available=true;
    await cliquer('#check-local-tools');
    await attendre('document.querySelector("#status-claude").textContent === "Prêt"');
  });
  await t.test('Notes et recherche rapide ignorent les anciens résultats, même avec retard',async()=>{
    await go('connaissances/rivage',1440,900);
    const input='.nv-explorer input[type=search]';
    await saisir(input,'permanences');
    await attendre('document.querySelector(".nv-notes-list .nv-result")?.innerText.includes("Bilan du pilote")');
    await delay('/obsidian?',500);
    try {
      await saisir(input,'prochaine réunion');
      assert.equal(await lire('document.querySelectorAll(".nv-notes-list .nv-result").length'),0);
      await enter();
      await attendre('decodeURIComponent(location.hash).endsWith("Agenda des ateliers.md") && document.querySelector(".nv-note-top h2")?.textContent === "Agenda des ateliers"');
      await photo('preuve-notes');
      await taille(390,844);
      await cliquer('.nv-note-bar [data-do=search]');
      const quick='dialog[open] input[type=search]';
      await saisir(quick,'prochaine réunion');
      await attendre('document.querySelector(".nv-choices .nv-result")?.innerText.includes("Agenda des ateliers")');
      await saisir(quick,'permanences');
      await enter();
      await attendre('decodeURIComponent(location.hash).endsWith("Bilan du pilote.md")');
      assert.equal(await lire('!!document.querySelector("dialog[open]")'),false);
    } finally { await reset(); }
    await taille(1440,900);
    await attendre('document.querySelector(".nv-note-top h2")?.textContent === "Bilan du pilote"');
    await cliquer('[data-do=n-edit]');
    await attendre('document.querySelector("textarea.nv-editor")?.getClientRects().length');
    await tick('Tab',9);
    await focus('textarea.nv-editor');
    await attendre('document.activeElement.matches("textarea.nv-editor") && getComputedStyle(document.activeElement).outlineWidth === "2px"');
  });
  await t.test('La commande active survit à la lecture des notes, Ctrl+K garde Tab et rend le focus',async()=>{
    await go('cockpit',1440,900);
    await delay('/obsidian',700);
    try {
      await focus('#open-palette-btn');
      await palette();
      await tick('ArrowDown',40);
      await tick('ArrowDown',40);
      const before=await button('#palette-list .active');
      assert.match(before,/livrables/i);
      await attendre('window.delayed');
      await pause(1150);
      assert.equal(await button('#palette-list .active'),before);
      for(let i=0;i<12;i++) await tick('ArrowDown',40);
      assert.equal(await lire('document.querySelector("#palette-list .active").getAttribute("aria-posinset")'),'15');
      assert.ok(await lire('document.querySelector("#palette-list").scrollTop>0'));
      // Le défilement donne aussi accès aux entrées qui dépassent le premier groupe.
      const total=Number(await lire('document.querySelector("#palette-list .active").getAttribute("aria-setsize")'));
      for(let i=32;i<total;i+=32) {
        await lire('document.querySelector("#palette-list").scrollTop=1e7');
        await attendre('document.querySelectorAll("#palette-list [role=option]").length>'+i);
      }
      assert.equal(await lire('document.querySelectorAll("#palette-list [role=option]").length'),total);
      for(const [term,title] of [['Studio','Studio'],['images','Studio'],['echanges','Échanges IA'],['demande ponctuelle','Nouvelle demande']]) {
        await saisir('#palette-input',term);
        assert.match(await button('#palette-list .active'),new RegExp('Page : '+title));
        if (term === 'Studio') await photo('preuve-palette');
      }
      await saisir('#palette-input','introuvable-fcb16');
      await tick('Tab',9);await tick('Tab',9);await tick('Tab',9,8);
      assert.ok(await lire('document.querySelector("#palette-modal").contains(document.activeElement)'));
      await escape();
      assert.equal(await active(),'open-palette-btn');
    } finally {await reset();}
  });
  await t.test('La palette et le tiroir T3 se ferment séparément et annoncent le fournisseur',async()=>{
    await go('discussion',1440,900);
    await tick('F9',120);
    await attendre('document.querySelector("#sidebar").inert');
    await lire('document.body.tabIndex=-1;document.body.focus();true');
    await tick('Tab',9);
    assert.ok(await lire('!document.activeElement.closest("#sidebar") && document.activeElement.getBoundingClientRect().right>0'));
    await tick('F9',120);
    await attendre('!document.querySelector("#sidebar").inert');
    await cliquer('#t3-compose-btn');
    await attendre('!document.querySelector("#t3-drawer").hidden && (document.activeElement.id === "t3-projet" || document.activeElement.id === "t3-texte")');
    const initial=await active();
    assert.equal(await lire('document.querySelectorAll("[data-t3-provider][aria-pressed=true]").length'),1);
    await palette();
    await escape();
    assert.equal(await active(),initial);
    assert.ok(await lire('!document.querySelector("#t3-drawer").hidden'));
    await escape();
    assert.equal(await active(),'t3-compose-btn');
    assert.ok(await lire('document.querySelector("#t3-drawer").hidden'));
    await taille(320,700);
    await attendre('document.querySelector("#t3-projet").getBoundingClientRect().width>=120');
    await cliquer('#t3-compose-btn');
    await attendre('!document.querySelector("#t3-drawer").hidden');
    await pause(230);
    assert.ok(await lire('[".t3-bar-left",".t3-bar-right","#t3-drawer"].every(s=>{const el=document.querySelector(s);return el.scrollWidth<=el.clientWidth+1})'));
    await cliquer('#t3-drawer-cancel');
    await attendre('document.querySelector("#t3-drawer").hidden');
    await taille(1440,900);
  });
  await t.test('Les archives se parcourent par titre, par projet, par page ou par lien direct',async()=>{
    await go('bibliotheque/essai-1',1440,900);
    await attendre('document.querySelectorAll("[data-open-run]").length===40');
    await cliquer('#lib-more');
    await attendre('document.querySelectorAll("[data-open-run]").length===42');
    await focus('[data-open-run=precedent-38]');
    await enter();
    await attendre('location.hash.endsWith("/precedent-38") && document.querySelector("[data-history-detail]").innerText.includes("Sortie fictive 38")');
    await cliquer('[data-del-run=precedent-38]');
    assert.match(await lire('confirmed.at(-1)'),/Synthèse des séances 38/);
    await saisir('#lib-query','evaluation');
    await enter();
    await attendre('document.querySelectorAll("[data-open-run]").length===1 && document.querySelector("[data-open-run=archive-demo]")');
    assert.equal(await lire('!!document.querySelector("#lib-rows [data-del-run]")'),false);
    await cliquer('[data-open-run=archive-demo]');
    await attendre('document.querySelector("[data-history-detail]")?.innerText.includes("Archive mensuelle")');
    await photo('ergonomie-archive');
    await saisir('#lib-project','jardin');
    await attendre('document.querySelector("#lib-results").innerText.includes("Aucun résultat")');
    await saisir('#lib-query','');
    await attendre('document.querySelectorAll("[data-open-run]").length===39');
    await cliquer('#lib-reset');
    await attendre('document.querySelectorAll("[data-open-run]").length===40');
    for (const [term,section] of [['preferences','preferences'],['skills','skills']]) {
      await palette();
      await saisir('#palette-input',term);
      await enter();
      await attendre('document.querySelector("#lib-'+section+'").open');
      assert.equal(await active(),'lib-'+section+'-title');
    }
    await go('bibliotheque/absente',1440,900);
    await attendre('document.querySelector("[data-history-detail]").innerText.includes("introuvable")');
    assert.equal(await lire('!!document.querySelector("[data-open-run][aria-current]")'),false);
  });
  await t.test('Titre, menu et réglages restent utilisables de 320 à 1 280 px',async()=>{
    for (const route of ['cockpit','bibliotheque/essai-1','demande/rivage']) {
      await go(route,390,844);
      for(const width of [320,360,390,412,480,640,680,820,821,860,920,976,1024,1100,1180,1280]) {
        await taille(width,844);
        await pause(80);
        const intact=await lire(`(()=>{
          const title=document.getElementById('page-title'), r=new Range();
          r.selectNodeContents(title);
          const a=document.querySelector('.topbar-actions').getBoundingClientRect();
          return [...r.getClientRects()].every(t=> t.left>=0 && t.right<=innerWidth &&
           (t.right<=a.left+1 || t.bottom<=a.top+1 || t.top>=a.bottom-1));
        })()`);
        assert.ok(intact,route+' à '+width+' px');
      }
    }
    await taille(390,844);
    // Le bouton des réglages n'existe qu'une fois la barre passée en disposition étroite.
    await attendre('document.querySelector(".topbar.ux-compact") && document.querySelector("#display-toggle").getClientRects().length');
    await cliquer('#toggle-sidebar-btn');
    await attendre('document.querySelector("#sidebar.open") && !document.querySelector("#sidebar").inert');
    await escape();
    assert.equal(await active(),'toggle-sidebar-btn');
    assert.equal(await lire('document.querySelector("#sidebar").inert'),true);
    await focus('#display-toggle');
    await enter();
    await attendre('document.querySelector("#display-menu:popover-open")');
    await tick('Tab',9);
    assert.ok(await lire('!!document.activeElement.closest("#display-menu")'));
    await escape();
    await taille(1280,720);
    await attendre('!document.querySelector("#sidebar").inert && !document.querySelector("#display-menu").hasAttribute("popover")');
  });
  await t.test('À 320 px la page contient les chemins de 180 caractères, même sans espace',async()=>{
    await go('projets/soleil',320,700);
    await attendre('document.querySelector("#pa-absent")');
    for (const char of ['A','a ']) {
      await lire(`(()=>{
        const path='C:/'+${JSON.stringify(char)}.repeat(180).slice(0,180);
        document.querySelector('#proj-directory').open=true;
        for (const details of document.querySelectorAll('#pa-absent, #proj-path-soleil')) {
          details.open=true;
          details.querySelector('.mono').textContent=path;
        }
      })()`);
      assert.ok(await lire('document.documentElement.scrollWidth <= innerWidth'));
      assert.ok(await lire('[...document.querySelectorAll("#pa-absent > .mono,#proj-path-soleil > .mono")].every(e=>e.scrollWidth<=e.clientWidth+1 && e.textContent.length>=180)'));
    }
    await cliquer('#proj-browse');
    await saisir('#proj-quick','rivage');
    await attendre('location.hash === "#/projets/rivage" && document.querySelector(".pdoc-row")');
    assert.ok(await lire('document.querySelector("#pdoc-list").scrollWidth <= document.querySelector("#pdoc-list").clientWidth+1'));
  });
  await t.test('La correction est prioritaire et le menu au clavier laisse lire sur petit écran',async()=>{
    await go('livrables/'+id,390,844);
    await attendre('document.querySelector("#lv-corrections.ux-decision")?.getClientRects().length');
    assert.equal(await lire('document.querySelectorAll(".ap-docbar .ux-decision").length'),1);
    await cliquer('#ap-save-btn');
    await attendre('document.querySelector("#ap-save-menu:popover-open")');
    assert.ok(await lire('document.querySelector("#ap-save-menu").contains(document.activeElement)'));
    await tick('End',35);
    assert.equal(await active(),'ap-save-print');
    await escape();
    assert.equal(await active(),'ap-save-btn');
    await cliquer('#ap-notes-btn');
    await attendre('!document.querySelector("#ap-notes-drawer").hidden && document.querySelector("#lv-prepare.ux-decision")?.getClientRects().length');
    assert.ok(await lire('document.querySelector("#ap-stage").clientHeight>=230'));
    await taille(320,700);
    await pause(180);
    assert.ok(await lire('document.querySelector("#ap-stage").clientHeight>=210'));
    assert.ok(await lire('document.documentElement.scrollWidth<=innerWidth'));
    await cliquer('#ap-save-btn');
    await attendre('document.querySelector("#ap-save-menu:popover-open #ap-pin-btn")?.getClientRects().length');
    await escape();
    for(const [w,h,min] of [[390,844,340],[820,1024,440],[821,768,210],[1024,768,260],[1280,720,240]]) {
      await taille(w,h);
      await pause(150);
      assert.ok(await lire('document.querySelector("#ap-stage").clientHeight >= '+min), 'Lecture avec annotation à '+w+' px');
      assert.ok(await lire('document.documentElement.scrollWidth <= innerWidth'));
    }
    await cliquer('#ap-notes-close');
  });
}));
