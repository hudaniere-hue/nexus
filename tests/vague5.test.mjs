import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import fsSync from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { execFile, spawn } from 'node:child_process';

/**
 * Vague 5 de l'audit du 09/12/2026, première séance (version 1.6.0) : conversation lisible (A5 : archiver,
 * chercher, garder une réponse), demandes prêtes (B3), contrôles à la réception d'un lot (C3), petites
 * corrections (D5). Aucune IA n'est lancée : le lancement des tours est remplacé.
 */

let tempRoot;
let dataDir;
let server;
let baseUrl;
let threads;
let lots;
let context;
let calls;
let opened;
let lotsDir;
const PROJECT = 'proj-essai-0001';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function api(route, options = {}) {
  const res = await fetch(`${baseUrl}${route}`, { ...options, headers: { 'Content-Type': 'application/json', ...(options.headers || {}) } });
  return { status: res.status, body: await res.json().catch(() => ({})) };
}
const post = (route, body = {}, headers = {}) => api(route, { method: 'POST', body: JSON.stringify(body), headers });
const put = (route, body = {}) => api(route, { method: 'PUT', body: JSON.stringify(body) });

/** Crée une conversation (aucune IA lancée) et y range une réponse de l'IA. */
async function conversation(text, answer, extra = {}) {
  const created = await post('/api/threads', { text, participants: { a: { agent: 'claude', nodeId: 'local' } }, ...extra });
  assert.equal(created.status, 202);
  const id = created.body.thread.id;
  if (answer !== null) await threads.recordTurnResult(id, 'a', 'plan', { id: `run-${id}`, entries: [{ status: 'success', exitCode: 0, stdout: answer }] });
  return id;
}

before(async () => {
  tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'nexus-vague5-'));
  dataDir = path.join(tempRoot, 'data');
  await fs.mkdir(dataDir, { recursive: true });
  process.env.NEXUS_DATA_DIR = dataDir;
  process.env.NEXUS_NO_QUOTA = '1';
  process.env.NEXUS_NO_DRIVE_WATCH = '1';
  lotsDir = path.join(tempRoot, 'lots');
  process.env.NEXUS_LOTS_ROOT = lotsDir;
  for (const [dir, files] of Object.entries({
    'MA1-mars-1737-1746': ['consigne.md'],
    'MA1-mars-1737-1746/lot-01': ['reg_img0029.jpg', 'reg_img0030.jpg', 'reg_img0031.jpg'],
    'MA1-mars-1737-1746/lot-02': ['reg_img0032.jpg', 'reg_img0033.jpg'],
    'X3-contexte': ['prompt.md'],
  })) {
    await fs.mkdir(path.join(lotsDir, dir), { recursive: true });
    for (const f of files) await fs.writeFile(path.join(lotsDir, dir, f), f.endsWith('.md') ? 'Transcris chaque acte, image par image.\n' : 'x', 'utf8');
  }
  // Projet d'essai avec un contrôle de confidentialité : il signale le mot « Tartempion ».
  const projectDir = path.join(tempRoot, 'projet');
  await fs.mkdir(projectDir, { recursive: true });
  await fs.writeFile(path.join(projectDir, 'vivants.mjs'), "import fs from 'node:fs';\nconst t = fs.readFileSync(process.argv[2], 'utf8');\nconsole.log(t.includes('Tartempion') ? 'VIVANT cité : Tartempion' : 'Aucune personne vivante citée.');\n", 'utf8');
  await fs.writeFile(path.join(dataDir, 'projects.json'), JSON.stringify([
    { id: PROJECT, name: 'Essai', path: projectDir, nodeId: 'local', description: '', tag: 'Projet', editPolicy: 'full', privacyCheck: { script: 'vivants.mjs', label: 'Personnes vivantes citées', alert: 'VIVANT' } },
    { id: 'proj-autre-0002', name: 'Autre', path: projectDir, nodeId: 'local', description: '', tag: 'Projet', editPolicy: 'full' },
  ]), 'utf8');
  threads = await import('../server/threads.mjs');
  lots = await import('../server/lots.mjs');
  context = await import('../server/project-context.mjs');
  calls = [];
  threads.setMissionStarterForTests(async (args) => { calls.push(args); return { id: `thread-run-${calls.length}`, status: 'running' }; });
  opened = [];
  lots.setLotOpenerForTests((folder) => opened.push(folder));
  context.setAnswersOpenerForTests((folder) => opened.push(folder));
  const { createNexusServer } = await import('../server/index.mjs');
  server = await createNexusServer();
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  baseUrl = `http://127.0.0.1:${server.address().port}`;
});

