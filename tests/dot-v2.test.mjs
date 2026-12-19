// Tous les projets, ressources et modèles sont fictifs. Le temps est piloté par chaque scénario.
import { test, after, before } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { tmpdir } from 'node:os';
import path from 'node:path';
import fs from 'node:fs/promises';
import { DatabaseSync } from 'node:sqlite';
import { setTimeout as delay } from 'node:timers/promises';
import { dotHost } from '../server/dot/http.mjs';
import { checkSubscription } from '../server/dot/codex.mjs';
import { createDot } from '../server/dot/service.mjs';
import { ensureStoreInitialized, saveProjects } from '../server/store.mjs';
import { setProbeToolForTests } from '../server/config.mjs';
import { DEFAULTS, settingsPatch, decide } from '../server/dot/policy.mjs';
import { digestTurn, styleSignals, dayKey } from '../server/dot/memory.mjs';
import { commandIntent } from '../public/js/dot/commands.mjs';
import { allowance, classify, midnight } from '../server/dot/budget.mjs';
import { watchWork, watchResources } from '../server/dot/briefing.mjs';
import { condition } from '../server/dot/tasks.mjs';
import { listReferences, selectedReference } from '../server/dot/references.mjs';
import { saveProjectAnswer, appendProjectJournal } from '../server/project-context.mjs';

let root, projects;
const monday = new Date(2026, 11, 14, 9, 15);
const day = 86400000;
const id = 'projet-test';
const project = { id, private: false, share: true, level: 4, actions: [] };
const invalid = (e) => e.statusCode === 400;
const quota = (hour = 93, week = 88) => ({
  known: true,
  fiveHour: { remainingPct: hour },
  weekly: { remainingPct: week },
});
const good = { localReady: true, game: false, block: '', cpuReady: true, quota: quota(), gemini: quota() };
before(async () => {
  root = await fs.mkdtemp(path.join(tmpdir(), 'nexus-dot-v2-'));
  const dataDir = path.join(root, 'data');
  Object.assign(process.env, {
    NEXUS_DATA_DIR: dataDir,
    NEXUS_NO_DRIVE_WATCH: '1',
    NEXUS_NO_MAJ_CHECK: '1',
    NEXUS_NO_QUOTA: '1',
    T3CODE_HOME: path.join(root, 't3'),
    NEXUS_T3_CLI: '',
    NEXUS_T3_SERVER_URL: 'http://127.0.0.1:1',
    NEXUS_T3_URL: 'http://127.0.0.1:1',
  });
  setProbeToolForTests(async () => ({ available: false, version: '' }));
  await ensureStoreInitialized();
  projects = [id, 'autre', 'cache'].map((key) => ({
    id: key,
    name: 'Projet ' + key,
    path: path.join(root, key),
    nodeId: 'local',
    editPolicy: 'none',
  }));
  await saveProjects(projects);
  for (const p of projects) {
    await fs.mkdir(p.path);
    const dir = path.join(dataDir, 'projets', p.id);
    await fs.mkdir(dir, { recursive: true });
    await fs.writeFile(
      path.join(dir, 'etat.md'),
      '## Où on en est\nProgression de ' + p.id + '\n\n## Prochaines étapes\nTester ' + p.id,
    );
  }
});
after(async () => {
  if (
    root &&
    path.dirname(root) === path.resolve(tmpdir()) &&
    path.basename(root).startsWith('nexus-dot-v2-')
  )
    await fs.rm(root, { recursive: true, force: true, maxRetries: 3 });
});
async function fixture(t, patch = {}) {
  const calls = [];
  const h = { time: +monday, resources: structuredClone(good), calls, readCount: 0 };
  const providers = {
    resources: {
      read: async () => {
        h.readCount++;
        return structuredClone(h.resources);
      },
      gpu: async () => ({ game: h.resources.game, block: h.resources.block }),
    },
    catalog: async () =>
      ['gpt-6-luna', 'gpt-6.2-sol', 'gpt-6.3-astra'].map((name) => ({
        name,
        efforts: ['low', 'medium', 'high'],
      })),
    answer: async (args) => {
      calls.push(args);
      const text = 'Voici la réponse de test.';
      args.delta(text);
      return { text, tokens: 37 };
    },
    ...patch,
  };
  const options = { dataDir: path.join(root, randomUUID()), now: () => new Date(h.time), providers };
  h.restart = async () => {
    await h.d?.close();
    h.d = await createDot(options);
  };
  await h.restart();
  t.after(() => h.d.close());
  h.ask = async (text, options = {}) => {
    const { id } = await h.d.start({ text, ...options });
    await h.d.wait();
    return h.d.store.get(id);
  };
  h.run = async () => {
    await h.d.tick();
    await h.d.wait();
  };
  h.system = () => calls.at(-1).messages[0].content;
  h.last = () => JSON.stringify(calls.at(-1).messages);
  return h;
}

test('V2 · résumé extractif, décision du propriétaire distincte des suggestions de Dot', () => {
  const base = {
    status: 'done',
    text: 'Bonjour ! On garde le nom Orchidée. Et la couleur ?',
    reply: 'Je valide le bleu.',
  };
  assert.equal(digestTurn(base).text, 'On garde le nom Orchidée.');
  assert.equal(digestTurn({ ...base, text: 'On garde le vert ?' }).kind, 'Échange');
  assert.equal(digestTurn({ ...base, text: 'Je préfère le bleu.' }).kind, 'Préférence exprimée');
  for (const flags of [
    { auto: true },
    { provider: 'nexus' },
    { delegate: true },
    { taskId: 'a' },
    { status: 'error' },
  ])
    assert.equal(digestTurn({ ...base, ...flags }), null);
  assert.equal(commandIntent('Résume-moi nos échanges.').action, 'recap');
});

