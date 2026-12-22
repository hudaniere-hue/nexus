import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';
import { setTimeout as wait } from 'node:timers/promises';
import { parseThreads, phoneChat } from '../dot-hub/integration/nexus/phone.mjs';

const ID = '278ebd9f-d1aa-4fee-9552-b5a89ebde78d';
const PC = '11111111-d1aa-4fee-9552-b5a89ebde78d';
function bench(t, reply) {
  const dir = mkdtempSync(join(tmpdir(), 'dot-phone-'));
  const b = { starts: [], asked: [], children: [] };
  b.options = {
    file: join(dir, 'telephone.json'),
    threads: async () => [{ id: PC, titre: 'Vacances', date: '2026-12-22 10:00', status: 'idle' }],
    start: async (id) => {
      b.starts.push(id);
      const c = Object.assign(new EventEmitter(), { stdin: new PassThrough(), stdout: new PassThrough() });
      c.kill = () => c.emit('close');
      c.stdin.on('finish', () => c.emit('close'));
      const say = (m) => c.stdout.write(JSON.stringify(m) + '\n');
      say({ event: 'init', conversation_id: id || ID });
      c.stdin.on('data', (d) => {
        const text = JSON.parse(d).message.content;
        b.asked.push(text);
        reply(text, say, c);
      });
      b.children.push(c);
      return c;
    },
  };
  b.chat = phoneChat(b.options);
  b.until = async (fn) => {
    for (let i = 0; i < 200 && !fn(b.chat.state()); i++) await wait(5);
    return b.chat.state();
  };
  t.after(async () => {
    await b.chat.close();
    rmSync(dir, { recursive: true, force: true });
  });
  return b;
}
const ok = (text, say) =>
  say({ event: 'result', result: { status: 'SUCCESS', response: 'Réponse à ' + text } });
const key = (n) => 'message-' + n;

test('Téléphone · question, activité, réponse progressive, puis même processus et même fil', async (t) => {
  let finish;
  const b = bench(t, (text, say) => {
    say({
      step_update: {
        step_type: 'tool',
        state: 'ACTIVE',
        tool_info: { parameters: { ToolName: 'dot_bilan' } },
      },
    });
    finish = () => ok(text, say);
    if (text === 'deux')
      say({ step_update: { step_type: 'agent_response', state: 'ACTIVE', text_delta: 'Rép' } });
  });
  b.chat.send({ texte: ' un ', cle: key(1) });
  assert.match((await b.until((s) => /agents/.test(s.statut))).statut, /où en sont tes agents/);
  assert.throws(() => b.chat.send({ texte: 'trop tôt', cle: key(9) }), /répond déjà/);
  finish();
  let s = await b.until((x) => !x.occupe);
  assert.deepEqual(
    s.messages.map((m) => [m.de, m.texte]),
    [
      ['moi', 'un'],
      ['dot', 'Réponse à un'],
    ],
  );
  b.chat.send({ texte: 'deux', cle: key(2) });
  assert.equal((await b.until((x) => x.partiel)).partiel, 'Rép');
  finish();
  await b.until((x) => !x.occupe);
  assert.deepEqual(b.starts, ['']);
  assert.equal(JSON.parse(readFileSync(b.options.file)).id, ID);
  // Après un redémarrage, le fil reprend par son identifiant.
  const later = phoneChat(b.options);
  later.send({ texte: 'trois', cle: key(3) });
  await wait(30);
  finish();
  await wait(30);
  assert.equal(b.starts.at(-1), ID);
  await later.close();
});

test('Téléphone · même demande renvoyée par le réseau traitée une seule fois', async (t) => {
  const b = bench(t, ok);
  b.chat.send({ texte: 'rappel', cle: key(1) });
  b.chat.send({ texte: 'rappel', cle: key(1) });
  await b.until((s) => !s.occupe);
  b.chat.send({ texte: 'rappel', cle: key(1) });
  await wait(20);
  assert.deepEqual(b.asked, ['rappel']);
  for (const bad of [{}, { texte: '', cle: key(2) }, { texte: 'x' }, { texte: 'x'.repeat(4001), cle: key(2) }])
    assert.throws(() => b.chat.send(bad));
});

