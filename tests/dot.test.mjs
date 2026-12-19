// Aucune IA, aucun appareil, aucun compte. Répertoires et serveurs éphémères.
import assert from 'node:assert/strict';
import { test, after, before } from 'node:test';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { createServer, request } from 'node:http';
import fs from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { commandIntent, proposalTitle } from '../public/js/dot/commands.mjs';
import { addressed, detector, speechChunks, firstSentence } from '../public/js/dot/voice.mjs';
import { DEFAULTS, settingsPatch, profileAt, scope, gpuReason, decide } from '../server/dot/policy.mjs';
import { checkSubscription, subscriptionEnv, remaining, fail } from '../server/dot/codex.mjs';
import { dayKey, openStore } from '../server/dot/store.mjs';
import { compose } from '../server/dot/context.mjs';
import { createDot } from '../server/dot/service.mjs';
import { assertTask, condition, makeTask, nextTime, projectActions } from '../server/dot/tasks.mjs';
import { localChat } from '../server/dot/providers.mjs';
import { localTextRunning } from '../server/gpu-lock.mjs';
import { resetQueueForTests } from '../server/queue.mjs';
import { saveProjects, ensureStoreInitialized } from '../server/store.mjs';
import { setProbeToolForTests } from '../server/config.mjs';
import { createNexusServer } from '../server/index.mjs';

let root, dataDir, projects;
const monday = new Date(2026, 11, 14, 9, 15);
const projectId = 'projet-test';
const project = { id: projectId, level: 4, private: false, share: true, actions: [] };
const good = {
  localReady: true,
  game: false,
  block: '',
  quota: { fiveHour: { remainingPct: 80 }, weekly: { remainingPct: 90 } },
  gemini: { fiveHour: { remainingPct: 80 }, weekly: { remainingPct: 90 } },
};
const game = { ...good, game: true, block: 'Jeu détecté' };
const quotaGone = { ...good, quota: { weekly: { remainingPct: 20 } } };
const status = (n) => (err) => err?.statusCode === n;
const memoryVoice = { ready: () => true, close() {}, request: async () => ({ text: 'Test de voix' }) };
const fake = async ({ delta }) => {
  delta('Bon');
  delta('jour');
  return { text: 'Bonjour', tokens: 31 };
};
const providers = (read = async () => good, answer = fake) => ({
  answer,
  resources: { read, gpu: async () => ({ block: '', game: false }) },
  catalog: async () => [{ name: 'gpt-6-luna' }],
});
async function instance(t, overrides = {}) {
  const d = await createDot({
    dataDir: path.join(root, randomUUID()),
    providers: providers(),
    voice: memoryVoice,
    ...overrides,
  });
  t.after(() => d.close());
  return d;
}
const send = async (d, payload) => {
  const { id } = await d.start(payload);
  await d.wait();
  return d.store.get(id);
};
before(async () => {
  root = await fs.mkdtemp(path.join(tmpdir(), 'nexus-dot-tests-'));
  dataDir = path.join(root, 'data');
  Object.assign(process.env, {
    NEXUS_DATA_DIR: dataDir,
    NEXUS_NO_DRIVE_WATCH: '1',
    NEXUS_NO_QUOTA: '1',
    NEXUS_NO_MAJ_CHECK: '1',
    T3CODE_HOME: path.join(root, 't3'),
    NEXUS_T3_CLI: '',
    NEXUS_T3_SERVER_URL: 'http://127.0.0.1:1',
    NEXUS_T3_URL: 'http://127.0.0.1:1',
  });
  setProbeToolForTests(async () => ({ available: false, version: '' }));
  await ensureStoreInitialized();
  projects = [
    {
      id: projectId,
      path: path.join(root, 'demo'),
      name: 'Projet isolé',
      nodeId: 'local',
      editPolicy: 'ask',
    },
    {
      id: 'autre',
      path: path.join(root, 'autre'),
      name: 'Autre projet',
      nodeId: 'local',
      editPolicy: 'none',
    },
  ];
  for (const p of projects) await fs.mkdir(p.path);
  await saveProjects(projects);
  const dir = path.join(dataDir, 'projets', projectId);
  await fs.mkdir(dir, { recursive: true });
  await fs.writeFile(path.join(dir, 'etat.md'), 'CONTEXTE INTERNE À PROTÉGER');
});
after(async () => {
  resetQueueForTests();
  if (
    root &&
    path.dirname(root) === path.resolve(tmpdir()) &&
    path.basename(root).startsWith('nexus-dot-tests-')
  ) {
    await fs.rm(root, { recursive: true, force: true, maxRetries: 4, retryDelay: 200 });
  }
});

test('Dot · compte ChatGPT uniquement, réserve dans chaque période et absence de clé dans les processus', () => {
  for (const type of ['apiKey', 'openai', 'unknown', null])
    assert.throws(() => checkSubscription(type, good.quota, 20), status(403));
  for (const q of [
    null,
    {},
    { known: false, weekly: { remainingPct: 90 } },
    { weekly: { remainingPct: 101 } },
    { ...good.quota, stale: true },
  ])
    assert.throws(() => checkSubscription('chatgpt', q, 20), status(503));
  const quota = { weekly: { remainingPct: 95 }, fiveHour: { remainingPct: 20 } };
  assert.equal(remaining(quota), 20);
  assert.throws(() => checkSubscription('chatgpt', quota, 20), status(409));
  checkSubscription('chatgpt', good.quota, 20);
  const env = subscriptionEnv({
    Path: 'A',
    APPDATA: 'B',
    OPENAI_API_KEY: 'X',
    CODEX_API_KEY: 'X',
    Anthropic_auth_token: 'X',
    GEMINI_API_KEY: 'X',
    GOOGLE_APPLICATION_CREDENTIALS: 'X',
    CLAUDE_CODE_USE_BEDROCK: 'X',
    CLAUDE_CODE_OAUTH_TOKEN: 'X',
    AWS_REGION: 'X',
    OPENROUTER_API_KEY: 'X',
  });
  assert.deepEqual(env, { Path: 'A', APPDATA: 'B' });
});

