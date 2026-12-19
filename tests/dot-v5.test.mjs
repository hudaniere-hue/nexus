import { DatabaseSync } from 'node:sqlite';
import { join } from 'node:path';
import { readThreadsFromSqlite } from '../server/t3.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { fixture, id, project, quota, monday } from './dot-fixture.mjs';
import { lifestyle } from '../server/dot/lifestyle.mjs';
import { profileAt, DEFAULTS, decide, settingsPatch } from '../server/dot/policy.mjs';
import { companion } from '../server/dot/companion.mjs';
const request = (o = {}) => ({
  id: randomUUID(),
  text: 'Compare les deux architectures',
  client: randomUUID(),
  astra: 'ask',
  ...o,
});
const grant = (req, p, decision = 'astra') => ({
  ...req,
  authorization: { ticket: p.proposal.ticket, decision },
});
test('V5 · Astra est un avis ponctuel, accord lié au texte, au projet et au client', async (t) => {
  const h = await fixture(t);
  const a = request();
  let proposal = await h.d.start(a);
  assert.ok(proposal.proposal.ticket);
  assert.equal(h.calls.length, 0);
  assert.equal(h.d.busy, false);
  assert.equal(h.d.store.get(a.id), null);
  for (const change of [{ text: 'Autre' }, { client: randomUUID() }, { id: randomUUID() }, { voice: true }]) {
    proposal = await h.d.start(a);
    await assert.rejects(h.d.start({ ...grant(a, proposal), ...change }), /Accord/);
  }
  proposal = await h.d.start(a);
  h.time += 121000;
  await assert.rejects(h.d.start(grant(a, proposal)), /expiré/);
  proposal = await h.d.start(a);
  await h.d.start(grant(a, proposal, 'cancel'));
  await assert.rejects(h.d.start(grant(a, proposal)), /expiré/);
  assert.equal(h.calls.length, 0);
  proposal = await h.d.start(a);
  await h.d.start(grant(a, proposal));
  await h.d.wait();
  assert.equal(h.calls.length, 1);
  assert.equal(h.calls[0].model, 'gpt-6.3-astra');
  assert.equal((await h.d.start(grant(a, proposal))).duplicate, true);
  await h.ask('Salut');
  assert.equal(h.calls[1].model, 'gpt-6-luna');
  assert.throws(() => settingsPatch({ power: 'gpt-6.3-astra' }, DEFAULTS), /Astra/);
});
test('V5 · Astra respecte quota, économie, reconfiguration, projets et autorisation mobile', async (t) => {
  const h = await fixture(t);
  const a = request();
  const p = await h.d.start(a);
  await h.d.configure({ remote: true });
  await assert.rejects(h.d.start(grant(a, p)), /expiré/);
  await assert.rejects(h.d.start({ ...a, remote: true }), /autorisé/);
  await assert.rejects(h.d.start({ ...a, projectId: id }), /autorisé/);
  await h.d.configure({ mobileAstra: true });
  const mobile = { ...a, remote: true };
  const m = await h.d.start(mobile);
  await assert.rejects(h.d.start(grant(a, m)), /Accord/);
  const pa = await h.d.start(a);
  h.resources.quota = quota(20);
  await assert.rejects(h.d.start(grant(a, pa)), /Réserve/);
  h.resources.quota = quota();
  await h.d.configure({ mode: 'eco' });
  await assert.rejects(h.d.start(a), /autorisé/);
  assert.equal(h.calls.length, 0);
});
test('V5 · les profils s’appliquent localement, sans démarrer de modèle ni lever une confidentialité', async (t) => {
  const h = await fixture(t);
  for (const s of [
    'Je ne vais pas jouer',
    'Demain je vais jouer',
    'Il dit « je suis rentré »',
    'Je suis rentré dans un arbre',
    'Je joue un rôle',
    'Tu crois que je vais jouer ?',
  ])
    assert.equal(lifestyle(s), null, s);
  for (const [text, profile] of [
    ['Je vais au travail', 'work'],
    ['Je suis au boulot', 'work'],
    ['Je suis rentré !', 'home'],
    ['Je vais jouer', 'gaming'],
    ['J’ai fini de jouer', 'home'],
    ['Je vais me coucher', 'night'],
    ['Je travaille sur le PC', 'focus'],
  ]) {
    assert.equal((await h.d.start({ text })).handled, true);
    assert.equal(profileAt(h.d.store.state.settings, monday), profile, text);
  }
  await h.d.start({ text: 'Je suis en réunion pour deux heures' });
  assert.equal(h.d.store.state.settings.quietUntil, h.time + 7200000);
  await h.d.configure({ remote: true });
  await assert.rejects(h.d.start({ text: 'Je vais jouer', remote: true }), /distance/);
  await h.d.configure({ mobileProfiles: true });
  assert.equal(
    (await companion(h.d, { op: 'ask', id: randomUUID(), text: 'Je suis au travail' }, true)).handled,
    true,
  );
  await h.d.configure({ profile: 'private' });
  await assert.rejects(h.d.start({ text: 'Je suis rentré' }), /verrouillé/);
  assert.equal(h.calls.length, 0);
});
test('V5 · Travail sans GPU ni CPU ne consomme rien, retour Maison, budget quotidien', async (t) => {
  const h = await fixture(t);
  await h.d.start({ text: 'Je vais au travail' });
  h.resources.block = 'Entraînement';
  h.resources.cpuReady = false;
  await assert.rejects(h.ask('Salut'), /Entraînement/);
  assert.equal(h.calls.length, 0);
  h.resources.cpuReady = true;
  assert.equal((await h.ask('Autre')).provider, 'cpu');
  h.resources.block = '';
  assert.equal((await h.ask('Aide')).provider, 'local');
  await h.d.start({ text: 'Je suis rentré' });
  await h.d.configure({ dailyCloud: 1 });
  assert.equal((await h.ask('Un')).model, DEFAULTS.cloud);
  await h.ask('Deux');
  assert.equal(h.calls.filter((c) => c.provider === 'codex').length, 1);
  assert.match((await h.ask('Combien tu as consommé aujourd’hui ?')).reply, /1 appel à distance/);
  h.time += 86400000;
  assert.equal((await h.ask('Trois')).model, DEFAULTS.cloud);
});
test('V5 · Détection jeu et confidentialité prioritaires même avec un profil vocal', () => {
  const s = {
    ...DEFAULTS,
    overrideProfile: 'home',
    overrideUntil: +monday + 1000,
    schedule: [{ profile: 'private', days: [1], start: '08:00', end: '16:00' }],
  };
  assert.equal(profileAt(s, monday), 'private');
  assert.equal(
    decide({ ...DEFAULTS, profile: 'gaming' }, { cpuReady: true, localReady: true, quota: quota(20) })
      .provider,
    '',
  );
});

