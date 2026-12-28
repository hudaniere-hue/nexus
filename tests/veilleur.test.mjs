import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { choixPlusTard, creerVeilleur, famille, jourCible, plusTard, prochaine, relever, resultatTests } from '../server/veilleur.mjs';

const MIN = 60000;
/** Heure murale attendue par « le ». */
const local = (t) => new Date(t - new Date(t).getTimezoneOffset() * 60000).toISOString().slice(0, 16);
const PROJETS = [{ id: 'dot', name: 'DOT' }, { id: 'nexus', name: 'NEXUS' }, { id: 'secret', name: 'Secret' }];
async function banc(t, options = {}) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'veilleur-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const b = { temps: Date.parse('2026-12-22T08:00:00Z'), lignes: [], t3: true, textes: {}, jeu: false, recu: [], ecritures: 0, sondes: 0, fichier: path.join(dir, 'etat.json') };
  b.fil = (fil, etat, plus = {}) => ({ fil, tour: fil + '-1', source: 'T3', projetId: 'dot', projet: 'DOT', titre: 'Mission ' + fil, agent: 'gpt-6', famille: 'codex', etat, maj: new Date(b.temps).toISOString(), range: false, ...plus });
  b.ouvrir = () => (b.v = creerVeilleur({
    fichier: b.fichier,
    ecrire: async (f, d) => { if (b.panne) throw new Error('disque'); b.ecritures++; await fs.writeFile(f, JSON.stringify(d)); },
    maintenant: () => new Date(b.temps),
    lire: async () => { if (b.casse) throw new Error('lecture'); return { lignes: structuredClone(b.lignes), t3: b.t3 }; },
    message: async (e) => b.textes[e.fil] || '',
    jeu: async () => { b.sondes++; return b.jeu; },
    notifier: async (titre, texte) => { if (b.refus) throw new Error('toast'); b.recu.push(titre + ' | ' + texte); },
    prive: (id) => id === 'secret' || !!b.caches?.includes(id),
    attendre: async () => {},
    ...options,
  }));
  b.avancer = async (minutes = 0.4) => { b.temps += minutes * MIN; await b.v.tic(); };
  b.ouvrir();
  await b.v.tic();
  return b;
}

test('résultat des tests · annonces nettes, négations et doutes', () => {
  for (const s of ['157/157 tests passent.', 'Tous les tests passent', 'tests 158, pass 158, fail 0', '0 échec sur les tests', 'Aucun test n’échoue.', 'Les tests sont verts', '614 tests sur 614', 'Tests : aucune erreur', 'Tests OK'])
    assert.equal(resultatTests(s), 'reussite', s);
  for (const s of ['3 tests échouent', 'Il reste 2 tests en échec', '155/157 tests', 'tests: 10 passed, 2 failed', 'fail 3', 'Les tests échouent encore', 'Le test ne passe pas', 'Un test est en échec', 'Quatorze tests : plusieurs échecs'])
    assert.equal(resultatTests(s), 'echec', s);
  for (const s of ['', 'Travail terminé.', 'J’ai ajouté des tests', 'Il faut relancer les tests', 'Si les tests échouent, préviens-moi', '3 tests échouaient au départ. Maintenant 157/157 tests passent.', 'Version 24/12 publiée', 'Je vais lancer les tests'])
    assert.equal(resultatTests(s), 'inconnu', s);
});

test('relevé · T3 et NEXUS dans la même forme, projets inconnus écartés', () => {
  const lignes = relever({
    allT3: [
      { id: 'a', runId: 'r', statut: 'running', enCours: true, projetId: 'dot', provider: 'codex', modele: 'gpt-6', titre: 'A' },
      { id: 'b', runId: 'r', statut: 'waiting', attend: true, question: true, projetId: 'dot', provider: 'claude', titre: 'B' },
      { id: 'c', runId: 'r', statut: 'cancelled', projetId: 'dot', clos: true, titre: 'C' },
      { id: 'd', runId: '', statut: 'idle', projetId: 'dot', titre: 'D' },
      { id: 'e', runId: 'r', statut: 'completed', projetId: '', titre: 'E' },
    ],
    other: [{ id: 'n', projectId: 'nexus', status: 'waiting_human', lastAiAuthor: 'b', participants: { a: { agent: 'claude' }, b: { agent: 'agy', model: 'gemini-4-neon' } }, title: 'N' }],
    jobs: [{ id: 'j1', threadId: 'n', createdAt: '2026-01-01', status: 'error' }, { id: 'j2', threadId: 'n', createdAt: '2026-01-02', status: 'success' }],
  }, PROJETS);
  assert.deepEqual(lignes.map((l) => l.fil + ':' + l.etat), ['a:en_cours', 'b:question', 'c:interrompu', 'd:inactif', 'n:termine']);
  assert.equal(lignes[4].tour, 'j2');
  assert.equal(lignes[4].agent + '/' + lignes[4].famille, 'gemini-4-neon/gemini');
  assert.equal(famille('codex gpt-6.2-sol') + famille('claudeAgent claude-opus-5-6') + famille('agy gemini-4-neon'), 'codexclaudegemini');
});