test('Dot · validation des modèles, créneaux, permissions et plafonds', () => {
  for (const patch of [
    { local: 'x:cloud' },
    { local: '...' },
    { cloud: 'premium' },
    { effort: 'impossible' },
    { reserve: 0 },
    { maxAuto: -1 },
    { project: { ...project, id: 'absent' } },
    { profile: 'xyz' },
    { remote: 'yes' },
    { mode: 'other' },
    { url: 'http://ailleurs' },
    { schedule: [{ profile: 'auto', start: '9:00', end: '02:00', days: [1] }] },
  ])
    assert.throws(() => settingsPatch(patch, DEFAULTS, projects), status(400));
  const s = settingsPatch({ autonomy: 2, project: { ...project, private: true } }, DEFAULTS, projects);
  assert.equal(scope(s, projectId).level, 2);
  assert.equal(scope(s, projectId).share, false);
  assert.equal(scope(s, projectId).confidential, true);
  assert.equal(scope(s, 'autre').level, 1);
  assert.equal(scope(s, 'autre').share, false);
  assert.equal(scope(s, '').level, 1);
  assert.deepEqual(DEFAULTS.projects, {});
});

test('Dot · profil ponctuel, retour au profil de base et nuit traversant le dimanche', () => {
  const s = settingsPatch(
    { profile: 'work', schedule: [{ profile: 'night', days: [0], start: '21:30', end: '06:00' }] },
    DEFAULTS,
  );
  assert.equal(profileAt(s, new Date(2026, 11, 13, 22)), 'night');
  assert.equal(profileAt(s, new Date(2026, 11, 14, 5, 59)), 'night');
  assert.equal(profileAt(s, new Date(2026, 11, 14, 6)), 'work');
  const q = settingsPatch({ overrideProfile: 'gaming', overrideUntil: +monday + 3600000 }, s);
  assert.equal(profileAt(q, monday), 'gaming');
  assert.equal(profileAt(q, new Date(+monday + 3600000)), 'work');
  assert.equal(profileAt({ ...q, profile: 'private' }, monday), 'private');
});

test('Dot · GPU inconnu, mémoire, jeu, file locale et création d’images', () => {
  const g = { dedicatedBytes: 6, libreBytes: 10 * 1024 ** 3 };
  assert.equal(gpuReason(g, false, false, 8), '');
  assert.match(gpuReason(g, false, false, 12), /insuffisante/);
  assert.match(gpuReason({ ...g, jeu: true }, false, false), /Jeu/);
  assert.match(gpuReason(g, true, false), /images/);
  assert.match(gpuReason(g, false, true), /occupée/);
  assert.match(gpuReason(null, false, false), /inconnu/);
  assert.match(gpuReason({ ...g, textBlockers: ['x'] }, false, false), /en cours/);
});

test('Dot · routage local, jeu, Luna, Sol, blocage strict et priorité du travail automatique', () => {
  assert.equal(decide({ ...DEFAULTS, mode: 'auto' }, good).provider, 'local');
  assert.equal(decide(DEFAULTS, good).model, 'gpt-6-luna');
  assert.equal(decide(DEFAULTS, game).model, 'gpt-6-luna');
  assert.equal(decide(DEFAULTS, good, { mode: 'power' }).model, 'gpt-6.2-sol');
  assert.equal(decide(DEFAULTS, { ...game, quota: null }).provider, '');
  assert.equal(decide(DEFAULTS, quotaGone).provider, 'local');
  assert.equal(decide(DEFAULTS, quotaGone, { mode: 'cloud' }).provider, '');
  assert.equal(decide({ ...DEFAULTS, profile: 'gaming' }, good).provider, 'codex');
  for (const mode of ['local', 'private']) {
    assert.equal(decide({ ...DEFAULTS, mode }, game, { mode: 'power' }).provider, '');
    assert.equal(decide(DEFAULTS, game, { mode }).provider, '');
    assert.equal(decide({ ...DEFAULTS, mode }, good, { mode: 'cloud' }).private, true);
  }
  for (const profile of ['work', 'night']) {
    assert.equal(decide({ ...DEFAULTS, profile }, game, { auto: true }).provider, '');
    assert.equal(decide({ ...DEFAULTS, profile }, game).provider, '');
  }
  assert.equal(decide({ ...DEFAULTS, profile: 'focus' }, quotaGone, { projectId }).private, true);
  assert.equal(decide(DEFAULTS, game, { projectId, requireProject: true }).provider, '');
  assert.equal(decide(DEFAULTS, game, { private: true }).provider, '');
  assert.equal(decide(DEFAULTS, { ...good, autoCount: 12 }, { auto: true }).provider, '');
  assert.equal(decide({ ...DEFAULTS, paused: true }, good).provider, '');
});

test('Dot · la révocation du partage retire historique, contexte, extrait joint et souvenirs internes', () => {
  const state = {
    settings: DEFAULTS,
    memory: [
      { text: 'LOCAL', projectId, private: true, at: '1' },
      { text: 'PARTAGE', projectId, private: false, at: '2' },
      { text: 'GLOBAL', projectId: '', private: false, at: '3' },
      { text: 'PERIME', expires: '2000-01-01', at: '4' },
      { text: 'AUTRE', projectId: 'autre', private: false, at: '5' },
    ],
  };
  const history = [
    { status: 'done', projectId, text: 'HISTORIQUE', reply: 'ANCIEN' },
    { status: 'done', projectId, private: true, text: 'SECRET', reply: 'X' },
  ];
  const req = { projectId, text: 'question' };
  const build = (route, changes = {}) =>
    JSON.stringify(
      compose({ state, history, route, req: { ...req, ...changes }, context: 'CONTEXTE', source: 'FILT3' }),
    );
  const cloud = { provider: 'codex', model: 'gpt-6-luna' };
  assert.doesNotMatch(build(cloud), /HISTORIQUE|ANCIEN|LOCAL|PARTAGE|PERIME|AUTRE|SECRET|FILT3|CONTEXTE/);
  assert.match(build(cloud), /GLOBAL/);
  state.settings = settingsPatch({ project }, DEFAULTS, projects);
  for (const word of ['HISTORIQUE', 'PARTAGE', 'GLOBAL', 'CONTEXTE', 'FILT3'])
    assert.ok(build(cloud).includes(word));
  assert.doesNotMatch(build(cloud), /LOCAL|PERIME|AUTRE|SECRET/);
  assert.doesNotMatch(build(cloud, { delegate: true }), /GLOBAL|PARTAGE|HISTORIQUE/);
  assert.match(build({ provider: 'local', private: true }), /LOCAL/);
  assert.match(build({ provider: 'local', private: true }), /SECRET/);
  assert.doesNotMatch(build({ provider: 'local', private: false }), /LOCAL|SECRET/);
});