import { commandIntent } from '../public/js/dot/commands.mjs';
import { boardIntent, activityRows } from '../server/dot/board.mjs';
function sessions() {
  const data = {
    available: true,
    configured: true,
    jobs: [],
    running: [],
    pendingRuns: [],
    pendingProjects: [],
    other: [],
    fils: [
      {
        projetId: id,
        id: '1',
        titre: 'Appels',
        modele: 'claude-opus-5-5',
        attend: true,
        question: true,
        maj: monday.toISOString(),
      },
      {
        projetId: id,
        id: '2',
        titre: 'Lecture',
        modele: 'gpt-6-luna',
        enCours: true,
        maj: monday.toISOString(),
      },
      {
        projetId: 'autre',
        id: '3',
        titre: 'À comparer',
        modele: 'gemini-4-neon',
        statut: 'completed',
        maj: new Date(+monday - 150000).toISOString(),
      },
      {
        projetId: 'cache',
        id: '4',
        titre: 'HORS_PERIMETRE',
        modele: 'codex',
        enCours: true,
        maj: monday.toISOString(),
      },
    ],
  };
  const calls = [];
  const resources = {
    read: async () => ({ game: false, localReady: true, quota: quota(), cpuReady: true }),
    gpu: async () => ({ game: false }),
    activity: async () => data,
  };
  return {
    data,
    calls,
    providers: {
      resources,
      sessionReply: async (r) => {
        calls.push(r.id);
        return 'Tests réussis. Citation locale spéciale. Reste à valider ?';
      },
    },
  };
}
test('V5 · bilan de session, progression, relance, source et changement de sujet', async (t) => {
  const team = sessions(),
    h = await fixture(t, team.providers);
  await h.d.configure({ project: { ...project, readSessions: true } });
  await h.d.configure({ project: { ...project, id: 'cache', private: true } });
  const client = randomUUID();
  const ask = (text, o = {}) => h.d.start({ client, text, ...o });
  const first = await ask('Fais le point sur mes projets', { quick: 'brief' });
  assert.match(first.reply, /Réponse demandée/i);
  assert.doesNotMatch(JSON.stringify(first), /HORS|cache/);
  const detail = await ask('Précise');
  assert.match(detail.reply, /Citation locale spéciale/);
  assert.deepEqual(team.calls, ['1', '2', '1']);
  assert.match((await ask('Et le suivant ?')).reply, /Lecture/);
  assert.match((await ask('Qui attend ma réponse ?')).reply, /Claude/);
  assert.match((await ask('Et depuis ce matin, qui attend ma réponse ?')).reply, /Claude/);
  assert.match((await ask('Et Codex ?')).reply, /Lecture/);
  const changes = await ask('Quoi de neuf ?');
  assert.equal(changes.report.counts.items, 3);
  assert.match((await ask('Quoi de neuf ?')).reply, /Aucun changement/);
  team.data.fils[0].accord = true;
  const delta = await ask('Qu’est-ce qui a changé depuis la dernière fois ?');
  assert.match(delta.reply, /accord et réponse/i);
  assert.equal(delta.report.cards.length, 1);
  assert.equal(h.calls.length, 0);
  assert.doesNotMatch(JSON.stringify(h.d.store.state), /Citation locale|Appels|Lecture/);
  await h.ask('Parlons de vacances', { client });
  assert.doesNotMatch(h.last(), /Citation locale|Appels|Lecture/);
  assert.equal((await h.ask('Précise', { client })).provider, 'codex');
});
test('V5 · filtrage avant lecture et révocation sur mobile. Aucun extrait même avec accord pour les bilans', async (t) => {
  const team = sessions(),
    h = await fixture(t, team.providers);
  const req = { remote: true, text: 'Qui attend ma réponse ?', client: randomUUID() };
  await h.d.configure({ remote: true, project: { ...project, readSessions: true, mobileSummary: true } });
  assert.match((await h.d.start(req)).reply, /désactivés/);
  await h.d.configure({ mobileReports: true });
  const report = await h.d.start(req);
  assert.match(report.reply, /Claude/);
  assert.doesNotMatch(JSON.stringify(report), /Lecture|Appels|Citation|HORS|autre/);
  assert.equal(team.calls.length, 0);
  await h.d.configure({ project: { ...project, private: true, mobileSummary: true } });
  assert.doesNotMatch(JSON.stringify(await h.d.start(req)), /Claude|Appels|Citation/);
  assert.equal(h.calls.length, 0);
});
test('V5 · un état T3 indisponible ne signifie pas que les sessions sont terminées', async (t) => {
  const team = sessions(),
    h = await fixture(t, team.providers);
  const client = randomUUID();
  await h.d.start({ client, text: 'Quoi de neuf ?' });
  const marks = JSON.stringify(h.d.store.state.boardMarks);
  team.data.available = false;
  team.data.fils = [];
  const next = await h.d.start({ client, text: 'Quoi de neuf ?' });
  assert.match(next.reply, /partiel/);
  assert.equal(JSON.stringify(h.d.store.state.boardMarks), marks);
  assert.equal(h.calls.length, 0);
});
test('V5 · synthèse locale au travail sous consentement, arrêt en jeu, pas de réutilisation cloud', async (t) => {
  const team = sessions(),
    h = await fixture(t, team.providers);
  const p = { ...project, id: 'autre', readSessions: true };
  await h.d.configure({ project: p, sessionNotes: true, profile: 'work', autonomy: 0 });
  await h.run();
  assert.equal(h.calls.length, 0);
  await h.d.configure({ autonomy: 1 });
  await h.run();
  assert.equal(h.calls.length, 1);
  assert.equal(h.calls[0].provider, 'local');
  assert.match(h.last(), /Citation locale/);
  const r = await h.d.start({ client: randomUUID(), text: 'Où en est Gemini ?' });
  assert.match(r.reply, /Résumé local à vérifier/);
  h.time += 360000;
  await h.run();
  assert.equal(h.calls.length, 1);
  await h.d.configure({ profile: 'gaming' });
  h.time += 360000;
  await h.run();
  assert.equal(h.calls.length, 1);
});
test('V5 · âge du bilan et dédoublonnage des missions', () => {
  assert.equal(boardIntent('Précise', { at: +monday - 301000 }, monday), null);
  const rows = activityRows({
    other: [{ id: 'one', projectId: id, status: 'running' }],
    running: [{ id: 'job', projectId: id, threadId: 'one', status: 'running' }],
    pendingRuns: ['job'],
  });
  assert.equal(rows.length, 1);
  assert.equal(rows[0].status, 'approval');
});

