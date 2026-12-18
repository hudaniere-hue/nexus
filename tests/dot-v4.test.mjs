import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID, randomBytes, createECDH } from 'node:crypto';
import { fixture, project, id } from './dot-fixture.mjs';
import { event } from '../server/dot/store.mjs';
import { subscription } from '../server/dot/push.mjs';
import { commandIntent } from '../public/js/dot/commands.mjs';

test('V4 · recherche par sens limitée au projet, aux souvenirs globaux et aux extraits autorisés', async (t) => {
  let sent;
  const h = await fixture(t, {
    semantic: {
      ready: () => true,
      rank: async (q, values) => {
        sent = values;
        return values.map((value) => (value.includes('vélo') ? 0.76 : 0.03));
      },
    },
  });
  h.d.remember({ text: 'Réparer mon vélo', projectId: id });
  h.d.remember({ text: 'Changer de banque', projectId: 'autre' });
  h.d.remember({ text: 'Plantes du salon' });
  h.d.remember({ text: 'Expiré', expires: '2000-01-01' });
  await h.ask('Les pneus de mon vélo sont usés.', { projectId: id, private: true });
  const request = { query: 'bicyclette', projectId: id };
  const r = await h.d.search(request);
  assert.equal(r.semantic, true);
  assert.equal(r.results.length, 2);
  assert(sent.includes('Plantes du salon'));
  assert(!sent.includes('Changer de banque'));
  assert(!sent.includes('Expiré'));
  assert(r.results.every((x) => x.private));
  assert.equal((await h.d.search({ ...request, include: false })).results.length, 1);
  assert.equal((await h.d.search({ ...request, projectId: 'autre' })).results.length, 0);
  await h.d.configure({ memory: false });
  await assert.rejects(h.d.search(request));
  assert.equal(commandIntent('Cherche dans mes souvenirs les rendez-vous de mardi').type, 'semantic');
});
test('V4 · retrait pendant une recherche et repli par mots hors ligne', async (t) => {
  const h = await fixture(t, {
    semantic: {
      ready: () => true,
      rank: async () => {
        h.d.forget(note.id);
        throw Error('interruption');
      },
    },
  });
  const note = h.d.remember({ text: 'Avion rouge' });
  h.d.remember({ text: 'Un avion bleu' });
  const r = await h.d.search({ query: 'avion' });
  assert.equal(r.results.length, 1);
  assert.equal(r.results[0].text, 'Un avion bleu');
  assert(!r.semantic);
});
test('V4 · calendrier et courrier restent hors de l’historique, du stockage et des modèles', async (t) => {
  const h = await fixture(t, {
    sources: {
      files: async ({ kind }) => ({
        items: [
          {
            title: 'Élément COURRIER_SECRET ' + kind,
            at: '2026-12-18T12:15:00Z',
            from: 'Nom',
            body: 'CORPS_EXCLU',
            url: 'https://example.invalid',
          },
        ],
      }),
    },
  });
  await assert.rejects(h.d.readSource('agenda'));
  await assert.rejects(h.d.configure({ courrier: 'autre-chemin' }));
  await h.d.configure({ courrier: 'files', agenda: 'files', remote: true });
  const row = await h.d.readSource('courrier');
  assert.equal(row.items[0].from, 'Nom');
  assert.doesNotMatch(JSON.stringify(row), /CORPS_EXCLU|example.invalid/);
  const agenda = await h.d.readSource('agenda');
  assert.equal(agenda.items[0].from, undefined);
  await h.ask('Quels sont tes conseils ?');
  assert.doesNotMatch(h.last() + JSON.stringify(h.d.store.state), /COURRIER_SECRET/);
  assert.equal(commandIntent('Montre mes mails.').kind, 'courrier');
  assert.equal(commandIntent('Lis mon agenda.').kind, 'agenda');
});
const device = () => {
  const key = createECDH('prime256v1');
  key.generateKeys();
  return {
    endpoint: 'https://web.push.apple.com/' + randomUUID(),
    keys: { auth: randomBytes(16).toString('base64url'), p256dh: key.getPublicKey('base64url') },
  };
};
test('V4 · seuls des abonnements Web Push valides sur des hôtes précis sont acceptés', () => {
  const d = device();
  assert.deepEqual(subscription(d), d);
  for (const endpoint of [
    'http://web.push.apple.com/123456789',
    'https://web.push.apple.com.example.org/test',
    'https://localhost/t',
    'https://user@web.push.apple.com/test',
    'https://fcm.googleapis.com/api/test',
    'https://web.push.apple.com:9999/123456789',
    'https://127.0.0.1:4242/health',
    'https://web.push.apple.com/../../test',
    'https://web.push.apple.com/123456789?url=evil',
  ])
    assert.throws(() => subscription({ ...d, endpoint }));
  assert.throws(() =>
    subscription({ ...d, keys: { ...d.keys, p256dh: randomBytes(65).toString('base64url') } }),
  );
});
const alertOptions = { remote: true, pushEnabled: true, pushContact: 'compte@example.invalid' };
const mobile = async (t, status = 201) => {
  const calls = [],
    generated = [];
  const h = await fixture(t, {
    extensions: {
      ready: () => true,
      load: () => ({
        generateVAPIDKeys: () => ({ publicKey: 'PUBLIC', privateKey: 'PRIVE_SECRET' }),
        generateRequestDetails: (item, body, options) => {
          generated.push({ item, body, options });
          return { headers: {}, body: 'chiffré' };
        },
      }),
    },
    transport: async (url, params) => {
      calls.push({ url, params });
      return { ok: status === 201, status };
    },
  });
  const d = device();
  assert.throws(() => h.d.alerts.register({ op: 'add', device: d }, true));
  await assert.rejects(h.d.configure({ ...alertOptions, pushContact: '' }));
  await h.d.configure(alertOptions);
  h.d.alerts.register({ op: 'add', device: d }, true);
  h.d.alerts.register({ op: 'add', device: d }, true);
  const alert = async (priv = false, project = '') => {
    h.d.store.commit((state) => event(state, 'TEXTE_SECRET', project, 'task', priv));
    h.d.bus.emit('update');
    await h.d.alerts.wait();
  };
  return { h, d, generated, calls, alert };
};
test('V4 · Web Push générique et chiffré, respect des profils, suppression de la clé avec l’accès distant', async (t) => {
  const { h, d, alert, calls, generated } = await mobile(t);
  const local = await h.d.view();
  assert.equal(local.mobile.pushCount, 1);
  const remote = await h.d.view('', true);
  assert.equal(remote.mobile.pushKey, 'PUBLIC');
  assert.doesNotMatch(JSON.stringify(remote), /PRIVE_SECRET|example.invalid|push.apple/);
  assert.throws(() => h.d.alerts.register({ op: 'clear' }, true));
  await alert(true);
  assert.equal(calls.length, 0);
  await alert();
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, d.endpoint);
  assert.equal(calls[0].params.redirect, 'error');
  assert.equal(generated[0].body, '{"type":"dot"}');
  assert.equal(generated[0].options.contentEncoding, 'aes128gcm');
  h.d.bus.emit('update');
  await h.d.alerts.wait();
  assert.equal(calls.length, 1);
  await h.d.configure({ profile: 'night' });
  await alert();
  await h.d.configure({ profile: 'gaming' });
  await alert();
  await h.d.configure({ profile: 'auto', quietUntil: h.time + 60000 });
  await alert();
  assert.equal(calls.length, 1);
  h.time += 61000;
  h.resources.game = true;
  await alert();
  assert.equal(calls.length, 1);
  h.resources.game = false;
  await h.d.configure({ project: { ...project, private: true } });
  await alert(false, id);
  assert.equal(calls.length, 1);
  await h.d.configure({ remote: false });
  assert.equal(h.d.store.state.delivery, undefined);
  assert.equal(h.d.store.state.settings.pushContact, '');
});
test('V4 · un point de livraison expiré est retiré sans renvoi', async (t) => {
  const { h, alert, calls } = await mobile(t, 410);
  await alert();
  await alert();
  assert.equal(calls.length, 1);
  assert.equal((await h.d.view()).mobile.pushCount, 0);
});

