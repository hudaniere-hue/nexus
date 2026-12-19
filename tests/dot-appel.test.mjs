import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fixture, id, project, projects, monday } from './dot-fixture.mjs';
import { commandIntent } from '../public/js/dot/commands.mjs';
import { firstSentence, addressed } from '../public/js/dot/voice.mjs';
import { localActivityReport } from '../server/dot/context.mjs';
import { DEFAULTS, decide } from '../server/dot/policy.mjs';
import { saveRuns } from '../server/store.mjs';

test('Appel · dictées du bilan, sans élargir les demandes d’action', () => {
  for (const text of [
    'Faites le point sur mes projets.',
    'Faire le point sur mes projets.',
    'Fais le point sur mes projets.',
    'Fais-moi le point sur mes projets !',
    'Dot, faites-moi le point sur les projets, s’il vous plaît.',
    'Vous pouvez me faire le point sur mes projets ?',
    'Tu peux voir l’activité en cours dans les projets ?',
    "Qu'est-ce qui se passe sur mes projets ?",
    'Quelles projets sont actifs ?',
    'Quels sont les projets en cours ?',
    'Où en sont mes projets ?',
    'Sur quoi travaillent les agents ?',
    'Tu peux voir la activité en cours dans les projets ?',
    'Quel projet sont actifs ?',
  ])
    assert.deepEqual(commandIntent(addressed(text, 'Dot') || text), { type: 'quick', action: 'brief' }, text);
  for (const text of [
    'Ne faites pas le point sur mes projets.',
    'Faites le point et envoyez-le.',
    'Fais le point sur mes projets puis arrête tout.',
    'Faites le paiement.',
    'Tu peux voir l’activité en cours dans les proches ?',
    'Que signifie « faites le point » ?',
    'Chaque matin à huit heures, fais-moi un bilan.',
  ])
    assert.notEqual(commandIntent(text)?.action, 'brief', text);
});

test('Appel · bilan synthétique du PC, aucun titre ni nom confidentiel, file et accord', () => {
  const a = {
    available: true,
    fils: [
      { projetId: id, enCours: true, titre: 'secret' },
      { projetId: 'cache', attend: true, titre: 'secret' },
      { projetId: 'autre', attend: true },
      { projetId: 'inconnu', enCours: true },
      { projetId: id, enCours: false },
    ],
    other: [{ id: 'one', projectId: id, status: 'running' }],
    jobs: [{ id: 'j', threadId: 'one', status: 'queued' }],
    pendingProjects: [id],
  };
  a.running = a.jobs;
  const settings = { ...DEFAULTS, projects: { cache: { private: true } } };
  const text = localActivityReport(a, projects, settings, monday);
  assert.match(text, /Sur Projet projet-test, un travail en cours, un travail en file, un accord attendu/);
  assert.match(text, /Sur Projet autre, un accord attendu/);
  assert.doesNotMatch(text, /inconnu|secret|cache/);
  assert.match(
    localActivityReport({ ...a, available: false, configured: true }, projects, settings, monday),
    /partiel/,
  );
  assert.doesNotMatch(
    localActivityReport(a, projects, { ...settings, mode: 'private' }, monday),
    /Projet (autre|projet-test|cache)/,
  );
});

test('Appel · bilan réel du service sur données fictives, sans modèle ni partage ultérieur', async (t) => {
  const h = await fixture(t);
  await h.d.configure({ remote: true, project: { ...project, id: 'cache', private: true, share: false } });
  await saveRuns([
    { id: 'running1', projectId: id, status: 'running' },
    { id: 'running2', projectId: 'cache', status: 'running' },
  ]);
  t.after(() => saveRuns([]));
  const text = 'Faites le point sur mes projets.';
  const params = { voice: true, quick: commandIntent(text).action };
  const turn = await h.ask(text, params);
  assert.equal(turn.provider, 'nexus');
  assert.equal(turn.private, true);
  assert.match(turn.reply, /Projet projet-test/);
  assert.doesNotMatch(turn.reply, /cache/);
  const remote = await h.d.start({ text, ...params, remote: true });
  assert.equal(remote.handled, true);
  assert.match(remote.reply, /désactivés/);
  assert.doesNotMatch(remote.reply, /travaux en cours|projet-test|cache/);
  assert.equal((await h.d.view('', true)).history.length, 0);
  assert.equal(h.calls.length, 0);
  assert.equal(h.readCount, 0);
  await h.ask('Bonjour');
  assert.doesNotMatch(h.last(), /Projet projet-test/);
});

test('Appel · effort réduit uniquement pour Luna en appel rapide simple sur PC et Safari', () => {
  const request = { voice: true, fastVoice: true, text: 'Comment vas-tu ?' };
  const r = { localReady: true, quota: { known: true, weekly: { remainingPct: 77 } } };
  const route = (req = {}, settings = {}, extra = {}) =>
    decide({ ...DEFAULTS, remote: true, ...settings }, { ...r, ...extra }, { ...request, ...req }, monday);
  assert.equal(route().effort, 'low');
  assert.equal(route({ remote: true }).effort, 'low');
  for (const opt of [
    { voice: false },
    { fastVoice: false },
    { remote: true, fastVoice: false },
    { effort: 'medium' },
    { mode: 'cloud' },
    { text: 'Réalise un audit avec analyse des risques et plan de migration.' },
    { text: 'a'.repeat(241) },
  ])
    assert.equal(route(opt).effort, 'medium', JSON.stringify(opt));
  assert.equal(route({ effort: 'high' }).effort, 'high');
  assert.equal(route({}, { effort: 'high' }).effort, 'high');
  assert.equal(route({}, {}, { catalog: [{ name: 'gpt-6-luna', efforts: ['medium'] }] }).effort, 'medium');
  assert.notEqual(route({}, { mode: 'private' }).provider, 'codex');
  assert.notEqual(route({}, {}, { quota: null }).provider, 'codex');
});

test('Appel · la phrase courte peut démarrer avant la fin de la réponse', () => {
  assert.equal(firstSentence('Tout est prêt. Tu peux reprendre.'), 'Tout est prêt.');
  assert.equal(firstSentence('Tout est prêt. '), '');
  assert.equal(firstSentence('Appelle le Dr. Martin.'), '');
  assert.equal(firstSentence('Le **bilan**. Voici'), '');
  assert.equal(firstSentence('Voici https://exemple.net. Ensuite'), '');
});