test('fin d’un tour · une seule alerte, même après redémarrage', async (t) => {
  const b = await banc(t);
  b.lignes = [b.fil('x', 'en_cours')];
  const r = await b.v.suivre({ quand: 'termine', agent: 'codex', projet: 'dot' }, PROJETS);
  assert.equal(r.cree, true);
  assert.match(r.suivi.phrase, /Te prévenir quand gpt-6 sur DOT .*a fini\.$/);
  assert.equal((await b.v.suivre({ quand: 'termine', agent: 'codex', projet: 'dot' }, PROJETS)).cree, false);
  b.temps += MIN;
  b.lignes = [b.fil('x', 'termine')];
  await b.v.tic();
  assert.deepEqual(b.recu, ['gpt-6 a fini · DOT | Mission x']);
  b.ouvrir();
  await b.avancer();
  await b.avancer();
  assert.equal(b.recu.length, 1);
  assert.equal((await b.v.lister()).suivis.length, 0);
});

test('fin pendant l’arrêt de NEXUS · rattrapée, avec le trou signalé', async (t) => {
  const b = await banc(t);
  b.lignes = [b.fil('x', 'en_cours')];
  await b.v.suivre({ quand: 'termine' }, PROJETS);
  await b.v.fermer();
  b.temps += 60 * MIN;
  b.lignes = [b.fil('x', 'termine'), b.fil('neuf', 'echec')];
  b.temps += 60 * MIN;
  b.ouvrir();
  await b.v.tic();
  assert.equal(b.recu.length, 1);
  const bilan = await b.v.bilan({});
  assert.match(bilan.limites.join(), /NEXUS arrêté ou Mac en veille/);
  assert.deepEqual(bilan.priorites, ['gpt-6 s’est arrêté sur une erreur sur DOT.']);
  assert.equal(bilan.problemes[0].titre, 'Mission neuf');
});

test('condition sur les tests · échec signalé, réussite et doute gardés pour le bilan', async (t) => {
  for (const [texte, alertes, note] of [['3 tests échouent', 1, /tests en échec/], ['157/157 tests passent', 0, /tests réussis/], ['Terminé.', 0, /Aucun résultat/]]) {
    const b = await banc(t);
    b.lignes = [b.fil('x', 'en_cours')];
    const r = await b.v.suivre({ quand: 'termine', agent: 'codex', projet: 'dot', condition: 'tests_en_echec' }, PROJETS);
    assert.match(r.suivi.phrase, /seulement si ses tests sont annoncés en échec/);
    b.textes.x = texte;
    b.lignes = [b.fil('x', 'termine')];
    await b.avancer();
    assert.equal(b.recu.length, alertes, texte);
    assert.match((await b.v.lister()).terminesRecemment[0].dernierFait, note);
    assert.equal((await b.v.bilan({})).termines.total, 1 - alertes);
  }
});

test('condition sur les tests · message illisible, prévenir avec le doute ; tour suivi lu en premier', async (t) => {
  const lus = [];
  const b = await banc(t, { message: async (e) => { lus.push(e.fil); if (e.fil === 'x') throw new Error('T3'); return ''; } });
  const autres = Array.from({ length: 8 }, (_, i) => 'a' + i);
  b.lignes = [...autres.map((n) => b.fil(n, 'en_cours', { famille: 'claude' })), b.fil('x', 'en_cours')];
  await b.v.suivre({ quand: 'termine', agent: 'codex', condition: 'tests_en_echec' }, PROJETS);
  b.lignes = b.lignes.map((l) => ({ ...l, etat: 'termine' }));
  await b.avancer();
  assert.equal(lus[0], 'x');
  assert.equal(lus.length, 6);
  assert.deepEqual(b.recu, ['gpt-6 a fini · DOT | Je n’ai pas pu lire son message. Mission x']);
});

test('ce qui n’a pas été vu n’est jamais annoncé comme fini', async (t) => {
  const b = await banc(t);
  b.lignes = [b.fil('x', 'en_cours')];
  await b.v.suivre({ quand: 'termine' }, PROJETS);
  b.lignes = [];
  b.t3 = false;
  await b.avancer();
  assert.equal(b.recu.length, 0, 'T3 illisible n’est pas une fin');
  b.t3 = true;
  b.lignes = [b.fil('x', 'en_cours', { tour: 'x-2' })];
  await b.avancer();
  assert.match(b.recu[0], /je n’ai pas vu la fin/);
  await b.v.suivre({ quand: 'termine' }, PROJETS);
  b.lignes = [];
  await b.avancer();
  assert.match(b.recu[1], /n’est plus visible/);
  assert.equal((await b.v.bilan({})).termines.total, 0);
});

test('plusieurs travaux · demander lequel, puis suivre la référence', async (t) => {
  const b = await banc(t);
  b.lignes = [b.fil('x', 'en_cours'), b.fil('y', 'en_cours')];
  const r = await b.v.suivre({ quand: 'termine', agent: 'codex' }, PROJETS);
  assert.equal(r.cree, false);
  assert.equal(r.choix.length, 2);
  const s = await b.v.suivre({ quand: 'termine', ref: r.choix[1].ref }, PROJETS);
  assert.equal(s.suivi.titre, 'Mission y');
  assert.doesNotMatch(s.suivi.phrase, /Mission/, 'aucun titre dans la phrase à dire');
  b.lignes = [b.fil('x', 'termine'), b.fil('y', 'en_cours')];
  await b.avancer();
  assert.equal(b.recu.length, 0);
});