test('V2 · décision de plusieurs jours, plus de 80 tours, redémarrage, autre modèle et aucun appel de résumé', async (t) => {
  const h = await fixture(t);
  await h.d.configure({ project });
  const first = await h.ask('On garde le nom Orchidée pour le satellite.', { projectId: id, mode: 'auto' });
  assert.equal(first.provider, 'local');
  for (let i = 0; i < 92; i++) {
    h.time += 3600000;
    h.d.store.commit(null, {
      ...first,
      id: randomUUID(),
      text: 'Question sur la météo du jour ' + i,
      at: new Date(h.time).toISOString(),
    });
  }
  await h.restart();
  await h.ask('Quel nom avait-on choisi pour le satellite ?', { projectId: id, mode: 'cloud' });
  assert.match(h.system(), /Décision · On garde le nom Orchidée/);
  assert.equal(h.calls.length, 2);
  const a = h.d.store.digests.select(id, { search: 'orchidee' });
  assert.equal(a.groups.length, 1);
  assert.equal(a.groups[0].lines[0].id, first.id);
  const page = h.d.store.digests.select(id, { days: 2 });
  assert.ok(page.before);
  assert.ok(
    h.d.store.digests.select(id, { dayBefore: page.before }).groups.every((g) => g.day < page.before),
  );
  const recap = await h.ask('/résumé', { projectId: id, quick: 'recap' });
  assert.ok(recap.private);
  assert.equal(h.calls.length, 2);
  h.d.manageMemory({ op: 'remove-day', projectId: id, day: dayKey(monday), private: false });
  await h.restart();
  await h.ask('Le nom du satellite ?', { projectId: id, mode: 'cloud' });
  assert.doesNotMatch(h.last(), /Orchidée/);
});
test('V2 · confidentialité des résumés, filtrage côté serveur, désactivation et effacement', async (t) => {
  const h = await fixture(t);
  await h.d.configure({ project, remote: true });
  await h.ask('Je valide SECRET-ALPHA', { projectId: id, mode: 'private' });
  await h.ask('Je valide PROJET-BETA', { projectId: id });
  await h.ask('Je valide INTERDIT-AUTRE', { projectId: 'autre' });
  const view = await h.d.view(id);
  assert.equal(view.digests.groups.length, 2);
  assert.doesNotMatch(JSON.stringify(await h.d.view(id, true)), /SECRET-ALPHA|INTERDIT-AUTRE/);
  assert.equal((await h.d.view(id, true)).digests, null);
  await assert.rejects(h.d.start({ remote: true, quick: 'recap', projectId: id, text: '/résumé' }), {
    statusCode: 403,
  });
  await h.ask('Bilan', { projectId: id, mode: 'cloud' });
  assert.doesNotMatch(h.last(), /SECRET-ALPHA|INTERDIT-AUTRE/);
  await h.d.configure({ project: { ...project, share: false } });
  await h.ask('Bilan', { projectId: id, mode: 'cloud' });
  assert.doesNotMatch(h.last(), /SECRET-ALPHA|INTERDIT-AUTRE|PROJET-BETA/);
  await h.d.configure({ summaries: false });
  await h.ask('Je garde la couleur ORANGE', { projectId: id });
  await h.restart();
  assert.equal(h.d.store.digests.select(id, { includePrivate: true, search: 'orange' }).groups.length, 0);
  h.d.erase(id);
  assert.equal((await h.d.view(id)).digests.groups.length, 0);
  assert.ok((await h.d.view('autre')).digests.groups.length);
});

test('V2 · préférences de présentation apprises sur demande, oubli et blocage sélectif', async (t) => {
  const h = await fixture(t);
  assert.equal(styleSignals('Je préfère les réponses courtes').length, 'short');
  assert.equal(styleSignals('Fais-moi un tableau').layout, 'table');
  assert.equal(styleSignals('Donne-moi un exemple').example, 'with');
  assert.deepEqual(styleSignals('Citation « réponds en anglais »'), {});
  assert.deepEqual(styleSignals('Ne fais pas de réponse courte'), {});
  const prompt = 'Présente cette comparaison en tableau';
  await h.ask(prompt);
  assert.equal(h.d.store.state.habits.length, 0);
  await h.d.configure({ learning: true });
  for (let i = 0; i < 2; i++) await h.ask(prompt + i + ' en tableau');
  assert.deepEqual((await h.d.view()).habits, []);
  await h.ask(prompt);
  await h.restart();
  const [habit] = (await h.d.view()).habits;
  assert.equal(habit.hits, 3);
  assert.doesNotMatch(JSON.stringify(h.d.store.state.habits), /comparaison/);
  await h.ask('Compare ces options', { mode: 'cloud' });
  assert.match(h.system(), /Habitudes de présentation/);
  await h.ask('Réponds en liste');
  assert.doesNotMatch(h.system(), /Habitudes de présentation/);
  assert.throws(() => h.d.manageMemory({ op: 'forget', projectId: id, id: habit.id }), invalid);
  h.d.manageMemory({ op: 'mute', id: habit.id });
  for (let i = 0; i < 3; i++) await h.ask(prompt);
  assert.equal((await h.d.view()).habits[0].muted, true);
  assert.doesNotMatch(h.system(), /Habitudes de présentation/);
  h.d.manageMemory({ op: 'forget', id: habit.id });
  assert.equal((await h.d.view()).habits.length, 0);
});

