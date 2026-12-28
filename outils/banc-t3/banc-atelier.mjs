/**
 * L'Atelier dans un vrai navigateur : NEXUS lance lui-même un vrai T3 (agent factice), l'affiche dans son cadre, ouvre un
 * projet, insère un texte au brouillon, l'envoie, puis reconnaît la réponse. C'est le seul essai qui traverse le relais.
 *
 *   node outils/banc-t3/banc-atelier.mjs --labo DOSSIER --version-t3 0.1.18 --chrome "C:\...\chrome.exe"
 */
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { attendre, commande, ecrireReglages, envEtanche } from './commun.mjs';

const arg = (n, d = '') => { const i = process.argv.indexOf('--' + n); return i < 0 ? d : process.argv[i + 1]; };
const labo = path.resolve(arg('labo')), v = arg('version-t3', '0.1.18'), nexus = path.resolve(arg('nexus', path.join(import.meta.dirname, '..', '..')));
const port = Number(arg('port', '5862')), portT3 = port + 40;
const essai = path.join(labo, arg('nom', 'atelier-' + v)), home = path.join(essai, 't3', 'home'), projet = path.join(essai, 'projet'), captures = path.join(essai, 'captures');
if (!process.env.BANC_ETANCHE) {
  if (fs.existsSync(essai)) throw Error('Ce dossier d’essai existe déjà : choisir un autre --nom.');
  for (const d of [projet, captures, path.join(essai, 'donnees'), path.join(home, 'runtime', 'versions')]) fs.mkdirSync(d, { recursive: true });
  const env = {
    ...envEtanche(essai, home, path.join(labo, 'profil')), BANC_ETANCHE: '1', NEXUS_TEST_CHROMIUM: arg('chrome'), NEXUS_TEST_CAPTURES: captures,
    NEXUS_DATA_DIR: path.join(essai, 'donnees'), NEXUS_PORT: String(port), NEXUS_T3_PORT: String(portT3), NEXUS_T3_RELAIS_PORT: String(portT3 + 1),
    NEXUS_NO_QUOTA: '1', NEXUS_NO_DRIVE_WATCH: '1', NEXUS_NO_MAJ_CHECK: '1',
  };
  process.exit(spawnSync(process.execPath, process.argv.slice(1), { env, stdio: 'inherit', windowsHide: true }).status ?? 1);
}

const { dansChromium } = await import(pathToFileURL(path.join(nexus, 'tests', 'aide-chromium.mjs')).href);
fs.symlinkSync(path.join(labo, 't3-' + v, 'home', 'runtime', 'versions', v), path.join(home, 'runtime', 'versions', v), 'junction');
ecrireReglages(home);
const base = `http://127.0.0.1:${port}`;
let ko = 0;
const noter = (ok, titre, detail = '') => { if (!ok) ko++; console.log(`${ok ? '  OK  ' : 'ÉCHEC '} T3 ${v} · ${titre}${detail ? ' · ' + String(detail).slice(0, 300) : ''}`); };
const api = async (route, corps) => {
  const r = await fetch(base + route, { method: corps ? 'POST' : 'GET', headers: { 'Content-Type': 'application/json' }, body: corps && JSON.stringify(corps), signal: AbortSignal.timeout(60000) });
  return r.json();
};
const jusqua = async (f, ms = 60000, pas = 400) => { for (const fin = Date.now() + ms; Date.now() < fin; await attendre(pas)) { const r = await f().catch(() => null); if (r) return r; } return null; };