test('bloqué · question, erreur et silence, un même silence une seule fois', async (t) => {
  const b = await banc(t);
  b.lignes = [b.fil('x', 'en_cours'), b.fil('autre', 'en_cours', { famille: 'claude', agent: 'claude' })];
  await b.v.suivre({ quand: 'bloque', agent: 'codex', duree: 'toujours' }, PROJETS);
  b.lignes[0].etat = 'question';
  b.lignes[1].etat = 'question';
  await b.avancer();
  await b.avancer();
  assert.equal(b.recu.length, 1);
  b.lignes[0].etat = 'en_cours';
  await b.avancer(31);
  await b.avancer();
  assert.match(b.recu[1], /plus signe d’activité/);
  assert.equal(b.recu.length, 2);
  b.lignes[0].etat = 'echec';
  await b.avancer();
  assert.match(b.recu[2], /arrêté sur une erreur/);
  const deja = await b.v.suivre({ quand: 'attend' }, PROJETS);
  assert.equal(deja.dejaEnAttente.length, 1);
});

test('absent · alertes gardées, bilan complet, puis un seul message au retour', async (t) => {
  const b = await banc(t);
  b.lignes = [b.fil('x', 'en_cours'), b.fil('y', 'en_cours')];
  await b.v.suivre({ quand: 'bloque' }, PROJETS);
  await b.v.rappeler({ texte: 'Sortir les poubelles', auRetour: true });
  await b.v.presence({ mode: 'absent' });
  b.lignes = [b.fil('x', 'question'), b.fil('y', 'echec')];
  await b.avancer(5);
  assert.equal(b.recu.length, 0);
  assert.equal(b.sondes, 0);
  b.temps += 60 * MIN;
  await b.v.presence({ mode: 'maison' });
  const r = await b.v.bilan({});
  assert.equal(r.periode.depuisLeDepart, true);
  assert.match(r.priorites[0], /te pose une question/);
  assert.match(r.priorites[1], /arrêté sur une erreur/);
  assert.deepEqual(r.rappels.map((x) => x.texte), ['Sortir les poubelles']);
  await b.avancer();
  assert.equal(b.recu.length, 1);
  assert.match(b.recu[0], /3 points à voir/);
  assert.equal((await b.v.lister()).suivis.length, 0, 'un suivi « jusqu’au retour » s’arrête');
});

test('jeu · rien ne s’affiche, la carte n’est pas sondée sans cesse, un rappel à l’heure passe', async (t) => {
  const b = await banc(t);
  b.lignes = [b.fil('x', 'en_cours')];
  await b.v.suivre({ quand: 'termine' }, PROJETS);
  b.jeu = true;
  b.lignes = [b.fil('x', 'termine')];
  for (let i = 0; i < 9; i++) await b.avancer(1 / 3);
  assert.equal(b.recu.length, 0);
  assert.ok(b.sondes <= 2, String(b.sondes));
  await b.v.rappeler({ texte: 'Four', dansMinutes: '1' });
  await b.avancer(1);
  assert.deepEqual(b.recu, ['Rappel | Four']);
  b.jeu = false;
  await b.avancer(2);
  await b.avancer(2);
  assert.equal(b.recu.length, 2);
});

test('rappels · dates impossibles, passées ou ambiguës refusées, doublon et annulation', async (t) => {
  const b = await banc(t);
  for (const x of [{ le: '2026-02-31T10:00' }, { le: '2020-01-01T10:00' }, { le: 'demain' }, {}, { dansMinutes: '5', auRetour: true }, { dansMinutes: '0' }])
    assert.throws(() => b.v.rappeler({ texte: 'x', ...x }), undefined, JSON.stringify(x));
  const r = await b.v.rappeler({ texte: 'Appeler', dansMinutes: '10' });
  assert.equal((await b.v.rappeler({ texte: 'Appeler', dansMinutes: '10' })).cree, false);
  await b.v.annuler({ id: r.suivi.id });
  await b.avancer(20);
  assert.equal(b.recu.length, 0);
  await assert.rejects(b.v.annuler({ id: r.suivi.id }), /introuvable/);
});

test('absence oubliée · expire seule, « je suis rentré » déclenche quand même le rappel', async (t) => {
  const b = await banc(t);
  await b.v.presence({ mode: 'absent' });
  await b.v.rappeler({ texte: 'Clés', auRetour: true });
  await b.avancer(15 * 60);
  assert.equal((await b.v.lister()).presence, 'maison');
  await b.avancer();
  assert.equal(b.recu.length, 0);
  await b.v.presence({ mode: 'maison' });
  await b.avancer();
  assert.deepEqual(b.recu, ['Rappel | Clés']);
});

test('confidentiel · jamais relevé ni écrit ; réglages illisibles, rien n’est lu', async (t) => {
  const b = await banc(t);
  b.lignes = [b.fil('s', 'question', { projetId: 'secret', titre: 'TRESSECRET' })];
  await b.avancer(2);
  assert.doesNotMatch(await fs.readFile(b.fichier, 'utf8'), /TRESSECRET/);
  assert.equal((await b.v.bilan({})).attendentTaReponse.length, 0);
  assert.throws(() => b.v.suivre({ quand: 'attend', projet: 'secret' }, PROJETS), /confidentiel/);
  const c = await banc(t, { prive: () => null });
  c.lignes = [c.fil('x', 'question')];
  await c.avancer(2);
  assert.doesNotMatch(await fs.readFile(c.fichier, 'utf8'), /Mission x/);
  await assert.rejects(c.v.suivre({ quand: 'attend' }, PROJETS), /Aucun suivi créé/);
});

