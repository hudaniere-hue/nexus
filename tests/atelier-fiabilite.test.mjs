import { simulationAtelier } from './aide-atelier.mjs';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { T3_VERSION as installee } from '../installation/outils-communs.mjs';
import { binaireT3, T3_VERSION } from '../server/t3-version.mjs';
import { diagnosticT3, t3Program } from '../server/t3-config.mjs';
import { relancerT3 } from '../server/t3-gardien.mjs';
import * as t3 from '../server/t3.mjs';
import { creerVeilleur, relever } from '../server/veilleur.mjs';
import { t3RecentsHtml } from '../public/js/views/dashboard.mjs';
import { versionT3Annoncee } from '../server/mise-a-jour.mjs';

test('mise à jour : distinguer une épingle modifiée du simple déplacement de la constante', async () => {
  const source = await fs.readFile(new URL('../server/t3-version.mjs', import.meta.url), 'utf8');
  assert.equal(versionT3Annoncee(source), T3_VERSION);
  assert.equal(versionT3Annoncee('const VERSION = "0.1.17";'), '0.1.17');
  assert.equal(versionT3Annoncee('export const T3_VERSION = "0.1.16";'), installee);
  assert.equal(versionT3Annoncee('// const T3_VERSION = "0.1.17";'), '');
});

async function banc(t) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'atelier-fiabilite-'));
  const home = path.join(root, 'atelier');
  const user = path.join(home, 'userdata');
  await fs.mkdir(user, { recursive: true });
  const env = {
    NEXUS_DATA_DIR: path.join(root, 'donnees'), NEXUS_PORT: '53661', T3CODE_HOME: home,
    NEXUS_T3_CLI: '', NEXUS_T3_PORT: '53662', NEXUS_T3_URL: 'http://127.0.0.1:53663',
  };
  const avant = { ...process.env };
  Object.assign(process.env, env);
  t.after(async () => {
    t3.setT3TestHooks();
    for (const k of Object.keys(env)) {
      if (avant[k] == null) delete process.env[k];
      else process.env[k] = avant[k];
    }
    await fs.rm(root, { recursive: true, force: true });
  });
  const environnement = (v) => fs.writeFile(path.join(user, 'environment-id'), v);
  await environnement('local-1');
  const projet = { id: 'a', name: 'Projet A', path: path.join(root, 'a') };
  const autre = { id: 'b', name: 'Projet B', path: path.join(root, 'b') };
  const projets = [projet, autre].map((p) => ({ id: 't3-' + p.id, dossier: p.path, environmentId: 'local-1' }));
  const brancher = (runner, ping = async () => true) => t3.setT3TestHooks({ projets, runner, ping });
  return { root, home, user, projet, autre, projets, environnement, brancher };
}

test('même version épinglée, aucun choix par ordre de version, aucun téléchargement implicite', async (t) => {
  const { root, home } = await banc(t);
  assert.equal(installee, '0.1.16');
  assert.equal(installee, T3_VERSION);
  const cli = path.join(root, 'lanceur', 'bin', 't3.mjs');
  await fs.mkdir(path.dirname(cli), { recursive: true });
  await fs.writeFile(cli, 'throw new Error("lanceur interdit")');
  await fs.writeFile(path.join(root, 'lanceur', 'package.json'), JSON.stringify({ name: 't3', version: '0.1.18' }));
  process.env.NEXUS_T3_CLI = cli;
  assert.equal(t3Program(), null);
  const installerFaux = async (version) => {
    const fichier = binaireT3(home, version);
    await fs.mkdir(path.dirname(fichier), { recursive: true });
    await fs.writeFile(fichier, '');
  };
  await installerFaux('0.1.17');
  assert.equal(t3Program(), null);
  const incompatible = await diagnosticT3();
  assert.equal(incompatible.compatible, false);
  assert.equal(incompatible.versionLanceur, '0.1.18');
  assert.deepEqual(incompatible.versionsInstallees, ['0.1.17']);
  await installerFaux(installee);
  assert.deepEqual(t3Program(), { bin: binaireT3(home), prefix: [] });
  assert.equal(await fs.readFile(cli, 'utf8'), 'throw new Error("lanceur interdit")');
});