after(async () => {
  threads?.setMissionStarterForTests(null);
  lots?.setLotThreadCreatorForTests(null);
  if (server) await new Promise((resolve) => server.close(resolve));
  if (tempRoot) await fs.rm(tempRoot, { recursive: true, force: true });
});

describe('A5 : archiver une conversation', () => {
  it('archivée : marquée dans la liste, plus rappelée sur l’accueil, jamais effacée ; refus pendant un tour', async () => {
    const id = await conversation('Où chercher le baptême ?', 'Trois paroisses possibles.');
    let home = (await api('/api/home')).body;
    assert.ok(home.attend.some((x) => x.threadId === id), 'la réponse non lue est sur l’accueil');
    const done = await post(`/api/threads/${id}/archiver`);
    assert.equal(done.status, 200);
    assert.equal(done.body.archived, true);
    const row = (await api('/api/threads')).body.find((t) => t.id === id);
    assert.equal(row.archived, true);
    home = (await api('/api/home')).body;
    assert.ok(!home.attend.some((x) => x.threadId === id), 'archivée : plus sur l’accueil');
    assert.equal((await api(`/api/threads/${id}`)).body.messages.length, 2, 'les messages sont toujours là');
    // Désarchiver.
    assert.equal((await post(`/api/threads/${id}/archiver`, { archiver: false })).body.archived, false);
    assert.equal((await api('/api/threads')).body.find((t) => t.id === id).archived, false);
    // Pendant un tour : refus.
    const running = await conversation('Question en cours', null);
    const refused = await post(`/api/threads/${running}/archiver`);
    assert.equal(refused.status, 409);
    assert.match(refused.body.error, /tour est en cours/);
    assert.equal((await post('/api/threads/thread-inconnu/archiver')).status, 404);
  });

  it('un nouveau tour sort la conversation des archives', async () => {
    const id = await conversation('Première question', 'Première réponse.');
    await post(`/api/threads/${id}/archiver`);
    const turn = await post(`/api/threads/${id}/turn`, { target: 'a', text: 'Et ensuite ?' });
    assert.equal(turn.status, 202);
    assert.equal((await api('/api/threads')).body.find((t) => t.id === id).archived, false);
  });
});

describe('A5 : chercher dans les conversations', () => {
  it('titre ou texte, sans tenir compte des majuscules ni des accents ; extrait et nombre de messages', async () => {
    const id = await conversation('Pistes pour Marie', 'Le registre de Valbourg cite une Marie, baptisée à l’ÉGLISE paroissiale en 1731. Ensuite rien.', { title: 'Baptême à Valbourg' });
    const other = await conversation('Autre sujet', 'Rien à voir : un plantage du serveur.');
    const res = await api('/api/threads/recherche?q=' + encodeURIComponent('eglise'));
    assert.equal(res.status, 200);
    const hit = res.body.results.find((r) => r.id === id);
    assert.ok(hit, 'trouvé sans accent ni majuscule');
    assert.equal(hit.count, 1);
    assert.match(hit.snippet, /ÉGLISE paroissiale/);
    assert.ok(hit.messageId);
    assert.ok(!res.body.results.some((r) => r.id === other));
    // Par le titre seul.
    const byTitle = (await api('/api/threads/recherche?q=' + encodeURIComponent('BAPTEME à valbourg'))).body.results.find((r) => r.id === id);
    assert.equal(byTitle.inTitle, true);
    // Une conversation archivée se retrouve aussi.
    await post(`/api/threads/${other}/archiver`);
    const archived = (await api('/api/threads/recherche?q=plantage')).body.results.find((r) => r.id === other);
    assert.equal(archived.archived, true);
    // Trop court : refusé. Rien trouvé : liste vide.
    assert.equal((await api('/api/threads/recherche?q=a')).status, 400);
    assert.deepEqual((await api('/api/threads/recherche?q=zzzzintrouvable')).body.results, []);
  });
});