test('V5 · actualisation, navigation après un bilan de groupe et choix explicite de la session', async (t) => {
  const team = sessions(),
    flags = [];
  team.providers.resources.activity = async (_p, o) => {
    flags.push(o.force);
    return team.data;
  };
  team.data.fils[1].modele = 'gpt-6.3-astra';
  const h = await fixture(t, team.providers);
  await h.d.configure({ project: { ...project, id: 'cache', private: true } });
  const client = randomUUID();
  const ask = (text) => h.d.start({ client, text });
  const first = await ask('Fais le point');
  assert.match(first.reply, /Appels.+Lecture/);
  assert.match((await ask('Et le suivant ?')).reply, /Gemini/);
  assert.match((await ask('Que fait Astra dans le projet Projet projet-test ?')).reply, /Lecture/);
  assert.match((await ask('Fais le point sur le projet Projet projet-test')).reply, /Appels/);
  assert.equal((await ask('Qui attend ?')).report.counts.items, 1);
  assert.equal((await ask('Quoi de neuf ?')).report.counts.items, 3);
  assert.equal((await ask('Quoi de neuf ?')).report.counts.items, 0);
  assert.ok(flags.every(Boolean));
  assert.equal(h.calls.length, 0);
  assert.equal(team.calls.length, 0);
});
test('V5 · depuis le départ, jalon local, aucune lecture des projets privés, effacement', async (t) => {
  const team = sessions(),
    h = await fixture(t, team.providers);
  const client = randomUUID(),
    ask = (text) => h.d.start({ text, client });
  assert.match((await ask('Quoi de neuf depuis mon départ ?')).reply, /départ enregistré/);
  h.time += 1000;
  await ask('Je vais au travail');
  h.time += 150000;
  team.data.fils[1].maj = new Date(h.time).toISOString();
  await ask('Je suis rentré');
  const next = await ask('Quoi de neuf depuis mon départ ?');
  assert.equal(next.report.cards.length, 1);
  assert.match(next.reply, /Lecture/);
  h.d.erase('');
  assert.match((await ask('Quoi de neuf depuis mon départ ?')).reply, /départ enregistré/);
  assert.equal(h.calls.length, 0);
});
test('V5 · préparation de sessions équitable, aucun calcul si pas de source, suspension des échecs', async (t) => {
  const team = sessions(),
    p = { ...project, id: 'autre', readSessions: true };
  const trace = [],
    models = [];
  let checks = 0;
  team.providers.resources.read = async () => {
    checks++;
    return { localReady: true, game: false };
  };
  team.providers.sessionReply = async (row) => {
    trace.push(row.id);
    return row.id === 'empty' ? '' : 'Résultat de ' + row.id;
  };
  team.providers.answer = async (req) => {
    assert.equal(req.provider, 'local');
    models.push(req.messages.at(-1).content);
    if (models.length === 1) throw new Error('Modèle occupé');
    return { text: 'Fiche de test' };
  };
  const h = await fixture(t, team.providers);
  await h.d.configure({ project: p, sessionNotes: true, profile: 'work', autonomy: 1 });
  const ref = team.data.fils[2];
  team.data.fils = [{ ...ref, id: 'empty' }, ref, { ...ref, id: 'autre' }];
  await h.run();
  assert.deepEqual(trace, ['empty', '3']);
  h.time += 301000;
  await h.run();
  assert.deepEqual(trace, ['empty', '3', 'autre']);
  h.time += 301000;
  await h.run();
  assert.equal(models.length, 2);
  assert.equal(checks, 2);
  assert.deepEqual(trace, ['empty', '3', 'autre']);
  team.data.fils = [team.data.fils[2]];
  const q = { text: 'Où en est Gemini ?', client: randomUUID() };
  assert.match((await h.d.start(q)).reply, /Fiche de test/);
  h.d.manageMemory({ op: 'remove-prepared', projectId: 'autre' });
  assert.doesNotMatch((await h.d.start(q)).reply, /Fiche de test/);
});
test('V5 · canal mobile ancien, pas de compteurs ou de bascule cloud même sans identifiant de page', async (t) => {
  const team = sessions(),
    h = await fixture(t, team.providers);
  await h.d.configure({ remote: true });
  for (const q of [
    { text: 'Qui attend mon accord ?' },
    { text: 'bilan', quick: 'brief' },
    { text: 'Que fait Claude ?' },
  ]) {
    const result = await h.d.start({ ...q, remote: true });
    assert.match(result.reply, /désactivés/);
    assert.equal(result.report, undefined);
  }
  assert.equal((await h.d.start({ text: 'Demande à Astra une solution', remote: true })).handled, true);
  assert.equal(h.calls.length, 0);
  assert.equal(team.calls.length, 0);
});
test('V5 · révocation pendant la lecture, aucun résultat obsolète renvoyé', async (t) => {
  const team = sessions();
  let resolve;
  const gate = new Promise((r) => (resolve = r));
  let launch;
  const read = new Promise((r) => (launch = r));
  team.providers.sessionReply = async () => {
    launch();
    await gate;
    return 'Phrase refusée';
  };
  const h = await fixture(t, team.providers);
  await h.d.configure({ project: { ...project, readSessions: true } });
  const promise = h.d.start({ text: 'Que fait Claude ?', client: randomUUID() });
  await read;
  await h.d.configure({ project: { ...project, private: true, readSessions: false } });
  resolve();
  await assert.rejects(promise, /modifiées/);
  assert.equal(h.calls.length, 0);
});

