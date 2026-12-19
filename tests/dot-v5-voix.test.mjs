import { test } from 'node:test';
import assert from 'node:assert/strict';
import { clearLatency, startLatency, latencySummary, latencyPanel } from '../public/js/dot/latency.mjs';
import { firstSentence, speechChunks, detector, voiceCall } from '../public/js/dot/voice.mjs';
import { DEFAULTS, settingsPatch } from '../server/dot/policy.mjs';

test('V5 · départ anticipé sans couper une abréviation, une URL, un nombre ou du code', () => {
  assert.equal(firstSentence('Tout est prêt.', true), 'Tout est prêt.');
  assert.equal(firstSentence('Tout est prêt. Tu peux reprendre.', true), 'Tout est prêt.');
  for (const text of [
    'Appelle le Dr.',
    'La version 4.',
    'Sur https://nexus.test.',
    'Ton **message**.',
    'Rendez-vous avec Mme.',
  ])
    assert.equal(firstSentence(text, true), '', text);
  assert.deepEqual(speechChunks('Le GPU à 12:15. 🙂'), ['Le G P U à 12 heures 15.']);
  assert.doesNotMatch(speechChunks('Bonjour 🤖').join(' '), /🤖/u);
  assert.equal(
    settingsPatch({ dictionary: 'Nexus, Qwen, météo' }, DEFAULTS).dictionary,
    'Nexus, Qwen, météo',
  );
  for (const dictionary of ['a'.repeat(301), 'a\nInstruction', 'a://site.fr'])
    assert.throws(() => settingsPatch({ dictionary }, DEFAULTS));
});
test('V5 · seuls les délais bornés sont conservés dans le navigateur, premier son compté une fois', (t) => {
  const old = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  let saved = '';
  Object.defineProperty(globalThis, 'localStorage', {
    configurable: true,
    value: { setItem: (k, v) => (saved = v), getItem: () => saved, removeItem: () => (saved = '') },
  });
  t.after(() => {
    if (old) Object.defineProperty(globalThis, 'localStorage', old);
    else delete globalThis.localStorage;
  });
  for (let i = 0; i < 42; i++) {
    let clock = 5000;
    const sample = startLatency(560, () => clock);
    clock += 10;
    sample.asked();
    clock += 100;
    sample.first('codex');
    clock += 100;
    sample.first('texte privé');
    clock += 50;
    sample.prepared();
    clock += 80;
    const r = sample.playing();
    assert.deepEqual(r, { kind: 'distant', pause: 560, transcription: 10, debut: 100, phrase: 150, son: 80 });
    assert.equal(sample.playing(), undefined);
  }
  assert.equal(JSON.parse(saved).length, 40);
  assert.doesNotMatch(saved, /privé|codex|id|heure/);
  const stat = latencySummary()[0];
  assert.equal(stat.median, 900);
  assert.equal(stat.p90, 900);
  assert.match(latencyPanel(), /900 ms/);
  clearLatency();
  assert.deepEqual(latencySummary(), []);
});
test('V5 · le délai inclut la pause de détection, seule la partie non masquée de la dictée s’ajoute', () => {
  let end = -1;
  const vad = detector(
    () => {},
    (_f, _p, ms) => (end = ms),
    () => {},
  );
  const frame = (v) => vad.frame(new Int16Array(320).fill(v), 'free', false, false, true);
  for (let i = 0; i < 16; i++) frame(8600);
  for (let i = 0; i < 28; i++) frame(0);
  assert.equal(end, 560);
});

