import fs from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { once } from 'node:events';
import { setTimeout as pause } from 'node:timers/promises';
import { demarrerEssai } from '../outils/essai-129.mjs';
import { projetsExemple, notesExemple, donneesServices } from '../outils/exemple-ergonomie.mjs';
import { createServer } from 'node:net';
import assert from 'node:assert/strict';
import { dansChromium } from './aide-chromium.mjs';
async function portLibre() {
  const local = createServer();
  local.listen(0,'127.0.0.1');
  await once(local,'listening');
  const {port} = local.address();
  await new Promise(resolve=>local.close(resolve));
  return port;
}
export async function mesurer(examen) {
  const origine = {...process.env};
  const racine=await fs.realpath(await fs.mkdtemp(join(tmpdir(),'examen-interfaces-129-')));
  const dir=join(racine,'Etude'),port=await portLibre();
  const out=process.env.NEXUS_TEST_CAPTURES || racine;
  await fs.mkdir(out,{recursive:true});
  const base='http://127.0.0.1:'+port, refus=new Set();
  const api=async (route,b)=>{
    const r=await fetch(base+'/api/'+route,{method:b?'POST':'GET',headers:{Origin:base,'Sec-Fetch-Site':'same-origin','Content-Type':'application/json'},body:b&&JSON.stringify(b)});
    if(!r.ok) throw Error(route+' '+r.status+' '+(await r.text()).slice(0,200));
    return r.json();
  };
  const fermer=async s=>{if(!s?.listening)return;s.closeAllConnections();await new Promise(r=>s.close(r));await s.notesClosed};
  let serveur;
  try{
    const init=await demarrerEssai({dir,port});
    serveur=init.server;
    const id=init.url.split('/').at(-1);
    for(const [title,text] of notesExemple)
      await api('projects/rivage/obsidian',{action:'creer',title,text});
    const env=(await api('state')).env;
    await fermer(serveur);
    delete env.essai;
    env.host='LAB';
    env.cores=8;
    env.totalMemGB=16;
    for(const k of ['agy','claude','codex','git','ssh']) env.tools[k]={available:true,version:'Exemple'};
    const {saveProjects}=await import('../server/store.mjs');
    const projets=projetsExemple(dir);
    for(const p of projets.slice(1)) await fs.mkdir(p.path);
    await saveProjects(projets);
    const doubles = {
      '/api/t3/etat':{configure:false,disponible:false,gardien:{etat:'absent'}}, '/api/t3/fils':[],
      '/api/quota':{},'/api/permissions':[], '/api/gdrive':{available:false,folders:[]},
      ...donneesServices(), '/api/queue':null,
    };
    const essais={env,filtrer(method,p){
      if(method==='GET' && p in doubles && doubles[p] !=null) return {status:200,body:doubles[p]};
      if(method==='GET' && /^\/api\/(state|home|health|stats\/durees|queue|threads(?:\/[\w-]+)?|projects(?:\/[\w-]+(?:\/(?:documents|obsidian|fichiers|state|contexte?|etats|snapshots|reponses|journal|actions|pistes))?)?|apercus(?:\/.*)?|notes\/(?:configuration|boite)|history|runs(?:\/[\w-]+)?|fonds)$/.test(p)) return;
      if(method==='PATCH' && /^\/api\/apercus\/ap-[\w-]+$/.test(p))return;
      if(method==='POST' && /^\/api\/projects\/rivage\/obsidian$/.test(p))return;
      if (method !== 'GET') refus.add(method+' '+p);
      return {status:403,body:{error:'Fonction hors du périmètre de l’essai'}};
    }};
    const {createNexusServer}=await import('../server/index.mjs');
    serveur=await createNexusServer({essai:essais});
    serveur.listen(port,'127.0.0.1');await once(serveur,'listening');
    for (const key of ['USERPROFILE','HOME','APPDATA','LOCALAPPDATA']) if (origine[key]) process.env[key]=origine[key];
    await dansChromium(racine,async ctx=>{
      const {lire,appel,attendre}=ctx;
      // Les intégrations hors scénario ne sont jamais contactées.
      await appel('Page.addScriptToEvaluateOnNewDocument', {source: `
        const localFetch = window.fetch.bind(window);
        window.fetch = (input, ...args) => {
          const path = new URL(input.url || input, location.href).pathname;
          if (path.startsWith('/api/dot')) return Promise.resolve(Response.json({available:false}, {status:403}));
          return localFetch(input, ...args);
        };
      `});
      let initial = true;
      const go=async (route,width,height,theme='clair',wait=260)=>{
        if(width)await ctx.taille(width,height);
        if (initial) {
          initial=false;
          await appel('Page.navigate',{url:base+'/#/'+route});
        } else {
          await lire('location.hash='+JSON.stringify('#/'+route));
          await pause(80);
        }
        await attendre('document.querySelector("#sidebar-health") && document.querySelector("#machine-meta")?.innerText.includes("LAB")',15000);
        await lire('document.querySelector("[data-theme-set='+theme+']").click()');
        const c = {images:'#img-page',cockpit:'#home-page',fils:'#thread-main',demande:'#dm-page',connaissances:'.nv-work',livrables:'#ap-stage h1',projets:'#btn-add-project',bibliotheque:'[data-history-detail]',discussion:'#t3-zone:not([hidden])'}[route.split('/')[0]];
        if (c) await attendre('document.querySelector('+JSON.stringify(c)+')?.getClientRects().length',14000);
        await lire('window.scrollTo({top:0,left:0,behavior:"instant"})');
        await pause(wait);
      };
      const tick=async (key,code,modifiers=0)=>{
        for(const type of ['keyDown','keyUp'])await appel('Input.dispatchKeyEvent',{type,key,code:key==='k'?'KeyK':key,windowsVirtualKeyCode:code,modifiers,
          ...(key==='Enter' && type==='keyDown' ? {text:'\r',unmodifiedText:'\r'} : {})});
      };
      const stow=async (name,obj)=>fs.writeFile(join(out,name+'.json'),JSON.stringify(obj,null,2));
      await examen({...ctx,stow,dir,racine,out,id,base,api,go,tick,pause,doubles,essais});
    });
    assert.deepEqual([...refus],[], 'Aucune action externe ou écriture hors scénario');
  } finally {
    await fermer(serveur);
    for (const key of Object.keys(process.env)) if (!(key in origine)) delete process.env[key];
    Object.assign(process.env,origine);
    await fs.rm(racine,{recursive:true,force:true,maxRetries:10,retryDelay:200});
  }
}