test('V5 · la voie courte Luna évite la sonde GPU et n’accorde aucune exception au quota', async (t) => {
  let amount = 83,
    quotaReads = 0,
    gpuReads = 0;
  const h = await fixture(t, {
    resources: {
      codexQuota: async () => {
        quotaReads++;
        return quota(amount);
      },
      read: async () => {
        gpuReads++;
        return { localReady: true, quota: quota(amount) };
      },
      gpu: async () => ({ game: false }),
    },
  });
  const params = { voice: true, fastVoice: true, callId: randomUUID(), client: randomUUID() };
  assert.equal((await h.ask('Comment vas-tu ?', params)).provider, 'codex');
  assert.equal(gpuReads, 0);
  assert.equal(quotaReads, 1);
  assert.ok(h.calls[0].voiceSession);
  amount = 19;
  assert.equal((await h.ask('Dis donc', params)).provider, 'local');
  assert.equal(gpuReads, 1);
  assert.equal(quotaReads, 2);
  amount = 90;
  await h.d.start({ text: 'Je pars au travail' });
  assert.equal((await h.ask('Une idée ?', params)).provider, 'local');
  assert.equal(quotaReads, 2);
  assert.equal(gpuReads, 2);
  const a = request();
  const proposal = await h.d.start(a);
  assert.equal(h.calls.length, 3);
  await h.d.start(grant(a, proposal));
  await h.d.wait();
  assert.equal(h.calls.length, 4);
  assert.equal(h.calls[3].model, 'gpt-6.3-astra');
  assert.equal((await h.ask('Merci', params)).provider, 'local');
});
test('V5 · une confirmation ne vaut pas si Astra disparaît entre la question et l’accord', async (t) => {
  let enabled = true;
  const h = await fixture(t, {
    catalog: async () => (enabled ? [{ name: 'gpt-6.3-astra', efforts: ['medium'] }] : []),
  });
  const a = request();
  const p = await h.d.start(a);
  enabled = false;
  await assert.rejects(h.d.start(grant(a, p)), /indisponible/);
  assert.equal(h.calls.length, 0);
  await assert.rejects(h.d.start({ ...a, threadId: 'un-autre-fil' }), /impossible/);
});