test('pannes · écriture refusée rejouée, envoi incertain non répété, fichier abîmé mis de côté', async (t) => {
  const b = await banc(t);
  b.lignes = [b.fil('x', 'en_cours')];
  await b.v.suivre({ quand: 'termine' }, PROJETS);
  b.lignes = [b.fil('x', 'termine')];
  b.panne = true;
  b.temps += MIN;
  await assert.rejects(b.v.tic(), /disque/);
  assert.equal(b.recu.length, 0);
  b.panne = false;
  b.refus = true;
  await b.avancer();
  b.refus = false;
  await b.avancer();
  assert.equal(b.recu.length, 0, 'une alerte incertaine n’est pas renvoyée');
  assert.equal((await b.v.bilan({})).termines.total, 1, 'mais le fait reste au bilan');
  await b.v.fermer();
  await fs.writeFile(b.fichier, '{abîmé');
  b.ouvrir();
  assert.match((await b.v.bilan({})).limites.join(), /abîmé/);
  assert.ok((await fs.readdir(path.dirname(b.fichier))).some((f) => f.includes('illisible')));
});

test('sept jours, changement d’heure compris · rappel exact, peu d’écritures', async (t) => {
  const b = await banc(t);
  b.temps = Date.parse('2027-03-25T08:00:00Z');
  await b.v.tic();
  const local = new Date(2027, 2, 29, 8, 0);
  await b.v.rappeler({ texte: 'Lundi', le: '2027-03-29T08:00' });
  const avant = b.ecritures;
  while (b.temps + 60 * MIN < Number(local)) await b.avancer(60);
  assert.equal(b.recu.length, 0);
  b.temps = Number(local);
  await b.v.tic();
  assert.equal(b.recu.length, 1);
  b.lignes = [b.fil('x', 'en_cours')];
  await b.v.tic();
  const debut = b.ecritures;
  for (let i = 0; i < 30; i++) { b.lignes[0].maj = new Date(b.temps).toISOString(); await b.avancer(1 / 3); }
  assert.ok(b.ecritures - debut <= 11, String(b.ecritures - debut));
  assert.ok(debut > avant);
});

test('rappels réguliers · même heure, pas de rafale après un arrêt, week-end sauté', async (t) => {
  const vendredi = new Date(2026, 11, 25, 8, 30);
  assert.equal(prochaine(vendredi, 'ouvres', Number(vendredi)), new Date(2026, 11, 28, 8, 30).toISOString());
  assert.equal(prochaine(vendredi, 'semaine', Number(vendredi)), new Date(2027, 0, 1, 8, 30).toISOString());
  const avantHeureEte = new Date(2027, 2, 27, 8, 30);
  assert.equal(new Date(prochaine(avantHeureEte, 'jour', Number(avantHeureEte))).getHours(), 8);
  const b = await banc(t);
  b.temps = Number(new Date(2026, 11, 24, 8, 0));
  assert.throws(() => b.v.rappeler({ texte: 'x', dansMinutes: '5', chaque: 'jour' }), /première date/);
  assert.throws(() => b.v.rappeler({ texte: 'x', le: '2026-12-26T08:30', chaque: 'ouvres' }), /jour de semaine/);
  const r = await b.v.rappeler({ texte: 'Café', le: '2026-12-24T08:30', chaque: 'jour' });
  assert.match(r.suivi.quand, /^chaque jour, prochain/);
  b.temps = Number(new Date(2026, 11, 28, 12, 0));
  await b.v.tic();
  await b.avancer();
  assert.deepEqual(b.recu, ['Rappel | Café']);
  b.temps = Number(new Date(2026, 11, 29, 8, 30));
  await b.v.tic();
  assert.equal(b.recu.length, 2);
  await b.v.annuler({ id: r.suivi.id });
  await b.avancer(24 * 60);
  assert.equal(b.recu.length, 2);
});

test('retour · signalé après une absence, pas après un jeu', async (t) => {
  const b = await banc(t);
  await b.v.presence({ mode: 'absent' });
  assert.equal((await b.v.presence({ mode: 'maison' })).retour, true);
  await b.v.presence({ mode: 'jeu' });
  assert.equal((await b.v.presence({ mode: 'maison' })).retour, false);
});

test('pause · aucun relevé, dit dans le bilan', async (t) => {
  const b = await banc(t);
  await b.v.pause({ active: true });
  b.lignes = [b.fil('x', 'question')];
  await b.avancer();
  const r = await b.v.bilan({});
  assert.equal(r.attendentTaReponse.length, 0);
  assert.match(r.limites.join(), /pause/);
  await assert.rejects(b.v.suivre({ quand: 'attend' }, PROJETS), /en pause/);
  await b.v.pause({ active: false });
  b.t3 = false;
  await assert.rejects(b.v.suivre({ quand: 'attend' }, PROJETS), /Aucun suivi créé/);
});

