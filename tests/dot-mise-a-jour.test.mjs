import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { openStore } from '../server/dot/store.mjs';
import { DEFAULTS } from '../server/dot/policy.mjs';

test('Dot · la reprise conserve le profil, les ressources et les préférences désactivées sans redonner de droit', async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'nx-dot-migration-'));
  let store;
  t.after(async () => {
    store?.close();
    if (path.dirname(dir) === os.tmpdir() && path.basename(dir).startsWith('nx-dot-migration-'))
      await fs.rm(dir, { recursive: true, force: true });
  });
  const retained = {
    name: 'Orion',
    autonomy: 2,
    reserve: 35,
    profile: 'home',
    paused: true,
    local: 'modele:local',
    style: 'Réponses courtes',
    memory: true,
    projects: { atelier: { private: true, level: 0 } },
    remote: false,
  };
  const replaced = { expert: true, power: 'gpt-6.3-astra' };
  store = await openStore(dir);
  store.commit((s) => {
    s.settings = { ...retained, ...replaced, cloud: 'gpt-6-luna' };
    s.memory = [{ id: 'souvenir', text: 'Fiche de test' }];
    s.tasks = [{ id: 'en-attente', status: 'pending', modify: false }];
  });
  for (let i = 0; i < 2; i++) {
    store.close();
    store = null;
    store = await openStore(dir);
    const { settings, previousAstraChoices, memory, tasks } = store.state;
    for (const [key, value] of Object.entries(retained)) assert.deepEqual(settings[key], value, key);
    assert.deepEqual(previousAstraChoices, replaced);
    assert.equal(settings.power, DEFAULTS.power);
    assert.equal(settings.cloud, 'gpt-6-luna');
    for (const key of ['expert', 'mobileAstra', 'mobileProfiles', 'mobileReports', 'scheduledCloud'])
      assert.equal(settings[key], false, key);
    assert.equal(memory[0].text, 'Fiche de test');
    assert.equal(tasks[0].status, 'pending');
    store.commit((s) => {
      s.settings.dictionary = 'Mon atelier';
    });
  }
});