test('V5 · dernier journal d’un projet sans session, date et filtrage local ou mobile', async (t) => {
  const team = sessions(),
    reads = [];
  team.data.fils = [];
  team.providers.projectState = async (key) => {
    reads.push(key);
    return {
      etat: 'Plus ancien',
      updatedAt: '2026-12-13T21:00:00',
      journal: [
        {
          title: '2026-12-14 08:42 · Codex',
          text: 'Fait le contrôle en local. Reste à tester le téléphone.',
        },
      ],
    };
  };
  const h = await fixture(t, team.providers);
  await h.d.configure({
    autonomy: 0,
    remote: true,
    mobileReports: true,
    project: { ...project, share: false, readSessions: true, mobileSummary: true },
  });
  const q = (text, remote = false) => h.d.start({ client: randomUUID(), text, remote });
  const result = await q('Quoi de neuf depuis ce matin ?');
  assert.match(result.reply, /Journal du projet.*Reste à tester/);
  assert.equal(result.report.cards[0].canOpen, undefined);
  assert.deepEqual(reads, [id]);
  const m = await q('Quoi de neuf depuis ce matin ?', true);
  assert.equal(m.report.cards.length, 0);
  assert.deepEqual(reads, [id]);
  assert.match((await q('Quoi de neuf ?')).reply, /Reste à tester/);
  assert.match((await q('Quoi de neuf ?')).reply, /Aucun changement/);
  assert.doesNotMatch(JSON.stringify(h.d.store.state), /Reste à tester/);
  assert.equal(h.calls.length, 0);
});
test('V5 · les changements hors des huit cartes affichées restent à présenter', async (t) => {
  const team = sessions(),
    h = await fixture(t, team.providers);
  const ref = team.data.fils[0];
  team.data.fils = Array.from({ length: 10 }, (_, i) => ({ ...ref, id: String(i) }));
  const client = randomUUID();
  const ask = () => h.d.start({ client, text: 'Quoi de neuf ?' });
  const first = await ask();
  assert.equal(first.report.counts.items, 10);
  assert.equal(first.report.cards.length, 8);
  const second = await ask();
  assert.equal(second.report.cards.length, 2);
  assert.ok(second.report.cards.every((r) => !first.report.cards.some((c) => c.key === r.key)));
  assert.equal((await ask()).report.cards.length, 0);
  assert.equal(h.calls.length, 0);
});