test('V4 · une ouverture de pause ne déclenche aucun envoi avant la fin confirmée de la phrase', async () => {
  const { detector } = await import('../public/js/dot/voice.mjs');
  let probes = 0,
    recordings = [];
  const vad = detector(
    () => {},
    (a, p) => recordings.push({ size: a.length, candidate: p }),
    () => {},
    () => ++probes,
  );
  const speak = (n, x) => {
    for (let i = 0; i < n; i++) vad.frame(new Int16Array(320).fill(x), 'free', false, false, true);
  };
  speak(12, 6500);
  speak(10, 0);
  assert.equal(probes, 1);
  assert.equal(recordings.length, 0);
  speak(8, 6400);
  speak(28, 0);
  assert.equal(recordings.length, 1);
  assert.equal(recordings[0].candidate, null);
  speak(12, 7400);
  speak(27, 0);
  assert.equal(recordings.length, 1);
  speak(1, 0);
  assert.equal(recordings[1].candidate, 2);
  speak(12, 6500);
  speak(10, 0);
  vad.reset();
  speak(36, 0);
  assert.equal(recordings.length, 2);
  assert.equal(commandIntent('Je ne confirme pas la coordination.'), null);
  assert.equal(commandIntent('Ne confirme pas le plan.'), null);
});

