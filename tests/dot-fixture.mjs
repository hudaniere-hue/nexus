// Tous les projets, ressources et modèles sont fictifs. Le temps est piloté par chaque scénario.
import { after, before } from 'node:test';
import { randomUUID } from 'node:crypto';
import { tmpdir } from 'node:os';
import path from 'node:path';
import fs from 'node:fs/promises';
import { createDot } from '../server/dot/service.mjs';
import { ensureStoreInitialized, saveProjects } from '../server/store.mjs';
import { setProbeToolForTests } from '../server/config.mjs';

let root, projects;
const monday = new Date(2026, 11, 14, 9, 15);
const id = 'projet-test';
const project = { id, private: false, share: true, level: 4, actions: [] };
const quota = (hour = 93, week = 88) => ({
  known: true,
  fiveHour: { remainingPct: hour },
  weekly: { remainingPct: week },
});
const good = { localReady: true, game: false, block: '', cpuReady: true, quota: quota(), gemini: quota() };
before(async () => {
  root = await fs.mkdtemp(path.join(tmpdir(), 'nexus-dot-missions-'));
  const dataDir = path.join(root, 'data');
  Object.assign(process.env, {
    NEXUS_DATA_DIR: dataDir,
    NEXUS_NO_DRIVE_WATCH: '1',
    NEXUS_NO_MAJ_CHECK: '1',
    NEXUS_NO_QUOTA: '1',
    T3CODE_HOME: path.join(root, 't3'),
    NEXUS_T3_CLI: '',
    NEXUS_T3_SERVER_URL: 'http://127.0.0.1:1',
    NEXUS_T3_URL: 'http://127.0.0.1:1',
  });
  setProbeToolForTests(async () => ({ available: false, version: '' }));
  await ensureStoreInitialized();
  projects = [id, 'autre', 'cache'].map((key) => ({
    id: key,
    name: 'Projet ' + key,
    path: path.join(root, key),
    nodeId: 'local',
    editPolicy: key === id ? 'full' : 'none',
  }));
  await saveProjects(projects);
  for (const p of projects) {
    await fs.mkdir(p.path);
    const dir = path.join(dataDir, 'projets', p.id);
    await fs.mkdir(dir, { recursive: true });
    await fs.writeFile(
      path.join(dir, 'etat.md'),
      '## Où on en est\nProgression de ' + p.id + '\n\n## Prochaines étapes\nTester ' + p.id,
    );
  }
});
after(async () => {
  if (
    root &&
    path.dirname(root) === path.resolve(tmpdir()) &&
    path.basename(root).startsWith('nexus-dot-missions-')
  )
    await fs.rm(root, { recursive: true, force: true, maxRetries: 3 });
});
async function fixture(t, patch = {}) {
  const calls = [];
  const h = { time: +monday, resources: structuredClone(good), calls, readCount: 0 };
  const providers = {
    resources: {
      read: async () => {
        h.readCount++;
        return structuredClone(h.resources);
      },
      gpu: async () => ({ game: h.resources.game, block: h.resources.block }),
    },
    catalog: async () =>
      ['gpt-6-luna', 'gpt-6.2-sol', 'gpt-6.3-astra'].map((name) => ({
        name,
        efforts: ['low', 'medium', 'high'],
      })),
    answer: async (args) => {
      calls.push(args);
      const text = 'Voici la réponse de test.';
      args.delta(text);
      return { text, tokens: 37 };
    },
    ...patch,
  };
  const options = { dataDir: path.join(root, randomUUID()), now: () => new Date(h.time), providers };
  h.restart = async () => {
    await h.d?.close();
    h.d = await createDot(options);
  };
  await h.restart();
  t.after(() => h.d.close());
  h.ask = async (text, options = {}) => {
    const { id } = await h.d.start({ text, ...options });
    await h.d.wait();
    return h.d.store.get(id);
  };
  h.run = async () => {
    await h.d.tick();
    await h.d.wait();
  };
  h.system = () => calls.at(-1).messages[0].content;
  h.last = () => JSON.stringify(calls.at(-1).messages);
  return h;
}

export { fixture, project, id, projects, quota, root, monday };
