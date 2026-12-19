// Boucle locale et Tailscale simulés. Les requêtes aboutissent à des moteurs factices.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { request } from 'node:http';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { setTimeout as wait } from 'node:timers/promises';
import { createNexusServer } from '../server/index.mjs';
import { quota, project, id, monday } from './dot-fixture.mjs';

test('V5 · HTTP, consentement Astra PC et mobile, révocation, confidentialité, plafond', async (t) => {
  const calls = [],
    voice = [];
  const data = {
    configured: true,
    available: true,
    jobs: [],
    running: [],
    other: [],
    fils: [
      { projetId: id, id: '1', titre: 'TITRE PRIVÉ', attend: true, question: true, modele: 'claude' },
      { projetId: 'autre', id: '2', titre: 'Autre contenu', enCours: true },
    ],
  };
  const providers = {
    catalog: async () =>
      ['gpt-6-luna', 'gpt-6.3-astra'].map((name) => ({ name, efforts: ['low', 'medium', 'high'] })),
    resources: {
      read: async () => ({ game: false, quota: quota(), localReady: false, cpuReady: false }),
      activity: async () => data,
      gpu: async () => ({ game: false }),
    },
    sessionReply: async () => 'Le correctif privé est validé. Ce résultat est réservé au PC.',
    answer: async (req) => {
      calls.push(req);
      req.delta('Bonjour');
      return { text: 'Bonjour', tokens: 100 };
    },
  };
  const server = await createNexusServer({
    dotOptions: {
      providers,
      now: () => monday,
      voice: {
        ready: () => true,
        request: async (b) => {
          voice.push(b);
          return { ok: true };
        },
        close() {},
      },
    },
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(async () => {
    const stop = once(server, 'close');
    server.close();
    server.closeAllConnections();
    await stop;
  });
  const base = 'http://127.0.0.1:' + server.address().port;
  server.nexusRemote = { host: 'demo.ts.net', login: 'test' };
  const phone = { host: 'demo.ts.net', origin: 'https://demo.ts.net', 'tailscale-user-login': 'test' };
  const headers = { 'sec-fetch-site': 'same-origin', 'x-dot-consent': 'interactive' };
  const query = (path, body, extra = {}) =>
    new Promise((resolve, reject) => {
      const req = request(
        base + '/api/dot/' + path,
        {
          method: body ? 'POST' : 'GET',
          headers: { origin: base, 'content-type': 'application/json', ...extra },
        },
        (res) => {
          let text = '';
          res.setEncoding('utf8');
          res.on('data', (s) => (text += s));
          res.on('end', () => {
            try {
              resolve({ status: res.statusCode, data: JSON.parse(text) });
            } catch (e) {
              reject(e);
            }
          });
        },
      );
      req.once('error', reject);
      req.end(body ? JSON.stringify(body) : undefined);
    });
  const patch = async (patch) => {
    const r = await query('settings', { patch });
    assert.equal(r.status, 200, JSON.stringify(r.data));
  };
  await patch({ remote: true, dailyCloud: 2, dictionary: 'TermePC', style: 'INTERNE' });
  const ask = () => ({ text: 'Donne un second avis', astra: 'ask', client: randomUUID(), id: randomUUID() });
  const grant = (a, p, decision = 'astra') => ({
    ...a,
    authorization: { ticket: p.data.proposal.ticket, decision },
  });
  const a = ask();
  assert.equal((await query('message', a, headers)).status, 403);
  assert.equal((await query('astra', a)).status, 403);
  assert.equal((await query('astra', a, { ...headers, 'sec-fetch-site': 'cross-site' })).status, 403);
  assert.equal((await query('astra', a, { ...headers, ...phone })).status, 403);
  const cancel = await query('astra', a, headers);
  assert.equal(cancel.status, 200);
  assert.equal((await query('astra', grant(a, cancel, 'cancel'), headers)).status, 200);
  assert.equal((await query('astra', grant(a, cancel), headers)).status, 409);
  const p = await query('astra', a, headers);
  assert.ok(p.data.proposal);
  assert.deepEqual(calls, []);
  assert.equal((await query('astra', grant(a, p), headers)).status, 200);
  for (let i = 0; i < 30 && (await query('state')).data.busy; i++) await wait(5);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].model, 'gpt-6.3-astra');
  assert.equal(calls[0].messages.length, 2);
  assert.doesNotMatch(JSON.stringify(calls[0].messages), /INTERNE|TermePC|TITRE PRIVÉ/);
  const b = ask();
  await patch({
    mobileReports: true,
    mobileAstra: true,
    mobileProfiles: true,
    project: { ...project, readSessions: true, mobileSummary: true },
  });
  const mobile = { ...headers, ...phone };
  const q = await query('astra', b, mobile);
  assert.ok(q.data.proposal);
  assert.equal((await query('astra', grant(b, q), mobile)).status, 200);
  for (let i = 0; i < 30 && (await query('state')).data.busy; i++) await wait(5);
  assert.equal(calls.length, 2);
  const full = await query('astra', ask(), headers);
  assert.equal(full.status, 409);
  assert.match(full.data.error, /Plafond/);
  const pc = await query('board');
  assert.match(JSON.stringify(pc.data), /TITRE PRIVÉ/);
  const source = 'board-source?key=' + pc.data.report.cards[0].key;
  const found = await query(source);
  assert.equal(found.status, 200);
  assert.match(found.data.threadUrl, /^http:\/\/127\.0\.0\.1/);
  assert.equal(found.data.projectId, id);
  assert.equal((await query(source, null, phone)).status, 404);
  assert.equal((await query('board-source?key=../intrus')).status, 404);
  const remote = await query('board', null, phone);
  assert.match(JSON.stringify(remote.data), /Claude/);
  assert.doesNotMatch(
    JSON.stringify(remote.data),
    /TITRE PRIVÉ|Autre contenu|correctif privé|Interne|TermePC|autre/,
  );
  assert.equal((await query('voice', { op: 'listen', dictionary: 'forcé' }, phone)).status, 200);
  assert.equal(voice[0].dictionary, '');
  assert.equal((await query('voice', { op: 'listen', dictionary: 'forcé' })).status, 200);
  assert.equal(voice[1].dictionary, 'TermePC');
  await patch({ mobileReports: false, mobileProfiles: false, mobileAstra: false });
  assert.doesNotMatch(JSON.stringify((await query('board', null, phone)).data), /Claude|TITRE PRIVÉ/);
  assert.equal((await query('message', { text: 'Je suis au travail' }, phone)).status, 403);
  assert.equal(calls.length, 2);
});