test('V5 · expressions orales, nom du modèle sur le PC et relance par bouton après expiration', async (t) => {
  const team = sessions(),
    h = await fixture(t, team.providers);
  team.data.fils[1].modele = 'gpt-6.3-astra';
  const client = randomUUID();
  const ask = (text, extra = {}) => h.d.start({ client, text, ...extra });
  for (const text of [
    'Faites le point sur mes projets',
    'Faire le point sur mes projets.',
    'Fais le point sur l’avancée de mes projets',
    'Tu peux me dire où en sont mes sessions ?',
    'Que font les agents en ce moment ?',
  ]) {
    const response = await ask(text);
    assert.ok(response.report, text);
  }
  for (const text of [
    'Qu’est-ce qu’Astra est en train de faire sur Projet projet-test ?',
    'Tu peux me dire ce que fait Astra dans le projet Projet projet-test ?',
  ]) {
    assert.match((await ask(text)).reply, /Codex Astra.*Lecture/, text);
  }
  h.time += 305000;
  for (const text of ['Précise', 'Le suivant', 'Que me conseilles-tu ?']) {
    assert.match((await ask(text, { boardOnly: true })).reply, /Redemande/);
  }
  assert.equal(h.calls.length, 0);
});

test('V5 · NEXUS et les noms ambigus sont résolus avant toute lecture de réponse', async (t) => {
  const team = sessions(),
    projects = [{ id, name: 'NEXUS — Cockpit IA' }];
  team.data.fils[1].modele = 'gpt-6.3-astra';
  team.providers.projects = async () => projects;
  const h = await fixture(t, team.providers);
  await h.d.configure({ project: { ...project, readSessions: true, share: false } });
  const req = { client: randomUUID(), text: 'Qu’est-ce qu’Astra est en train de faire sur NEXUS ?' };
  assert.match((await h.d.start(req)).reply, /Codex Astra.*Lecture.*Citation/);
  projects.push({ id: 'autre', name: 'NEXUS — Deuxième dossier' });
  assert.match((await h.d.start(req)).reply, /certitude/);
  assert.deepEqual(team.calls, ['2']);
  assert.equal(h.calls.length, 0);
});

test('V5 · bilan général, travaux récents devant les anciennes attentes et respect des fils ignorés', async (t) => {
  const team = sessions(),
    client = randomUUID();
  team.data.fils = [{ ...team.data.fils[1], modele: 'gpt-6.3-astra' }];
  const waiting = {
    projectId: 'autre',
    status: 'waiting_human',
    updatedAt: new Date(+monday - 3 * 86400000).toISOString(),
  };
  team.data.other = [
    { ...waiting, id: 'stale', title: 'Attente ancienne' },
    ...Array.from({ length: 4 }, (_, i) => ({ ...waiting, id: 'skip' + i, title: 'Ignoré', ignored: true })),
    {
      ...waiting,
      id: 'old',
      title: 'Attente expirée',
      updatedAt: new Date(+monday - 15 * 86400000).toISOString(),
    },
    { ...waiting, id: 'pilot', title: 'Fil supervisé', participants: { a: { agent: 'pilot' } } },
  ];
  const h = await fixture(t, team.providers);
  await h.d.configure({ autonomy: 0, project: { ...project, share: false, readSessions: true } });
  const ask = (text) => h.d.start({ client, text });
  const result = await ask('Fais le point sur mes projets.');
  assert.equal(result.report.counts.waiting, 1);
  assert.equal(result.report.cards.length, 2);
  assert.equal(result.report.cards[0].family, 'astra');
  assert.match(result.reply, /Astra.*Citation.*il y a 3 jours/);
  assert.doesNotMatch(JSON.stringify(result), /expirée|supervisé|Ignoré/);
  assert.match((await ask('Précise')).reply, /Lecture.*Citation/);
  assert.deepEqual(team.calls, ['2', '2']);
  const waits = await ask('Qui attend ?');
  assert.equal(waits.report.cards.length, 1);
  assert.match(waits.reply, /Attente ancienne/);
  team.data.other[1].ignored = false;
  team.data.other[1].updatedAt = monday.toISOString();
  assert.equal((await ask('Qui attend ?')).report.cards.length, 2);
  assert.equal(h.calls.length, 0);
});
test('V5 · une demande en direct et un travail actif restent visibles même si le fil était ignoré', () => {
  const base = { projectId: id, ignored: true, status: 'waiting_human' };
  const rows = activityRows(
    {
      other: [
        { ...base, id: 'ask' },
        { ...base, id: 'work', status: 'running' },
        { ...base, id: 'read', unread: true },
      ],
      running: [{ id: 'perm', threadId: 'ask', status: 'running' }],
      pendingRuns: ['perm'],
    },
    monday,
  );
  assert.deepEqual(
    rows.map((r) => r.status),
    ['approval', 'running', 'done'],
  );
});
test('V5 · le tableau réserve les lectures aux seules sessions autorisées', async (t) => {
  const team = sessions(),
    h = await fixture(t, team.providers);
  team.data.other = Array.from({ length: 5 }, (_, i) => ({
    id: 'alt' + i,
    projectId: 'autre',
    status: 'waiting_human',
    updatedAt: monday.toISOString(),
  }));
  team.data.fils = [team.data.fils[1]];
  await h.d.configure({ autonomy: 0, project: { ...project, readSessions: true } });
  const preview = await h.d.board.report({}, { kind: 'all' }, { preview: true });
  assert.equal(preview.report.cards.filter((r) => r.note).length, 1);
  assert.deepEqual(team.calls, ['2']);
  assert.equal(h.calls.length, 0);
});