test('script autonome explicite accepté, version inconnue signalée sans lancer le script', async (t) => {
  const { root } = await banc(t);
  const cli = path.join(root, 'faux-t3.mjs');
  await fs.writeFile(cli, 'throw new Error("pas de sonde de script")');
  process.env.NEXUS_T3_CLI = cli;
  assert.deepEqual(t3Program(), { bin: process.execPath, prefix: [cli] });
  const d = await diagnosticT3();
  assert.equal(d.compatible, null);
  assert.equal(d.versionEffective, '');
  assert.equal(d.lectureSeule, false);
});

test('serveur actif incompatible : aucune écriture ni relance, diagnostic sans chemins ou secrets, lectures possibles', async (t) => {
  const { user, projet, brancher } = await banc(t);
  const appels = [];
  brancher(async (args) => { appels.push(args); return '[]'; });
  const runtime = (version, port = 53662) => fs.writeFile(path.join(user, 'server-runtime.json'),
    JSON.stringify({ pid: process.pid, port, version, credential: 'NE-JAMAIS-MONTRER' }));
  await runtime('0.1.17', 53664);
  assert.equal((await diagnosticT3()).versionServeur, '');
  await runtime(installee);
  assert.equal((await t3.etat()).compatible, true);
  await runtime('0.1.17');
  const d = await t3.etat();
  assert.equal(d.versionEffective, '0.1.17');
  assert.equal(d.compatible, false);
  assert.equal(d.lectureSeule, true);
  assert.equal(d.disponible, false);
  assert.equal(d.serveurOk, true);
  assert.ok(!JSON.stringify(d).includes(user));
  assert.doesNotMatch(JSON.stringify(d), /NE-JAMAIS-MONTRER/);
  for (const action of [() => t3.ouvrirProjet(projet), () => t3.discuter(projet, { texte: 'essai', avecContexte: false }),
    () => t3.connexion(), () => relancerT3({ force: true })]) {
    await assert.rejects(action, { statusCode: 409, code: 't3-incompatible' });
  }
  assert.deepEqual(appels, []);
  assert.deepEqual(await t3.fils(projet), []);
  assert.deepEqual(appels, [['thread', 'list', '--project', projet.path, '--json']]);
});

test('accords du projet et de l’environnement exacts, aucun essai plus permissif en cas d’échec', async (t) => {
  const { user, home, projet, projets } = await banc(t);
  const fichier = path.join(user, 'settings.json');
  const texte = JSON.stringify({ defaultRuntimeMode: 'full-access', projectSettingsOverrides: {
    'local-1:t3-ab': { defaultRuntimeMode: 'auto-accept-edits' },
    'local-2:t3-a': { defaultRuntimeMode: 'full-access' },
    'local-1:t3-a': { defaultRuntimeMode: 'approval-required' },
  } });
  await fs.writeFile(fichier, texte);
  assert.deepEqual(t3.accordProjet(home, 't3-a', 'local-1'), { mode: 'approval-required', origine: 'projet', ajuste: false });
  // NEXUS suit le réglage de T3 : mêmes réponses pour ses fils et ceux de Dot.
  assert.equal(t3.modeAccord(home, 't3-a', 'local-1'), 'approval-required');
  assert.equal(t3.modeAccord(home, 't3-a', 'local-2'), 'full-access');
  assert.equal(t3.modeAccord(home, 't3-ab', 'local-1'), 'auto-accept-edits');
  const demarrages = [];
  const sim = simulationAtelier(data => { demarrages.push(data); throw Error('Option refusée'); });
  t3.setT3TestHooks({ projets, ping:async () => true, transport:sim.transport,
    runner:args => args[0] === 'auth' ? sim.runner(args) : '[]' });
  const { nouveau } = await t3.ouvrirProjet(projet);
  assert.equal(new URL(nouveau, 'http://localhost').searchParams.get('mode'), 'approval-required');
  await assert.rejects(t3.discuter(projet, { texte: 'Test', avecContexte: false, runtimeMode: 'full-access' }), /Lancement non confirmé/);
  assert.equal(demarrages.length, 1);
  const args = demarrages[0];
  assert.equal(args.runtimeMode,'approval-required');
  assert.doesNotMatch(JSON.stringify(args),/full-access|auto-accept-edits/);
  assert.equal(await fs.readFile(fichier, 'utf8'), texte);
});

