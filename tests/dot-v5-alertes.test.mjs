import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fixture, project, id, monday } from './dot-fixture.mjs';
import { commandIntent } from '../public/js/dot/commands.mjs';
import { watchWork } from '../server/dot/briefing.mjs';
import { workload, gpuReason, decide, DEFAULTS } from '../server/dot/policy.mjs';
function state() {
  const data = {
    configured: true,
    available: true,
    waits: [],
    allT3: [],
    fils: [],
    jobs: [],
    other: [],
    running: [],
    pendingRuns: [],
    pendingProjects: [],
  };
  const gpu = { batch: false, game: false };
  const resources = {
    gpu: async () => gpu,
    activity: async () => data,
    read: async () => ({ game: false, localReady: true, quota: null }),
  };
  return { data, gpu, resources };
}
test('V5 · dictées conditionnelles limitées à des fiches de mission sans appel IA', () => {
  for (const [text, kind, when, name] of [
    ['Quand Claude aura terminé, fais-moi un résumé.', 'brief', 'finish', 'Claude'],
    ['Préviens-moi quand Gemini aura fini', 'reminder', 'finish', 'Gemini'],
    ['Préviens-moi dès que Astra a fini sa mission', 'reminder', 'finish', 'Astra'],
    ['Préviens-moi quand l’entraînement sera fini', 'reminder', 'studio'],
    ['Avertis-moi quand la génération d’images est terminée', 'reminder', 'studio'],
    ['À mon retour, rappelle-moi de confirmer la livraison', 'reminder', 'return'],
    ['Quand je rentre, fais-moi le point', 'brief', 'return'],
    ['Préviens-moi si un agent attend mon accord depuis plus de trente minutes', 'reminder', 'waiting'],
  ]) {
    const p = commandIntent(text, monday);
    assert.deepEqual([p?.kind, p?.when, p?.watchAgent, p?.review], [kind, when, name, true], text);
  }
  assert.equal(commandIntent('Ne me préviens pas quand Gemini aura fini', monday), null);
  assert.equal(commandIntent('Quand Claude aura terminé, envoie le rapport', monday), null);
});
test('V5 · reprise à la maison sans géolocalisation et une seule fois après confirmation', async (t) => {
  const h = await fixture(t);
  const raw = { kind: 'reminder', when: 'return', text: 'Retour' };
  await assert.rejects(h.d.addTask({ ...raw, kind: 'ask' }), /sans IA/);
  await h.d.addTask(raw);
  await h.run();
  await h.d.start({ text: 'Je suis au travail' });
  await h.run();
  assert.equal(h.d.store.state.tasks[0].status, 'pending');
  await h.d.start({ text: 'Je suis rentré' });
  await h.run();
  assert.equal(h.d.store.state.tasks[0].status, 'done');
  await h.d.start({ text: 'Je suis rentré' });
  await h.run();
  assert.equal(h.d.store.state.tasks[0].runs, 1);
  assert.ok(h.d.store.state.tasks[0].private);
  assert.equal(h.calls.length, 0);
});
test('V5 · une alerte suit le bon agent, sans déduire une fin d’une déconnexion, disparition ou attente', async (t) => {
  const { data, resources } = state(),
    h = await fixture(t, { resources });
  const f = {
    id: 'a',
    modele: 'claude-opus-5-5',
    projetId: id,
    statut: 'running',
    runId: 't1',
    enCours: true,
  };
  const other = { ...f, id: 'b', modele: 'gemini-4-neon' };
  data.allT3 = data.fils = [f, other];
  const raw = { kind: 'reminder', when: 'finish', watchAgent: 'Claude', text: 'Fin des travaux' };
  await assert.rejects(h.d.addTask({ ...raw, watchAgent: 'Astra' }), /correspondant/);
  await h.d.addTask(raw);
  assert.deepEqual(h.d.store.state.tasks[0].waitIds, ['a']);
  data.available = false;
  f.enCours = false;
  f.statut = 'completed';
  await h.run();
  assert.equal(h.d.store.state.tasks[0].status, 'pending');
  data.available = true;
  data.allT3 = [other];
  await h.run();
  assert.equal(h.d.store.state.tasks[0].status, 'pending');
  data.allT3 = [f, other];
  f.attend = true;
  await h.run();
  assert.equal(h.d.store.state.tasks[0].status, 'pending');
  f.attend = false;
  await h.run();
  assert.equal(h.d.store.state.tasks[0].status, 'done');
  assert.equal(h.calls.length, 0);
});
test('V5 · le délai T3 démarre à la première observation, jamais à la création du fil', async (t) => {
  const { data, resources } = state(),
    h = await fixture(t, { resources });
  await h.d.addTask({ kind: 'reminder', when: 'waiting', text: 'Vérifier', delay: 3 });
  h.time += 86400000;
  data.waits = [{ projectId: id, at: 0, key: 'fil-en-attente', kind: 'input' }];
  await h.run();
  assert.equal(h.d.store.state.tasks[0].status, 'pending');
  h.time += 170000;
  await h.run();
  assert.equal(h.d.store.state.tasks[0].status, 'pending');
  h.time += 15000;
  await h.run();
  assert.equal(h.d.store.state.tasks[0].status, 'done');
  const alert = watchWork(undefined, data, 0, monday);
  assert.match(alert.notes[0], /réponse/);
  assert.doesNotMatch(alert.notes[0], /accord/);
  assert.doesNotMatch(JSON.stringify(alert.next), /fil-en-attente/);
});
test('V5 · le Studio doit avoir été détecté puis libérer réellement la carte', async (t) => {
  const { gpu, resources } = state(),
    h = await fixture(t, { resources });
  const raw = { kind: 'reminder', when: 'studio', text: 'Vérifier le calcul' };
  await assert.rejects(h.d.addTask(raw), /Aucun calcul/);
  gpu.batch = true;
  await h.d.addTask(raw);
  await h.run();
  assert.equal(h.d.store.state.tasks[0].status, 'pending');
  gpu.batch = false;
  gpu.block = 'État inconnu';
  await h.run();
  assert.equal(h.d.store.state.tasks[0].status, 'pending');
  gpu.block = '';
  await h.run();
  assert.equal(h.d.store.state.tasks[0].status, 'done');
  assert.equal(h.calls.length, 0);
});
test('V5 · carte inconnue, mémoire partagée, entraînement ou Python occupé bloquent tout calcul de réponse local', () => {
  const ready = { dedicatedBytes: 2 ** 30, libreBytes: 10 * 2 ** 30 };
  for (const m of [
    { libreBytes: null },
    { unknown: true },
    { users: [{ famille: 'nexus' }] },
    { users: [{ famille: 'nexus-lot' }] },
    { sharedBytes: 2 ** 30 },
    { textBlockers: ['Calcul'] },
  ]) {
    const g = { ...ready, ...m };
    assert.ok(workload(g));
    assert.ok(gpuReason(g, false, false));
    for (const mode of ['hybrid', 'auto', 'eco', 'cpu', 'local', 'private']) {
      const route = decide(
        { ...DEFAULTS, profile: 'work', mode },
        { workload: workload(g), cpuReady: true, localReady: true },
      );
      assert.equal(route.provider, '', mode);
    }
  }
  assert.ok(gpuReason({ ...ready, users: [{ famille: 'ollama', go: 6 }] }, false, false));
  assert.equal(gpuReason({ ...ready, users: [{ famille: 'ollama', go: 6 }] }, false, false, 0, true), '');
  assert.equal(workload(ready), '');
  assert.equal(decide({ ...DEFAULTS, profile: 'gaming', mode: 'cpu' }, { cpuReady: true }).provider, '');
});
test('V5 · un changement de profil annule la seule réponse locale de Dot et ne renvoie rien en ligne', async (t) => {
  const calls = [];
  let ready;
  const started = new Promise((resolve) => (ready = resolve));
  const h = await fixture(t, {
    answer: async (args) => {
      calls.push(args.provider);
      ready();
      return new Promise((resolve, reject) =>
        args.signal.addEventListener('abort', () => reject(new Error('interrompu')), { once: true }),
      );
    },
  });
  await h.d.start({ text: 'Je vais au travail' });
  const result = await h.d.start({ text: 'Bonjour', voice: true });
  await started;
  await h.d.start({ text: 'Je vais jouer' });
  await h.d.wait();
  assert.deepEqual(calls, ['local']);
  assert.equal(h.d.store.get(result.id).status, 'interrupted');
});