test('V4 · conversation native, lecture progressive, annulation et refus des opérations distantes', async (t) => {
  const { companion } = await import('../server/dot/companion.mjs');
  let end;
  const h = await fixture(t, {
    answer: (args) =>
      new Promise((resolve) => {
        args.delta('La première phrase est terminée. Voici');
        end = () => resolve({ text: 'La première phrase est terminée. Voici la suite.' });
      }),
  });
  const call = (op, params = {}, remote = false) => companion(h.d, { op, ...params }, remote);
  await assert.rejects(call('status', {}, true));
  await h.d.configure({ remote: true });
  const info = await call('status', {}, true);
  assert.equal(info.version, 4);
  assert(!info.economy);
  assert(!info.settings && !info.history);
  await assert.rejects(call('engine', { mode: 'eco' }, true));
  assert.equal((await call('engine', { mode: 'eco' })).mode, 'eco');
  await call('engine', { mode: 'hybrid' });
  assert.match((await call('ask', { id: randomUUID(), text: 'Montre mes mails.' }, true)).reply, /sur le PC/);
  const turn = randomUUID();
  const ask = await call('ask', { id: turn, voice: true, text: 'Bonjour !' }, true);
  assert.equal(ask.id, turn);
  for (let n = 0; n < 100 && !end; n++) await new Promise((r) => setTimeout(r, 5));
  assert.equal((await call('poll', { id: turn }, true)).lead, 'La première phrase est terminée.');
  await assert.rejects(call('poll', { id: turn }));
  end();
  await h.d.wait();
  const done = await call('poll', { id: turn }, true);
  assert.equal(done.status, 'done');
  assert.deepEqual(done.tail, ['Voici la suite.']);
  assert((await call('ask', { id: turn, voice: true, text: 'Bonjour !' }, true)).duplicate);
  await h.d.configure({ remote: false });
  await assert.rejects(call('poll', { id: turn }, true));
});
test('V4 · arrêt du dialogue natif limité à sa demande en cours', async (t) => {
  const { companion } = await import('../server/dot/companion.mjs');
  const h = await fixture(t, {
    answer: (args) =>
      new Promise((resolve, reject) => {
        if (args.signal.aborted) reject(Error('arrêt'));
        else args.signal.addEventListener('abort', () => reject(Error('arrêt')), { once: true });
      }),
  });
  const id = randomUUID();
  await companion(h.d, { op: 'ask', id, text: 'Test interruption.' });
  await assert.rejects(companion(h.d, { op: 'stop', id: randomUUID() }));
  assert(h.d.busy);
  await companion(h.d, { op: 'stop', id });
  await h.d.wait();
  assert.equal((await companion(h.d, { op: 'poll', id })).status, 'interrupted');
});

test('V4 · iPhone ne reçoit que les horaires des prochains rappels généraux autorisés', async (t) => {
  const { companion } = await import('../server/dot/companion.mjs');
  const h = await fixture(t);
  await h.d.configure({ remote: true });
  const now = Date.now();
  const next = now + 3600000;
  const reminder = {
    kind: 'reminder',
    status: 'pending',
    projectId: '',
    private: false,
    when: 'once',
    text: 'Jamais sur l’écran verrouillé',
    next,
    id: randomUUID(),
  };
  h.d.store.commit((state) => {
    state.tasks = [
      reminder,
      ...[
        { kind: 'brief' },
        { private: true },
        { projectId: id },
        { status: 'done' },
        { next: now - 1000 },
        { next: now + 8 * 86400000 },
        { when: 'idle' },
      ].map((t) => ({ ...reminder, ...t, id: randomUUID() })),
    ];
  });
  const read = () => companion(h.d, { op: 'reminders' }, true);
  assert.deepEqual((await read()).reminders, [{ id: reminder.id, at: next }]);
  await h.d.configure({ profile: 'gaming' });
  assert.deepEqual((await read()).reminders, []);
  await h.d.configure({ profile: 'auto', quietUntil: next + 10000 });
  assert.deepEqual((await read()).reminders, []);
  await h.d.configure({ remote: false });
  await assert.rejects(read());
});
test('V4 · retirer l’accès pendant la transcription empêche la remise de la réponse', async (t) => {
  const { dotHost } = await import('../server/dot/http.mjs');
  const { root } = await import('./dot-fixture.mjs');
  const { join } = await import('node:path');
  const started = Promise.withResolvers(),
    ended = Promise.withResolvers();
  let requests = 0;
  const host = dotHost(
    {
      readBodyJson: (req) => req.body,
      sendJson: (res, status, data) => {
        res.status = status;
        res.data = data;
      },
    },
    {
      dataDir: join(root, randomUUID()),
      voice: {
        ready: () => true,
        close: () => {},
        request: async () => {
          requests++;
          started.resolve();
          await ended.promise;
          return { text: 'Réponse confidentielle' };
        },
      },
    },
  );
  t.after(() => host.close());
  const call = (op, body, res = {}, remote = false) =>
    host.handle(
      { method: 'POST', headers: { host: remote ? 'pc.tailnet.ts.net' : '127.0.0.1:4242' }, body },
      res,
      new URL('http://127.0.0.1:4242/api/dot/' + op),
    );
  await call('settings', { patch: { remote: true } });
  const r = {};
  const voice = call('voice', { op: 'listen' }, r, true);
  await started.promise;
  await call('settings', { patch: { remote: false } });
  ended.resolve();
  await assert.rejects(voice, { statusCode: 403 });
  assert.equal(r.data, undefined);
  await assert.rejects(call('voice', {}, r, true), { statusCode: 403 });
  await assert.rejects(call('coordinate', { op: 'design' }, r, true), { statusCode: 403 });
  assert.equal(requests, 1);
});
