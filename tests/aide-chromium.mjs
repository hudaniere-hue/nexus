// Pilote uniquement le processus créé par le test, avec profil et port éphémères.
// Aucun pilote ni service de navigateur à installer. Node fournit WebSocket depuis la version 22.
import { spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout as pause } from 'node:timers/promises';

export async function dansChromium(racine, procedure) {
  const profile = join(racine, 'profil-chromium');
  await fs.mkdir(profile);
  const navigateur = spawn(process.env.NEXUS_TEST_CHROMIUM, [
    '--headless=new', '--disable-gpu', '--no-first-run', '--no-default-browser-check', '--disable-background-networking',
    '--disable-component-update', '--disable-sync', '--disable-extensions', '--no-proxy-server', '--disable-default-apps',
    '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1', '--remote-debugging-address=127.0.0.1',
    '--user-data-dir=' + profile, '--remote-debugging-port=0', 'about:blank',
  ], { windowsHide:true, stdio:'ignore' });
  let ws, incident, id = 0, sessionId;
  navigateur.once('error', e => { incident = e; });
  const fin = new Promise(resolve => navigateur.once('close', resolve));
  const retours = new Map(), erreurs = [];
  function appel(method, params = {}, session = sessionId) {
    return new Promise((ok, ko) => {
      const n = ++id;
      const timer = setTimeout(() => { retours.delete(n); ko(Error(method + ' sans réponse')); }, 30000);
      retours.set(n, m => {
        clearTimeout(timer);
        m.error ? ko(Error(method + ' · ' + m.error.message)) : ok(m.result);
      });
      ws.send(JSON.stringify({id:n,method,params,sessionId:session}));
    });
  }
  async function lire(expression) {
    const r = await appel('Runtime.evaluate', {expression, awaitPromise:true, returnByValue:true, userGesture:true});
    if (r.exceptionDetails) throw Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text);
    return r.result.value;
  }
  async function attendre(condition, delai = 25000) {
    const fin = Date.now() + delai;
    while (Date.now() < fin) {
      if (erreurs.length) throw Error(erreurs.join('\n'));
      try { if (await lire('Boolean(' + condition + ')')) return; }
      catch (e) { if (!/context|navigat/i.test(e.message)) throw e; }
      await pause(40);
    }
    const detail = await lire('[location.hash,document.body.innerText.slice(-650),document.getElementById("view-container")?.textContent?.trim().slice(0,200)]');
    throw Error('Attente dépassée · ' + condition + '\n' + JSON.stringify(detail));
  }
  async function cliquer(sel) {
    const q = JSON.stringify(sel);
    await attendre('document.querySelector(' + q + ')?.getClientRects().length && !document.querySelector(' + q + ').disabled');
    const point = await lire('(() => {const a=document.querySelector(' + q + ');a.scrollIntoView({block:"center",inline:"nearest",behavior:"instant"});const r=a.getBoundingClientRect();return {x:r.x+r.width/2,y:r.y+r.height/2};})()');
    const devant = await lire('(() => {const e=document.elementFromPoint(' + point.x + ',' + point.y + ');return e?.closest(' + q + ') ? "" : e?.outerHTML.slice(0,120) || "hors écran";})()');
    if (devant) throw Error('Contrôle masqué · ' + sel + ' · ' + devant);
    for (const type of ['mousePressed','mouseReleased']) await appel('Input.dispatchMouseEvent', {...point, type, button:'left', clickCount:1});
  }
  async function saisir(sel, value) {
    const q = JSON.stringify(sel);
    await attendre('document.querySelector(' + q + ')?.getClientRects().length');
    await lire('(() => {const a=document.querySelector(' + q + ');a.focus();a.value=' + JSON.stringify(value) + ';a.dispatchEvent(new Event("input",{bubbles:true}));a.dispatchEvent(new Event("change",{bubbles:true}));})()');
  }
  const taille = (width, height) => appel('Emulation.setDeviceMetricsOverride', {width,height,deviceScaleFactor:1,mobile:false});
  async function photo(nom) {
    if (!process.env.NEXUS_TEST_CAPTURES) return;
    if (!/^[\w-]+$/.test(nom)) throw Error('Nom de capture invalide.');
    const {data} = await appel('Page.captureScreenshot',{format:'png'});
    await fs.writeFile(join(process.env.NEXUS_TEST_CAPTURES,nom + '.png'), Buffer.from(data, 'base64'));
  }
  try {
    let port, chemin;
    for (let i=0; i<300; i++) {
      if (incident || navigateur.exitCode !== null) throw incident || Error('Chromium a quitté le test.');
      const info = await fs.readFile(join(profile, 'DevToolsActivePort'),'utf8').catch(() => '');
      [port, chemin] = info.trim().split(/\r?\n/);
      if (chemin) break;
      await pause(50);
    }
    if (!/^\d+$/.test(port) || !/^\/devtools\/browser\/[a-f0-9-]+$/.test(chemin)) throw Error('Chromium ne répond pas.');
    ws = new WebSocket('ws://127.0.0.1:' + port + chemin);
    ws.onmessage = ({data}) => {
      const m = JSON.parse(data);
      if (m.id) { retours.get(m.id)?.(m); retours.delete(m.id); }
      if (m.method === 'Runtime.exceptionThrown') {
        const d = m.params.exceptionDetails;
        erreurs.push(d.exception?.description || d.text);
      }
    };
    await new Promise((ok,ko) => { ws.onopen = ok; ws.onerror = e => ko(e.error || Error('Connexion à Chromium impossible.')); });
    const {targetId} = await appel('Target.createTarget',{url:'about:blank'});
    sessionId = (await appel('Target.attachToTarget',{targetId,flatten:true})).sessionId;
    await appel('Runtime.enable');
    await appel('Page.enable');
    await appel('Page.bringToFront');
    await taille(1440,940);
    await procedure({appel,lire,attendre,cliquer,saisir,taille,photo,erreurs});
    if (erreurs.length) throw Error(erreurs.join('\n'));
  } catch (e) {
    if (sessionId) await photo('erreur-parcours').catch(() => {});
    throw e;
  } finally {
    if (ws?.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify({id:++id,method:'Browser.close'}));
      await Promise.race([fin,pause(2500,undefined,{ref:false})]);
    }
    ws?.close();
    if (navigateur.exitCode === null) { navigateur.kill(); await fin; }
    for (const f of retours.values()) f({error:{message:'Fin du test'}});
  }
}