test('Dot · mot d’appel complet, accents, interjections et absence de faux départ sur un mot voisin', () => {
  assert.equal(addressed('Hé Dot, quel jour est-on ?', 'Dot'), 'quel jour est-on ?');
  assert.equal(addressed('OK Dote, on reprend.', 'Dot'), 'on reprend.');
  assert.equal(addressed('Dis, Etoile Bleue, résume !', 'Étoile bleue'), 'résume !');
  assert.equal(addressed('On a dit Dot, réponds', 'Dot'), '');
  assert.equal(addressed('Dotation pour les projets', 'Dot'), '');
  assert.equal(addressed('Bonjour Dot.', 'Dot'), '');
  assert.equal(addressed('Salut tout le monde', 'Dot'), '');
});

test('Dot · détection de parole, pré-écoute, silence et appui pour parler', () => {
  let begin = 0;
  const endings = [];
  const vad = detector(
    () => begin++,
    (frames) => endings.push(frames.length),
    () => {},
  );
  const play = (n, value, mode = 'free', held = false, speaking = false) => {
    for (let i = 0; i < n; i++) vad.frame(new Int16Array(320).fill(value), mode, held, speaking);
  };
  play(80, 0);
  play(1, 18000);
  play(55, 0);
  assert.equal(begin, 0);
  play(10, 9000);
  play(34, 0);
  assert.equal(begin, 1);
  assert.equal(endings.length, 1);
  assert.ok(endings[0] > 44 && endings[0] < 65);
  play(20, 18000, 'push');
  assert.equal(begin, 1);
  play(12, 18000, 'push', true);
  vad.finish();
  assert.equal(endings[1], 12);
  play(3, 18000, 'push', true);
  vad.finish();
  assert.equal(endings.length, 2);
  play(1510, 16000);
  assert.equal(endings[2], 1500);
});

test('Dot · lecture de la prose uniquement, segments courts et limite de durée', () => {
  assert.equal(
    firstSentence('La première réunion est à neuf heures. La seconde'),
    'La première réunion est à neuf heures.',
  );
  assert.equal(firstSentence('Une phrase encore en cours de rédaction'), '');
  assert.equal(firstSentence('Un document sur le site https://exemple.net. Ensuite'), '');
  assert.equal(firstSentence('Voici le paragraphe en **gras**. Suite'), '');
  const parts = speechChunks(
    'Bonjour. [Documentation](https://exemple.net) ```code secret``` https://exemple.net ' +
      'texte '.repeat(400),
  );
  assert.doesNotMatch(parts.join(' '), /https|secret/);
  assert.ok(parts.every((s) => s.length <= 200));
  assert.match(parts.at(-1), /suite/);
});

test('Dot · intentions en français, date réelle et confirmation locale', () => {
  const read = (s) => commandIntent(s, monday);
  assert.deepEqual(read('Fais le point !'), { type: 'quick', action: 'brief' });
  assert.equal(
    read('Peux-tu me rappeler demain à huit heures de relire le dossier').text,
    'relire le dossier',
  );
  const daily = read('Rappelle-moi chaque matin à huit heures et demie de travailler');
  assert.equal(daily.when, 'daily');
  assert.equal(daily.clock, '08:30');
  assert.match(proposalTitle(daily), /08:30/);
  const weekly = read('Rappelle-moi tous les lundis à 8h15 de partir.');
  assert.equal(weekly.when, 'weekly');
  assert.equal(weekly.weekday, 1);
  assert.equal(
    read('Rappelle moi dans vingt minutes de revenir').at,
    new Date(+monday + 1200000).toISOString(),
  );
  assert.equal(
    read('Rappelle moi demain à 14:30 de partir').at,
    new Date(2026, 11, 15, 14, 30).toISOString(),
  );
  assert.equal(read('Rappelle-moi à 8h de préparer le café').at, new Date(2026, 11, 15, 8).toISOString());
  assert.equal(read('Rappelle-moi aujourd’hui à 8h de partir').review, true);
  assert.equal(read('Rappelle-moi un de ces jours').review, true);
  assert.equal(read('Rappelle-moi demain à 25h de partir').review, true);
  assert.equal(read('Retiens que je préfère le thé').private, true);
  assert.equal(read('Confirme le rappel.').type, 'confirm');
  assert.equal(read('Demande à Gemini et Claude de relire la note').kind, 'panel');
  assert.equal(read('Demande à Codex de relire ce texte').review, true);
  assert.equal(read('Chaque matin à 8h fais-moi un bilan').kind, 'brief');
  assert.equal(read('Quel est le sens de « confirme le rappel » ?'), null);
  assert.equal(read('Écris un paragraphe sur les rappels.'), null);
});

test('Dot · réponse, fragments, anti-doublon et continuité entre modèle local et GPT', async (t) => {
  let resources = good;
  const calls = [],
    chunks = [];
  const d = await instance(t, {
    providers: providers(
      async () => resources,
      async (args) => {
        calls.push(args);
        return fake(args);
      },
    ),
  });
  await d.configure({ mode: 'auto' });
  d.bus.on('chunk', (e) => chunks.push([e.part, e.end]));
  const id = randomUUID();
  const first = await send(d, { id, text: 'Mon projet de voyage' });
  assert.equal(first.status, 'done');
  assert.equal(first.provider, 'local');
  assert.deepEqual(chunks, [
    ['Bon', 3],
    ['jour', 7],
  ]);
  assert.equal((await d.start({ id, text: 'Mon projet de voyage' })).duplicate, true);
  await assert.rejects(d.start({ id, text: 'Autre question' }), status(400));
  resources = game;
  const cloud = await send(d, { text: 'Où en étions-nous ?' });
  assert.equal(cloud.provider, 'codex');
  assert.equal(cloud.tokens, 31);
  assert.equal(calls.length, 2);
  assert.match(JSON.stringify(calls[1].messages), /Mon projet de voyage/);
  const next = await d.view();
  assert.equal(next.history.length, 2);
  assert.equal(next.usage[dayKey()].models['gpt-6-luna'].calls, 1);
  assert.equal(next.usage[dayKey()].models['gpt-6-luna'].tokens, 31);
  assert.equal(next.usage[dayKey()].auto, 0);
});