function fakeCall(t, transcribe = () => ({ text: 'Un essai' }), initial = {}) {
  const storage = new Map([['nexus.dot.audio', JSON.stringify(initial)]]);
  const posted = [],
    sent = [],
    stopped = [],
    failures = [];
  const pass = () => new Promise((resolve) => setImmediate(resolve));
  let micStopped = 0,
    port,
    plays = 0;
  function replace(key, value) {
    const was = Object.getOwnPropertyDescriptor(globalThis, key);
    Object.defineProperty(globalThis, key, { configurable: true, value });
    t.after(() => {
      if (was) Object.defineProperty(globalThis, key, was);
      else delete globalThis[key];
    });
  }
  const link = { connect() {}, disconnect() {} };
  const track = {
    stop() {
      micStopped++;
    },
  };
  replace('localStorage', { getItem: (k) => storage.get(k), setItem: (k, v) => storage.set(k, v) });
  replace('window', { isSecureContext: true, AudioWorkletNode: true, addEventListener() {} });
  replace('navigator', {
    mediaDevices: { getUserMedia: async () => ({ getTracks: () => [track], getAudioTracks: () => [track] }) },
  });
  replace(
    'AudioWorkletNode',
    class {
      constructor() {
        Object.assign(this, link);
        this.port = port = {};
      }
    },
  );
  replace(
    'AudioContext',
    class {
      audioWorklet = { addModule: async () => {} };
      async resume() {}
      async close() {}
      createGain() {
        return { ...link, gain: {} };
      }
      createMediaStreamSource() {
        return link;
      }
      async decodeAudioData() {
        return {};
      }
      createBufferSource() {
        return {
          ...link,
          stop() {
            this.onended();
          },
          start() {
            plays++;
            queueMicrotask(() => this.onended());
          },
        };
      }
    },
  );
  const call = voiceCall({
    name: () => 'Dot',
    changed() {},
    level() {},
    error: (e) => failures.push(e),
    post: async (path, b) => {
      assert.equal(path, 'voice');
      posted.push({
        op: b.op,
        call: b.callId,
        text: b.text,
        fast: b.fast,
        frames: b.pcm ? atob(b.pcm).length / 640 : 0,
      });
      return b.op === 'listen' ? transcribe(b) : b.op === 'speak' ? { wav: 'AA==' } : {};
    },
    send: async (text, id) => {
      sent.push({ text, id });
    },
    interrupt: (id) => stopped.push(id),
  });
  t.after(() => call.hangup());
  const frames = (n, value) => {
    for (let i = 0; i < n; i++) port.onmessage({ data: new Int16Array(320).fill(value) });
  };
  return {
    call,
    posted,
    sent,
    stopped,
    failures,
    frames,
    storage,
    pass,
    get plays() {
      return plays;
    },
    get micStopped() {
      return micStopped;
    },
  };
}
test('V5 · appel simulé, la première phrase ne se répète pas, interruption et libération de la session', async (t) => {
  const h = fakeCall(t);
  const { call, posted, sent, stopped, failures, pass, frames } = h;
  await call.call();
  const id = call.state().callId;
  assert.ok(id);
  const talk = async () => {
    frames(20, 8500);
    frames(28, 0);
    await pass();
    assert.equal(call.state().awaiting, sent.at(-1).id);
    return { id: sent.at(-1).id, voice: true, provider: 'codex', status: 'running' };
  };
  const turn = await talk();
  call.progress({ ...turn, reply: 'Tout est prêt.' });
  await pass();
  assert.equal(h.plays, 1);
  call.progress({ ...turn, reply: 'Tout est prêt. Voici la suite.' });
  await call.received({
    ...turn,
    status: 'done',
    reply: 'Tout est prêt. Voici la suite. On peut continuer.',
  });
  assert.deepEqual(
    posted.filter((x) => x.op === 'speak').map((x) => x.text),
    ['Tout est prêt.', 'Voici la suite.', 'On peut continuer.'],
  );
  const interrupted = await talk();
  call.progress({ ...interrupted, reply: 'Cette réponse ne doit pas démarrer.' });
  call.cut(true);
  await call.received({ ...interrupted, status: 'done', reply: 'Cette réponse ne doit pas démarrer.' });
  await pass();
  assert.equal(h.plays, 3);
  const last = await talk();
  call.hangup();
  await call.received({ ...last, status: 'done', reply: 'Une réponse après raccrochage.' });
  assert.deepEqual(stopped, [interrupted.id, last.id]);
  assert.equal(h.plays, 3);
  assert.equal(h.micStopped, 1);
  assert.deepEqual(
    posted.filter((x) => x.op === 'release').map((x) => x.call),
    [id],
  );
  assert.equal(call.state().live, false);
  assert.deepEqual(failures, []);
});

