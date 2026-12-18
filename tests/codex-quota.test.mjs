import assert from 'node:assert/strict';
import test from 'node:test';
import { createCodexQuotaReader, parseCodexQuota } from '../server/codex-quota.mjs';
import { dialHtml, t3QuotasHtml } from '../public/js/dial.mjs';
import { quotaCardHtml } from '../public/js/views/queue.mjs';

const weekly = { usedPercent: 1, windowDurationMins: 10080, resetsAt: 1798144904 };
const short = { usedPercent: 87, windowDurationMins: 300, resetsAt: null };
const sample = { accountId: 'private', rateLimits: { limitId: 'codex', primary: weekly, secondary: null } };

test('barre T3 : les trois périodes réellement disponibles et les remises à zéro', () => {
  const agy = { known: true, fiveHour: { remainingPct: 85 }, weekly: { remainingPct: 21 } };
  const html = t3QuotasHtml(agy, parseCodexQuota(sample));
  assert.match(html, /Quota Gemini, 5 h : il reste 85 %/);
  assert.match(html, /Quota Gemini, 7 j : il reste 21 %/);
  assert.match(html, /Quota Codex, 7 j : il reste 99 % — remise à zéro/);
  assert.doesNotMatch(html, /Quota Codex, 5 h/);
  assert.equal((html.match(/class="gauge-pct"/g) || []).length, 3);
});

test('barre T3 : quota Gemini épuisé, seuil bas Codex et lecture indisponible', () => {
  const agy = { known: true, exhaustedUntil: '2026-12-24T20:41:44Z', fiveHour: { remainingPct: 85 } };
  const codex = parseCodexQuota({ rateLimits: { primary: short, secondary: weekly } });
  const html = t3QuotasHtml(agy, codex);
  assert.match(html, /Épuisé/);
  assert.doesNotMatch(html, /85 %/);
  assert.match(html, /gauge low" title="Quota Codex, 5 h : il reste 13 %/);
  assert.match(html, /Quota Codex, 7 j : il reste 99 %/);
  const missing = t3QuotasHtml(undefined, { known: false });
  assert.match(missing, /Gemini.*indisponible.*Codex.*indisponible/);
  assert.doesNotMatch(missing, /%/);
});

test('Codex : semaine seule en position primaire, heure en secondes et aucun identifiant', () => {
  const q = parseCodexQuota(sample);
  assert.deepEqual(q, { known: true, fiveHour: null, weekly: { remainingPct: 99, resetAt: '2026-12-24T20:41:44.000Z' } });
  const html = dialHtml(q, '5h', 'Codex') + quotaCardHtml(q, 'codex');
  assert.match(html, /99 % du quota Codex/);
  assert.match(html, /Sur la semaine/);
  assert.doesNotMatch(html, /Gemini|5 h|data-dial="5h"/);
});

test('Codex : priorité au groupe codex, les deux fenêtres restent indépendantes', () => {
  const q = parseCodexQuota({ ...sample, rateLimitsByLimitId: { codex: { primary: short, secondary: { ...weekly, usedPercent: 100 } } } });
  assert.deepEqual(q.fiveHour, { remainingPct: 13, resetAt: null });
  assert.match(dialHtml(q, '5h', 'Codex'), /dial low[\s\S]*13 % du quota Codex/);
  assert.match(dialHtml(q, '7j', 'Codex'), /reste 0 % du quota Codex/);
  assert.match(quotaCardHtml(q, 'codex'), /Sur 5 heures[\s\S]*13 %[\s\S]*Sur la semaine[\s\S]*0 %/);
});

test('Codex : absence, autre groupe et valeurs invalides ne produisent pas de fausse jauge', () => {
  for (const data of [null, {}, { rateLimits: { limitId: 'other', primary: weekly } },
    ...[{ windowDurationMins: 60 }, { usedPercent: null }, { usedPercent: -1 }, { usedPercent: 110 }]
      .map((bad) => ({ rateLimits: { primary: { ...short, ...bad } } }))]) {
    const q = parseCodexQuota(data);
    assert.equal(q.known, false);
    assert.equal(dialHtml(q, '5h', 'Codex'), '');
    assert.match(quotaCardHtml(q, 'codex'), /indisponible/);
  }
});

test('Codex : requêtes regroupées, cache, relecture après panne et désactivation', async (t) => {
  const old = process.env.NEXUS_NO_QUOTA;
  t.after(() => {
    if (old === undefined) delete process.env.NEXUS_NO_QUOTA;
    else process.env.NEXUS_NO_QUOTA = old;
  });
  delete process.env.NEXUS_NO_QUOTA;
  let calls = 0;
  const read = createCodexQuotaReader(async () => {
    if (++calls === 1) throw new Error('absent');
    return sample;
  });
  assert.equal((await read()).known, false);
  assert.equal((await read()).known, false);
  assert.equal(calls, 1);
  const [a, b] = await Promise.all([read({ force: true }), read({ force: true })]);
  assert.equal(a, b);
  assert.equal(a.weekly.remainingPct, 99);
  assert.equal(await read(), a);
  process.env.NEXUS_NO_QUOTA = '1';
  assert.equal((await read({ force: true })).known, false);
  assert.equal(calls, 2);
});

// L’installateur doit aussi convenir à une personne qui utilise seulement GPT dans Dot.
test('Installation · Codex seul suffit pour Dot, sans envoyer de message au modèle', async (t) => {
  const { createServer } = await import('node:http');
  const { execFile } = await import('node:child_process');
  const { promisify } = await import('node:util');
  const { fileURLToPath } = await import('node:url');
  const routes = new Set();
  const server = createServer((req, res) => {
    routes.add(req.method + ' ' + req.url);
    const data = {
      '/api/health': { ok: true, version: 'test' },
      '/api/state': { env: { tools: { codex: { available: true } } } },
      '/api/dot/status': { enabled: true, allowed: true, configured: false },
    };
    res.end(JSON.stringify(data[req.url] || {}));
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const verifier = fileURLToPath(new URL('../installation/verifier.mjs', import.meta.url));
  const { stdout } = await promisify(execFile)(process.execPath, [verifier, '--port', String(server.address().port)],
    { windowsHide: true, timeout: 15000 });
  assert.match(stdout, /Codex présent/);
  assert.ok(routes.has('GET /api/dot/status'));
  assert.ok(routes.has('GET /js/dot/ui.mjs'));
  assert.ok([...routes].every((r) => r.startsWith('GET ') && !r.includes('/api/quota')));
});