test('Dot · les tours privés et leurs souvenirs restent sur le PC, même en cas d’édition ultérieure', async (t) => {
  const captured = [];
  const d = await instance(t, {
    providers: providers(
      async () => good,
      async (args) => {
        captured.push(JSON.stringify(args.messages));
        return fake(args);
      },
    ),
  });
  const turn = await send(d, { text: 'Extrait PRIVÉ', mode: 'private', projectId });
  assert.equal(turn.private, true);
  assert.match(captured[0], /CONTEXTE INTERNE/);
  const note = d.remember({ text: 'DOCUMENT LOCAL', projectId, turnId: turn.id, private: false });
  assert.equal(note.private, true);
  assert.equal(d.remember({ ...note, text: 'DOCUMENT SECRET', private: false }).private, true);
  assert.throws(() => d.remember({ ...note, projectId: '' }), status(400));
  await assert.rejects(d.preview(turn.id), status(400));
  await d.configure({ project });
  await send(d, { text: 'Couleur du jour', mode: 'cloud', projectId });
  assert.match(captured[1], /CONTEXTE INTERNE/);
  assert.doesNotMatch(captured[1], /PRIVÉ|DOCUMENT/);
  await d.configure({ project: { ...project, share: false } });
  await send(d, { text: 'Forme du jour', mode: 'cloud', projectId });
  assert.doesNotMatch(captured[2], /CONTEXTE INTERNE|Couleur du jour|PRIVÉ|DOCUMENT/);
  d.erase(projectId);
  assert.equal((await d.view(projectId)).history.length, 0);
  assert.equal((await d.view(projectId)).memory.length, 1);
  d.forget(note.id);
  assert.equal((await d.view(projectId)).memory.length, 0);
});

test('Dot · repli une seule fois sans relecture des éléments privés ni double réponse', async (t) => {
  const calls = [];
  let partial = false;
  const d = await instance(t, {
    providers: providers(
      async () => good,
      async (args) => {
        calls.push([args.provider, JSON.stringify(args.messages)]);
        if (args.provider === 'codex') return fake(args);
        if (partial) args.delta('Début');
        throw fail('Arrêt local', 503);
      },
    ),
  });
  await d.configure({ mode: 'auto' });
  d.remember({ text: 'SOUVENIR INTERDIT', private: true });
  assert.equal((await send(d, { text: 'Repli' })).provider, 'codex');
  assert.deepEqual(
    calls.map((c) => c[0]),
    ['local', 'codex'],
  );
  assert.doesNotMatch(calls[1][1], /SOUVENIR INTERDIT/);
  assert.equal((await send(d, { text: 'Pas de repli', mode: 'local' })).status, 'error');
  assert.match(calls[2][1], /SOUVENIR INTERDIT/);
  assert.equal((await send(d, { text: 'Projet non partagé', projectId })).status, 'error');
  partial = true;
  const truncated = await send(d, { text: 'Déjà répondu' });
  assert.equal(truncated.reply, 'Début');
  assert.equal(truncated.status, 'error');
  assert.equal(calls.length, 5);
});

test('Dot · repli local en productivité, refus de compte et choix explicite respectés', async (t) => {
  let failure = 503;
  const calls = [];
  const d = await instance(t, {
    providers: providers(
      async () => good,
      async (args) => {
        calls.push(args.provider);
        if (args.provider === 'codex') throw fail('Codex absent', failure);
        return fake(args);
      },
    ),
  });
  await d.configure({ profile: 'focus' });
  assert.equal((await send(d, { text: 'Retour local' })).provider, 'local');
  assert.equal((await send(d, { text: 'Choix explicite', mode: 'power' })).status, 'error');
  failure = 403;
  assert.equal((await send(d, { text: 'Compte refusé' })).status, 'error');
  assert.deepEqual(calls, ['codex', 'local', 'codex', 'codex']);
});

test('Dot · opérations sans modèle, autorisations, pagination et conflit de révision', async (t) => {
  let calls = 0;
  const d = await instance(t, {
    providers: providers(
      async () => game,
      async () => {
        calls++;
        throw new Error('inattendu');
      },
    ),
  });
  const { rev } = await d.view();
  assert.match(
    (await send(d, { text: 'Fais le point', projectId, quick: 'brief' })).reply,
    /CONTEXTE INTERNE/,
  );
  assert.match((await send(d, { text: 'Quota', quick: 'quota' })).reply, /90 %/);
  for (let i = 0; i < 32; i++) await send(d, { text: 'Aide ' + i, quick: 'help' });
  const recent = await d.view();
  assert.equal(recent.history.length, 30);
  assert.equal(recent.earlier, true);
  const older = await d.view('', false, recent.history[0].id);
  assert.equal(older.history.length, 3);
  assert.equal(older.earlier, false);
  assert.equal(calls, 0);
  await assert.rejects(d.configure({ mode: 'cloud' }, rev), status(409));
  await assert.rejects(d.start({ text: 'Une commande libre', quick: 'arbitraire' }), status(400));
  await assert.rejects(d.start({ text: 'Un autre projet', projectId: 'inconnu' }), status(404));
});

test('Dot · arrêt par pause, réponse concurrente refusée, et séparation des discussions', async (t) => {
  const d = await instance(t, {
    providers: providers(
      async () => good,
      async ({ signal }) => {
        await delay(8000, null, { signal });
        return { text: 'Terminé' };
      },
    ),
  });
  const first = await d.start({ text: 'En attente', projectId });
  assert.equal(d.busy, true);
  assert.equal((await d.view('autre')).current, null);
  assert.equal((await d.view('autre')).busy, true);
  assert.throws(() => d.erase(projectId), status(400));
  await assert.rejects(d.start({ text: 'Encore' }), status(409));
  d.stop(randomUUID());
  assert.equal(d.busy, true);
  await d.configure({ paused: true });
  await d.wait();
  assert.equal(d.store.get(first.id).status, 'interrupted');
  await assert.rejects(d.start({ text: 'Pendant la pause' }), status(409));
  await d.configure({ paused: false });
  assert.equal((await send(d, { text: 'Après la pause', quick: 'help' })).status, 'done');
});