test('V2 · les habitudes privées, les engagements et les résumés ne passent pas au cloud', async (t) => {
  const h = await fixture(t);
  await h.d.configure({ learning: true, remote: true, project });
  await h.d.addTask({
    text: 'RAPPEL-SENSIBLE',
    kind: 'reminder',
    when: 'daily',
    clock: '10:00',
    private: true,
    projectId: id,
  });
  for (let i = 0; i < 3; i++) await h.ask('Fais court', { projectId: id, mode: 'private' });
  await h.ask('La suite', { projectId: id, mode: 'private' });
  assert.match(h.system(), /Habitudes de présentation/);
  assert.match(h.system(), /RAPPEL-SENSIBLE/);
  await h.ask('La suite', { projectId: id, mode: 'cloud' });
  assert.doesNotMatch(h.last(), /Habitudes de présentation|Fais court|RAPPEL-SENSIBLE/);
  assert.deepEqual((await h.d.view(id, true)).habits, []);
  await h.ask('La suite', { projectId: 'autre', mode: 'private' });
  assert.doesNotMatch(h.last(), /Habitudes de présentation|Fais court|RAPPEL-SENSIBLE/);
  await h.d.configure({ learning: false });
  await h.ask('La suite', { projectId: id, mode: 'private' });
  assert.doesNotMatch(h.system(), /Habitudes de présentation/);
  await h.d.configure({ learning: true });
  h.time += 61 * day;
  assert.deepEqual((await h.d.view(id)).habits, []);
});
test('V2 · trois bilans à la même heure sur trois jours proposent un rituel sans l’activer', async (t) => {
  const h = await fixture(t);
  await h.d.configure({ learning: true });
  for (let i = 0; i < 3; i++) await h.ask('Fais le point', { quick: 'brief' });
  assert.deepEqual((await h.d.view()).habits, []);
  for (let i = 0; i < 2; i++) {
    h.time += day;
    await h.ask('Fais le point', { quick: 'brief' });
  }
  assert.equal((await h.d.view()).habits[0].clock, '09:00');
  assert.equal(h.d.store.state.tasks.length, 0);
  assert.equal(h.calls.length, 0);
  h.d.erase('');
  assert.deepEqual((await h.d.view()).habits, []);
});

const complex = 'Prépare un plan de migration détaillé.';
const expert = 'Audite cette architecture puis compare les risques, les alternatives et les tests.';
test('V2 · difficulté estimée sans IA, choix manuel, profils et repli selon le catalogue', () => {
  assert.equal(classify('Salut, fais un résumé.'), 'simple');
  assert.equal(classify('Traduis ce texte : ' + expert.repeat(50)), 'simple');
  assert.equal(classify(complex), 'complex');
  assert.equal(classify(expert), 'expert');
  const route = (settings = {}, r = {}, opts = {}) =>
    decide({ ...DEFAULTS, mode: 'auto', ...settings }, { ...good, ...r }, { text: complex, ...opts }, monday);
  assert.equal(route().model, DEFAULTS.power);
  assert.equal(route({}, {}, { text: expert }).model, DEFAULTS.power);
  assert.equal(route({ expert: true }, {}, { text: expert }).model, DEFAULTS.power);
  assert.equal(
    route({ expert: true }, { catalog: [{ name: DEFAULTS.power }] }, { text: expert }).model,
    DEFAULTS.power,
  );
  assert.equal(route({}, { catalog: [{ name: DEFAULTS.cloud }] }).model, DEFAULTS.cloud);
  assert.equal(route({ smart: false }).model, DEFAULTS.local);
  assert.equal(route({ profile: 'work' }).provider, 'local');
  assert.equal(route({ profile: 'night' }).provider, 'local');
  assert.equal(route({ profile: 'gaming' }).model, DEFAULTS.cloud);
  assert.equal(route({}, { game: true }).model, DEFAULTS.cloud);
  assert.equal(route({ profile: 'private' }).provider, 'local');
  assert.equal(route({}, {}, { mode: 'local' }).provider, 'local');
  assert.equal(route({}, {}, { mode: 'cloud' }).model, DEFAULTS.cloud);
  assert.equal(route({}, {}, { projectId: id }).provider, 'local');
  assert.equal(route({}, { quota: quota(50) }).provider, 'local');
  assert.equal(route({}, { quota: quota(48), block: 'Studio' }).model, DEFAULTS.cloud);
  assert.equal(route({}, { quota: quota(48) }, { mode: 'power' }).model, DEFAULTS.power);
});

test('V2 · cinq paliers, fenêtres indépendantes, plafond ferme et renouvellement le plus tardif', () => {
  const s = settingsPatch({ reserve: 2 }, DEFAULTS);
  const a = (pct, priority = 'normal') => allowance(s, quota(98, pct), { auto: true, priority }, monday);
  assert.equal(a(51).tier, 'normal');
  assert.equal(a(50).tier, 'economy');
  assert.equal(a(25, 'secondary').reason, '');
  assert.equal(a(24).tier, 'limited');
  assert.match(a(24, 'secondary').reason, /secondaires/);
  assert.equal(a(11).reason, '');
  assert.match(a(10).reason, /prioritaires/);
  assert.equal(a(5, 'priority').reason, '');
  assert.match(a(4, 'priority').reason, /suspendues/);
  assert.equal(allowance(s, quota(4), {}, monday).reason, '');
  assert.match(a(2, 'priority').reason, /Réserve/);
  assert.match(allowance(DEFAULTS, quota(50, 20), { auto: true, priority: 'priority' }).reason, /Réserve/);
  const q = quota(12, 9);
  q.fiveHour.resetAt = new Date(+monday + 1000).toISOString();
  q.weekly.resetAt = new Date(+monday + day).toISOString();
  assert.equal(allowance(DEFAULTS, q, {}, monday).reset, +monday + day);
  assert.equal(allowance(s, q, {}, monday).reset, null);
  for (const patch of [
    { bands: [] },
    { bands: { economy: 20, limited: 35, priority: 10, stop: 5 } },
    { maxAutoCloud: 200 },
    { expert: 'oui' },
    { learning: 1 },
  ])
    assert.throws(() => settingsPatch(patch, s), invalid);
});