test('V5 · classement T3 sur les demandes en cours, y compris les versions sans compteurs ou sans type', async (t) => {
  assert.match(process.env.T3CODE_HOME, /nexus-dot-missions-[a-zA-Z0-9]+[\\/]t3$/);
  const target = join(process.env.T3CODE_HOME, '..', 'suivi-fictif.sqlite');
  const db = new DatabaseSync(target);
  t.after(() => db.close());
  db.exec(`CREATE TABLE projection_projects(project_id,title,workspace_root,deleted_at);
    CREATE TABLE orchestration_v2_projection_threads(thread_id,project_id,payload_json,deleted_at,archived_at);
    CREATE TABLE orchestration_v2_projection_runs(thread_id,run_id,ordinal,status);
    CREATE TABLE orchestration_v2_projection_runtime_requests(thread_id,status,resolved_at);
    INSERT INTO orchestration_v2_projection_threads VALUES('fil','p','{}',NULL,NULL);
    INSERT INTO orchestration_v2_projection_runs VALUES('fil','tour',1,'running');
    INSERT INTO orchestration_v2_projection_runtime_requests VALUES('fil','pending',NULL);`);
  const flags = async () => {
    const row = (await readThreadsFromSqlite(target)).items[0];
    return [row.waitingForInput, row.needsApproval, row.needsAnswer];
  };
  assert.deepEqual(await flags(), [true, false, false]);
  db.exec(
    "ALTER TABLE orchestration_v2_projection_runtime_requests ADD COLUMN kind;UPDATE orchestration_v2_projection_runtime_requests SET kind='user_input'",
  );
  assert.deepEqual(await flags(), [true, false, true]);
  db.exec("INSERT INTO orchestration_v2_projection_runtime_requests VALUES('fil','pending',NULL,'command')");
  assert.deepEqual(await flags(), [true, true, true]);
  db.exec("UPDATE orchestration_v2_projection_runtime_requests SET resolved_at=1 WHERE kind='user_input'");
  assert.deepEqual(await flags(), [true, true, false]);
  db.exec("UPDATE orchestration_v2_projection_runtime_requests SET status='resolved' WHERE kind='command'");
  assert.deepEqual(await flags(), [false, false, false]);
  db.exec("INSERT INTO orchestration_v2_projection_runtime_requests VALUES('fil','pending',NULL,'autre')");
  assert.deepEqual(await flags(), [true, false, false]);
});