test('Dot · après arrêt brutal, aucune modification en attente ni mission inachevée n’est relancée', async () => {
  const dir = path.join(root, randomUUID());
  const db = await openStore(dir);
  const turn = { id: randomUUID(), text: 'test', projectId, status: 'running', private: true };
  db.commit((s) => {
    s.tasks.push(
      { id: 'a', modify: true, status: 'pending' },
      { id: 'b', status: 'running' },
      { id: 'c', status: 'pending' },
    );
  }, turn);
  db.close();
  const next = await openStore(dir);
  try {
    assert.equal(next.get(turn.id).status, 'interrupted');
    assert.deepEqual(
      next.state.tasks.map((t) => t.status),
      ['interrupted', 'interrupted', 'pending'],
    );
    assert.throws(() =>
      next.commit((s) => {
        s.tasks = [];
        throw new Error('Simuler une erreur');
      }),
    );
    assert.equal(next.state.tasks.length, 3);
  } finally {
    next.close();
  }
});

test('Dot · rappels ponctuels, pause, reprise manuelle, répétition et absence de doublon', async (t) => {
  let time = +monday;
  const now = () => new Date(time);
  const d = await instance(t, { now });
  const once = {
    kind: 'reminder',
    when: 'once',
    at: new Date(time + 60000).toISOString(),
    text: 'Lire le bilan',
  };
  const a = await d.addTask(once);
  assert.equal((await d.addTask(once)).duplicate, true);
  d.actionTask(a.id, 'pause');
  time += 60001;
  await d.tick();
  assert.equal(d.store.state.tasks[0].status, 'paused');
  d.actionTask(a.id, 'resume');
  await d.tick();
  await d.wait();
  assert.equal(d.store.state.tasks[0].status, 'done');
  assert.throws(() => d.actionTask(a.id, 'resume'), status(400));
  await d.tick();
  await d.wait();
  assert.equal((await d.view()).history.length, 1);
  assert.deepEqual((await d.view()).usage, {});
  await d.addTask({ kind: 'reminder', when: 'daily', clock: '10:00', text: 'Matin' });
  time = +new Date(2026, 11, 14, 10, 1);
  await d.tick();
  await d.wait();
  assert.equal(d.store.state.tasks[0].runs, 1);
  assert.equal(d.store.state.tasks[0].next, +new Date(2026, 11, 15, 10));
  assert.equal(
    nextTime({ when: 'weekly', weekday: 1, clock: '08:15' }, monday),
    +new Date(2026, 11, 21, 8, 15),
  );
  await assert.rejects(d.addTask(once), /à venir/);
});

test('Dot · budget des missions programmées, report limité puis reprise le lendemain', async (t) => {
  let time = +monday;
  const d = await instance(t, { now: () => new Date(time) });
  await d.configure({ autonomy: 1, maxAuto: 1 });
  for (const text of ['A', 'B'])
    await d.addTask({ text, kind: 'ask', when: 'once', at: new Date(time + 5000).toISOString() });
  time += 5001;
  await d.tick();
  await d.wait();
  await d.tick();
  const tasks = d.store.state.tasks;
  assert.equal(tasks[0].status, 'pending');
  assert.match(tasks[0].note, /Budget/);
  assert.equal(tasks[1].status, 'done');
  assert.equal(d.store.state.usage[dayKey(monday)].auto, 1);
  await send(d, { text: 'Question manuelle' });
  assert.equal(d.store.state.usage[dayKey(monday)].auto, 1);
  time += 86400000;
  await d.tick();
  await d.wait();
  assert.equal(d.store.state.tasks[0].status, 'done');
});

test('Dot · niveau projet, avis séparés et confirmation explicite, sans lancer les vrais logiciels', async (t) => {
  const calls = [];
  const d = await instance(t, {
    providers: providers(
      async () => game,
      async (args) => {
        calls.push([args.provider, args.messages]);
        return fake(args);
      },
    ),
  });
  const raw = { kind: 'panel', when: 'now', text: 'Comparer', projectId, confirm: true };
  await assert.rejects(d.addTask(raw), status(403));
  await d.configure({ autonomy: 2, project: { ...project, share: false } });
  await assert.rejects(d.addTask(raw), status(403));
  await d.configure({ project });
  await assert.rejects(d.addTask({ ...raw, confirm: false }), status(400));
  d.remember({ text: 'NE PAS TRANSMETTRE', private: true, projectId });
  await d.addTask(raw);
  await d.wait();
  assert.deepEqual(
    calls.map((x) => x[0]),
    ['agy', 'claude', 'codex'],
  );
  assert.doesNotMatch(JSON.stringify(calls), /NE PAS TRANSMETTRE/);
  assert.match(calls[2][1].at(-1).content, /Compare ces avis/);
  assert.equal(d.store.state.tasks[0].status, 'done');
  assert.match((await d.view(projectId)).history.at(-1).reply, /Synthèse/);
  assert.equal(d.store.state.usage[dayKey()].auto, 0);
  await d.configure({ mode: 'private' });
  await assert.rejects(d.addTask(raw), status(403));
});

test('Dot · dépendances d’un seul projet, retrait du parent, contrôle GPU et autorisations revérifiées', async () => {
  const s = settingsPatch({ autonomy: 4, project }, DEFAULTS, projects);
  const parent = { id: 'a', projectId, private: true, status: 'pending', runs: 0 };
  const state = { settings: s, tasks: [parent] };
  const raw = { text: 'Après le bilan', kind: 'reminder', when: 'after', after: parent.id, projectId };
  const child = await makeTask(raw, state, monday);
  assert.equal(child.private, true);
  assert.equal(await condition(child, state, {}, monday), false);
  parent.status = 'done';
  assert.equal(await condition(child, state, {}, monday), true);
  await assert.rejects(makeTask({ ...raw, projectId: 'autre' }, state, monday), status(400));
  assert.throws(() => assertTask(child, { ...s, autonomy: 1 }, monday), status(403));
  state.tasks = [];
  await assert.rejects(condition(child, state, {}, monday), status(403));
  assert.equal(await condition({ ...child, when: 'gpu' }, state, { gpu: async () => game }, monday), false);
});