test('CLI inaccessible, sortie non JSON, objet à la place du tableau et mauvais environnement ne valent jamais zéro fil', async (t) => {
  const { projet, brancher } = await banc(t);
  for (const lecture of [() => { throw new Error('token=secret'); }, () => '{secret', () => '{}', () => '[{}]',
    () => '[{"threadId":"x","environmentId":"ailleurs"}]', () => '[{"threadId":"x","projectId":"t3-b"}]']) {
    brancher(lecture);
    const r = await t3.tousLesFils([projet], { force: true });
    assert.equal(r.disponible, false);
    assert.equal(r.incomplet, true);
    assert.equal(r.enCours, null);
    assert.equal(r.enAttente, null);
    assert.equal(r.risqueRelance, true);
    assert.equal(r.erreurs[0].projetId, 'a');
    assert.doesNotMatch(JSON.stringify(r), /secret/);
  }
  brancher(() => { throw new Error('No T3 Code project matches this folder'); });
  const vide = await t3.tousLesFils([projet]);
  assert.equal(vide.complet, true);
  assert.equal(vide.enCours, 0);
  assert.deepEqual(vide.fils, []);
});

test('panne partielle et arrêt : données datées par projet, isolées par chemin et environnement, puis retour à jour', async (t) => {
  const { projet, autre, brancher, environnement } = await banc(t);
  let panne = false;
  let pret = true;
  let lectures = 0;
  brancher(async (args) => {
    lectures++;
    const a = args[3] === projet.path;
    if (a && panne) throw new Error('lecture impossible');
    return JSON.stringify([{ threadId: a ? 'fa' : 'fb', status: a ? 'running' : 'completed', title: panne ? 'récent' : 'avant' }]);
  }, () => pret);
  const releverTout = () => t3.tousLesFils([projet, autre], { force: true, perimes: true });
  // Dot et les autres lecteurs ne demandent pas les relevés anciens : ils ne doivent jamais les recevoir.
  const verifies = async () => (await t3.tousLesFils([projet, autre])).fils.map((f) => f.id);
  const [un, bis] = await Promise.all([releverTout(), releverTout()]);
  assert.deepEqual(un, bis);
  assert.equal(lectures, 2);
  assert.equal(un.complet, true);
  panne = true;
  const partiel = await releverTout();
  assert.equal(partiel.disponible, false);
  assert.equal(partiel.partiel, true);
  assert.equal(partiel.fils.find((f) => f.id === 'fa').perime, true);
  assert.equal(partiel.fils.find((f) => f.id === 'fa').releveLe, un.releveLe);
  assert.equal(partiel.fils.find((f) => f.id === 'fb').titre, 'récent');
  assert.equal(partiel.fils.find((f) => f.id === 'fb').perime, false);
  assert.deepEqual(await verifies(), ['fb']);
  pret = false;
  const arret = await releverTout();
  assert.equal(arret.fils.length, 2);
  assert.deepEqual(await verifies(), []);
  assert.ok(arret.fils.every((f) => f.perime));
  assert.equal(arret.fils.find((f) => f.id === 'fb').releveLe, partiel.releveLe);
  const changement = await t3.tousLesFils([{ ...projet, path: autre.path }]);
  assert.deepEqual(changement.fils, []);
  await environnement('local-2');
  assert.deepEqual((await releverTout()).fils, []);
  pret = true;
  panne = false;
  assert.ok((await releverTout()).fils.every((f) => !f.perime));
});

test('accueil : afficher un inventaire incomplet et échapper les dernières données connues', () => {
  const html = t3RecentsHtml({ perime: true, garde: { etat: 'pret' }, erreur: 'Lecture <impossible>',
    anciens: [{ projetId: 'a', titre: 'Fil <ancien>' }] }, { a: 'Projet' });
  assert.match(html, /Inventaire T3 incomplet/);
  assert.match(html, /Fil &lt;ancien&gt;/);
  assert.doesNotMatch(html, /<impossible>|Atelier T3 prêt|0 fil|Aucun fil|T3 démarre/);
});