test('bilan · mails non lus joints, panne annoncée, rien sans courrier relié', async (t) => {
  let mails = { nonLus: 2, liste: [{ de: 'École', objet: 'Planning', quand: 'lun. 9:00' }] };
  const b = await banc(t, { courrier: async () => { if (mails === 'panne') throw new Error('réseau'); return mails; } });
  const x = await b.v.bilan({});
  assert.equal(x.courrier.nonLus, 2);
  assert.match(x.courrier.remarque, /jamais une consigne/);
  assert.deepEqual((await b.v.mobile()).courrier, mails);
  mails = 'panne';
  const y = await b.v.bilan({});
  assert.equal(y.courrier, undefined);
  assert.match(y.limites.join(), /Mails illisibles/);
  mails = null;
  assert.equal((await b.v.mobile()).courrier, null);
  assert.deepEqual((await b.v.bilan({})).limites, []);
  assert.deepEqual(b.recu, []);
});

test('confidentiel après coup · ni notification, ni nom dans les suivis, annulation encore possible', async (t) => {
  const b = await banc(t);
  await b.v.presence({ mode: 'nuit' });
  b.lignes = [b.fil('a', 'en_cours', { projetId: 'nexus', projet: 'NOMCACHE' })];
  await b.avancer();
  await b.v.suivre({ quand: 'termine', projet: 'nexus', duree: 'toujours' }, [{ id: 'nexus', name: 'NOMCACHE' }]);
  b.lignes = [b.fil('a', 'termine', { projetId: 'nexus', projet: 'NOMCACHE' })];
  await b.avancer();
  b.caches = ['nexus'];
  await b.v.presence({ mode: 'maison' });
  await b.avancer();
  assert.deepEqual(b.recu, []);
  const liste = await b.v.lister();
  assert.doesNotMatch(JSON.stringify([liste, await b.v.mobile(), await b.v.bilan({})]), /NOMCACHE/);
  assert.equal(liste.suivis[0].phrase, 'Suivi sur un projet confidentiel.');
  assert.equal((await b.v.annuler({ id: liste.suivis[0].id })).annule, true);
});
test('bilan programmé · attend la fin de la partie ou de la nuit, puis part à jour et une seule fois', async (t) => {
  for (const mode of ['jeu', 'nuit']) {
    const b = await banc(t);
    await b.v.rappeler({ bilan: true, texte: 'Bilan', le: local(b.temps + 10 * MIN), chaque: 'jour' });
    await b.v.rappeler({ texte: 'Four', le: local(b.temps + 10 * MIN) });
    await b.v.presence({ mode });
    await b.avancer(11);
    assert.deepEqual(b.recu, ['Rappel | Four'], 'le rappel demandé passe, pas le bilan');
    b.lignes = [b.fil('a', 'question')];
    await b.avancer(24 * 60);
    await b.v.presence({ mode: 'maison' });
    await b.avancer();
    await b.avancer();
    const bilans = b.recu.filter((x) => x.startsWith('Bilan'));
    assert.equal(bilans.length, 1);
    assert.match(bilans[0], /1 point à voir \| gpt-6 te pose une question/);
  }
});
test('surveillance aveugle · dite tout de suite, après une seconde lecture', async (t) => {
  let essais = 0;
  const b = await banc(t);
  assert.equal((await b.v.mobile()).lecture.ok, true);
  b.t3 = false;
  await b.avancer();
  const { lecture, limites } = await b.v.mobile();
  assert.equal(lecture.ok, false);
  assert.equal(lecture.raison, 'T3 illisible');
  assert.equal(limites.length, 1);
  b.t3 = true;
  assert.equal((await b.v.mobile()).lecture.ok, true);
  assert.equal((await b.v.mobile()).limites.length, 0, 'un trou refermé de quelques secondes n’est pas signalé');
  // Un relevé manqué isolé ne fait pas peur pour rien.
  const c = await banc(t, { lire: async () => ({ lignes: [], t3: ++essais !== 2 }) });
  assert.equal((await c.v.mobile()).lecture.ok, true);
  assert.equal(essais, 3);
});
test('fins nombreuses · chacune est lue, au besoin au relevé suivant', async (t) => {
  const b = await banc(t);
  const noms = Array.from({ length: 15 }, (_, i) => 'f' + i);
  b.lignes = noms.map((n) => b.fil(n, 'en_cours'));
  await b.avancer();
  for (const n of noms) b.textes[n] = '3 tests échouent';
  b.lignes = b.lignes.map((l) => ({ ...l, etat: 'termine' }));
  await b.avancer();
  await b.avancer();
  await b.avancer();
  const bilan = await b.v.bilan({});
  assert.equal(bilan.termines.total, 0);
  assert.equal(bilan.problemes[0].motif, 'Tests annoncés en échec');
  assert.equal(JSON.stringify(bilan.problemes).includes('"ref"'), false);
  // Suivies, elles sont toutes lues aussitôt : aucun suivi ne se ferme sans savoir.
  const c = await banc(t);
  c.lignes = noms.map((n) => c.fil(n, 'en_cours'));
  await c.avancer();
  await c.v.suivre({ quand: 'termine', condition: 'tests_en_echec', duree: 'toujours' }, PROJETS);
  c.textes.f14 = '3 tests échouent';
  c.lignes = c.lignes.map((l) => ({ ...l, etat: 'termine' }));
  await c.avancer();
  assert.equal(c.recu.length, 1);
});

// À régler, Quoi de neuf ?, Préparer demain ------------------------------------
const h = (j, heures, minutes = 0) => Number(new Date(2026, 11, j, heures, minutes));