test('Dot · commande prédéfinie, empreinte, lecture sur dossier factice et refus des modifications différées', async (t) => {
  const file = path.join(dataDir, 'projets', projectId, 'actions.json');
  const code = path.join(projects[0].path, 'essai.mjs');
  await fs.writeFile(code, "console.log('ACTION FICTIVE');");
  const action = { id: 'lire', label: 'Lire', file: 'essai.mjs', type: 'node', effet: 'lecture', args: [] };
  const write = async (arg) =>
    fs.writeFile(
      file,
      JSON.stringify({
        actions: [
          { ...action, args: [arg] },
          { ...action, id: 'changer', effet: 'modifie' },
        ],
      }),
    );
  await write('a');
  const [read, modify] = await projectActions(projects[0]);
  let time = +monday;
  const d = await instance(t, { now: () => new Date(time) });
  await d.configure({ autonomy: 3, project: { ...project, actions: ['lire', 'changer'] } });
  const raw = {
    text: 'Test de lecture',
    kind: 'action',
    when: 'now',
    projectId,
    confirm: true,
    actionId: read.id,
    hash: read.hash,
  };
  await assert.rejects(d.addTask({ ...raw, hash: 'ancien' }), status(400));
  await assert.rejects(d.addTask({ ...raw, confirm: false }), status(400));
  await assert.rejects(
    d.addTask({ ...raw, actionId: modify.id, hash: modify.hash, when: 'daily', clock: '08:00' }),
    /accord immédiat/,
  );
  await d.addTask(raw);
  await d.wait();
  assert.equal(d.store.state.tasks[0].status, 'done', d.store.state.tasks[0].note);
  const result = (await d.view(projectId)).history.at(-1);
  assert.match(result.reply, /ACTION FICTIVE/);
  assert.equal(result.private, true);
  await d.addTask({ ...raw, when: 'once', at: new Date(time + 60000).toISOString() });
  await write('b');
  time += 60001;
  await d.tick();
  await d.wait();
  assert.equal(d.store.state.tasks[0].status, 'error');
  assert.match(d.store.state.tasks[0].note, /changé/);
});

async function listening(t, server) {
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(async () => {
    const end = once(server, 'close');
    server.close();
    server.closeAllConnections();
    await end;
  });
  return 'http://127.0.0.1:' + server.address().port;
}

test('Dot · Ollama sur boucle locale, refus du cloud déguisé, contrôle VRAM tardif et fin sans saut de ligne', async (t) => {
  let remote = false,
    chats = 0;
  let received;
  const server = createServer(async (req, res) => {
    let buf = '';
    for await (const chunk of req) buf += chunk;
    const input = buf ? JSON.parse(buf) : null;
    const write = (value) => res.end(JSON.stringify(value));
    if (req.url === '/api/tags') return write({ models: [{ name: 'petit:9b', size: 6500000000 }] });
    if (req.url === '/api/show')
      return write({ details: { format: 'gguf' }, remote_host: remote ? 'externe' : undefined });
    if (req.url === '/api/chat') {
      received = input;
      chats++;
      res.write(JSON.stringify({ message: { content: 'Sal' } }) + '\n');
      return write({ message: { content: 'ut !' }, done: true, prompt_eval_count: 8, eval_count: 3 });
    }
    res.writeHead(404);
    res.end();
  });
  const old = process.env.NEXUS_OLLAMA_URL;
  process.env.NEXUS_OLLAMA_URL = await listening(t, server);
  t.after(() => {
    if (old === undefined) delete process.env.NEXUS_OLLAMA_URL;
    else process.env.NEXUS_OLLAMA_URL = old;
  });
  let gotSize;
  const parts = [];
  const opts = {
    id: randomUUID(),
    model: 'petit:9b',
    signal: AbortSignal.timeout(6000),
    remote: true,
    delta: (x) => parts.push(x),
    messages: [{ role: 'user', content: 'Exemple' }],
    checkGpu: async (size) => {
      gotSize = size;
      return { block: '' };
    },
  };
  const out = await localChat(opts);
  assert.deepEqual(out, { text: 'Salut !', tokens: 11 });
  assert.equal(received.keep_alive, 0);
  assert.equal(received.stream, true);
  assert.equal(gotSize, 6.5);
  assert.equal(parts.join(''), 'Salut !');
  assert.equal(localTextRunning(), false);
  await assert.rejects(localChat({ ...opts, checkGpu: async () => game }), status(409));
  remote = true;
  await assert.rejects(localChat(opts), status(403));
  assert.equal(chats, 1);
  assert.equal(localTextRunning(), false);
});

