import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';

test('routes du veilleur · ce Mac seulement, commandes connues, aucun démarrage pendant les essais', async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'veilleur-http-'));
  process.env.NEXUS_DATA_DIR = dir;
  process.env.NEXUS_NO_DOT = '1';
  const { createNexusServer } = await import('../server/index.mjs');
  const server = await createNexusServer();
  await new Promise((ok) => server.listen(0, '127.0.0.1', ok));
  t.after(async () => {
    server.closeAllConnections();
    await new Promise((ok) => server.close(ok));
    await fs.rm(dir, { recursive: true, force: true }).catch(() => {});
  });
  const port = server.address().port;
  const appel = (methode, route, corps, entetes = {}) => new Promise((ok, non) => {
    const q = http.request({ host: '127.0.0.1', port, method: methode, path: '/api/veilleur/' + route, headers: { ...(corps ? { 'content-type': 'application/json' } : {}), ...entetes } }, (r) => {
      let s = '';
      r.on('data', (d) => (s += d)).on('end', () => ok({ code: r.statusCode, corps: JSON.parse(s) }));
    });
    q.on('error', non);
    q.end(corps && JSON.stringify(corps));
  });
  const { existsSync } = await import('node:fs');
  assert.equal(existsSync(path.join(dir, '.local', 'veilleur')), false, 'pas de relevé tout seul');
  const etat = await appel('GET', 'etat');
  assert.equal(etat.code, 200);
  assert.deepEqual(etat.corps.suivis, []);
  const r = await appel('POST', 'rappeler', { texte: 'Essai', dansMinutes: '30' });
  assert.equal(r.corps.cree, true);
  assert.equal((await appel('GET', 'etat')).corps.suivis.length, 1);
  assert.equal((await appel('POST', 'annuler', { id: r.corps.suivi.id })).code, 200);
  assert.equal((await appel('POST', 'rappeler', { texte: '' })).code, 400);
  assert.equal((await appel('POST', 'presence', { mode: 'constructor' })).code, 400);
  assert.equal((await appel('GET', 'suivre')).code, 404);
  assert.equal((await appel('POST', '__proto__', {})).code, 404);
  assert.equal((await appel('GET', 'etat', null, { 'x-forwarded-for': '1.2.3.4' })).code, 403);
  assert.equal((await appel('GET', 'bilan', null, { origin: 'https://exemple.net' })).code, 403);
  const vue = await appel('GET', 'mobile/etat', null, { 'x-forwarded-for': '1.2.3.4' });
  assert.equal(vue.code, 403, 'un relais inconnu ne passe pas');
  const faux = { host: 'pc.reseau.ts.net', 'tailscale-user-login': 'x@y.z' };
  assert.equal((await appel('GET', 'mobile/etat', null, faux)).code, 403, 'accès Tailscale non configuré');
  server.nexusRemote = { host: 'pc.reseau.ts.net', login: 'moi@y.z' };
  assert.equal((await appel('GET', 'mobile/etat', null, faux)).code, 403, 'autre compte refusé');
  const moi = { ...faux, 'tailscale-user-login': 'moi@y.z' };
  for (const route of ['etat', 'bilan']) assert.equal((await appel('GET', route, null, moi)).code, 403, 'détails réservés au PC');
  assert.equal((await appel('POST', 'suivre', { quand: 'attend' }, moi)).code, 403);
  assert.equal((await appel('POST', 'mobile/presence', { mode: 'absent' }, moi)).corps.presence, 'absent');
  assert.equal((await appel('POST', 'mobile/abonner', { appareil: { endpoint: 'http://127.0.0.1/' } }, moi)).code, 400);
  assert.equal((await appel('POST', 'mobile/pause', { active: true }, moi)).code, 404);
});