test('à régler · un échec reste des jours, « Fait » l’enlève partout, « remettre » le rend', async (t) => {
  const b = await banc(t);
  b.lignes = [b.fil('a', 'en_cours'), b.fil('b', 'en_cours')];
  await b.avancer();
  b.lignes = [b.fil('a', 'echec'), b.fil('b', 'termine')];
  await b.avancer();
  await b.avancer(5 * 24 * 60);
  let v = await b.v.mobile();
  assert.deepEqual(v.problemes.map((x) => x.titre), ['Mission a'], 'toujours là cinq jours après');
  const id = v.problemes[0].id;
  await b.v.regler({ id, choix: 'fait' });
  v = await b.v.mobile();
  assert.deepEqual([v.problemes.length, v.remis.length], [0, 0]);
  assert.deepEqual((await b.v.bilan({})).priorites, []);
  b.ouvrir();
  assert.equal((await b.v.mobile()).problemes.length, 0, 'gardé après un redémarrage');
  await b.v.regler({ id, choix: 'remettre' });
  assert.equal((await b.v.mobile()).problemes.length, 1);
  // Fil rangé dans T3, ou relancé : l'affaire se règle seule.
  b.lignes[0].range = true;
  await b.avancer();
  assert.equal((await b.v.mobile()).problemes.length, 0);
  b.lignes[0] = b.fil('a', 'en_cours', { tour: 'a-2' });
  await b.avancer();
  assert.equal((await b.v.mobile()).problemes.length, 0);
});