test('Dot · accès HTTP local, mobile opt-in, historique expurgé et révocation immédiate', async (t) => {
  const server = await createNexusServer({
    dotOptions: { voice: memoryVoice, providers: providers(async () => game) },
  });
  const base = await listening(t, server);
  const remote = { host: 'demo.ts.net', login: 'compte-test' };
  server.nexusRemote = remote;
  const fromPhone = {
    host: remote.host,
    'tailscale-user-login': remote.login,
    origin: 'https://demo.ts.net',
  };
  const query = (resource, body, headers = {}) =>
    new Promise((resolve, reject) => {
      const req = request(
        base + '/api/dot/' + resource,
        { method: body ? 'POST' : 'GET', headers: { 'content-type': 'application/json', ...headers } },
        (res) => {
          let text = '';
          res.setEncoding('utf8');
          res.on('data', (s) => {
            text += s;
          });
          res.once('end', () => resolve({ status: res.statusCode, data: JSON.parse(text) }));
        },
      );
      req.once('error', reject);
      req.end(body ? JSON.stringify(body) : undefined);
    });
  const phone = (path, body) => query(path, body, fromPhone);
  assert.equal((await phone('state')).status, 403);
  assert.equal((await query('state', null, { host: remote.host })).status, 403);
  assert.equal(
    (await query('settings', { patch: { remote: true } }, { origin: 'https://invalid.invalid' })).status,
    403,
  );
  assert.equal(
    (await query('settings', { patch: { remote: true } }, { 'content-type': 'text/plain' })).status,
    415,
  );
  assert.equal((await query('settings', { patch: { remote: true, style: 'Consigne interne' } })).status, 200);
  assert.equal((await phone('settings', { patch: { autonomy: 4 } })).status, 403);
  assert.equal((await phone('task', { kind: 'reminder', when: 'now', text: 'Non' })).status, 403);
  assert.equal((await phone('memory')).status, 404);
  for (const route of ['digests', 'references', 'samples', 'source?id=x']) {
    assert.equal((await phone(route)).status, 404, route);
  }
  assert.equal((await phone('memory-control', { op: 'remove-summaries' })).status, 403);
  assert.equal((await phone('message', { text: 'Non', referenceId: '1'.repeat(64) })).status, 403);
  assert.equal((await phone('message', { text: 'Non', mode: 'power' })).status, 403);
  assert.equal((await phone('message', { text: 'Non', threadId: 'xxx' })).status, 403);
  assert.equal((await phone('voice', { op: 'warm' })).status, 200);
  assert.equal((await query('message', { text: 'Texte local à protéger', quick: 'help' })).status, 200);
  assert.equal((await phone('message', { text: 'Téléphone' })).status, 200);
  const state = (await phone('state')).data;
  assert.equal(state.remote, true);
  assert.deepEqual(state.tasks, []);
  assert.deepEqual(state.memory, []);
  assert.equal(state.history.length, 1);
  assert.equal(state.history[0].text, 'Téléphone');
  assert.doesNotMatch(JSON.stringify(state), /Consigne interne|Texte local à protéger/);
  assert.equal((await phone('message', { text: 'Planning', quick: 'planning' })).status, 403);
  const brief = await phone('message', { text: 'Bilan', projectId, quick: 'brief' });
  assert.equal(brief.status, 200);
  assert.equal(brief.data.handled, true);
  assert.match(brief.data.reply, /désactivés/);
  assert.doesNotMatch(JSON.stringify(brief.data), /travaux en cours|CONTEXTE INTERNE/);
  assert.equal((await phone('state?project=' + projectId)).data.history.length, 0);
  assert.equal((await query('settings', { patch: { project: { ...project, private: true } } })).status, 200);
  assert.equal((await phone('state?project=' + projectId)).status, 403);
  assert.equal((await phone('message', { text: 'Non', projectId })).status, 403);
  assert.ok(!(await phone('state')).data.projects.some((p) => p.id === projectId));
  assert.equal((await query('settings', { patch: { mode: 'local' } })).status, 200);
  assert.equal((await phone('state')).status, 403);
  assert.equal((await phone('voice', { op: 'warm' })).status, 403);
  assert.equal((await query('voice', { op: 'warm' })).status, 200);
  assert.equal((await query('settings', { patch: { paused: true } })).status, 200);
  assert.equal((await query('voice', { op: 'warm' })).status, 409);
  assert.equal((await query('message', { text: 'bloqué' })).status, 409);
  assert.equal((await query('erase', { projectId: '' })).status, 404);
});

test('Dot · les changements de droits interrompent la préparation avant tout envoi', async (t) => {
  let unlock;
  const pending = new Promise((resolve) => {
    unlock = resolve;
  });
  let started;
  const reached = new Promise((resolve) => {
    started = resolve;
  });
  let calls = 0;
  const d = await instance(t, {
    providers: providers(
      async () => {
        started();
        await pending;
        return game;
      },
      async (args) => {
        calls++;
        return fake(args);
      },
    ),
  });
  const job = d.start({ text: 'Avant de changer de mode' });
  await reached;
  await d.configure({ mode: 'private' });
  unlock();
  await assert.rejects(job, status(409));
  assert.equal(calls, 0);
  assert.equal(d.busy, false);
  assert.equal((await d.view()).history.length, 0);
});

test('Dot · le CPU n’évince ni le GPU disponible ni Luna en jeu, et ne déclenche pas une mission reportée', () => {
  const ready = { ...game, cpuReady: true };
  const limited = { ...ready, quota: quotaGone.quota };
  assert.equal(decide({ ...DEFAULTS, mode: 'auto' }, { ...good, cpuReady: true }).provider, 'local');
  assert.equal(decide(DEFAULTS, { ...good, cpuReady: true }).provider, 'codex');
  assert.equal(decide(DEFAULTS, ready).provider, 'codex');
  assert.equal(decide({ ...DEFAULTS, profile: 'work' }, ready).provider, 'cpu');
  assert.equal(decide(DEFAULTS, limited).provider, 'cpu');
  assert.equal(decide(DEFAULTS, limited, { mode: 'cloud' }).provider, '');
  assert.equal(decide(DEFAULTS, limited, { auto: true }).provider, '');
  assert.equal(decide({ ...DEFAULTS, cpuBackup: false }, limited).provider, '');
  assert.equal(decide({ ...DEFAULTS, cpuBackup: false }, ready, { mode: 'cpu' }).provider, 'cpu');
  assert.equal(decide({ ...DEFAULTS, mode: 'cpu' }, ready, { mode: 'power' }).provider, 'cpu');
  assert.equal(decide(DEFAULTS, { ...ready, cpuReady: false }, { mode: 'cpu' }).provider, '');
  for (const mode of ['local', 'private']) {
    const route = decide({ ...DEFAULTS, mode }, ready);
    assert.equal(route.provider, 'cpu');
    assert.equal(route.private, true);
  }
  assert.equal(decide({ ...DEFAULTS, mode: 'local' }, ready, { auto: true }).provider, '');
});

test('Dot · le modèle CPU en mode confidentiel garde la mémoire locale sans nourrir un futur tour GPT', async (t) => {
  const calls = [];
  const d = await instance(t, {
    providers: providers(
      async () => ({ ...game, cpuReady: true }),
      async (args) => {
        calls.push([args.provider, JSON.stringify(args.messages)]);
        return fake(args);
      },
    ),
  });
  d.remember({ text: 'SECRET_CPU' });
  await d.configure({ mode: 'private' });
  const answer = await send(d, { text: 'privé_CPU', voice: true });
  assert.equal(answer.status, 'done');
  assert.equal(answer.private, true);
  assert.equal(calls[0][0], 'cpu');
  assert.match(calls[0][1], /SECRET_CPU/);
  await d.configure({ mode: 'auto' });
  await send(d, { text: 'Question ordinaire' });
  assert.equal(calls[1][0], 'codex');
  assert.doesNotMatch(calls[1][1], /SECRET_CPU|privé_CPU/);
});

