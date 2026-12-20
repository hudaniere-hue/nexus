import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { getClaudeQuota, parseClaudeQuota } from '../server/claude-quota.mjs';
import { dialHtml, t3QuotasHtml } from '../public/js/dial.mjs';
import { quotaCardHtml } from '../public/js/views/queue.mjs';

const hour = 3_600_000;
function fixture(now) {
  return {
    oauthAccount: { accountUuid: 'private', emailAddress: 'person@example.invalid' },
    cachedUsageUtilization: {
      accountUuid: 'private', fetchedAtMs: now,
      utilization: {
        five_hour: { utilization: 0, resets_at: new Date(now + hour).toISOString() },
        seven_day: { utilization: 85, utilization_precise: 86.8, resets_at: new Date(now + 3 * hour * 24).toISOString() },
        seven_day_sonnet: { utilization: 25 }, extra_usage: { used_credits: 12 },
      },
    },
  };
}

test('Claude : pourcentages restants, date du relevé et seules données publiques', () => {
  const now = Date.now();
  const q = parseClaudeQuota(fixture(now), now);
  assert.deepEqual(q, {
    known: true, stale: false, measuredAt: new Date(now).toISOString(),
    fiveHour: { remainingPct: 100, resetAt: new Date(now + hour).toISOString() },
    weekly: { remainingPct: 13, resetAt: new Date(now + 72 * hour).toISOString() },
  });
  assert.match(t3QuotasHtml(null, null, q), /Quota Claude, 5 h : il reste 100 %[\s\S]*Quota Claude, 7 j : il reste 13 %/);
  assert.match(dialHtml(q, '7j', 'Claude'), /reste 13 % du quota Claude[\s\S]*Relevé/);
  assert.match(quotaCardHtml(q, 'claude', { count: 2, totalMs: 2000 }), /Claude Code[\s\S]*100 %[\s\S]*13 %[\s\S]*2 demandes/);
});

test('Claude : expiration indépendante, relevé ancien signalé puis ignoré, zéro réel', () => {
  const now = Date.now();
  const config = fixture(now);
  config.cachedUsageUtilization.utilization.seven_day.utilization_precise = 100;
  const q = parseClaudeQuota(config, now + hour);
  assert.equal(q.fiveHour, null);
  assert.equal(q.stale, true);
  assert.equal(q.weekly.remainingPct, 0);
  assert.match(t3QuotasHtml(null, null, q), /Claude.*≈.*Quota Claude, 7 j : il reste 0 %/);
  assert.doesNotMatch(quotaCardHtml(q, 'claude'), /Sur 5 heures/);
  assert.equal(parseClaudeQuota(config, now + 24 * hour).known, false);
});

test('Claude : compte différent, périodes invalides et cache manquant ne donnent aucune jauge', () => {
  const now = Date.now();
  const config = fixture(now);
  const sample = config.cachedUsageUtilization;
  for (const bad of [null, {}, { ...config, oauthAccount: {} }, { ...config, oauthAccount: { accountUuid: 'other' } },
    { ...config, cachedUsageUtilization: { ...sample, fetchedAtMs: now + hour } }]) {
    assert.equal(parseClaudeQuota(bad, now).known, false);
  }
  for (const data of [{ utilization: null }, { utilization: -1 }, { utilization: 101 }, { utilization: '4' },
    { locked_reason: 'locked' }, { resets_at: 'inconnu' }, { resets_at: new Date(now + 48 * hour).toISOString() }]) {
    const five_hour = { ...fixture(now).cachedUsageUtilization.utilization.five_hour, ...data };
    sample.utilization = { five_hour };
    assert.equal(parseClaudeQuota(config, now).known, false);
  }
  assert.match(quotaCardHtml({ known: false }, 'claude'), /indisponible/);
  assert.doesNotMatch(quotaCardHtml({ known: false }, 'claude'), /%/);
});

test('Claude : fichier absent, incomplet, actualisé et désactivation des quotas', async t => {
  const dir = await mkdtemp(path.join(tmpdir(), 'quota-claude-'));
  const original = process.env.NEXUS_NO_QUOTA;
  t.after(async () => {
    if (original === undefined) delete process.env.NEXUS_NO_QUOTA;
    else process.env.NEXUS_NO_QUOTA = original;
    await rm(dir, { recursive: true, force: true });
  });
  delete process.env.NEXUS_NO_QUOTA;
  const file = path.join(dir, '.claude.json');
  assert.equal((await getClaudeQuota(dir)).known, false);
  await writeFile(file, '{');
  assert.equal((await getClaudeQuota(dir)).known, false);
  await writeFile(file, JSON.stringify(fixture(Date.now())));
  assert.equal((await getClaudeQuota(dir)).weekly.remainingPct, 13);
  process.env.NEXUS_NO_QUOTA = '1';
  assert.equal((await getClaudeQuota(dir)).known, false);
});