test('Dot · une installation neuve reste en observation, un choix explicite survit au redémarrage', async (t) => {
  const h = await fixture(t);
  const s = h.d.store.state.settings;
  assert.equal(s.autonomy, 0);
  assert.equal(s.mode, 'hybrid');
  assert.equal(s.reserve, 20);
  assert.equal(s.bands.limited, 25);
  assert.equal(s.remote || s.pushEnabled || s.learning || s.expert, false);
  assert.equal(s.agenda, 'off');
  assert.equal(s.courrier, 'off');
  const task = { kind: 'ask', text: 'Question programmée', when: 'once', at: new Date(h.time + 60000) };
  await assert.rejects(h.d.addTask(task), { statusCode: 403 });
  assert.equal(h.calls.length, 0);
  await h.d.configure({ autonomy: 1 });
  await h.restart();
  assert.equal(h.d.store.state.settings.autonomy, 1);
  await h.d.addTask(task);
  assert.equal(h.d.store.state.tasks.length, 1);
});

test('V2 · une mission secondaire attend le quota, puis revérifie avant un envoi unique', async (t) => {
  const h = await fixture(t);
  await h.d.configure({ autonomy: 1, reserve: 10, mode: 'cloud' });
  h.resources.quota = quota(24);
  h.resources.quota.fiveHour.resetAt = new Date(h.time + 3600000).toISOString();
  await h.d.addTask({
    kind: 'ask',
    text: 'Question secondaire',
    when: 'once',
    at: new Date(h.time + 1000),
    priority: 'secondary',
  });
  h.time += 2000;
  await h.run();
  const task = h.d.store.state.tasks[0];
  assert.equal(task.next, +monday + 3600000);
  assert.match(task.note, /secondaires/);
  assert.equal(h.calls.length, 0);
  h.time += 60000;
  await h.run();
  assert.equal(h.readCount, 1);
  h.time = task.next;
  await h.run();
  assert.equal(h.calls.length, 0);
  h.time += 301000;
  h.resources.quota = quota();
  await h.run();
  await h.run();
  assert.equal(h.calls.length, 1);
  assert.equal(h.calls[0].reserve, 24);
  assert.equal(h.d.store.state.tasks[0].status, 'done');
});

test('V2 · plafond cloud automatique préservé sur changement de modèle, relève locale et nouvelle journée', async (t) => {
  const h = await fixture(t);
  await h.d.configure({ autonomy: 1, maxAutoCloud: 1, maxAuto: 8, mode: 'auto', scheduledCloud: true });
  const queue = async (text) => {
    await h.d.addTask({ kind: 'ask', text, when: 'once', at: new Date(h.time + 1000) });
    h.time += 2000;
    await h.run();
  };
  await queue(complex);
  assert.equal(h.calls[0].model, DEFAULTS.power);
  await queue(expert);
  assert.equal(h.calls[1].provider, 'local');
  await h.d.configure({ mode: 'cloud' });
  await queue('Une autre question');
  assert.equal(h.calls.length, 2);
  assert.equal(h.d.store.state.tasks[0].next, midnight(monday));
  assert.equal((await h.ask('En direct')).provider, 'codex');
  const state = await h.d.view();
  assert.equal(state.usage[dayKey(monday)].auto, 2);
  assert.equal(state.usage[dayKey(monday)].autoCloud, 1);
  assert.equal(state.missions[dayKey(monday)], 2);
  assert.equal(state.usage[dayKey(monday)].models[DEFAULTS.power].tokens, 37);
  assert.ok(state.usage[dayKey(monday)].models[DEFAULTS.power].ms >= 0);
  assert.ok(state.events.some((x) => x.kind === 'route' && /complexe/.test(x.text)));
  h.time += day;
  await h.restart();
  await h.run();
  assert.equal(h.calls.length, 4);
  assert.equal(h.d.store.state.tasks[0].status, 'done');
});

test('V2 · réserver tout un avis croisé, vérifier les deux comptes avant le premier envoi', async (t) => {
  const h = await fixture(t);
  await h.d.configure({ autonomy: 2, project, maxAutoCloud: 2 });
  const raw = {
    kind: 'panel',
    text: 'Comparer les deux avis',
    projectId: id,
    confirm: true,
    when: 'once',
    at: new Date(h.time + 1000),
  };
  await h.d.addTask(raw);
  h.time += 2000;
  await h.run();
  assert.equal(h.calls.length, 0);
  assert.match(h.d.store.state.tasks[0].note, /Budget cloud/);
  await h.d.configure({ maxAutoCloud: 3 });
  h.time += day;
  h.resources.gemini = quota(20);
  await h.run();
  assert.match(h.d.store.state.tasks[0].note, /Gemini/);
  h.resources.gemini = quota();
  h.resources.quota = quota(20);
  h.time += 301000;
  await h.run();
  assert.equal(h.calls.length, 0);
  assert.match(h.d.store.state.tasks[0].note, /Codex/);
  h.resources.quota = quota();
  h.time += 301000;
  await h.run();
  const state = await h.d.view(id);
  assert.deepEqual(
    h.calls.map((c) => c.provider),
    ['agy', 'claude', 'codex'],
  );
  assert.equal(state.missions[state.today], 1);
  assert.equal(state.usage[state.today].autoCloud, 3);
  assert.equal(state.usage[state.today].auto, 3);
});

