// Brouillons gardés, recherche commune de Ctrl+K et connexion partagée entre onglets. Données fictives, aucune IA.
// Essais navigateur : NEXUS_TEST_CHROMIUM = chemin de Chrome ou d'Edge. Sans cette variable, ils sont ignorés.
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test, { after, before } from 'node:test';
import { setTimeout as pause } from 'node:timers/promises';
import { createNexusServer } from '../server/index.mjs';
import { saveRuns } from '../server/store.mjs';
import { addThread } from '../server/thread-store.mjs';
import { rechercher } from '../server/recherche.mjs';
import * as gardes from '../public/js/brouillons-gardes.mjs';
import { dansChromium } from './aide-chromium.mjs';

let dir, server, base, projet;
const avant = {};
const appel = async (route, method = 'GET', body) => {
  const r = await fetch(base + route, { method, headers: { 'Content-Type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
  return { status: r.status, json: await r.json().catch(() => null) };
};
const publier = async (o) => (await appel('/api/apercus', 'POST', { projectId: projet.id, format: 'markdown', auteur: 'IA', ...o })).json;
before(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), 'nx-suite-'));
  const env = { NEXUS_DATA_DIR: path.join(dir, 'data'), NEXUS_PORT: '54325', NEXUS_NO_QUOTA: '1', NEXUS_NO_DRIVE_WATCH: '1', NEXUS_NO_MAJ_CHECK: '1', NEXUS_NO_VEILLEUR: '1', T3CODE_HOME: path.join(dir, 't3'), NEXUS_T3_CLI: '' };
  for (const k of Object.keys(env)) avant[k] = process.env[k];
  Object.assign(process.env, env);
  server = await createNexusServer();
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  base = 'http://127.0.0.1:' + server.address().port;
  await fs.mkdir(path.join(dir, 'rivage'));
  projet = (await appel('/api/projects', 'POST', { name: 'Rivage', path: path.join(dir, 'rivage') })).json;
  const le = '2026-12-20T10:00:00.000Z';
  await addThread({ id: 'fil-carte', title: 'Choix des couleurs', projectId: projet.id, status: 'idle', createdAt: le, updatedAt: le,
    participants: { a: { agent: 'claude', nodeId: 'local' }, b: null }, messages: [{ id: 'm1', author: 'user', text: 'Bonjour', at: le }, { id: 'm2', author: 'a', text: 'Je propose la médiathèque en bleu nuit, puis le hall en sable.', at: le }] });
  await saveRuns([{ id: 'demande-bilan', kind: 'mission', title: 'Bilan de la Médiathèque', status: 'success', projectId: projet.id, createdAt: le, entries: [] },
    { id: 'tour-fil', kind: 'thread', threadId: 'fil-carte', title: 'médiathèque, tour du fil', status: 'success', createdAt: le, entries: [] }]);
  await appel('/api/state'); // première détection des outils, lente sur une machine chargée
});
after(async () => {
  server?.closeAllConnections();
  await new Promise((r) => (server ? server.close(r) : r()));
  for (const [k, v] of Object.entries(avant)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
  await fs.rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
});

test('recherche : fil par son texte, livrable par son contenu, demande par son titre, sans accents ni doublon', async () => {
  const doc = await publier({ titre: 'Rapport de visite', contenu: '# Visite\n\nLa médiathèque ouvrira au printemps.' });
  await publier({ titre: 'Sans rapport', contenu: 'Rien à voir.' });
  const { json } = await appel('/api/recherche?q=' + encodeURIComponent('MEDIATHEQUE'));
  assert.deepEqual(json.resultats.map((r) => [r.type, r.id]), [['echange', 'fil-carte'], ['livrable', doc.id], ['demande', 'demande-bilan']]);
  assert.match(json.resultats[0].extrait, /médiathèque en bleu nuit/);
  assert.match(json.resultats[1].extrait, /médiathèque ouvrira/);
  assert.equal(json.resultats[2].projet, 'Rivage');
  assert.deepEqual(json.indisponibles, []);
  assert.deepEqual((await appel('/api/recherche?q=a')).json.resultats, []);
  assert.deepEqual((await appel('/api/recherche?q=introuvable')).json.resultats, []);
});

test('recherche : fils T3 par titre et projet, clos en dernier ; une source en panne ou lente ne bloque pas les autres', async () => {
  const projects = [{ id: projet.id, name: 'Rivage' }];
  const filsT3 = async () => ({ disponible: true, fils: [
    { id: 'x', titre: 'Médiathèque ancienne', projetId: projet.id, projetNom: 'Rivage', maj: '2026-12-25', range: true, page: 'p/x' },
    { id: 'y', titre: 'Plan médiathèque', projetId: projet.id, projetNom: 'Rivage', maj: '2026-12-01', range: false, page: 'p/y' }, { id: 'z', titre: 'Autre', maj: '2026-12-26' }] });
  const r = await rechercher('rivage mediatheque', { projects, filsT3 });
  assert.deepEqual(r.resultats.filter((x) => x.type === 't3').map((x) => [x.id, x.clos]), [['y', false], ['x', true]]);
  const panne = await rechercher('mediatheque', { projects, filsT3: async () => { throw Error('chemin secret'); } });
  assert.deepEqual(panne.indisponibles, ['fils T3']);
  assert.ok(panne.resultats.length >= 2);
  assert.doesNotMatch(JSON.stringify(panne), /secret/);
  const debut = Date.now();
  const lente = await rechercher('mediatheque', { projects, filsT3: () => new Promise((ok) => setTimeout(ok, 3000).unref()), attente: 300 });
  assert.ok(Date.now() - debut < 1500);
  assert.deepEqual(lente.indisponibles, ['fils T3']);
});

test('brouillons : repris, oubliés une fois envoyés, jamais écrasés par un autre onglet, refus signalé', (t) => {
  const donnees = new Map();
  let plein = false;
  globalThis.localStorage = { getItem: (k) => donnees.get(k) ?? null, removeItem: (k) => donnees.delete(k), setItem: (k, v) => { if (plein) throw new Error('QuotaExceeded'); donnees.set(k, v); } };
  t.after(() => { delete globalThis.localStorage; gardes.viderPourTests(); });
  const onglet = () => { gardes.viderPourTests(); };
  let textes = new Map([['f1', { texte: 'bonjour' }], ['f2', { texte: 'autre' }]]);
  gardes.garder('reponse', () => textes);
  assert.equal(gardes.enregistrer(), true);
  onglet();
  assert.deepEqual(gardes.retrouver('reponse', 'f1'), { texte: 'bonjour' });
  // Cet onglet ne tient que f1 : l'envoyer l'efface, sans toucher à f2.
  textes = new Map([['f1', { texte: 'bonjour' }]]);
  gardes.garder('reponse', () => textes);
  gardes.enregistrer();
  textes.delete('f1');
  gardes.enregistrer();
  assert.deepEqual(gardes.inventaire(), [{ nom: 'reponse', id: 'f2' }]);
  // Une fiche vidée de l'écran sans enregistrement reste gardée.
  let fiches = [['p', { etat: 'neuf', etatVersion: 'v1' }]];
  gardes.garder('fiche', () => fiches, { absentGarde: true });
  gardes.enregistrer();
  fiches = [];
  gardes.enregistrer();
  assert.equal(gardes.retrouver('fiche', 'p').etat, 'neuf');
  fiches = [['p', null]];
  gardes.enregistrer();
  assert.equal(gardes.retrouver('fiche', 'p'), null);
  // Espace refusé : dit, et retenté ensuite.
  plein = true;
  textes.set('f3', { texte: 'long' });
  assert.equal(gardes.enregistrer(), false);
  plein = false;
  assert.equal(gardes.enregistrer(), true);
  assert.equal(gardes.retrouver('reponse', 'f3').texte, 'long');
  // 30 jours, puis oubli ; contenu abîmé ignoré.
  const lu = JSON.parse(donnees.get('nexus.brouillons.v1'));
  lu['reponse:f3'].le = Date.now() - 31 * 24 * 3600 * 1000;
  donnees.set('nexus.brouillons.v1', JSON.stringify(lu));
  assert.equal(gardes.retrouver('reponse', 'f3'), null);
  donnees.set('nexus.brouillons.v1', '{abîmé');
  assert.deepEqual(gardes.inventaire(), []);
});

const navigateur = { skip: !process.env.NEXUS_TEST_CHROMIUM && 'NEXUS_TEST_CHROMIUM absent', timeout: 180000 };
const enAttente = `import('/js/texte-en-attente.mjs').then((m) => m.textesEnAttente())`;

test('navigateur : demande, réponse, remarque, état et journal retrouvés après rechargement ; Ctrl+K ouvre un contenu', navigateur, async () => {
  const racine = await fs.mkdtemp(path.join(dir, 'nav-'));
  const doc = await publier({ titre: 'Compte rendu', contenu: '# Compte rendu\n\nLe phare tourne encore.' });
  await dansChromium(racine, async ({ appel: cdp, lire, attendre, saisir, cliquer, photo }) => {
    // `about:blank` d'abord : même adresse à l'ancre près, le navigateur ne rechargerait rien.
    const aller = async (hash) => { await cdp('Page.navigate', { url: 'about:blank' }); await cdp('Page.navigate', { url: base + '/#/' + hash }); await attendre('document.querySelector("#view-container")?.children.length && document.readyState === "complete"'); };
    await aller('demande/' + projet.id);
    await attendre('document.querySelector("#dm-text")');
    await saisir('#dm-text', 'Prépare le plan du phare');
    await lire(`location.hash = '#/fils/fil-carte'`);
    await attendre('document.querySelector("#thread-reply")');
    await saisir('#thread-reply', 'Plutôt en vert');
    await lire(`location.hash = '#/projets/${projet.id}'`);
    await attendre('document.querySelector("#pf-etat")');
    await lire('document.querySelectorAll("details").forEach((d) => { d.open = true; })');
    await saisir('#pf-etat', '## Où on en est\n- Phare repeint');
    await saisir('#pf-journal-text', 'Peinture finie');
    await lire(`location.hash = '#/livrables/${doc.id}'`);
    await attendre('document.querySelector("#ap-stage h1")?.textContent === "Compte rendu"');
    await cliquer('#ap-notes-btn');
    await saisir('#ap-note-input', 'Ajouter la date');
    assert.deepEqual(await lire(enAttente), [], 'tout est gardé : aucun avertissement');

    await aller('demande/' + projet.id);
    await attendre('document.querySelector("#dm-text")?.value === "Prépare le plan du phare"');
    assert.match(await lire('document.querySelector("#toast-stack").innerText'), /Brouillon retrouvé/);
    await photo('brouillon-retrouve');
    await lire(`location.hash = '#/fils/fil-carte'`);
    await attendre('document.querySelector("#thread-reply")?.value === "Plutôt en vert"');
    await lire(`location.hash = '#/projets/${projet.id}'`);
    await attendre('document.querySelector("#pf-etat")?.value.includes("Phare repeint")');
    assert.equal(await lire('document.querySelector("#pf-journal-text").value'), 'Peinture finie');
    await lire('document.querySelector("#pf-etat-oublier").click()');
    await attendre('!document.querySelector("#pf-etat")?.value.includes("Phare repeint") && !document.querySelector("#pf-etat-oublier")');
    await lire(`location.hash = '#/livrables/${doc.id}'`);
    await attendre('document.querySelector("#ap-note-input")?.value === "Ajouter la date"');

    // Un fichier joint ne peut pas être gardé : averti avant, nommé après.
    await lire(`location.hash = '#/demande/${projet.id}'`);
    await attendre('document.querySelector("#dm-text")');
    await lire(`(() => { const f = document.querySelector('input[type=file]'); const t = new DataTransfer(); t.items.add(new File(['x'], 'devis.txt', { type: 'text/plain' })); f.files = t.files; f.dispatchEvent(new Event('change', { bubbles: true })); })()`);
    await attendre('document.querySelector("#dm-parts")?.textContent.includes("devis.txt")');
    assert.deepEqual(await lire(enAttente), ['les fichiers joints d’une demande']);
    await lire(`import('/js/brouillons-gardes.mjs').then((m) => m.enregistrer())`);

    // Ctrl+K : le mot n'est que dans le contenu du livrable.
    await lire('document.querySelector("#open-palette-btn").click()');
    await saisir('#palette-input', 'tourne encore');
    await attendre('document.querySelector("#palette-list .palette-item")?.innerText.includes("Compte rendu")');
    await photo('palette-contenu');
    await lire(`document.querySelector('#palette-input').dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))`);
    await attendre(`location.hash === '#/livrables/${doc.id}'`);
    // Vider les textes les oublie.
    await lire('document.querySelector("#ap-note-input").value = ""');
    await lire(`import('/js/brouillons-gardes.mjs').then((m) => m.enregistrer())`);
    assert.ok(!(await lire(`import('/js/brouillons-gardes.mjs').then((m) => m.inventaire())`)).some((x) => x.nom === 'remarque'));
  });
});

test('navigateur : dix onglets ouverts répondent tous et reçoivent un livrable en direct, même après la fermeture du premier', navigateur, async () => {
  const racine = await fs.mkdtemp(path.join(dir, 'onglets-'));
  await publier({ titre: 'Compte rendu', contenu: 'ok' });
  await dansChromium(racine, async ({ appel: cdp }) => {
    const lire = async (s, expression) => (await cdp('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true }, s)).result.value;
    const attendre = async (s, condition) => { for (let i = 0; i < 600; i++) { if (await lire(s, `Boolean(${condition})`).catch(() => false)) return; await pause(50); } throw Error('Attente · ' + condition); };
    const onglets = [];
    for (let i = 0; i < 10; i++) {
      const { targetId } = await cdp('Target.createTarget', { url: base + '/#/livrables' });
      const { sessionId } = await cdp('Target.attachToTarget', { targetId, flatten: true });
      await attendre(sessionId, 'document.body?.innerText.includes("Compte rendu")').catch((e) => { throw Error('onglet ' + (i + 1) + ' · ' + e.message); });
      onglets.push({ targetId, sessionId });
    }
    const flux = async () => (await Promise.all(onglets.map((o) => lire(o.sessionId, 'navigator.locks.query().then((q) => q.held.filter((l) => l.name === "nexus-apercus-flux").length)')))).at(-1);
    assert.equal(await flux(), 1, 'un seul flux pour dix onglets');
    await publier({ titre: 'Reçu partout', contenu: 'ok' });
    for (const o of onglets) await attendre(o.sessionId, 'document.body.innerText.includes("Reçu partout")');
    await cdp('Target.closeTarget', { targetId: onglets.shift().targetId });
    await pause(600);
    assert.equal(await flux(), 1, 'un autre onglet a pris la suite');
    await publier({ titre: 'Après la relève', contenu: 'ok' });
    for (const o of onglets) await attendre(o.sessionId, 'document.body.innerText.includes("Après la relève")');
  });
});