describe('A5 : garder une réponse dans le projet', () => {
  it('rangée dans les données de NEXUS du projet, sous un nom daté ; second enregistrement : suffixe ; liste et lecture', async () => {
    const id = await conversation('Synthèse ?', '## Synthèse\n\nTrois paroisses : Valbourg, Montfleur, Clairval.', { projectId: PROJECT, title: 'Paroisses de Marie (été)' });
    const thread = (await api(`/api/threads/${id}`)).body;
    const answer = thread.messages.find((m) => m.author === 'a');
    const kept = await post(`/api/threads/${id}/garder`, { messageId: answer.id });
    assert.equal(kept.status, 201);
    assert.match(kept.body.name, /^\d{4}-\d{2}-\d{2}_paroisses-de-marie-ete\.md$/);
    const dir = path.join(dataDir, 'projets', PROJECT, 'reponses');
    const written = await fs.readFile(path.join(dir, kept.body.name), 'utf8');
    assert.match(written, /^# Paroisses de Marie \(été\)\n\n> Réponse de Claude/);
    assert.match(written, /Trois paroisses : Valbourg/);
    assert.ok(written.includes(id), 'la conversation d’origine est notée');
    // Rien n'est écrit dans le dossier du projet lui-même.
    assert.deepEqual((await fs.readdir(path.join(tempRoot, 'projet'))).sort(), ['vivants.mjs']);
    // Le message garde le nom du fichier.
    assert.equal((await api(`/api/threads/${id}`)).body.messages.find((m) => m.id === answer.id).savedAs, kept.body.name);
    // Second enregistrement le même jour : suffixe, rien n'est remplacé.
    const again = await post(`/api/threads/${id}/garder`, { messageId: answer.id });
    assert.match(again.body.name, /-2\.md$/);
    const list = (await api(`/api/projects/${PROJECT}/reponses`)).body;
    assert.equal(list.answers.length, 2);
    assert.equal(list.answers[0].title, 'Paroisses de Marie (été)');
    const read = await api(`/api/projects/${PROJECT}/reponses/${encodeURIComponent(kept.body.name)}`);
    assert.match(read.body.text, /Clairval/);
  });

  it('refus : conversation sans projet, message de l’utilisateur, nom de fichier hors du dossier ; « Ouvrir » seulement sur ce PC', async () => {
    const free = await conversation('Sans projet', 'Réponse libre.');
    const msg = (await api(`/api/threads/${free}`)).body.messages.find((m) => m.author === 'a');
    const refused = await post(`/api/threads/${free}/garder`, { messageId: msg.id });
    assert.equal(refused.status, 400);
    assert.match(refused.body.error, /aucun projet/);
    const withProject = await conversation('Avec projet', 'Réponse.', { projectId: PROJECT });
    const mine = (await api(`/api/threads/${withProject}`)).body.messages.find((m) => m.author === 'user');
    assert.equal((await post(`/api/threads/${withProject}/garder`, { messageId: mine.id })).status, 404);
    for (const bad of ['..%2F..%2Fprojects.json', 'etat.txt', '%2e%2e%5Csecret.md']) {
      const res = await api(`/api/projects/${PROJECT}/reponses/${bad}`);
      assert.ok([400, 404].includes(res.status), `${bad} → ${res.status}`);
    }
    assert.equal((await api('/api/projects/proj-inconnu/reponses')).status, 404);
    opened.length = 0;
    await assert.rejects(context.openProjectAnswers(PROJECT, { local: false }), /ne marche que sur ce PC/);
    assert.equal(opened.length, 0);
    assert.equal((await post(`/api/projects/${PROJECT}/reponses/ouvrir`)).status, 200);
    assert.equal(opened.length, 1);
    assert.ok(opened[0].endsWith(path.join('projets', PROJECT, 'reponses')));
  });
});

describe('B3 : demandes prêtes par projet', () => {
  it('enregistrées avec le projet, nettoyées ; liste vide : retirées', async () => {
    const saved = await put(`/api/projects/${PROJECT}`, { templates: [
      { title: '  Analyser un   plantage ', text: 'Voici un rapport de plantage : [colle le rapport].\r\nDis-moi la cause probable.' },
      { id: 'contexte', title: 'Contexte historique', text: 'Contexte de [lieu] vers [période].' },
    ] });
    assert.equal(saved.status, 200);
    assert.equal(saved.body.templates.length, 2);
    assert.equal(saved.body.templates[0].title, 'Analyser un plantage');
    assert.ok(!saved.body.templates[0].text.includes('\r'));
    assert.match(saved.body.templates[0].id, /^t-[0-9a-f]{8}$/);
    assert.equal(saved.body.templates[1].id, 'contexte');
    // Relu par l'état général (la page « Nouvelle demande » s'en sert).
    const state = (await api('/api/state')).body;
    assert.equal(state.projects.find((p) => p.id === PROJECT).templates.length, 2);
    // Les autres réglages du projet ne bougent pas.
    assert.equal(state.projects.find((p) => p.id === PROJECT).privacyCheck.script, 'vivants.mjs');
    const emptied = await put(`/api/projects/proj-autre-0002`, { templates: [] });
    assert.equal(emptied.body.templates, undefined);
  });

  it('refus : titre ou texte manquant, trop long, plus de 12, autre chose qu’une liste', async () => {
    const tries = [
      [{ title: '', text: 'x' }],
      [{ title: 'Sans texte', text: '   ' }],
      [{ title: 'T'.repeat(61), text: 'x' }],
      [{ title: 'Trop long', text: 'x'.repeat(4001) }],
      Array.from({ length: 13 }, (_, i) => ({ title: `Demande ${i}`, text: 'x' })),
      'pas une liste',
    ];
    for (const templates of tries) {
      const res = await put(`/api/projects/${PROJECT}`, { templates });
      assert.equal(res.status, 400, JSON.stringify(templates).slice(0, 60));
      assert.match(res.body.error, /Demande/);
    }
    assert.equal((await api('/api/state')).body.projects.find((p) => p.id === PROJECT).templates.length, 2, 'rien n’a été remplacé');
  });
});

describe('C3 : contrôles à la réception d’une réponse de lot', () => {
  it('réponse coupée : repérée par ses indices ; réponse complète : rien à signaler', () => {
    const ok = ['Tout est transcrit.\n\n**Synthèse.** Cinq actes, aucun doute.', '| a | b |\n|---|---|\n| 1 | 2 |', '- Paul Martin, 1734\n- Marie Durand, 1736', 'Fin du relevé »'];
    for (const t of ok) assert.equal(lots.checkCut(t).etat, 'ok', t);
    const cut = [
      ['Voici le code :\n```\nligne 1\nligne 2', /bloc de code/],
      ['Acte 1 : baptême.\n\n## Acte 2', /titre/],
      ['Le parrain est Paul Martin, laboureur de la paroisse de Valbourg, qui signe avec le curé et', /ponctuation finale/],
      ['Les témoins sont :', /milieu d’une phrase/],
      ['| a | b |\n|---|---|\n| 1 | 2', /tableau/],
      ['Acte 12 transcrit. (à suivre)', /suite/],
    ];
    for (const [t, re] of cut) {
      const c = lots.checkCut(t);
      assert.equal(c.etat, 'attention', t);
      assert.match(c.detail, re);
    }
  });

  it('images : citée mais absente du lot, numéro hors du lot, images du lot jamais citées', () => {
    const names = ['reg_img0029.jpg', 'reg_img0030.jpg', 'reg_img0031.jpg', 'reg_img0032.jpg', 'reg_img0033.jpg'];
    const all = names.map((n) => `Image ${n} : un baptême.`).join('\n');
    assert.equal(lots.checkImages({}, all, names).etat, 'ok');
    const missing = lots.checkImages({}, 'reg_img0029.jpg : baptême. REG_IMG0030.JPG : mariage.', names);
    assert.equal(missing.etat, 'attention');
    assert.match(missing.detail, /3 images du lot sur 5 ne sont citées nulle part/);
    assert.match(missing.detail, /reg_img0031\.jpg/);
    const unknown = lots.checkImages({}, `${all}\nEt aussi reg_img0099.jpg.`, names);
    assert.match(unknown.detail, /1 image citée n’existe pas dans le lot : reg_img0099\.jpg/);
    // Numéros : un rang du lot (1 à 5) ou le numéro d'un fichier (29 à 33) sont valables.
    assert.equal(lots.checkImages({}, 'Vue 3 : baptême. Image 31 : mariage. Photo n° 5 : sépulture.', names).etat, 'info');
    const badNumber = lots.checkImages({}, 'Vue 3 : baptême. Image 75 : mariage.', names);
    assert.equal(badNumber.etat, 'attention');
    assert.match(badNumber.detail, /hors du lot \(5 images\) : 75/);
    // Aucune image citée par son nom : on le dit, sans alarme.
    assert.match(lots.checkImages({}, 'Une transcription sans références.', names).detail, /ne cite pas les images par leur nom/);
    assert.equal(lots.checkImages({}, 'Texte.', []).etat, 'info');
  });

  it('au dépôt : les trois contrôles sont rendus et gardés avec le rapport ; la réponse est rangée dans tous les cas', async () => {
    await api('/api/lots');
    const text = 'reg_img0029.jpg : baptême de Jean, parrain Tartempion.\nreg_img0030.jpg : mariage.\n\nLes témoins sont :';
    const res = await post('/api/lots/MA1/rapport', { text });
    assert.equal(res.status, 201);
    const by = Object.fromEntries(res.body.controles.map((c) => [c.id, c]));
    assert.equal(by.coupee.etat, 'attention');
    assert.equal(by.images.etat, 'attention');
    assert.match(by.images.detail, /3 images du lot sur 5/);
    // Le lot n'a pas encore de projet : le contrôle de confidentialité le dit.
    assert.equal(by.vivants.etat, 'info');
    assert.match(by.vivants.detail, /sans projet/);
    assert.equal(res.body.lot.status, 'recu');
    assert.equal(res.body.lot.reports.at(-1).controles.length, 3);
    assert.ok(fsSync.existsSync(res.body.file));
    // Projet choisi, puis contrôles relancés : la personne vivante est signalée.
    await put('/api/lots/MA1', { projectId: PROJECT });
    const again = await post('/api/lots/MA1/controler');
    assert.equal(again.status, 200);
    const vivants = again.body.controles.find((c) => c.id === 'vivants');
    assert.equal(vivants.etat, 'attention');
    assert.equal(vivants.label, 'Personnes vivantes citées');
    assert.match(vivants.detail, /VIVANT cité : Tartempion/);
    assert.equal(again.body.lot.reports.at(-1).controles.find((c) => c.id === 'vivants').etat, 'attention');
    assert.ok(again.body.lot.reports.at(-1).checkedAt);
    // Rien n'a été écrit dans le dossier du lot.
    assert.deepEqual((await fs.readdir(path.join(lotsDir, 'MA1-mars-1737-1746'))).sort(), ['consigne.md', 'lot-01', 'lot-02']);
    // Lot sans réponse : rien à contrôler.
    assert.equal((await post('/api/lots/X3/controler')).status, 400);
  });

  it('« Faire vérifier par Claude » : une conversation avec Claude, la réponse et la consigne jointes, les contrôles rappelés', async () => {
    const seen = [];
    lots.setLotThreadCreatorForTests(async (body) => { seen.push(body); return { thread: { id: 'thread-verif-000001' } }; });
    const res = await post('/api/lots/MA1/verifier', { effort: 'high' });
    assert.equal(res.status, 202);
    assert.equal(res.body.threadId, 'thread-verif-000001');
    assert.equal(res.body.lot.verifyThreadId, 'thread-verif-000001');
    assert.equal(res.body.lot.status, 'recu', 'l’état du lot ne change pas');
    const [body] = seen;
    assert.equal(body.title, 'Vérification du lot MA1');
    assert.equal(body.projectId, PROJECT);
    assert.deepEqual(body.participants, { a: { agent: 'claude', nodeId: 'local', model: '', effort: 'high' } });
    assert.equal(body.attachments.length, 2);
    assert.match(body.attachments[0].name, /^\d{4}-\d{2}-\d{2}_MA1-rapport\.md$/);
    assert.match(Buffer.from(body.attachments[0].b64, 'base64').toString('utf8'), /parrain Tartempion/);
    assert.equal(body.attachments[1].name, 'consigne-MA1.md');
    assert.match(body.text, /Ne modifie rien/);
    assert.match(body.text, /Personnes vivantes citées : VIVANT cité/);
    assert.match(body.text, /5 images, 2 paquets/);
    assert.match(body.dedupeKey, /^lot-verif-MA1-/);
    // Effort inconnu : équilibré. Lot sans réponse : refus, rien n'est ouvert.
    await post('/api/lots/MA1/verifier', { effort: 'énorme' });
    assert.equal(seen[1].participants.a.effort, 'medium');
    const none = await post('/api/lots/X3/verifier');
    assert.equal(none.status, 400);
    assert.equal(seen.length, 2);
    lots.setLotThreadCreatorForTests(null);
  });

  it('par la vraie création de conversation : aucun doublon au second clic', async () => {
    calls.length = 0;
    const first = await post('/api/lots/MA1/verifier');
    assert.equal(first.status, 202);
    assert.equal(first.body.duplicate, false);
    const second = await post('/api/lots/MA1/verifier');
    assert.equal(second.body.duplicate, true);
    assert.equal(second.body.threadId, first.body.threadId);
    assert.equal(calls.length, 1, 'une seule demande lancée');
    const thread = (await api(`/api/threads/${first.body.threadId}`)).body;
    assert.equal(thread.participants.a.agent, 'claude');
    assert.equal(thread.attachments.files.length, 2);
  });
});

describe('D5 : petites corrections', () => {
  it('`npm test` lance tous les tests', async () => {
    const pkg = JSON.parse(await fs.readFile(new URL('../package.json', import.meta.url), 'utf8'));
    // Le plafond limite les processus simultanés. Un motif, car Node 22 et 24 refusent un dossier ; aucun test ailleurs.
    assert.equal(pkg.scripts.test, 'node --test --test-concurrency=2 "tests/*.test.mjs"');
    const fichiers = await fs.readdir(new URL('.', import.meta.url), { recursive: true });
    assert.deepEqual(fichiers.filter((f) => /\.test\.[cm]?js$/.test(f) && !/^[^\\/]+\.test\.mjs$/.test(f)), []);
  });

  it('modifier une mission : seuls les champs connus, contrôlés', async () => {
    const created = await post('/api/missions', { title: 'Essai', promptTemplate: 'Fais {{x}}' });
    assert.equal(created.status, 201);
    const id = created.body.id;
    const ok = await put(`/api/missions/${id}`, { title: ' Nouveau titre ', recommendedEffort: 'high', recommendedAgent: 'claude', defaultProjectId: PROJECT, inconnu: 'x', id: 'autre', variables: [{ key: 'x', label: 'Quoi', surplus: 1 }] });
    assert.equal(ok.status, 200);
    assert.equal(ok.body.title, 'Nouveau titre');
    assert.equal(ok.body.id, id);
    assert.equal(ok.body.inconnu, undefined);
    assert.equal(ok.body.defaultProjectId, PROJECT);
    assert.deepEqual(ok.body.variables, [{ key: 'x', label: 'Quoi', placeholder: '', defaultValue: '' }]);
    assert.equal(ok.body.promptTemplate, 'Fais {{x}}');
    for (const bad of [{ title: '  ' }, { promptTemplate: 42 }, { recommendedAgent: 'gpt' }, { recommendedMode: 'yolo' }, { recommendedEffort: 'énorme' }, { defaultProjectId: 'proj-inconnu' }, { recommendedNodeId: 'node-inconnu' }, { variables: 'x' }, { variables: [{ label: 'sans clé' }] }]) {
      assert.equal((await put(`/api/missions/${id}`, bad)).status, 400, JSON.stringify(bad));
    }
    const state = (await api('/api/state')).body.missions.find((m) => m.id === id);
    assert.equal(state.title, 'Nouveau titre', 'les refus n’ont rien changé');
    assert.equal(state.recommendedEffort, 'high');
    assert.equal((await put(`/api/missions/${id}`, { defaultProjectId: '' })).body.defaultProjectId, undefined);
  });

  it('modifier une machine : seuls les champs connus, contrôlés ; le type ne change pas', async () => {
    const created = await post('/api/nodes', { name: 'Portable', sshAlias: 'portable' });
    assert.equal(created.status, 201);
    const id = created.body.id;
    const ok = await put(`/api/nodes/${id}`, { name: 'Portable 2', agents: ['agy'], type: 'local', inconnu: true, notes: ' note ' });
    assert.equal(ok.status, 200);
    assert.deepEqual([ok.body.name, ok.body.agents, ok.body.type, ok.body.inconnu, ok.body.notes], ['Portable 2', ['agy'], 'ssh', undefined, 'note']);
    for (const bad of [{ name: ' ' }, { remoteOs: 'mac' }, { agents: [] }, { agents: ['gpt'] }, { agents: 'agy' }, { sshAlias: 'a; rm -rf /' }]) {
      assert.equal((await put(`/api/nodes/${id}`, bad)).status, 400, JSON.stringify(bad));
    }
    assert.equal((await put('/api/nodes/local', { name: 'Ce PC', sshAlias: 'x' })).body.sshAlias, '');
  });

  it('un identifiant invalide est refusé avec son code (400), sans deviner d’après le message', async () => {
    const { assertSafeId } = await import('../server/security.mjs');
    assert.throws(() => assertSafeId('../x'), (err) => err.statusCode === 400);
    assert.equal((await api('/api/threads/' + encodeURIComponent('a b'))).status, 400);
  });

  it('plus de chemin écrit en dur vers le dossier d’un utilisateur', async () => {
    const config = await import('../server/config.mjs');
    assert.equal(config.SKILLS_DIR, path.join(os.homedir(), '.gemini', 'config', 'skills'));
    for (const f of ['config.mjs', 'store.mjs']) {
      assert.ok(!/C:\\\\Users\\\\[a-z]+/i.test(await fs.readFile(new URL(`../server/${f}`, import.meta.url), 'utf8')), f);
    }
  });

  it('« Arrêter » tue aussi les programmes lancés par le programme arrêté', async () => {
    const { killTree, spawnJob } = await import('../server/proc.mjs');
    const pidFile = path.join(tempRoot, 'petit-fils.pid');
    // Un parent qui lance un enfant de longue durée, comme une IA qui lance une commande.
    const parent = spawnJob(spawn, process.execPath, ['-e', `
      const { spawn } = require('node:child_process');
      const c = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' });
      require('node:fs').writeFileSync(${JSON.stringify(pidFile)}, String(c.pid));
      setInterval(() => {}, 1000);`], { stdio: 'ignore' });
    for (let i = 0; i < 100 && !fsSync.existsSync(pidFile); i++) await sleep(50);
    const childPid = Number(await fs.readFile(pidFile, 'utf8'));
    const alive = (pid) => { try { process.kill(pid, 0); return true; } catch { return false; } };
    assert.ok(alive(childPid), 'le petit-fils tourne');
    const closed = new Promise((resolve) => parent.on('close', resolve));
    killTree(parent);
    await closed;
    for (let i = 0; i < 60 && alive(childPid); i++) await sleep(50);
    assert.equal(alive(childPid), false, 'le petit-fils est arrêté lui aussi');
    // Un programme déjà fini : rien ne se passe, aucune erreur.
    killTree(parent);
    killTree(null);
    void execFile;
  });
});