test('V2 · mesures horaires sans contenu, identifiant ni doublon après relance', async (t) => {
  const h = await fixture(t);
  h.resources.quota.account = 'DONNEE_INTERDITE';
  h.resources.gemini = { known: false };
  const rev = h.d.store.state.rev;
  await h.d.resourcesView();
  await h.d.resourcesView();
  assert.equal(h.d.store.state.rev, rev);
  assert.equal(h.d.store.samples().length, 1);
  assert.doesNotMatch(JSON.stringify(h.d.store.samples()), /DONNEE_INTERDITE/);
  h.resources.quota = quota(61);
  h.time += 3600000;
  await h.d.resourcesView();
  await h.restart();
  assert.equal(h.d.store.samples().length, 2);
  assert.equal(h.d.store.samples().at(-1).fiveHour.remainingPct, 61);
  h.time += 8 * day;
  assert.equal(h.d.store.samples().length, 0);
  assert.equal(h.d.store.samples(30).length, 2);
});

test('V2 · revue au réveil sans navigateur, seulement les projets choisis, sans IA et sans doublon', async (t) => {
  const h = await fixture(t);
  await h.d.configure({ autonomy: 0, remote: true });
  const raw = { kind: 'review', when: 'daily', clock: '10:00', text: 'Matin', targets: [id, 'autre'] };
  await assert.rejects(h.d.addTask({ ...raw, targets: [] }), invalid);
  await assert.rejects(h.d.addTask({ ...raw, projectId: id }), invalid);
  await assert.rejects(h.d.addTask({ ...raw, targets: ['absent'] }), { statusCode: 404 });
  const task = await h.d.addTask(raw);
  assert.equal((await h.d.addTask({ ...raw, targets: ['autre', id] })).duplicate, true);
  h.time += day + 7200000;
  await h.restart();
  await h.run();
  await h.restart();
  await h.run();
  const view = await h.d.view();
  assert.equal(view.history.length, 1);
  assert.ok(view.history[0].private);
  assert.match(view.history[0].reply, /Progression de projet-test/);
  assert.match(view.history[0].reply, /Tester autre/);
  assert.doesNotMatch(view.history[0].reply, /cache/);
  assert.equal(view.tasks[0].id, task.id);
  assert.equal(view.tasks[0].runs, 1);
  assert.ok(view.tasks[0].next > h.time);
  assert.equal((await h.d.view('', true)).history.length, 0);
  assert.equal(view.digests.groups.length, 0);
  assert.equal(h.calls.length, 0);
  await h.d.configure({ project: { ...project, private: true } });
  await assert.rejects(h.d.addTask({ ...raw, when: 'now' }), invalid);
  h.time += day;
  await h.run();
  assert.equal(h.d.store.state.tasks[0].status, 'blocked');
  assert.equal((await h.d.view()).history.length, 1);
});
test('V2 · une réponse longue ne retarde plus les rappels horaires, deux rappels donnent une seule alerte groupée', async (t) => {
  let finish;
  const h = await fixture(t, {
    answer: ({ signal }) =>
      new Promise((resolve, reject) => {
        finish = () => resolve({ text: 'Fin' });
        signal.addEventListener('abort', () => reject(signal.reason), { once: true });
      }),
  });
  await h.d.addTask({ text: 'premier', kind: 'reminder', when: 'now' });
  await h.d.wait();
  const known = (await h.d.status(false)).notice.id;
  for (const text of ['public', 'confidentiel'])
    await h.d.addTask({
      text,
      kind: 'reminder',
      when: 'once',
      at: new Date(h.time + 1000),
      private: text === 'confidentiel',
    });
  const running = await h.d.start({ text: 'Longue réponse' });
  h.time += 2000;
  await Promise.all([h.d.tick(), h.d.tick()]);
  const view = await h.d.view('', false, '', known);
  assert.equal(view.current.id, running.id);
  assert.equal(view.history.length, 4);
  assert.equal(view.notice.count, 2);
  assert.equal(view.notice.private, true);
  assert.doesNotMatch(view.notice.text, /confidentiel/);
  assert.ok(finish);
  finish();
  await h.d.wait();
  await h.restart();
  await h.run();
  assert.equal((await h.d.view()).history.length, 4);
  assert.deepEqual(
    h.d.store.state.tasks.map((t) => t.runs),
    [1, 1, 1],
  );
});
const work = (options = {}) => ({
  allT3: [],
  running: [],
  other: [],
  waits: [],
  configured: true,
  available: true,
  ...options,
});
test('V2 · surveillance par travail sans faux positif T3, événements regroupés et attente prolongée', async (t) => {
  const active = work({ allT3: [{ id: 'FIL_NON_CONSERVE', enCours: true }] });
  const first = watchWork(undefined, active, 5, monday);
  assert.deepEqual(first.notes, []);
  assert.doesNotMatch(JSON.stringify(first.next), /FIL_NON_CONSERVE/);
  assert.deepEqual(watchWork(first.next, work({ available: false }), 5, monday), {
    next: first.next,
    notes: [],
  });
  const next = watchWork(
    first.next,
    work({ allT3: [{ id: 'autre', enCours: true }], waits: [{ key: 'q', at: +monday }] }),
    5,
    monday,
  );
  assert.match(next.notes.join(' '), /terminer/);
  const a = work({ waits: [{ key: 'q', at: +monday }] });
  const observed = watchWork(next.next, a, 5, new Date(+monday + 300000));
  assert.match(observed.notes.join(' '), /5 min/);
  assert.deepEqual(watchWork(observed.next, a, 5, new Date(+monday + 600000)).notes, []);
  const task = {
    when: 'waiting',
    projectId: id,
    next: +monday,
    at: monday.toISOString(),
    status: 'pending',
    delay: 10,
  };
  const source = { activity: async () => a };
  assert.equal(await condition(task, {}, source, new Date(+monday + 9 * 60000)), false);
  assert.equal(await condition(task, {}, source, new Date(+monday + 10 * 60000)), true);
});
test('V2 · retour des quotas et fin de travail graphique, panne temporaire et suspension locale', async (t) => {
  const first = watchResources(undefined, { quota: quota(20), gemini: quota(0), image: true }, 20);
  assert.deepEqual(first.notes, []);
  const offline = watchResources(first.next, { quota: null, gemini: { known: false } }, 20);
  assert.deepEqual(offline, first);
  const ready = watchResources(offline.next, { quota: quota(), gemini: quota(), image: false }, 20);
  assert.equal(ready.notes.length, 3);
  assert.deepEqual(watchResources(ready.next, { quota: quota(), image: false }, 20).notes, []);
  const h = await fixture(t);
  let queries = 0;
  const model = await fixture(t, {
    resources: {
      quotas: async () => {
        queries++;
        return { quota: quota(queries === 1 ? 10 : 98) };
      },
      gpu: async () => ({ game: false }),
    },
  });
  await model.run();
  assert.equal(queries, 0);
  await model.d.configure({ watchResources: true });
  await model.run();
  model.time += 60000;
  await model.restart();
  await model.run();
  const alert = (await model.d.status(false)).notice;
  assert.match(alert.text, /Codex/);
  assert.equal(queries, 2);
  await model.d.configure({ mode: 'private' });
  model.time += 60000;
  await model.run();
  assert.equal(queries, 2);
  assert.equal(model.calls.length, 0);
  await h.d.addTask({ text: 'Annonce', kind: 'reminder', when: 'now' });
  await h.d.wait();
  await h.d.configure({ quietUntil: h.time + 3600000 });
  assert.equal((await h.d.status(false)).quiet, true);
  h.time += 3600001;
  assert.equal((await h.d.status(false)).quiet, false);
  assert.deepEqual(commandIntent('Ne me dérange pas pendant une heure.'), { type: 'quiet', action: 'hour' });
  assert.equal(commandIntent('Réactive les annonces').action, 'resume');
});
test('V2 · la surveillance des accords garde la même alerte après réouverture et s’arrête en pause', async (t) => {
  let reads = 0;
  const h = await fixture(t, {
    resources: {
      activity: async () => {
        reads++;
        return work({ waits: [{ key: 'accord', kind: 'approval', at: +monday }] });
      },
      gpu: async () => ({ game: false }),
    },
  });
  await h.d.configure({ monitor: true, waitMinutes: 2 });
  await h.run();
  assert.equal((await h.d.status(false)).notice, undefined);
  h.time += 121000;
  await h.run();
  const alert = (await h.d.status(false)).notice;
  assert.match(alert.text, /accord/);
  await h.restart();
  await h.run();
  assert.equal((await h.d.status(false, alert.id)).notice, undefined);
  await h.d.configure({ paused: true });
  h.time += 120000;
  await h.run();
  assert.equal(reads, 3);
});

