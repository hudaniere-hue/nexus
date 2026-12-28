import test from 'node:test';
import assert from 'node:assert/strict';
import { createECDH, randomBytes } from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { alertesMobiles } from '../server/veilleur-mobile.mjs';
import { creerVeilleur } from '../server/veilleur.mjs';

const appareil = (nom = 'abcdefgh1234') => {
  const e = createECDH('prime256v1');
  e.generateKeys();
  return { endpoint: 'https://web.push.apple.com/' + nom, keys: { p256dh: e.getPublicKey('base64url'), auth: randomBytes(16).toString('base64url') } };
};
async function telephone(t, code = () => 201) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'mobile-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const vu = [];
  const options = {
    fichier: path.join(dir, 'mobile.json'),
    ecrire: (f, d) => fs.writeFile(f, JSON.stringify(d)),
    charger: () => ({
      generateVAPIDKeys: () => ({ publicKey: 'PUB', privateKey: 'PRIVEE' }),
      generateRequestDetails: (s, corps, o) => ({ headers: { sujet: o.vapidDetails.subject }, body: corps }),
    }),
    transport: async (url, o) => {
      vu.push([url, o.body, o.headers]);
      return new Response(null, { status: code(url) });
    },
  };
  return { vu, options, m: alertesMobiles(options) };
}

test('téléphone · relier, prévenir sans contenu, retirer, clé privée jamais montrée', async (t) => {
  const { m, vu, options } = await telephone(t);
  assert.equal(await m.pousser({ categorie: 'attente' }), 0);
  await assert.rejects(m.abonner({ appareil: appareil() }), /Recharge/);
  const info = await m.info();
  assert.equal(info.cle, 'PUB');
  assert.doesNotMatch(JSON.stringify(info), /PRIVEE/);
  const a = appareil();
  const { id } = await m.abonner({ appareil: a });
  await m.abonner({ appareil: a });
  assert.deepEqual((await m.info()).appareils, [id]);
  assert.equal(await m.pousser({ categorie: 'attente', n: 2 }), 1);
  assert.deepEqual(JSON.parse(vu[0][1]), { categorie: 'attente', n: 2 });
  assert.equal(vu[0][2].sujet, 'https://example.com/');
  // Même clé après redémarrage, sinon les appareils reliés deviendraient muets.
  assert.deepEqual((await alertesMobiles(options).info()).appareils, [id]);
  await m.retirer({ id });
  assert.equal(await m.pousser({ categorie: 'attente' }), 0);
});

test('téléphone · adresses inconnues refusées, quatre appareils, désabonné oublié', async (t) => {
  let code = 201;
  const { m } = await telephone(t, () => code);
  await m.info();
  for (const mauvais of [undefined, {}, { ...appareil(), endpoint: 'https://exemple.net/abcdefgh' }, { ...appareil(), endpoint: 'http://127.0.0.1:4242/x' }, { endpoint: 'https://web.push.apple.com/abcdefgh', keys: { p256dh: 'x', auth: 'y' } }])
    await assert.rejects(m.abonner({ appareil: mauvais }));
  for (const n of ['aaaaaaaa1', 'aaaaaaaa2', 'aaaaaaaa3', 'aaaaaaaa4']) await m.abonner({ appareil: appareil(n) });
  await assert.rejects(m.abonner({ appareil: appareil('aaaaaaaa5') }), /Quatre appareils/);
  code = 500;
  assert.equal(await m.pousser({ categorie: 'fin' }), 0);
  assert.equal((await m.info()).appareils.length, 4);
  code = 410;
  await m.pousser({ categorie: 'fin' });
  assert.equal((await m.info()).appareils.length, 0);
});

/** Heure murale attendue par « le ». */
const local = (t) => new Date(t - new Date(t).getTimezoneOffset() * 60000).toISOString().slice(0, 16);
async function absent(t, joints = 1) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'absent-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const b = { temps: Date.parse('2026-12-22T08:00:00Z'), pousses: [], toasts: [], joints, lignes: [{ fil: 'x', tour: '1', source: 'T3', projetId: 'p', projet: 'PROJET', titre: 'TITRE', agent: 'claude', famille: 'claude', etat: 'en_cours', maj: '2026-12-22T08:00:00Z', range: false }] };
  b.v = creerVeilleur({
    fichier: path.join(dir, 'etat.json'),
    ecrire: (f, d) => fs.writeFile(f, JSON.stringify(d)),
    maintenant: () => new Date(b.temps),
    lire: async () => ({ lignes: b.lignes.map((l) => ({ ...l, maj: new Date(b.temps).toISOString() })), t3: true }),
    message: async () => 'EXTRAIT',
    jeu: async () => false,
    notifier: async (a) => b.toasts.push(a),
    pousser: async (p) => (b.pousses.push(p), b.joints),
  });
  b.tic = async (min = 1) => { b.temps += min * 60000; await b.v.tic(); };
  await b.v.tic();
  return b;
}