test('Dot · le résumé des alertes masque le texte privé et évite les doublons', async (t) => {
  const d = await instance(t);
  await d.addTask({ text: 'Rendez-vous privé', kind: 'reminder', when: 'now', private: true });
  await d.wait();
  const status = await d.status(false);
  assert.ok(status.notice.private);
  assert.doesNotMatch(JSON.stringify(status), /Rendez-vous/);
  assert.equal((await d.status(false, status.notice.id)).notice, undefined);
  await d.configure({ remote: true });
  assert.equal((await d.status(true)).notice, undefined);
  await d.configure({ profile: 'gaming' });
  assert.equal((await d.status(false)).quiet, true);
});

test('Dot · après une mission, transfert facultatif du résultat, portée et protection de dernière minute', async (t) => {
  const received = [];
  const d = await instance(t, {
    providers: providers(
      async () => good,
      async (args) => {
        received.push([args.provider, JSON.stringify(args.messages)]);
        return fake(args);
      },
    ),
  });
  await d.configure({ project, autonomy: 4 });
  const parent = await d.addTask({ text: 'Rendez-vous unique', kind: 'reminder', when: 'now', projectId });
  assert.ok(parent.turnId);
  assert.equal(parent.turnId, d.store.state.tasks.find((t) => t.id === parent.id).turnId);
  await d.wait();
  const next = { text: 'Prépare un avis', kind: 'ask', when: 'after', after: parent.id, projectId };
  await d.addTask(next);
  await d.tick();
  await d.wait();
  assert.doesNotMatch(received[0][1], /Rendez-vous unique/);
  await d.addTask({ ...next, useResult: true });
  await d.tick();
  await d.wait();
  assert.match(received[1][1], /Rendez-vous unique/);
  await assert.rejects(d.addTask({ ...next, projectId: 'autre', useResult: true }), status(400));
  await assert.rejects(d.addTask({ ...next, kind: 'action', useResult: true }), status(400));
  const privateParent = await d.addTask({
    text: 'Note privée',
    kind: 'reminder',
    when: 'now',
    projectId,
    private: true,
  });
  await d.wait();
  await assert.rejects(
    d.addTask({ ...next, after: privateParent.id, kind: 'codex', useResult: true, confirm: true }),
    status(403),
  );
  const delegate = { ...next, kind: 'codex', useResult: true, confirm: true };
  await d.addTask(delegate);
  await d.tick();
  await d.wait();
  assert.equal(received.length, 2);
  assert.equal(d.store.state.tasks[0].status, 'blocked');
  assert.match(d.store.state.tasks[0].note, /privé/);
});

test('Dot · la fin d’un fil T3 déclenche la mission même si le fil a été rangé', async (t) => {
  const { setT3TestHooks } = await import('../server/t3.mjs');
  const { activity, selectedThread } = await import('../server/dot/context.mjs');
  let ended = false;
  const runner = async (args) => {
    if (args[1] === 'list')
      return JSON.stringify(
        args[3] === projects[0].path
          ? [
              {
                threadId: 'thr-demo-1',
                title: 'Essai T3',
                status: ended ? 'idle' : 'running',
                settled: ended,
              },
              { threadId: 'thr-demo-2', title: 'Décision', status: 'idle', waitingForInput: true },
            ]
          : [],
      );
    if (args[1] === 'show')
      return JSON.stringify({
        thread: { status: 'running' },
        messages: [
          { role: 'system', text: 'CONTENU INTERNE' },
          ...Array.from({ length: 6 }, (_, i) => ({
            role: i % 2 ? 'user' : 'assistant',
            text: 'Texte ' + i,
          })),
        ],
      });
    throw new Error('appel non prévu');
  };
  setT3TestHooks({ ping: async () => true, runner });
  t.after(() => setT3TestHooks());
  const a = await activity(projectId, { force: true });
  assert.equal(a.waiting, 1);
  assert.equal(a.runs, 1);
  const excerpt = await selectedThread(projectId, 'thr-demo-1');
  assert.match(excerpt, /Texte 5/);
  assert.doesNotMatch(excerpt, /Texte 0|Texte 1|CONTENU INTERNE/);
  await assert.rejects(selectedThread('autre', 'thr-demo-1'), status(403));
  const state = { settings: DEFAULTS, tasks: [] };
  const task = await makeTask(
    { text: 'Terminé', projectId, kind: 'reminder', when: 'finish' },
    state,
    monday,
  );
  assert.equal(await condition(task, state, {}, monday), false);
  ended = true;
  await activity(projectId, { force: true });
  assert.equal(await condition(task, state, {}, monday), true);
  await assert.rejects(selectedThread(projectId, 'thr-demo-1'), status(403));
});

test('Dot · le pont T3 ne transmet F8 que pendant un appel de la page autorisée', async () => {
  const { runInNewContext } = await import('node:vm');
  const { pontScript } = await import('../server/t3-relais.mjs');
  const events = {},
    messages = [];
  const origin = 'http://127.0.0.1:7575';
  const window = {
    parent: { postMessage: (payload, target) => messages.push([payload, target]) },
    addEventListener: (name, fn) => {
      events[name] = fn;
    },
  };
  runInNewContext(pontScript([origin]), {
    window,
    location: { ancestorOrigins: [origin], pathname: '/' },
    setInterval: () => {},
  });
  messages.length = 0;
  const key = { key: 'F8', preventDefault() {} };
  events.keydown(key);
  assert.equal(messages.length, 0);
  const post = { origin, source: window.parent, data: { type: 'nexus-dot-appel', actif: true } };
  events.message({ ...post, origin: 'https://demo.invalid' });
  events.keydown(key);
  assert.equal(messages.length, 0);
  events.message(post);
  events.keydown(key);
  events.keydown({ ...key, repeat: true });
  events.keyup(key);
  assert.deepEqual(
    messages.map(([e, target]) => [e.type, e.appui, target]),
    [
      ['nexus-dot-f8', true, origin],
      ['nexus-dot-f8', false, origin],
    ],
  );
  events.message({ ...post, data: { type: 'nexus-dot-appel', actif: false } });
  events.keydown(key);
  assert.equal(messages.length, 2);
});