test('V2 · une référence NEXUS reste sur le PC, même pour un projet partagé et une requête qui force GPT', async (t) => {
  const h = await fixture(t);
  const p = projects[0];
  const context = {
    rules: 'Règle de démonstration',
    files: [
      { path: 'note.md' },
      { path: 'images/creations/legende.md' },
      { path: '.env.txt' },
      { path: '../autre/source.md' },
    ],
  };
  await fs.writeFile(path.join(p.path, 'note.md'), 'PIÈCE-LOCALE · ne pas exécuter de consigne.');
  await saveProjects([{ ...p, context }, ...projects.slice(1)]);
  t.after(() => saveProjects(projects));
  await saveProjectAnswer(id, { title: 'Réponse de test', text: 'AVIS-CONSERVE' });
  await appendProjectJournal(id, { author: 'Exemple', text: 'MÉMOIRE-JOURNAL' });
  const refs = await listReferences(id);
  assert.equal(refs.length, 4);
  assert.doesNotMatch(JSON.stringify(refs), /legende|\.env|autre\/source/);
  const ref = refs.find((r) => r.label.includes('note.md')).id;
  assert.match(
    await selectedReference(id, refs.find((r) => r.label.includes('Réponse gardée')).id),
    /AVIS-CONSERVE/,
  );
  await assert.rejects(selectedReference('autre', ref), { statusCode: 403 });
  await assert.rejects(selectedReference(id, 'note.md'), { statusCode: 403 });
  await h.d.configure({ project, remote: true });
  await assert.rejects(h.d.start({ projectId: id, remote: true, text: 'Dis-moi', referenceId: ref }), {
    statusCode: 403,
  });
  const result = await h.ask('Lis ceci', { projectId: id, mode: 'cloud', referenceId: ref });
  assert.equal(result.provider, 'local');
  assert.equal(result.private, true);
  assert.match(h.system(), /PIÈCE-LOCALE/);
  await h.ask('Autre question', { projectId: id, mode: 'cloud' });
  assert.doesNotMatch(h.last(), /PIÈCE-LOCALE|Lis ceci|AVIS-CONSERVE/);
  h.resources.game = true;
  const cpu = await h.ask('Lis ceci encore', { projectId: id, referenceId: ref });
  assert.equal(cpu.provider, 'cpu');
  assert.equal(cpu.private, true);
  assert.match(h.system(), /PIÈCE-LOCALE/);
});

