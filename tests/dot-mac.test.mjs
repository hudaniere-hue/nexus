import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DEFAULTS, decide, cpuWorkload, gpuReason } from '../server/dot/policy.mjs';

const mac = { unknown: true, unifiedBytes: 8 * 1024 ** 3, dedicatedBytes: null, libreBytes: null };
const choose = (mode, extra = {}, resources = {}) => decide(
  { ...DEFAULTS, mode, cpuBackup: true, ...extra },
  { cpuReady: true, localReady: true, workload: cpuWorkload(mac, false), block: gpuReason(mac, false, false), ...resources },
);

test('Mac · la VRAM non mesurée laisse le CPU disponible sans autoriser le GPU', () => {
  assert.equal(gpuReason(mac, false, false), 'État GPU inconnu');
  assert.equal(cpuWorkload(mac, false), '');
  assert.equal(choose('cpu').provider, 'cpu');
  assert.equal(choose('local').provider, 'cpu');
  assert.equal(choose('local', { cpuBackup: false }).provider, '');
  assert.equal(choose('cpu', { profile: 'gaming' }).provider, '');
  assert.equal(choose('cpu', {}, { cpuReady: false }).provider, '');
});
test('Mac · image, travail réservé, mémoire sollicitée et panne de sonde bloquent le secours', () => {
  for (const reason of [
    cpuWorkload(mac, true), cpuWorkload(mac, false, true),
    cpuWorkload({ ...mac, textBlockers: ['entraînement'] }, false),
    cpuWorkload({ ...mac, sharedBytes: 1024 ** 3 }, false),
    cpuWorkload({ ...mac, jeu: true }, false),
    cpuWorkload(null, false), cpuWorkload({ unknown: true }, false),
  ]) {
    assert.ok(reason);
    for (const mode of ['local', 'cpu'])
      assert.equal(choose(mode, {}, { workload: reason }).provider, '');
  }
});
