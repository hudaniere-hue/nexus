import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { PassThrough, Writable } from 'node:stream';
import { setTimeout as wait } from 'node:timers/promises';
import { codexChat, voiceProcess } from '../server/dot/codex.mjs';

function simulated(t, options) {
  const pool = voiceProcess(options);
  t.after(() => pool.clear());
  const state = {
    processes: 0,
    turns: 0,
    used: 10,
    thread: 0,
    type: 'chatgpt',
    unsub: 'unsubscribed',
    log: [],
    events: [],
  };
  const launch = (_exe, args, opts) => {
    assert.ok(args.includes('app-server'));
    assert.equal(opts.windowsHide, true);
    state.processes++;
    const out = new PassThrough();
    const child = new EventEmitter();
    child.stdout = out;
    function send(o) {
      out.write(JSON.stringify(o) + '\n');
    }
    child.stdin = new Writable({
      write(data, _encoding, done) {
        const { id, method, params, error } = JSON.parse(data);
        done();
        queueMicrotask(() => {
          state.log.push(method || 'reject');
          const result = (result) => send({ id, result });
          if (!method) {
            assert.equal(error.code, -32601);
            return;
          }
          if (method === 'initialized') return;
          if (method === 'initialize') return result({});
          if (method === 'account/read') return result({ account: { type: state.type } });
          if (method === 'account/rateLimits/read')
            return result({ rateLimits: { primary: { windowDurationMins: 300, usedPercent: state.used } } });
          if (method === 'model/list')
            return result({
              data: ['gpt-6-luna', 'gpt-6.3-astra'].map((model) => ({
                model,
                supportedReasoningEfforts: [{ reasoningEffort: 'low' }],
              })),
            });
          if (method === 'thread/start') {
            assert.equal(params.ephemeral, true);
            assert.equal(params.approvalPolicy, 'never');
            assert.equal(params.sandbox, 'read-only');
            return result({
              thread: { id: 'f' + ++state.thread },
              model: params.model,
              modelProvider: 'openai',
              sandbox: { type: 'readOnly', networkAccess: !!state.network },
            });
          }
          if (method === 'thread/unsubscribe') return result({ status: state.unsub });
          assert.equal(method, 'turn/start');
          state.turns++;
          result({});
          const threadId = params.threadId;
          const note = (method, p) => send({ method, params: { threadId, ...p } });
          note('item/agentMessage/delta', { threadId: 'f0', delta: 'ancien texte' });
          note('turn/completed', { threadId: 'f0', turn: { status: 'failed' } });
          if (state.abort) return state.abort.abort();
          if (state.tool) return note('item/started', { item: { type: 'commandExecution' } });
          send({ method: 'outil', id: 900, params: { threadId } });
          note('item/agentMessage/delta', { delta: 'Bonjour ' + threadId });
          note('turn/completed', { turn: { status: 'completed' } });
        });
      },
      final(done) {
        child.emit('close');
        done();
      },
    });
    return child;
  };
  const ask = (key = 'general', options = {}) =>
    codexChat({
      model: 'gpt-6-luna',
      effort: 'low',
      launch,
      messages: [
        { role: 'system', content: 'Français' },
        { role: 'user', content: 'Coucou' },
      ],
      delta: (s) => state.events.push(s),
      voiceSession: { pool, key, callId: 'a', remote: false },
      ...options,
    });
  return { ask, state, pool };
}

test('Appel V5 · même processus, nouveau fil et mêmes contrôles pour chaque réponse', async (t) => {
  const { state, ask, pool } = simulated(t);
  assert.equal((await ask()).text, 'Bonjour f1');
  pool.clear('autre', false);
  pool.clear('a', true);
  assert.equal((await ask()).text, 'Bonjour f2');
  assert.equal(state.processes, 1);
  assert.deepEqual(state.events, ['Bonjour f1', 'Bonjour f2']);
  for (const name of [
    'account/read',
    'account/rateLimits/read',
    'model/list',
    'thread/start',
    'thread/unsubscribe',
    'reject',
  ]) {
    assert.equal(state.log.filter((s) => s === name).length, 2, name);
  }
  await ask('projet');
  assert.equal(state.processes, 2);
  pool.clear('a', false);
  await ask('projet');
  assert.equal(state.processes, 3);
  state.used = 85;
  await assert.rejects(ask('projet'), /Seuil Codex/);
  assert.equal(state.turns, 4);
  state.type = 'apiKey';
  await assert.rejects(ask('projet'), /ChatGPT/);
  assert.equal(state.turns, 4);
});

test('Appel V5 · limite de tours, inactivité, client ancien et modèle spécial', async (t) => {
  const { state, ask } = simulated(t, { idleMs: 80, maxTurns: 2 });
  await ask();
  await ask();
  await ask();
  assert.equal(state.processes, 2);
  await wait(120);
  state.unsub = 'unknown';
  await ask();
  await ask();
  assert.equal(state.processes, 4);
  await ask('', { voiceSession: null });
  await ask('astra', { model: 'gpt-6.3-astra' });
  await ask('astra', { model: 'gpt-6.3-astra' });
  assert.equal(state.processes, 7);
});
test('Appel V5 · interruption, outil ou environnement modifié invalident la connexion sans rejouer le tour', async (t) => {
  const { state, ask } = simulated(t);
  await ask();
  state.abort = new AbortController();
  await assert.rejects(ask('general', { signal: state.abort.signal }), /interrompue/);
  state.abort = null;
  state.tool = true;
  await assert.rejects(ask(), /outil/);
  state.tool = false;
  state.network = true;
  await assert.rejects(ask(), /Environnement/);
  assert.equal(state.processes, 3);
  assert.equal(state.turns, 3);
  assert.deepEqual(state.events, ['Bonjour f1']);
});