test('Téléphone · coupure, arrêt et erreur signalés, jamais rejoués', async (t) => {
  let mode = 'mort';
  const b = bench(t, (text, say, c) => {
    if (mode === 'mort') c.emit('close');
    if (mode === 'refus') say({ result: { status: 'ERROR', response: '' } });
  });
  for (const [i, m] of ['mort', 'refus', 'muet'].entries()) {
    mode = m;
    b.chat.send({ texte: m, cle: key(i) });
    if (m === 'muet') {
      await wait(20);
      assert.equal((await b.chat.stop()).arrete, true);
    }
    const s = await b.until((x) => !x.occupe);
    assert.equal(s.messages.at(-1).fini, 'interrompu', m);
  }
  await wait(30);
  assert.deepEqual(b.asked, ['mort', 'refus', 'muet']);
  assert.equal(b.starts.length, 3);
});

test('Téléphone · arrêt pendant le démarrage, aucune question envoyée ensuite', async (t) => {
  const b = bench(t, ok);
  const start = b.options.start;
  b.options.start = async (id) => {
    await wait(40);
    return start(id);
  };
  const chat = phoneChat(b.options);
  chat.send({ texte: 'trop vite', cle: key(1) });
  await wait(5);
  await chat.stop();
  assert.equal(chat.state().occupe, false);
  assert.equal(chat.state().messages.at(-1).fini, 'interrompu');
  await wait(60);
  assert.deepEqual(b.asked, []);
  chat.send({ texte: 'encore', cle: key(2) });
  for (let i = 0; i < 60 && chat.state().occupe; i++) await wait(5);
  assert.deepEqual(b.asked, ['encore']);
  await chat.close();
});

test('Téléphone · le Mac demande le fil pendant une réponse : rendu dès la fin, processus coupé après une panne', async (t) => {
  let finish;
  const b = bench(t, (text, say) => (finish = () => ok(text, say)));
  b.chat.send({ texte: 'long', cle: key(1) });
  await b.until(() => finish);
  let closed = false;
  b.children[0].on('close', () => (closed = true));
  assert.equal(b.chat.release().occupe, true);
  assert.equal(closed, false);
  finish();
  await b.until((s) => !s.occupe);
  await wait(20);
  assert.equal(closed, true);
  assert.equal(b.chat.release().occupe, false);
});

test('Téléphone · un fil du Mac ne s’ouvre jamais des deux côtés', async (t) => {
  const b = bench(t, ok);
  assert.deepEqual(await b.chat.list({ hub: true }), { ouvertSurPc: true, fils: [] });
  await assert.rejects(b.chat.resume({ id: PC, hub: true }), /ouvert sur le Mac/);
  await assert.rejects(b.chat.resume({ id: ID }), /plus disponible/);
  await b.chat.resume({ id: PC });
  assert.equal(b.chat.state({ hub: true }).ouvertSurPc, true);
  assert.throws(() => b.chat.send({ texte: 'x', cle: key(1), hub: true }), /ouvert sur le Mac/);
  b.chat.send({ texte: 'suite', cle: key(1) });
  await b.until((s) => !s.occupe);
  assert.deepEqual(b.starts, [PC]);
  let closed = false;
  b.children[0].on('close', () => (closed = true));
  b.chat.release();
  await wait(10);
  assert.equal(closed, true, 'le Mac peut reprendre la main');
  b.chat.fresh();
  b.chat.send({ texte: 'neuf', cle: key(2), hub: true });
  await b.until((s) => !s.occupe);
  assert.equal(b.starts.at(-1), '');
});

test('Téléphone · liste des fils lue sans confondre les colonnes', () => {
  const text = `Saved conversations: 2 (total 1.2 MB)

ID                                    SIZE      MODIFIED          STATUS  TITLE
${ID}  640.0 KB  2026-12-22 13:15  idle    Mon mot  du jour
${PC}  12.0 MB  2026-12-22 14:15  running  Voyage
n'importe quoi`;
  assert.deepEqual(
    parseThreads(text).map((x) => [x.id, x.status, x.titre]),
    [
      [PC, 'running', 'Voyage'],
      [ID, 'idle', 'Mon mot du jour'],
    ],
  );
});
