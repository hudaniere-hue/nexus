import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { creerVeilleur, famille, prochaine, relever, resultatTests } from '../server/veilleur.mjs';

const MIN = 60000;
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
    prive: (id) => id === 'secret',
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
  assert.deepEqual(r.rappels, ['Sortir les poubelles']);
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
