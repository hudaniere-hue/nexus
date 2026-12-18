// Exécutable Windows + serveur de test. Aucune discussion, clé, activation de micro ou lecture de son réelle.
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { promisify } from 'node:util';
import { execFile } from 'node:child_process';
import assert from 'node:assert/strict';
const executable = path.resolve(process.argv[2]);
const voicePath = path.resolve(process.argv[3]);
const root = await mkdtemp(path.join(tmpdir(), 'dot-qa-win-'));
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
const { setProbeToolForTests } = await import('../server/config.mjs');
setProbeToolForTests(async () => ({ available: false, version: '' }));
const { createNexusServer } = await import('../server/index.mjs');
const { voiceEngine } = await import('../server/dot/voice.mjs');
const voice = voiceEngine(voicePath, path.resolve(process.argv[4] || voicePath));
let server;
try {
  await mkdir(dataDir, { recursive: true });
  await writeFile(
    path.join(dataDir, 'settings.json'),
    JSON.stringify({ t3: { actif: false }, soundEnabled: false }),
  );
  const calls = [],
    operations = [];
  const providers = {
    resources: {
      read: async () => ({ game: false, localReady: true, quota: { weekly: { remainingPct: 90 } } }),
      gpu: async () => ({ game: false }),
    },
    catalog: async () => [{ name: 'gpt-6-luna' }],
    answer: async ({ model, messages, delta }) => {
      calls.push({ model, text: messages.at(-1).content });
      const text = 'Voici une réponse fictive du compagnon.';
      delta(text);
      return { text };
    },
  };
  const traced = {
    ...voice,
    request: async (job) => {
      operations.push(job.op);
      return voice.request(job);
    },
  };
  server = await createNexusServer({ dotOptions: { voice: traced, providers } });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const port = server.address().port;
  assert.notEqual(port, 4242);
  const name = 'Essai-' + randomUUID().slice(0, 20);
  const base = 'http://127.0.0.1:' + port + '/api/dot/';
  const reply = await fetch(base + 'settings', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ patch: { name } }),
  });
  assert(reply.ok);
  await promisify(execFile)(executable, ['--integration', String(port)], {
    windowsHide: true,
    env: { ...process.env, DOT_QA_NAME: name },
    timeout: 50000,
  });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].model, 'gpt-6-luna');
  assert.match(calls[0].text, /comment tu/iu);
  assert.deepEqual(operations, ['warm', 'speak', 'listen', 'speak']);
  console.log(
    'Compagnon Windows · liaison réelle, détection et transcription synthétiques, réponse simulée, voix locale en mémoire, aucun micro et aucun compte utilisé.',
  );
} finally {
  voice.close();
  if (server) {
    server.closeAllConnections();
    server.close();
    await once(server, 'close');
  }
  if (path.dirname(root) === path.resolve(tmpdir()) && path.basename(root).startsWith('dot-qa-win-'))
    await rm(root, { recursive: true, maxRetries: 4, force: true });
}