test('absence · alerte au téléphone seulement si absent, sans doublon au retour', async (t) => {
  const b = await absent(t);
  await b.v.absence({ active: true });
  await b.v.absence({ active: true });
  assert.equal((await b.v.lister()).suivis.length, 1);
  b.lignes[0].etat = 'question';
  await b.tic();
  assert.equal(b.pousses.length + b.toasts.length, 0, 'à la maison, ce réglage ne dit rien');
  b.lignes[0].etat = 'en_cours';
  await b.v.presence({ mode: 'absent' });
  await b.tic();
  b.lignes[0].etat = 'question';
  await b.tic();
  assert.deepEqual(b.pousses, [{ categorie: 'attente', n: 1 }]);
  const vue = await b.v.mobile();
  assert.equal(vue.attendent[0].projet, 'PROJET');
  assert.equal(vue.attendent[0].repondre, true);
  assert.doesNotMatch(JSON.stringify(vue), /EXTRAIT/);
  b.lignes[0].etat = 'en_cours';
  await b.tic();
  b.lignes[0].etat = 'echec';
  await b.tic();
  assert.equal(b.pousses.length, 1, 'cinq minutes entre deux alertes');
  await b.tic(5);
  assert.deepEqual(b.pousses[1], { categorie: 'probleme', n: 1 });
  await b.v.presence({ mode: 'maison' });
  await b.tic();
  assert.equal(b.toasts.length, 0, 'déjà signalé sur le téléphone');
  assert.equal((await b.v.mobile()).absence, true, 'le réglage reste pour la prochaine absence');
  await b.v.absence({ active: false });
  assert.equal((await b.v.lister()).suivis.length, 0);
});

test('répondre · question ou tour terminé ouvert, jamais un fil clos, en échec ou hors T3', async (t) => {
  const b = await absent(t);
  const vue = async (plus) => {
    b.lignes[0] = { ...b.lignes[0], source: 'T3', range: false, etat: 'en_cours', tour: String(b.temps) };
    await b.tic();
    Object.assign(b.lignes[0], plus);
    await b.tic();
    const v = await b.v.mobile();
    return [...v.attendent, ...v.problemes, ...v.nouveau.termines].map((x) => x.repondre);
  };
  assert.deepEqual(await vue({ etat: 'question' }), [true]);
  assert.deepEqual(await vue({ etat: 'accord' }), [false]);
  assert.deepEqual(await vue({ etat: 'termine' }), [true]);
  assert.deepEqual(await vue({ etat: 'termine', range: true }), [false]);
  assert.deepEqual(await vue({ etat: 'echec' }), [false]);
  b.lignes[0].source = 'NEXUS';
  await b.tic();
  assert.deepEqual(await vue({ etat: 'termine', source: 'NEXUS' }), [false]);
});

test('absence · téléphone injoignable, l’alerte attend le retour sur le Mac', async (t) => {
  const b = await absent(t, 0);
  await b.v.absence({ active: true });
  await b.v.presence({ mode: 'absent' });
  b.lignes[0].etat = 'accord';
  await b.tic();
  await b.tic(6);
  assert.equal(b.pousses.length, 2, 'nouvel essai plus tard');
  await b.v.presence({ mode: 'maison' });
  await b.tic();
  assert.equal(b.toasts.length, 1);
});

test('nuit et jeu · le téléphone reste silencieux', async (t) => {
  for (const mode of ['nuit', 'jeu']) {
    const b = await absent(t);
    await b.v.rappeler({ texte: 'x', dansMinutes: '1' });
    await b.v.presence({ mode });
    await b.tic(2);
    assert.equal(b.pousses.length, 0, mode);
  }
});