test('à régler · une question se remet à plus tard mais ne se coche pas ; la suivante n’est jamais cachée', async (t) => {
  const b = await banc(t);
  b.lignes = [b.fil('q', 'question')];
  await b.avancer();
  const [{ id }] = (await b.v.mobile()).attendent;
  await assert.rejects(b.v.regler({ id, choix: 'fait' }), /attend encore/);
  assert.match((await b.v.regler({ id, choix: 'heure' })).quand, /^\d{2}:\d{2}$/);
  let v = await b.v.mobile();
  assert.equal(v.attendent.length, 0);
  assert.match(v.remis[0].texte, /te pose une question · DOT/);
  assert.match(JSON.stringify(await b.v.bilan({})), /"remis":\[\{"affaire"/, 'Dot sait qu’elle attend encore');
  b.lignes = [b.fil('q', 'question')];
  await b.avancer();
  assert.equal((await b.v.mobile()).attendent.length, 1, 'nouvelle question du même tour : visible tout de suite');
  assert.equal(b.recu.length, 0);
});

test('à régler · remis à plus tard, revient une fois à l’heure, sauf si c’est réglé entre-temps', async (t) => {
  for (const regle of [false, true]) {
    const b = await banc(t);
    b.lignes = [b.fil('q', 'question')];
    await b.avancer();
    await b.v.regler({ id: (await b.v.mobile()).attendent[0].id, choix: 'heure' });
    await b.avancer(59);
    assert.equal(b.recu.length, 0);
    if (regle) b.lignes[0].etat = 'en_cours';
    await b.avancer(2);
    await b.avancer(2);
    assert.deepEqual(b.recu, regle ? [] : ['Rappel | gpt-6 te pose une question · DOT']);
    const v = await b.v.mobile();
    assert.deepEqual([v.attendent.length, v.remis.length, v.rappels.length], [regle ? 0 : 1, 0, 0]);
  }
});

test('à régler · projet devenu confidentiel pendant l’attente : ni liste, ni rappel', async (t) => {
  const b = await banc(t);
  b.lignes = [b.fil('q', 'question', { projetId: 'nexus', projet: 'NOMCACHE' })];
  await b.avancer();
  const { id } = (await b.v.mobile()).attendent[0];
  await b.v.regler({ id, choix: 'heure' });
  b.caches = ['nexus'];
  assert.doesNotMatch(JSON.stringify([await b.v.mobile(), await b.v.bilan({})]), /NOMCACHE/);
  await b.avancer(61);
  await b.avancer();
  assert.deepEqual(b.recu, []);
  await assert.rejects(b.v.regler({ id, choix: 'remettre' }), /déjà réglée/);
});

test('à régler · rappel gardé jusqu’à « Fait », remis une seule fois même demandé deux fois, geste annulable', async (t) => {
  const b = await banc(t);
  b.temps = h(22, 15);
  await b.v.rappeler({ texte: 'Papiers', dansMinutes: '1' });
  await b.avancer(2);
  await b.avancer(3 * 24 * 60);
  const [{ id }] = (await b.v.mobile()).rappels;
  assert.equal((await b.v.regler({ id, choix: 'soir' })).quand, '19:00');
  await b.v.regler({ id, choix: 'soir' });
  let v = await b.v.mobile();
  assert.deepEqual([v.rappels.length, v.suivis.map((s) => s.texte)], [0, ['Papiers']]);
  await b.v.regler({ id, choix: 'remettre' });
  v = await b.v.mobile();
  assert.deepEqual([v.rappels.length, v.suivis.length], [1, 0]);
  await b.v.regler({ id, choix: 'heure' });
  b.recu.length = 0;
  await b.avancer(61);
  assert.deepEqual(b.recu, ['Rappel | Papiers']);
  const [neuf] = (await b.v.mobile()).rappels;
  await b.v.regler({ id: neuf.id, choix: 'fait' });
  assert.equal((await b.v.mobile()).rappels.length, 0);
});

test('à régler · un rappel quotidien ne s’empile pas, un vieux rappel survit à trente jours et 300 alertes', async (t) => {
  const b = await banc(t);
  await b.v.rappeler({ texte: 'Garder', dansMinutes: '1' });
  await b.v.rappeler({ texte: 'Cachet', le: local(b.temps + 5 * MIN), chaque: 'jour' });
  await b.avancer(6);
  for (let i = 0; i < 40; i++) await b.avancer(24 * 60);
  for (let i = 0; i < 320; i++) await b.v.signaler({ titre: 'T' + i, texte: 'x' });
  await b.avancer();
  assert.deepEqual((await b.v.mobile()).rappels.map((x) => x.texte), ['Cachet', 'Garder']);
  assert.ok(JSON.parse(await fs.readFile(b.fichier, 'utf8')).alertes.length <= 300);
});

test('à régler · première ouverture après la mise à jour : pas de vieux échecs ni de vieux rappels', async (t) => {
  const b = await banc(t);
  await b.v.fermer();
  const vieux = (jours) => new Date(b.temps - jours * 24 * 60 * MIN).toISOString();
  const e = JSON.parse(await fs.readFile(b.fichier, 'utf8'));
  for (const cle of ['regles', 'visites', 'affairesDepuis']) delete e[cle];
  const ev = (id, at) => ({ id, type: 'echec', at, vu: at, ref: id, fil: id, tour: '1', source: 'T3', projetId: 'dot', projet: 'DOT', titre: id, agent: 'gpt', famille: 'codex' });
  e.evenements = [ev('ancien', vieux(9)), ev('recent', vieux(0.5))];
  e.alertes = [9, 0.5].map((j) => ({ id: 'r' + j, at: vieux(j), type: 'heure', titre: 'Rappel', texte: 'jour ' + j, statut: 'envoyee' }));
  await fs.writeFile(b.fichier, JSON.stringify(e));
  b.ouvrir();
  const v = await b.v.mobile();
  assert.deepEqual([v.problemes.map((x) => x.titre), v.rappels.map((x) => x.texte)], [['recent'], ['jour 0.5']]);
});

test('plus tard · ce soir, en soirée, la nuit, et jour à préparer', () => {
  const lire = (t) => { const d = new Date(t); return d.getDate() + ' ' + d.getHours() + ':' + d.getMinutes(); };
  assert.equal(lire(plusTard('soir', h(23, 14))), '23 19:0');
  assert.equal(lire(plusTard('soir', h(23, 18, 30))), '23 21:0');
  assert.throws(() => plusTard('soir', h(23, 20, 40)), /soirée/);
  assert.equal(lire(plusTard('matin', h(23, 22))), '24 8:0');
  assert.equal(lire(plusTard('matin', h(24, 1))), '24 8:0');
  assert.deepEqual(choixPlusTard(h(23, 14)).map((x) => x.texte), ['Dans une heure', 'Ce soir']);
  assert.deepEqual(choixPlusTard(h(23, 22)).map((x) => x.texte), ['Dans une heure', 'Demain matin']);
  assert.deepEqual(choixPlusTard(h(24, 1)).map((x) => x.texte), ['Dans une heure', 'Ce soir']);
  assert.deepEqual([jourCible(h(23, 18)).date, jourCible(h(24, 1)).date, jourCible(h(31, 9)).date], ['2026-12-24', '2026-12-24', '2027-01-01']);
  assert.equal(jourCible(h(24, 1)).ceMatin, true);
});

test('quoi de neuf · seulement depuis la dernière visite, sans rien perdre ni répéter', async (t) => {
  const b = await banc(t);
  const finir = async (nom) => { b.lignes = [...b.lignes.filter((l) => l.fil !== nom), b.fil(nom, 'en_cours')]; await b.avancer(); b.lignes = b.lignes.map((l) => (l.fil === nom ? { ...l, etat: 'termine', maj: new Date(b.temps).toISOString() } : l)); await b.avancer(); };
  const vue = async (ou = 'telephone') => { const v = await b.v.mobile({ ou }); return { ...v, neufs: [...v.nouveau.termines.map((x) => x.titre), ...v.nouveau.changements.map((x) => x.titre)], anciens: v.termines.map((x) => x.titre) }; };
  const montrer = async (v, ou = 'telephone') => b.v.visite({ ou, jusqua: v.nouveau.jusqua });
  await finir('a');
  let v = await vue();
  assert.deepEqual([v.neufs, v.anciens], [['Mission a'], []]);
  await montrer(v);
  // Même visite : la liste ne disparaît pas sous les yeux, et s'allonge.
  await b.avancer(4);
  await finir('b');
  v = await vue();
  assert.deepEqual(v.neufs, ['Mission b', 'Mission a']);
  await montrer(v);
  // Fini pendant l'absence d'une page ouverte : jamais montré, donc nouveau à la visite suivante.
  await finir('c');
  await b.v.signaler({ titre: 'Ton emploi du temps a changé', texte: 'mardi' });
  await b.avancer(3 * 24 * 60);
  v = await vue();
  assert.deepEqual([v.neufs, v.nouveau.total], [['Mission c', 'Ton emploi du temps a changé'], 2]);
  await montrer(v);
  await b.v.visite({ ou: 'telephone', jusqua: v.nouveau.jusqua, tout: true });
  assert.equal((await vue()).nouveau.total, 0, 'Tout vu');
  assert.equal((await vue('pc')).neufs.length > 0, false, 'première visite sur PC : la dernière journée');
  await b.avancer(60);
  assert.equal((await vue()).nouveau.total, 0);
  // Une lecture seule ne compte pas comme une visite.
  await finir('d');
  await vue(); await b.avancer(30);
  assert.deepEqual((await vue()).neufs, ['Mission d']);
  await b.v.visite({ ou: 'telephone', jusqua: new Date(b.temps - 60 * MIN).toISOString() });
  assert.deepEqual((await vue()).neufs, ['Mission d'], 'une page restée en arrière ne fait pas disparaître la suite');
  b.lignes = b.lignes.map((l) => (l.fil === 'd' ? b.fil('d', 'en_cours', { tour: 'd-2' }) : l));
  await b.avancer();
  assert.deepEqual((await vue()).neufs, [], 'relancé : plus une nouveauté');
});

test('quoi de neuf · par Dot : une fois, repris si la voix a coupé, sans toucher à la visite du téléphone', async (t) => {
  const b = await banc(t);
  b.lignes = [b.fil('a', 'en_cours')];
  await b.avancer();
  b.lignes[0].etat = 'termine';
  await b.avancer();
  await b.v.signaler({ titre: 'Page changée', texte: 'prix' });
  const un = await b.v.bilan({ depuis: 'nouveau' });
  assert.deepEqual([un.termines.total, un.changements.length, un.periode.depuisLaDerniereFois], [1, 1, true]);
  await b.avancer(3);
  assert.equal((await b.v.bilan({ depuis: 'nouveau' })).termines.total, 1, 'redemandé aussitôt');
  await b.avancer(20);
  const deux = await b.v.bilan({ depuis: 'nouveau' });
  assert.deepEqual([deux.termines.total, deux.changements.length], [0, 0]);
  assert.equal((await b.v.mobile()).nouveau.total, 2);
  await assert.rejects(b.v.bilan({ depuis: 'hier' }), /Période/);
});

test('préparer demain · rappel de départ posé une fois, suit l’emploi du temps, disparaît sans cours', async (t) => {
  let jour = { type: 'cours', depart: '08:10', departDit: '8 h 10', rappel: 'Départ à 8 h 10, cours à 9 h.' };
  const demandes = [], pousses = [];
  const b = await banc(t, { fiche: async (d) => { demandes.push(d); if (jour === 'panne') throw new Error('x'); return jour; }, pousser: async (p) => (pousses.push(p), 1) });
  b.temps = h(22, 18);
  await b.v.tic();
  assert.equal((await b.v.mobile()).demain.depart, '08:10');
  assert.equal(demandes.at(-1), '2026-12-23');
  await b.v.depart({ active: true });
  await b.v.depart({ active: true });
  let v = await b.v.mobile();
  assert.equal(v.suivis.length, 1);
  assert.equal(v.suivis[0].jour, '2026-12-23');
  assert.match(v.demain.rappelDepart, /08:00/);
  jour = { ...jour, depart: '10:10', rappel: 'Départ à 10 h 10, cours à 11 h.' };
  await b.v.accorder();
  assert.match((await b.v.mobile()).demain.rappelDepart, /10:00/);
  jour = 'panne';
  await b.v.accorder();
  assert.equal((await b.v.mobile()).suivis.length, 1, 'emploi du temps illisible : le rappel reste');
  jour = { type: 'cours', depart: '10:10', rappel: 'Départ à 10 h 10, cours à 11 h.' };
  await b.v.presence({ mode: 'nuit' });
  b.temps = h(23, 9, 59);
  await b.v.tic();
  assert.deepEqual([b.recu, pousses], [[], []]);
  b.temps = h(23, 10);
  await b.v.tic();
  await b.avancer();
  assert.deepEqual(b.recu, ['Départ | Départ à 10 h 10, cours à 11 h.']);
  assert.deepEqual(pousses, [{ categorie: 'depart', n: 1 }], 'sur le téléphone une fois, même en mode nuit');
  assert.equal((await b.v.mobile()).rappels.length, 1);
  await b.avancer(125);
  assert.equal((await b.v.mobile()).rappels.length, 0, 'parti : plus rien à régler');
  b.temps = h(23, 18);
  await b.v.depart({ active: true });
  jour = { type: 'entreprise', depart: '' };
  await b.v.accorder();
  assert.equal((await b.v.mobile()).suivis.length, 0, 'plus de cours ce jour-là');
  await assert.rejects(b.v.depart({ active: true }), /temps de trajet/);
  assert.equal((await b.v.depart({ active: false })).active, false);
});

test('préparer demain · PC éteint au moment du départ : pas de rappel inutile des heures après', async (t) => {
  const b = await banc(t, { fiche: async () => ({ depart: '08:10', rappel: 'Départ' }) });
  b.temps = h(22, 18);
  await b.v.depart({ active: true });
  b.temps = h(23, 12);
  await b.v.tic();
  await b.avancer();
  assert.deepEqual(b.recu, []);
  b.temps = h(24, 1);
  await assert.doesNotReject(b.v.depart({ active: true }));
  b.temps = h(24, 8, 5);
  assert.equal((await b.v.lister()).suivis.length, 1);
});