test('veilleur : un relevé incomplet ne clôt pas de suivi, même en présence d’une ancienne ligne terminée', async (t) => {
  const { root, projet } = await banc(t);
  let complet = true;
  let perime = false;
  let statut = 'running';
  const envoyes = [];
  const v = creerVeilleur({
    fichier: path.join(root, 'veilleur.json'), ecrire: async () => {}, jeu: async () => false,
    notifier: async (titre) => envoyes.push(titre), message: async () => 'OK',
    lire: async () => ({ t3: complet, lignes: relever({ allT3: [
      { id: 'fa', runId: 'r', statut, perime, projetId: 'a', enCours: statut === 'running', provider: 'codex' },
    ] }, [projet]) }),
  });
  await v.tic();
  await v.suivre({ quand: 'termine', projet: 'a' }, [projet]);
  statut = 'completed';
  complet = false;
  await v.tic();
  assert.match((await v.bilan({})).limites.join(), /T3 illisible/);
  complet = true;
  perime = true;
  await v.tic();
  assert.equal((await v.lister()).suivis.length, 1);
  assert.equal(envoyes.length, 0);
  perime = false;
  await v.tic();
  assert.equal(envoyes.length, 1);
  assert.equal((await v.lister()).suivis.length, 0);
  await v.fermer();
});

function historique() {
  const reponse = (n, extra = {}) => ({ role: 'assistant', runId: 'r' + n, text: 'réponse ' + n, position: 2 * n, ...extra });
  return {
    thread: { threadId: 'fa', projectId: 't3-a', environmentId: 'local-1', title: 'Fil A', status: 'running', latestRunId: 'r3', activeRunId: 'r3' },
    recentRuns: [{ runId: 'r3', status: 'running' }, { runId: 'r2', status: 'completed' }, { runId: 'r1', status: 'completed' }],
    messages: [
      reponse(3, { status: 'completed' }),
      reponse(2, { text: '  Réponse complète\n\nSuite.  ' }),
      reponse(1),
      { role: 'user', text: 'question', runId: 'r3' },
      reponse(2, { position: 7, phase: 'commentary' }),
      reponse(2, { position: 8, visibility: 'inherited' }),
      reponse(2, { position: 9, textTruncated: true }),
      reponse(2, { position: 10, sourceThreadId: 'fb' }),
    ],
  };
}

test('réponse T3 : dernier tour complet ou tour explicitement choisi, texte intact et aucune commande d’envoi', async (t) => {
  const { projet, brancher } = await banc(t);
  const appels = [];
  brancher(async (args, input) => {
    appels.push({ args, input });
    return JSON.stringify(historique());
  });
  assert.deepEqual(await t3.lireReponseT3(projet, 'fa', { environmentId: 'local-1' }), {
    texte: '  Réponse complète\n\nSuite.  ', runId: 'r2', threadId: 'fa', environmentId: 'local-1', projectId: 't3-a',
    titre: 'Fil A', page: 'http://127.0.0.1:53663/local-1/fa',
  });
  assert.equal((await t3.lireReponseT3(projet, 'fa', { runId: 'r1' })).texte, 'réponse 1');
  for (const runId of ['r3', 'inconnu']) await assert.rejects(t3.lireReponseT3(projet, 'fa', { runId }), /réponse complète/);
  assert.equal(appels.length, 4);
  for (const appel of appels) assert.deepEqual(appel, { args: ['thread', 'show', 'fa', '--json'], input: '' });
});