test('bilan programmé · régulier, compté, et liste des suivis annulable', async (t) => {
  const b = await absent(t);
  b.temps = Number(new Date(2026, 11, 22, 18, 0));
  await b.v.tic();
  assert.throws(() => b.v.rappeler({ texte: 'Bilan du soir', auRetour: true, bilan: true }), /première date/);
  const r = await b.v.rappeler({ texte: 'Bilan du soir', le: '2026-12-22T19:00', chaque: 'jour', bilan: true });
  assert.equal(r.suivi.type, 'bilan programmé');
  assert.equal((await b.v.rappeler({ texte: 'Bilan du soir', le: '2026-12-22T19:00', chaque: 'jour', bilan: true })).cree, false);
  b.lignes[0].etat = 'question';
  await b.tic(30);
  assert.equal(b.toasts.length, 0);
  await b.tic(30);
  assert.deepEqual(b.toasts, ['Bilan · 1 point à voir']);
  b.lignes[0].etat = 'en_cours';
  await b.tic(22 * 60);
  await b.v.presence({ mode: 'absent' });
  await b.tic(2 * 60);
  assert.deepEqual(b.pousses.at(-1), { categorie: 'bilan', n: 0 });
  assert.equal(b.toasts.length, 1, 'reçu sur le téléphone, pas répété sur un PC vide');
  const [suivi] = (await b.v.mobile()).suivis;
  assert.equal(suivi.texte, 'Bilan du soir');
  assert.match(suivi.quand, /^chaque jour, prochain/);
  await b.v.annuler({ id: suivi.id });
  assert.equal((await b.v.mobile()).suivis.length, 0);
});

test('rappel en absence · retrouvé sur la page jusqu’à « Fait », sans être oublié si le téléphone est injoignable', async (t) => {
  const b = await absent(t, 0);
  await b.v.rappeler({ texte: 'Vendredi', le: local(b.temps + 3000 * 60000) });
  await b.v.rappeler({ texte: 'Demain', le: local(b.temps + 1500 * 60000) });
  await b.v.rappeler({ texte: 'Prendre le badge', le: local(b.temps + 10 * 60000) });
  assert.deepEqual((await b.v.mobile()).suivis.map((s) => s.texte), ['Prendre le badge', 'Demain', 'Vendredi'], 'le plus proche en tête');
  await b.v.presence({ mode: 'absent' });
  await b.tic(11);
  assert.equal(b.pousses.length, 1);
  assert.equal(b.toasts.length, 1);
  await b.tic(6);
  assert.equal(b.pousses.length, 2, 'nouvel essai : le téléphone ne l’a pas eu');
  b.joints = 1;
  await b.tic(6);
  await b.tic(6);
  assert.deepEqual(b.pousses.slice(2), [{ categorie: 'rappel', n: 1 }], 'reçu une fois, puis plus rien');
  assert.equal(b.toasts.length, 1);
  const [r] = (await b.v.mobile()).rappels;
  assert.equal(r.texte, 'Prendre le badge');
  await b.v.vu({ id: r.id });
  assert.deepEqual((await b.v.mobile()).rappels, []);
  await assert.rejects(b.v.vu({ id: 'inconnu' }), /déjà réglée/);
});
test('rappel réglé sur le Mac pendant une panne du téléphone · plus d’alerte ensuite', async (t) => {
  const b = await absent(t, 0);
  await b.v.rappeler({ texte: 'Badge', le: local(b.temps + 5 * 60000) });
  await b.v.presence({ mode: 'absent' });
  await b.tic(6);
  assert.equal(b.pousses.length, 1);
  await b.v.regler({ id: (await b.v.mobile()).rappels[0].id, choix: 'fait' });
  b.joints = 1;
  await b.tic(6);
  assert.equal(b.pousses.length, 1);
});
test('rappel vu à la maison · le téléphone ne le répète pas au départ', async (t) => {
  const b = await absent(t);
  await b.v.rappeler({ texte: 'Four', le: local(b.temps + 5 * 60000) });
  await b.tic(6);
  assert.equal(b.toasts.length, 1);
  await b.v.presence({ mode: 'absent' });
  await b.tic(6);
  assert.deepEqual(b.pousses, []);
});
test('vue du téléphone · référence pour ouvrir le fil et motif du problème', async (t) => {
  const b = await absent(t);
  b.lignes[0].etat = 'accord';
  await b.tic();
  let v = await b.v.mobile();
  assert.match(v.attendent[0].ref, /^[0-9a-f]{12}$/);
  assert.deepEqual([v.attendent[0].lire, v.attendent[0].repondre], [true, false]);
  b.lignes[0].etat = 'echec';
  await b.tic();
  v = await b.v.mobile();
  assert.equal(v.problemes[0].motif, 'Arrêté sur une erreur');
  assert.equal(v.problemes[0].lire, false);
});