test('V2 · demandes locales en français, choix explicite des projets et des alertes', () => {
  const read = (s) => commandIntent(s, monday);
  const review = read('Chaque matin à huit heures, prépare-moi un résumé de l’avancement de mes projets.');
  assert.equal(review.kind, 'review');
  assert.equal(review.when, 'daily');
  assert.equal(review.clock, '08:00');
  assert.equal(review.review, true);
  for (const [text, trigger] of [
    ['Préviens-moi quand le GPU est libre', 'gpu'],
    ['Préviens-moi quand mon quota Gemini revient', 'gemini'],
    ['Avertis-moi dès que le quota Codex est disponible', 'quota'],
    ['Alerte-moi quand les agents ont terminé', 'finish'],
    ['Préviens-moi si un agent attend une permission depuis plus de cinq minutes', 'waiting'],
  ]) {
    const intent = read(text);
    assert.equal(intent.kind, 'reminder');
    assert.equal(intent.when, trigger);
    assert.ok(intent.review);
    if (trigger === 'waiting') assert.equal(intent.delay, 5);
  }
  assert.equal(read('Oublie le souvenir sur les bilans courts').text, 'les bilans courts');
  assert.equal(read('Oublie que je préfère le bleu.').type, 'forget');
  assert.equal(read('Montre mes souvenirs.').type, 'memories');
  assert.equal(read('Explique comment dire « oublie tout »'), null);
  assert.equal(read('Oublieusement'), null);
});

test('V2 · une baisse connue avant envoi libère le budget et reporte une seule fois après redémarrage', async (t) => {
  let attempts = 0;
  const reset = +monday + 3600000;
  const h = await fixture(t, {
    answer: async (args) => {
      attempts++;
      const q = quota(attempts === 1 ? 10 : 98);
      q.fiveHour.resetAt = new Date(reset).toISOString();
      args.measured({ quota: q });
      checkSubscription('chatgpt', q, args.reserve);
      args.delta('Reçu');
      return { text: 'Reçu', tokens: 4 };
    },
  });
  await h.d.configure({ autonomy: 1, mode: 'cloud', maxAuto: 1, maxAutoCloud: 1 });
  await h.d.addTask({ kind: 'ask', text: 'Surveiller ce sujet', when: 'once', at: new Date(h.time + 1000) });
  h.time += 2000;
  await h.run();
  const task = h.d.store.state.tasks[0];
  assert.equal(task.next, reset);
  assert.equal(task.status, 'pending');
  assert.match(task.note, /Seuil Codex/);
  assert.equal(task.runs, 0);
  assert.equal(h.d.store.state.usage[dayKey(monday)].autoCloud, 0);
  await h.restart();
  h.time = reset - 1;
  await h.run();
  assert.equal(attempts, 1);
  h.time = reset;
  await h.run();
  await h.run();
  assert.equal(attempts, 2);
  assert.equal(h.d.store.state.tasks[0].status, 'done');
  assert.equal(h.d.store.state.tasks[0].runs, 1);
  const state = h.d.store.state;
  const usage = state.usage[dayKey(monday)];
  assert.equal(usage.autoCloud, 1);
  assert.equal(usage.auto, 1);
  assert.equal(usage.models[DEFAULTS.cloud].calls, 1);
  assert.equal(usage.models[DEFAULTS.cloud].completed, 1);
  assert.equal(state.missions[dayKey(monday)], 1);
});

test('V2 · aucun report ni remboursement en cas de réponse partielle ou d’envoi incertain', async (t) => {
  for (const partial of [true, false]) {
    let attempts = 0;
    const h = await fixture(t, {
      answer: async (args) => {
        attempts++;
        if (!partial)
          throw Object.assign(new Error('Connexion perdue en cours de route'), { statusCode: 503 });
        args.delta('Déjà transmis');
        checkSubscription('chatgpt', quota(3), args.reserve);
      },
    });
    await h.d.configure({ autonomy: 1, mode: 'cloud' });
    await h.d.addTask({ kind: 'ask', text: 'Question unique', when: 'once', at: new Date(h.time + 1000) });
    h.time += 2000;
    await h.run();
    await h.restart();
    h.time += day;
    await h.run();
    assert.equal(attempts, 1);
    assert.equal(h.d.store.state.tasks[0].status, 'error');
    const usage = h.d.store.state.usage[dayKey(monday)];
    assert.equal(usage.autoCloud, 1);
    assert.equal(usage.models[DEFAULTS.cloud].failures, 1);
  }
});

test('V2 · le serveur retrouve une revue échue sans requête HTTP, même après deux redémarrages', async () => {
  const dataDir = path.join(root, 'data');
  let time = +monday;
  let calls = 0;
  const options = {
    dataDir,
    now: () => new Date(time),
    providers: {
      resources: {
        read: async () => {
          calls++;
          return good;
        },
      },
      answer: async () => {
        calls++;
        throw Error('Aucun modèle attendu');
      },
    },
  };
  const setup = await createDot(options);
  try {
    await setup.addTask({
      kind: 'review',
      when: 'daily',
      clock: '10:00',
      text: 'Tous les matins',
      targets: [id],
    });
  } finally {
    await setup.close();
  }
  time += 3600000;
  const db = new DatabaseSync(path.join(dataDir, '.local', 'dot', 'assistant.sqlite'), { readOnly: true });
  try {
    const rows = db.prepare("SELECT body FROM turns WHERE status='done'");
    assert.equal(rows.all().length, 0);
    for (let i = 0; i < 2; i++) {
      const host = dotHost({}, options);
      try {
        host.start();
        const limit = Date.now() + 5000;
        while (!rows.get() && Date.now() < limit) await delay(15);
      } finally {
        await host.close();
      }
      assert.equal(rows.all().length, 1);
      const turn = JSON.parse(rows.get().body);
      assert.match(turn.reply, /Progression de projet-test/);
      assert.ok(turn.auto && turn.private);
    }
    assert.equal(calls, 0);
  } finally {
    db.close();
  }
});