const sortie = fs.openSync(path.join(essai, 'nexus.log'), 'a');
// Une base neuve prend la version par défaut de NEXUS : l'essai d'une autre version passe par une base déjà à son format.
if (arg('base')) fs.cpSync(path.resolve(arg('base')), path.join(home, 'userdata'), { recursive: true });
const serveur = spawn(process.execPath, ['server/index.mjs'], { cwd: nexus, env: process.env, windowsHide: true, stdio: ['ignore', sortie, sortie] });
let pidT3 = 0;
try {
  noter(await jusqua(() => api('/api/health').then((h) => h.ok)), 'NEXUS démarre');
  const p = await api('/api/projects', { name: 'Rivage', path: projet });
  const debut = Date.now();
  const etat = await jusqua(async () => { const e = await api('/api/t3/etat'); return e.disponible && e; }, 200000, 1000);
  noter(etat?.versionEffective === v, 'NEXUS lance T3 et reconnaît sa version', etat ? `${etat.versionEffective}, ${Math.round((Date.now() - debut) / 1000)} s` : JSON.stringify(await api('/api/t3/etat')));
  if (!etat) throw Error('T3 indisponible');
  pidT3 = JSON.parse(fs.readFileSync(path.join(home, 'userdata', 'server-runtime.json'), 'utf8')).pid;

  await dansChromium(essai, async (ctx) => {
    const { appel, lire, attendre: voir, photo, erreurs } = ctx;
    const page = [];
    // Les erreurs de la page T3 (services en ligne coupés par le banc) sont relevées, pas confondues avec celles de NEXUS.
    const purger = () => { page.push(...erreurs.splice(0)); };
    const cadre = async () => {
      const { frameTree } = await appel('Page.getFrameTree');
      return frameTree.childFrames?.find((f) => f.frame.url.includes(`:${portT3 + 1}/`))?.frame;
    };
    const dansT3 = async (expression) => {
      const f = await cadre(); if (!f) return null;
      const { executionContextId } = await appel('Page.createIsolatedWorld', { frameId: f.id, worldName: 'banc' });
      const r = await appel('Runtime.evaluate', { expression, contextId: executionContextId, awaitPromise: true, returnByValue: true, userGesture: true });
      return r.exceptionDetails ? null : r.result.value;
    };
    const t3 = (expression, ms = 45000) => jusqua(async () => { purger(); return dansT3(expression); }, ms);

    await appel('Page.navigate', { url: base + '/#/discussion' });
    noter(await jusqua(async () => { purger(); const f = await cadre(); return f && !/\/pair/.test(f.url) && f.url; }, 60000), 'T3 s’affiche dans NEXUS et se connecte seul', (await cadre())?.url);
    noter(await t3('Boolean(document.querySelector("script[src=\\"/__nexus/pont.js\\"]"))'), 'le pont est injecté dans la page');
    // Écran d'accueil de T3 à la première ouverture.
    const accueil = await t3('(() => { const b = [...document.querySelectorAll("button")].find((x) => /^(start|get started|continue|skip)/i.test(x.textContent.trim())); if (b) b.click(); return b ? b.textContent.trim() : "aucun"; })()', 8000);
    await attendre(1500); purger();
    await photo('1-atelier');
    await voir('document.getElementById("t3-projet") && [...document.getElementById("t3-projet").options].some((o) => o.value === ' + JSON.stringify(p.id) + ')', 20000);
    await lire(`(() => { const s = document.getElementById('t3-projet'); s.value = ${JSON.stringify(p.id)}; s.dispatchEvent(new Event('change', { bubbles: true })); })()`);
    const brouillon = await jusqua(async () => { purger(); const f = await cadre(); return /\/draft\//.test(f?.url || '') && f.url; }, 60000);
    noter(brouillon, 'choisir un projet ouvre un nouveau fil dans ce projet', `${brouillon || (await cadre())?.url} (accueil : ${accueil})`);
    const champ = await t3('document.querySelectorAll(\'[data-testid="composer-editor"][contenteditable="true"][role="textbox"]\').length === 1');
    noter(champ, 'le champ de saisie de T3 est reconnu');
    noter(await t3('(() => { const s = JSON.parse(localStorage.getItem("t3code:composer-drafts:v1")); const id = location.pathname.split("/").pop(); return s.version === 9 && s.state.draftThreadsByThreadKey[id]?.runtimeMode === "approval-required"; })()'), 'le brouillon demande un accord');
    noter(await lire('document.getElementById("t3-projet").value') === p.id, 'NEXUS sait quel projet T3 affiche');
    // Insertion par le vrai pont de la page NEXUS.
    const insere = await jusqua(async () => {
      purger();
      return lire(`(async () => { const m = await import('/js/atelier-pont.mjs'); const c = m.cibleAtelier(); if (!c) return null; const r = await m.insererBrouillon({ projectId: c.projectId, threadId: c.threadId, environmentId: c.environmentId, texte: '# Titre gardé\\n- [ ] case gardée\\nTexte accentué : été' }); return JSON.stringify({ mode: m.capaciteAtelier(), ...r }); })()`);
    }, 20000, 1000);
    noter(JSON.parse(insere || '{}').ok === true, 'NEXUS insère un texte au brouillon', insere);
    const texte = await t3('document.querySelector(\'[data-testid="composer-editor"]\').innerText');
    noter(/# Titre gardé/.test(texte || '') && /- \[ \] case gardée/.test(texte || ''), 'le Markdown inséré reste intact', JSON.stringify(texte));
    await photo('2-brouillon');
    // Raccourcis partagés avec T3.
    await t3('(() => { document.querySelector(\'[data-testid="composer-editor"]\').focus(); return true; })()');
    for (const type of ['keyDown', 'keyUp']) await appel('Input.dispatchKeyEvent', { type, key: 'F9', code: 'F9', windowsVirtualKeyCode: 120 });
    noter(await jusqua(() => lire('document.body.className + document.documentElement.className + (document.querySelector("#t3-focus-btn")?.getAttribute("aria-pressed") || "")').then((c) => /focus|true/i.test(c) && c), 5000), 'F9 passe de T3 à NEXUS');
    for (const type of ['keyDown', 'keyUp']) await appel('Input.dispatchKeyEvent', { type, key: 'F9', code: 'F9', windowsVirtualKeyCode: 120 });
    // Envoi par la touche Entrée, comme la personne.
    await t3('(() => { const e = document.querySelector(\'[data-testid="composer-editor"]\'); e.focus(); return document.activeElement === e; })()');
    for (const type of ['keyDown', 'keyUp']) await appel('Input.dispatchKeyEvent', { type, key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, ...(type === 'keyDown' ? { text: '\r', unmodifiedText: '\r' } : {}) });
    const repondu = await t3('/Réponse factice, accentuée/.test(document.body.innerText)', 60000);
    noter(repondu, 'la demande part et la réponse s’affiche dans T3');
    await attendre(1500); purger(); await photo('3-reponse');
    const fil = await jusqua(async () => { const l = await api('/api/t3/fils?force=1'); return l.fils?.find((f) => f.projetId === p.id && f.statut === 'completed'); }, 30000, 1000);
    noter(fil, 'NEXUS retrouve le fil terminé', fil ? `${fil.titre} · ${fil.modele}` : '');
    const cible = await jusqua(() => { purger(); return lire("import('/js/atelier-pont.mjs').then((m) => { const c = m.cibleAtelier(); return c && !c.chemin.startsWith('/draft/') ? JSON.stringify(c) : null; })"); }, 20000, 1000);
    noter(cible && JSON.parse(cible).projectId === p.id, 'le fil affiché est suivi par la barre de l’Atelier', cible);
    // Thème partagé.
    const theme = () => dansT3('localStorage.getItem("t3code:theme-appearance-mode")');
    for (const [clic, attendu] of [['sombre', 'dark'], ['clair', 'light']]) {
      await lire(`document.querySelector('[data-theme-set=${clic}]')?.click()`);
      noter(await jusqua(async () => await theme() === attendu, 6000), `le thème ${clic} suit NEXUS`, await theme());
    }
    purger();
    const uniques = [...new Set(page.map((e) => e.split('\n')[0]))];
    console.log(` INFO  T3 ${v} · erreurs relevées dans la page : ${uniques.length ? uniques.join(' | ').slice(0, 500) : 'aucune'}`);
  });
} catch (e) { noter(false, 'essai interrompu', e.stack); }
finally {
  serveur.kill();
  // T3 est détaché par NEXUS : fermer uniquement le processus dont l'identité vient d'être lue dans ce home jetable.
  if (pidT3) await commande(process.platform === 'win32' ? path.join(process.env.SystemRoot, 'System32', 'taskkill.exe') : 'kill', process.platform === 'win32' ? ['/PID', String(pidT3), '/T', '/F'] : [String(pidT3)], { env: process.env });
}
console.log(ko ? `\n${ko} échec(s).` : '\nTout est conforme.');
process.exit(ko ? 1 : 0);
