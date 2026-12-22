import test from 'node:test';
import assert from 'node:assert/strict';
import { projects, responder, tools } from '../dot-hub/integration/nexus/personal.mjs';

function dot(reply) {
  const calls = [];
  const reader = projects({
    fetcher: async (url, opts) => {
      if (url.endsWith('/state'))
        return Response.json({
          projects: [
            { id: 'p1', name: 'DOT — Assistant personnel' },
            { id: 'p2', name: 'HORIZON — Atelier' },
            { id: 'p3', name: 'HORIZON — Site Web' },
          ],
        });
      calls.push([
        opts.method,
        url.replace('http://127.0.0.1:4242/api/', ''),
        opts.body && JSON.parse(opts.body),
      ]);
      assert.equal(opts.redirect, 'error');
      return reply(url, opts);
    },
  });
  const respond = responder({ style: () => ({}) }, Object.assign(reader, { canView: true, canSearch: true }));
  const send = (method, params) => respond({ jsonrpc: '2.0', id: 1, method, params });
  return {
    calls,
    start: () => send('initialize', {}).catch(() => {}),
    call: async (name, args = {}) => {
      const { result } = await send('tools/call', { name, arguments: args });
      return { error: result.isError, text: result.content[0].text };
    },
  };
}

test('Dot · suivis, rappels, présence et bilan passent par le veilleur de NEXUS', async () => {
  const d = dot(() => Response.json({ cree: true }));
  await d.start();
  await d.call('dot_suivre', { quand: 'termine', agent: 'codex', projet: 'p1', condition: 'tests_en_echec' });
  await d.call('dot_rappeler', { texte: 'Four', dans_minutes: '20' });
  await d.call('dot_rappeler', { texte: 'Clés', au_retour: 'oui' });
  await d.call('dot_presence', { mode: 'absent' });
  await d.call('dot_bilan', { depuis: '24h' });
  await d.call('dot_suivis');
  await d.call('dot_annuler_suivi', { id: '0123abcd' });
  assert.deepEqual(d.calls, [
    [
      'POST',
      'veilleur/suivre',
      { quand: 'termine', agent: 'codex', projet: 'p1', condition: 'tests_en_echec' },
    ],
    ['POST', 'veilleur/rappeler', { texte: 'Four', dansMinutes: '20', auRetour: false, bilan: false }],
    ['POST', 'veilleur/rappeler', { texte: 'Clés', auRetour: true, bilan: false }],
    ['POST', 'veilleur/presence', { mode: 'absent' }],
    ['GET', 'veilleur/bilan?depuis=24h', undefined],
    ['GET', 'veilleur/etat', undefined],
    ['POST', 'veilleur/annuler', { id: '0123abcd' }],
  ]);
});

test('Dot · nom de projet accepté, jamais deviné entre deux', async () => {
  const d = dot(() => Response.json({ cree: true }));
  await d.start();
  for (const projet of ['p1', 'Dot', 'le projet DOT', 'assistant personnel'])
    await d.call('dot_suivre', { quand: 'attend', projet });
  await d.call('dot_suivre', { quand: 'attend', projet: 'site horizon' });
  assert.deepEqual(
    d.calls.map((c) => c[2].projet),
    ['p1', 'p1', 'p1', 'p1', 'p3'],
  );
  assert.match((await d.call('dot_suivre', { quand: 'attend', projet: 'Horizon' })).text, /Plusieurs projets/);
  assert.match((await d.call('dot_suivre', { quand: 'attend', projet: 'Lune' })).text, /Projet inconnu/);
  assert.equal(d.calls.length, 5);
});

test('Dot · le retour apporte le bilan, même si celui-ci échoue', async () => {
  let fails = false;
  const d = dot((url) =>
    url.includes('/bilan')
      ? fails
        ? Response.json({ error: 'non' }, { status: 503 })
        : Response.json({ priorites: ['Claude attend.'] })
      : Response.json({ presence: 'maison', retour: true }),
  );
  await d.start();
  assert.match((await d.call('dot_presence', { mode: 'maison' })).text, /Claude attend/);
  fails = true;
  const x = await d.call('dot_presence', { mode: 'maison' });
  assert.equal(x.error, undefined);
  assert.match(x.text, /Bilan indisponible/);
});

test('Dot · arguments hors liste refusés avant tout appel', async () => {
  const d = dot(() => Response.json({}));
  await d.start();
  for (const [name, args] of [
    ['dot_suivre', {}],
    ['dot_suivre', { quand: 'toujours' }],
    ['dot_suivre', { quand: 'termine', ref: '../x' }],
    ['dot_rappeler', { texte: 'x', le: 'demain' }],
    ['dot_presence', { mode: 'pause' }],
    ['dot_annuler_suivi', { id: '*' }],
    ['dot_bilan', { depuis: '24h&x=1' }],
  ])
    assert.equal((await d.call(name, args)).error, true, name);
  assert.equal(d.calls.length, 0);
});

test('Dot · extraits filtrés, refus expliqués, veilleur absent ou muet annoncé', async () => {
  let reply = () =>
    Response.json({ termines: { total: 1, liste: [{ extrait: 'Voir photo.png token=abcdef123456' }] } });
  const d = dot(() => reply());
  await d.start();
  const ok = await d.call('dot_bilan');
  assert.doesNotMatch(ok.text, /photo\.png|abcdef123456/);
  assert.equal(JSON.parse(ok.text).termines.total, 1);
  reply = () => Response.json({ error: 'Aucun travail en cours ne correspond.' }, { status: 404 });
  assert.match((await d.call('dot_suivre', { quand: 'termine' })).text, /Aucun travail en cours/);
  reply = () => Response.json({ error: 'Route API inconnue : /api/veilleur/etat' }, { status: 404 });
  assert.match((await d.call('dot_suivis')).text, /pas encore installé/);
  reply = () => {
    throw Error('ECONNREFUSED');
  };
  const off = await d.call('dot_rappeler', { texte: 'x', dans_minutes: '5' });
  assert.equal(off.error, true);
  assert.match(off.text, /Rien n’a été enregistré/);
});

test('Dot · consignes des outils : accord avant un suivi, heure du PC avant une date', () => {
  const text = (name) => tools.find((t) => t.name === name).description;
  assert.match(text('dot_suivre'), /reformulé le suivi et reçu son accord/);
  assert.match(text('dot_rappeler'), /dot_suivis/);
  assert.equal(tools.find((t) => t.name === 'dot_bilan').annotations.readOnlyHint, true);
});