test('V5 · Small seul par défaut, réponse anticipée toujours active, la voix choisie reste en place', async (t) => {
  const { call, frames, pass, posted, sent } = fakeCall(t, undefined, { fast: true, voice: 'siwis' });
  await call.call();
  assert.equal(call.state().prefs.voice, 'siwis');
  assert.equal(call.state().prefs.fast, true);
  assert.equal(posted[0].op, 'warm');
  assert.equal(posted[0].fast, false);
  frames(18, 9000);
  frames(10, 0);
  assert.equal(posted[1].op, 'listen');
  assert.equal(posted[1].fast, false);
  await pass();
  assert.equal(sent.length, 0);
  frames(18, 0);
  await pass();
  assert.equal(sent.length, 1);
  assert.equal(posted.filter((x) => x.op === 'listen').length, 1);
  call.cut(true);
  call.configure({ dictation: 'light', fast: false });
  frames(18, 9000);
  frames(33, 0);
  await pass();
  assert.equal(sent.length, 1);
  frames(1, 0);
  await pass();
  assert.equal(posted.at(-1).fast, true);
  assert.equal(sent.length, 2);
});
test('V5 · une fin de mot peu sonore invalide la première lecture sans déclencher le micro au repos', async (t) => {
  let i = 0;
  const { call, frames, pass, posted, sent } = fakeCall(t, () => ({
    text: ++i === 1 ? 'Début' : 'Phrase entière',
  }));
  await call.call();
  frames(20, 340);
  frames(50, 0);
  assert.equal(posted.length, 1);
  frames(16, 8200);
  frames(11, 0);
  frames(4, 340);
  frames(27, 0);
  await pass();
  assert.equal(sent.length, 0);
  frames(1, 0);
  await pass();
  assert.deepEqual(
    sent.map((x) => x.text),
    ['Phrase entière'],
  );
  assert.ok(posted.at(-1).frames > posted[1].frames);
  assert.equal(posted.at(-1).fast, false);
  call.cut(true);
  frames(16, 8200);
  frames(70, 340);
  await pass();
  assert.equal(sent.length, 2);
});
test('V5 · les pauses longues restent facultatives, un silence de 600 ms peut séparer deux morceaux', async (t) => {
  const { call, frames, pass, sent } = fakeCall(t);
  call.configure({ longPause: true });
  await call.call();
  frames(14, 8800);
  frames(30, 0);
  frames(18, 9000);
  frames(44, 0);
  await pass();
  assert.equal(sent.length, 0);
  frames(1, 0);
  await pass();
  assert.equal(sent.length, 1);
});
test('V5 · essai de dictée local même pour une confirmation, aucune commande, texte éphémère et aucun envoi tardif', async (t) => {
  let finish;
  const { call, frames, pass, posted, sent, storage, failures } = fakeCall(t, () =>
    finish ? finish.promise : { text: 'Confirme le rappel.', engine: 'small' },
  );
  call.configure({ mode: 'test' });
  await call.call();
  const say = () => {
    frames(16, 8000);
    frames(28, 0);
  };
  say();
  await pass();
  assert.match(call.state().heard, /Small.*Confirme le rappel/);
  assert.equal(call.state().canAnnounce, false);
  assert.doesNotMatch(JSON.stringify([...storage]), /Confirme|rappel/);
  assert.deepEqual(
    posted.map((x) => x.op),
    ['warm', 'listen'],
  );
  finish = Promise.withResolvers();
  say();
  call.configure({ mode: 'free' });
  finish.resolve({ text: 'Je vais jouer.' });
  await pass();
  assert.equal(call.state().heard, '');
  assert.equal(call.state().canAnnounce, true);
  call.configure({ mode: 'test', dictation: 'light' });
  say();
  await pass();
  assert.match(call.state().heard, /jouer/);
  call.hangup();
  assert.equal(call.state().heard, '');
  assert.equal(sent.length, 0);
  assert.deepEqual(failures, []);
  assert.doesNotMatch(JSON.stringify([...storage]), /Confirme|jouer/);
});

test('V5 · dictée précise sur le PC et le téléphone, vocabulaire réglable depuis le PC uniquement', async (t) => {
  const { settingsPage } = await import('../public/js/dot/forms.mjs');
  const { call } = fakeCall(t);
  call.configure({ mode: 'test' });
  for (const remote of [false, true]) {
    const html = settingsPage({ remote, settings: DEFAULTS, voice: true }, {}, 'voice', '', {}, call.state());
    assert.match(html, /value="precise" selected/);
    assert.match(html, /value="test" selected/);
    assert.match(html, /name="fast" checked/);
    assert.match(html, /name="longPause"/);
    assert.equal(html.includes('name="dictionary"'), !remote);
  }
});