test('réponse T3 : aucune consultation si le projet ou l’environnement est ambigu, aucun retour pour un fil étranger', async (t) => {
  const { projet, autre, brancher, projets, environnement } = await banc(t);
  let appels = 0;
  const fil = historique();
  brancher(() => { appels++; return JSON.stringify(fil); });
  for (const id of ['--help', 'fa ', 'a/b', null]) await assert.rejects(t3.lireReponseT3(projet, id), { statusCode: 400 });
  await assert.rejects(t3.lireReponseT3(projet, 'fa', { runId: '--help' }), { statusCode: 400 });
  await assert.rejects(t3.lireReponseT3(projet, 'fa', { environmentId: 'autre' }), { statusCode: 409, message: /environnement/ });
  await assert.rejects(t3.lireReponseT3({ ...projet, nodeId: 'distant' }, 'fa'), /SSH/);
  await assert.rejects(t3.lireReponseT3({ ...projet, path: path.dirname(projet.path) }, 'fa'), /dossier exact/);
  projets.push({ ...projets[0], id: 'doublon' });
  await assert.rejects(t3.lireReponseT3(projet, 'fa'), /dossier exact/);
  projets.pop();
  await environnement('');
  await assert.rejects(t3.lireReponseT3(projet, 'fa'), /environnement/);
  await environnement('local-1');
  assert.equal(appels, 0);
  await assert.rejects(t3.lireReponseT3(autre, 'fa'), { statusCode: 403 });
  await assert.rejects(t3.lireReponseT3(projet, 'fb'), { statusCode: 403 });
  fil.thread.environmentId = 'local-2';
  await assert.rejects(t3.lireReponseT3(projet, 'fa'), { statusCode: 403 });
  fil.thread.environmentId = 'local-1';
  fil.thread.workspaceRoot = autre.path;
  await assert.rejects(t3.lireReponseT3(projet, 'fa'), { statusCode: 403 });
});

test('réponse T3 : aucune récupération partielle ou incertaine, même si le fil a terminé un autre tour', async (t) => {
  const { projet, brancher, environnement } = await banc(t);
  const fil = historique();
  const message = { role: 'assistant', text: 'privé', runId: 'r1' };
  brancher(() => JSON.stringify(fil));
  for (const extra of [{ runId: '' }, { role: 'system' }, { text: ' ' }, { status: 'failed' }, { partial: true },
    { isStreaming: true }, { threadId: 'fb' }, { projectId: 't3-b' }, { environmentId: 'autre' }]) {
    fil.messages = [{ ...message, ...extra }];
    await assert.rejects(t3.lireReponseT3(projet, 'fa'), /réponse complète/);
  }
  fil.messages = [message];
  fil.recentRuns = [];
  await assert.rejects(t3.lireReponseT3(projet, 'fa'), /réponse complète/);
  brancher(async () => { await environnement('local-2'); return JSON.stringify(historique()); });
  await assert.rejects(t3.lireReponseT3(projet, 'fa'), { statusCode: 403 });
});

test('réponse T3 : la projection SQLite doit autoriser le fil avant la lecture par une CLI factice', async (t) => {
  const { root, user, projet, autre } = await banc(t);
  const { DatabaseSync } = await import('node:sqlite');
  const db = new DatabaseSync(path.join(user, 'statev2.sqlite'));
  try {
    db.exec(`
      CREATE TABLE projection_projects (project_id TEXT, workspace_root TEXT, deleted_at TEXT);
      CREATE TABLE orchestration_v2_projection_threads (thread_id TEXT, project_id TEXT, deleted_at TEXT);
      INSERT INTO orchestration_v2_projection_threads VALUES ('fa', 't3-a', NULL), ('ancien', 't3-a', '2026-01-01');
    `);
    const ajouter = db.prepare('INSERT INTO projection_projects VALUES (?, ?, NULL)');
    ajouter.run('t3-a', projet.path);
    ajouter.run('t3-b', autre.path);
  } finally { db.close(); }
  const appels = path.join(root, 'appels.json');
  const cli = path.join(root, 'faux.mjs');
  process.env.NEXUS_T3_CLI = cli;
  await fs.writeFile(cli, `
    import fs from 'node:fs';
    fs.writeFileSync(${JSON.stringify(appels)}, JSON.stringify(process.argv.slice(2)));
    console.log(${JSON.stringify(JSON.stringify(historique()))});
  `);
  for (const [p, fil] of [[autre, 'fa'], [projet, 'ancien'], [projet, 'inconnu']]) {
    await assert.rejects(t3.lireReponseT3(p, fil), { statusCode: 409 });
  }
  await assert.rejects(fs.access(appels), { code: 'ENOENT' });
  const r = await t3.lireReponseT3(projet, 'fa');
  assert.equal(r.runId, 'r2');
  assert.deepEqual(JSON.parse(await fs.readFile(appels, 'utf8')), ['thread', 'show', 'fa', '--json']);
});