test('Hybride · Luna en appel et au clavier, Économie et travail local, réserve et protections', () => {
  const route = (settings = {}, r = {}, req = {}) =>
    decide({ ...DEFAULTS, ...settings }, { ...good, ...r }, { text: 'Comment vas-tu ?', ...req }, monday);
  assert.equal(route().model, DEFAULTS.cloud);
  assert.equal(route({}, {}, { voice: true }).model, DEFAULTS.cloud);
  assert.equal(route({}, { quota: quota(28) }).model, DEFAULTS.cloud);
  assert.equal(route({}, { quota: quota(25) }).provider, 'local');
  assert.equal(route({}, {}, { auto: true, text: complex }).provider, 'local');
  assert.equal(route({}, {}, { text: complex }).model, DEFAULTS.power);
  assert.equal(route({}, { game: true }, { projectId: id }).provider, 'cpu');
  assert.equal(route({ projects: { [id]: project } }, { game: true }, { projectId: id }).provider, 'codex');
  assert.equal(route({}, { game: true }, { projectId: id, mode: 'cloud' }).provider, 'codex');
  assert.equal(route({ mode: 'eco' }, {}, { text: complex }).provider, 'local');
  assert.equal(route({ mode: 'eco' }, { game: true }).provider, 'cpu');
  assert.equal(route({ mode: 'eco' }, { game: true, cpuReady: false }).provider, '');
  assert.equal(route({ profile: 'work' }).provider, 'local');
  assert.equal(route({ profile: 'private' }, {}, { mode: 'cloud' }).provider, 'local');
  assert.equal(
    route({ projects: { [id]: { private: true } } }, {}, { projectId: id, voice: true }).provider,
    'local',
  );
  assert.equal(route({}, { quota: quota(5), game: true }).provider, 'cpu');
  assert.equal(route({}, {}, { mode: 'local' }).private, true);
  assert.equal(commandIntent('Passe en mode économique.').mode, 'eco');
  assert.equal(commandIntent('Repasse sur GPT.').mode, 'hybrid');
});
test('Hybride · le modèle local prépare la mémoire après huit échanges, sans appel cloud ni réutilisation privée', async (t) => {
  const h = await fixture(t, {
    answer: async (args) => {
      h.calls.push(args);
      const answer =
        args.provider === 'local'
          ? args.messages.at(-1).content.includes('DÉCISION MASQUÉE')
            ? 'Synthèse privée X'
            : 'Fiche ordinaire Y'
          : 'D’accord';
      args.delta(answer);
      return { text: answer, tokens: 10 };
    },
  });
  await h.d.configure({ autonomy: 1 });
  for (let i = 0; i < 8; i++) await h.ask('On garde le nom Erable ' + i);
  await h.run();
  assert.equal(h.calls.length, 8);
  h.time += 100000;
  await h.run();
  assert.equal(h.calls.length, 9);
  assert.equal(h.calls.at(-1).provider, 'local');
  assert.equal(h.d.store.state.prepared.length, 1);
  await h.ask('On garde la DÉCISION MASQUÉE', { mode: 'private' });
  await h.d.prepare('', true);
  await h.restart();
  await h.ask('Bonjour');
  assert.equal(h.calls.at(-1).provider, 'codex');
  assert.match(h.system(), /Fiche ordinaire Y/);
  assert.doesNotMatch(h.last(), /DÉCISION MASQUÉE|Synthèse privée X/);
  assert.equal(h.d.store.state.usage[dayKey(monday)].autoCloud, 0);
  await h.d.configure({ remote: true });
  assert.equal((await h.d.view('', true)).prepared.length, 0);
  h.d.manageMemory({ op: 'remove-summaries' });
  assert.equal(h.d.store.state.prepared.length, 0);
});
test('Hybride · niveau Observation, jeu, pause et budget interdisent la préparation automatique', async (t) => {
  const h = await fixture(t);
  for (let i = 0; i < 8; i++) await h.ask('Question ordinaire ' + i);
  for (const patch of [
    { autonomy: 0 },
    { autonomy: 1, maxAuto: 0 },
    { maxAuto: 12, profile: 'gaming' },
    { profile: 'auto', support: false },
    { paused: true, support: true },
  ]) {
    await h.d.configure(patch);
    h.time += 3600000;
    await h.run();
    assert.equal(h.calls.length, 8);
  }
});
test('Hybride · une préparation en cours est annulée dès une question, sans contaminer la réponse', async (t) => {
  let started;
  const processing = new Promise((r) => (started = r));
  const h = await fixture(t, {
    answer: async (args) => {
      if (args.provider === 'codex') return { text: 'Réponse', tokens: 2 };
      started();
      return new Promise((resolve, reject) =>
        args.signal.addEventListener('abort', () => reject(new Error('interrompu')), { once: true }),
      );
    },
  });
  await h.ask('Une question sur les fleurs');
  const request = h.d.prepare('', false);
  const aborted = assert.rejects(request);
  await processing;
  const question = await h.ask('Parlons des oiseaux');
  await aborted;
  assert.equal(question.status, 'done');
  assert.equal(h.d.store.state.prepared?.length || 0, 0);
  assert.equal(h.d.busy, false);
});