test('V5 · une question courante sur l’état des projets est un bilan, même après une salutation', () => {
  for (const text of [
    'L’état des projets ?',
    "Salut Dot, ça va tranquille, tu peux me dire l'état des projets ?",
    'Oui, ça va être tranquille. Est-ce que tu peux me donner l’état de mes projets ?',
    'Bon, tu pourrais me dire quel est le statut de nos projets en cours ?',
    'Euh, dis-moi où on en est sur les projets, s’il te plaît.',
    'Où est-ce qu’on en est avec mes projets ?',
    'Ça avance comment, les projets ?',
    'Comment avancent mes différents projets ?',
    'Ça donne quoi côté projets ?',
    'Tu peux me dresser un état des lieux de mes projets ?',
    'Les projets, ils en sont où ?',
    'Je voudrais que tu me fasses un point sur mes projets.',
    'Comment ça avance sur nos projets aujourd’hui ?',
    'Tu peux me faire un petit topo sur mes projets ?',
    'Fais-moi un résumé de l’état d’avancement des projets NEXUS.',
    'Je voudrais savoir où en sont mes sessions.',
    'Quelle est la situation des fils en cours ?',
    'Tu vois ce qui se passe dans les projets ?',
    'Tu peux voir l’activité en cours dans les projets ?',
    'Tu peux me dire ce qu’il se passe sur mes projets en ce moment ?',
  ]) {
    assert.equal(commandIntent(text)?.action, 'brief', text);
    assert.equal(boardIntent(text, null, monday)?.kind, 'brief', text);
  }
  for (const text of [
    'Ne me donne pas le statut des projets.',
    'Ne me dis pas ce que fait Astra sur le projet NEXUS.',
    'Traduis « fais le point sur le projet NEXUS ».',
    'Rappelle-moi demain de vérifier qui travaille sur le projet NEXUS.',
    'Quel est l’état de mon téléphone ?',
    'Traduis « quel est le statut de mes projets ».',
    'Écris un article sur l’état des projets.',
    'Tu peux me dire ce que veut dire « état des projets » ?',
    'Rappelle-moi demain de vérifier l’état des projets.',
    'Évite de parler de mes projets.',
    'Dis-moi comment gérer mes projets.',
    'Fais le point sur mes projets puis arrête tout.',
    'Quel est le statut de mes projets et lance une mission ?',
    'Tu peux me dire l’état des proches ?',
    'Ça va bien, je vais jouer.',
    'Bon, confirme le rappel.',
  ]) {
    assert.notEqual(commandIntent(text)?.action, 'brief', text);
    assert.equal(boardIntent(text, null, monday), null, text);
  }
});
test('V5 · du général au projet nommé, sans modèle, sans historique et sans détourner les demandes d’action', async (t) => {
  const team = sessions();
  team.providers.projects = async () => [
    { id, name: 'NEXUS — Cockpit IA' },
    { id: 'cache', name: 'Masqué' },
  ];
  const h = await fixture(t, team.providers);
  await h.d.configure({
    remote: true,
    mobileReports: true,
    project: { ...project, share: false, readSessions: true, mobileSummary: true },
  });
  await h.d.configure({ project: { ...project, id: 'cache', private: true } });
  const req = { client: randomUUID(), callId: randomUUID(), voice: true, fastVoice: true };
  const ask = (text, extra = {}) => h.d.start({ ...req, text, ...extra });
  const first = await ask('Très bien, tu peux me dire l’état des projets ?');
  assert.equal(first.handled, true);
  assert.match(first.reply, /NEXUS.*Citation locale/);
  assert.doesNotMatch(JSON.stringify(first), /HORS|Masqué/);
  assert.match((await ask('Et sur NEXUS ?')).reply, /Citation locale/);
  for (const q of [
    'Dis-moi le statut du projet NEXUS.',
    'Tu peux me faire un point sur le projet NEXUS ?',
    'Où on en est sur NEXUS ?',
    'On en est où dans le projet Nexus ?',
    'Quel est l’état d’avancement du projet NEXUS ?',
    'Ça donne quoi sur NEXUS ?',
    'Comment avance le projet NEXUS ?',
    'Tu peux préciser un peu ?',
  ])
    assert.match((await ask(q)).reply, /NEXUS.*Citation locale/, q);
  const hidden = await ask('Quel est le statut du projet Masqué ?');
  assert.match(hidden.reply, /certitude/);
  assert.doesNotMatch(JSON.stringify(hidden), /HORS|Citation|Masqué/);
  const n = team.calls.length;
  for (const text of ['Quel est le statut des projets ?', 'Et sur Nexus ?', 'Précise']) {
    const mobile = await ask(text, { remote: true });
    assert.match(mobile.reply, /NEXUS/);
    assert.doesNotMatch(JSON.stringify(mobile), /HORS|Masqué|Citation|Appels|Lecture/);
  }
  assert.equal(team.calls.length, n);
  assert.equal(h.calls.length, 0);
  assert.equal(h.d.store.history('').length, 0);
  assert.equal(boardIntent('Et sur Nexus ?', null, monday), null);
  assert.equal(boardIntent('Et sur Nexus ?', { at: +monday - 301000 }, monday), null);
  assert.equal(boardIntent('Quel est le statut de mes projets depuis hier ?', null, monday)?.kind, 'changes');
});

test('V5 · les questions de droits reçoivent une réponse locale sans consulter le contenu des sessions', async (t) => {
  const team = sessions(),
    h = await fixture(t, team.providers);
  const ask = (text, remote = false) => h.d.start({ client: randomUUID(), text, remote, voice: true });
  assert.match((await ask('As-tu accès à mes projets ?')).reply, /désactivée/);
  await h.d.configure({ remote: true, project: { ...project, share: false, readSessions: true } });
  assert.match((await ask('Est-ce que tu as accès aux projets NEXUS ?')).reply, /1 projet autorisé/);
  assert.match((await ask('T’as accès à mes sessions ?', true)).reply, /désactivés/);
  await h.d.configure({ mobileReports: true });
  assert.match((await ask('T’as accès à mes sessions ?', true)).reply, /Aucun projet/);
  await h.d.configure({ project: { ...project, readSessions: true, mobileSummary: true } });
  assert.match((await ask('T’as accès à mes sessions ?', true)).reply, /statut/);
  assert.deepEqual(team.calls, []);
  assert.equal(h.calls.length, 0);
});
