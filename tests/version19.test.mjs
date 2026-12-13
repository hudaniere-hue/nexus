import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import fsSync from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { after, before, describe, it } from 'node:test';

/**
 * Version 1.9.0 de NEXUS : l'IA locale (Ollama) comme troisième IA (fiche B4b de l'audit), et le modèle fixe qui
 * réécrit les descriptions d'images. Aucun vrai modèle : un faux Ollama répond sur un port libre.
 */

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
let tempRoot;
let dataDir;
let server;
let baseUrl;
let fake;
let fakeUrl;
let runner;
let images;
let gpuLock;
let localAi;
let queue;
let models;
const seen = [];
let chatDelayMs = 0;
let installed = ['qwen3.5:9b', 'gemma4:12b', 'nomic-embed-text:latest'];
/** Lance un outil sans bloquer : le serveur de test tourne dans ce même processus. */
function runTool(args, env) {
  return new Promise((resolve) => {
    const p = spawn(process.execPath, args, { env });
    let stdout = '';
    let stderr = '';
    p.stdout.on('data', (d) => { stdout += d; });
    p.stderr.on('data', (d) => { stderr += d; });
    p.on('close', (status) => resolve({ status, stdout, stderr }));
  });
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function api(route, options = {}) {
  const res = await fetch(`${baseUrl}${route}`, { ...options, headers: { 'Content-Type': 'application/json', ...(options.headers || {}) } });
  return { status: res.status, body: await res.json().catch(() => ({})) };
}
const post = (route, body = {}) => api(route, { method: 'POST', body: JSON.stringify(body) });
async function waitThread(id, ms = 20000) {
  const until = Date.now() + ms;
  for (;;) {
    const t = (await api(`/api/threads/${id}`)).body;
    if (t.status && t.status !== 'running') return t;
    if (Date.now() > until) throw new Error('conversation toujours en cours');
    await sleep(100);
  }
}
async function waitRun(id, ms = 20000) {
  const until = Date.now() + ms;
  for (;;) {
    const r = (await api(`/api/runs/${id}`)).body;
    if (!['running', 'queued'].includes(r.status)) return r;
    if (Date.now() > until) throw new Error('demande toujours en cours');
    await sleep(100);
  }
}

before(async () => {
  tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'nexus-v19-'));
  dataDir = path.join(tempRoot, 'data');
  await fs.mkdir(dataDir, { recursive: true });
  // Faux Ollama : version, modèles, réponses en flux, déchargement.
  fake = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => { body += c; });
    req.on('end', async () => {
      const json = body ? JSON.parse(body) : {};
      seen.push({ path: req.url, body: json });
      res.setHeader('Content-Type', 'application/json');
      if (req.url === '/api/version') return res.end(JSON.stringify({ version: '0.0-essai' }));
      if (req.url === '/api/ps') return res.end(JSON.stringify({ models: [] }));
      if (req.url === '/api/tags') return res.end(JSON.stringify({ models: installed.map((name) => ({ name, size: 6.6e9, details: { parameter_size: '9B' } })) }));
      if (req.url === '/api/generate' && json.prompt === undefined) return res.end(JSON.stringify({ done: true }));
      if (req.url === '/api/generate') return res.end(JSON.stringify({ response: `Consigne réécrite par ${json.model}.` }));
      if (req.url === '/api/chat') {
        const last = json.messages[json.messages.length - 1].content;
        res.write(`${JSON.stringify({ message: { content: 'Réponse locale : ' } })}\n`);
        await sleep(chatDelayMs);
        res.write(`${JSON.stringify({ message: { content: `j’ai lu « ${String(last).split('\n')[0].slice(0, 40)} » (${json.messages.length} messages).` } })}\n`);
        return res.end(`${JSON.stringify({ done: true, eval_count: 12, eval_duration: 1e9 })}\n`);
      }
      res.statusCode = 404;
      res.end('{}');
    });
  });
  await new Promise((r) => fake.listen(0, '127.0.0.1', r));
  fakeUrl = `http://127.0.0.1:${fake.address().port}`;
  process.env.NEXUS_DATA_DIR = dataDir;
  process.env.NEXUS_NO_QUOTA = '1';
  process.env.NEXUS_NO_DRIVE_WATCH = '1';
  process.env.NEXUS_OLLAMA_URL = fakeUrl;
  process.env.NEXUS_LOTS_ROOT = path.join(tempRoot, 'lots');
  runner = await import('../server/runner.mjs');
  images = await import('../server/images.mjs');
  gpuLock = await import('../server/gpu-lock.mjs');
  localAi = await import('../server/local-ai.mjs');
  queue = await import('../server/queue.mjs');
  models = await import('../public/js/models.mjs');
  images.setGpuProbeForTests(async () => ({ procs: [], dedicatedBytes: 1024 ** 3 }));
  const { createNexusServer } = await import('../server/index.mjs');
  server = await createNexusServer();
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  baseUrl = `http://127.0.0.1:${server.address().port}`;
});

after(async () => {
  runner?.setLocalPreflightForTests(null);
  images?.setGpuProbeForTests(null);
  images?.setImageCommandForTests(null);
  if (server) await new Promise((resolve) => server.close(resolve));
  if (fake) await new Promise((resolve) => fake.close(resolve));
  if (tempRoot) await fs.rm(tempRoot, { recursive: true, force: true, maxRetries: 5 });
});

describe('B4b : l’IA locale, une IA de plus', () => {
  it('catalogue : modèle par défaut qwen3.5:9b ; Rapide = sans réflexion, Avec réflexion = medium ; pas d’autre effort', async () => {
    await localAi.localModels(); // la liste suit les modèles installés
    const quick = models.resolveModelChoice('local', '', 'low');
    assert.equal(quick.modelArg, 'qwen3.5:9b');
    assert.equal(quick.think, false);
    assert.equal(models.resolveModelChoice('local', 'gemma4:12b', 'medium').think, true);
    assert.equal(models.resolveModelChoice('local', '', 'max').effort, 'medium', 'ramené au plus proche');
    assert.throws(() => models.resolveModelChoice('local', 'qwen3.6:35b', 'low'), /catalogue/);
  });

  it('commande : node + local-cli, question par fichier écrit seulement au lancement, outils filtrés ; jamais sur un autre PC', () => {
    const spec = runner.buildCommandSpec({ agent: 'local', prompt: 'Bonjour', mode: 'accept-edits', effort: 'low', localTools: ['web', 'shell', 'fichiers', 'web'] });
    assert.equal(spec.agent, 'local');
    assert.equal(spec.bin, process.execPath);
    assert.match(spec.args[0], /local-cli\.mjs$/);
    assert.deepEqual(spec.args.slice(spec.args.indexOf('--outils'), spec.args.indexOf('--outils') + 2), ['--outils', 'web,fichiers']);
    assert.equal(fsSync.existsSync(spec.questionFile.path), false, 'rien sur le disque avant le lancement');
    assert.ok(spec.warnings.some((w) => /pas d’outils d’écriture/.test(w)));
    assert.match(spec.displayCommand, /^ia-locale --modele qwen3\.5:9b --outils web,fichiers/);
    assert.throws(() => runner.buildCommandSpec({ agent: 'local', prompt: 'x', node: { id: 'portable', type: 'ssh', sshAlias: 'portable', remoteOs: 'windows', agents: ['agy'] } }), /ce PC/);
  });

  it('file : une seule réponse de l’IA locale à la fois', async () => {
    queue.resetQueueForTests();
    const first = await queue.acquire({ runId: 'r1', agent: 'local', effort: 'low' });
    let second = null;
    const pending = queue.acquire({ runId: 'r2', agent: 'local', effort: 'low', onWait: () => {} }).then((t) => { second = t; });
    await sleep(20);
    assert.equal(second, null);
    assert.equal(queue.queueState().lanes.local.waiting.length, 1);
    first.release();
    await pending;
    assert.equal(second.cancelled, false);
    second.release();
    queue.resetQueueForTests();
  });

  it('demande simple : réponse en direct, mention « à vérifier », modèle déchargé, question effacée', async () => {
    seen.length = 0;
    const res = await post('/api/run/mission', { title: 'Essai', prompt: 'Trie ces trois noms', agent: 'local', nodeId: 'local', mode: 'plan', effort: 'low' });
    assert.equal(res.status, 202, JSON.stringify(res.body));
    const run = await waitRun(res.body.id);
    assert.equal(run.status, 'success', JSON.stringify(run.entries?.[0]?.stderr));
    const out = run.entries[0].stdout;
    assert.match(out, /Réponse locale : j’ai lu « Trie ces trois noms »/);
    assert.match(out, /— IA locale \(qwen3\.5:9b\), à vérifier/);
    const chat = seen.find((s) => s.path === '/api/chat');
    assert.equal(chat.body.model, 'qwen3.5:9b');
    assert.equal(chat.body.think, false);
    assert.equal(chat.body.tools, undefined, 'outils coupés par défaut');
    assert.ok(seen.some((s) => s.path === '/api/generate' && s.body.keep_alive === 0), 'modèle déchargé à la fin');
    const tmp = path.join(dataDir, 'tmp');
    assert.deepEqual(fsSync.existsSync(tmp) ? (await fs.readdir(tmp)).filter((f) => f.startsWith('local-q-')) : [], [], 'question effacée');
  });

  it('simulation : rien n’est écrit ni lancé', async () => {
    seen.length = 0;
    const res = await post('/api/run/mission', { prompt: 'Simulation', agent: 'local', nodeId: 'local', dryRun: true });
    const run = await waitRun(res.body.id);
    assert.equal(run.status, 'dry-run');
    assert.match(run.entries[0].displayCommand, /^ia-locale --modele/);
    assert.equal(seen.filter((s) => s.path === '/api/chat').length, 0);
  });

  it('conversation : deux tours dans la même session (l’historique est repris), édition et « accord » refusés', async () => {
    const created = await post('/api/threads', { title: 'Fil local', text: 'Premier message', participants: { a: { agent: 'local', nodeId: 'local', localTools: ['fichiers', 'rien'] } } });
    assert.equal(created.status, 202, JSON.stringify(created.body));
    assert.deepEqual(created.body.thread.participants.a.localTools, ['fichiers']);
    assert.equal(created.body.thread.participants.a.effort, 'low');
    let t = await waitThread(created.body.thread.id);
    assert.equal(t.status, 'idle', t.lastNote);
    assert.match(t.messages.at(-1).text, /\(2 messages\)/);
    const sessionId = t.sessions.a.id;
    assert.ok(fsSync.existsSync(path.join(dataDir, 'local-sessions', `${sessionId}.json`)));
    await post(`/api/threads/${t.id}/turn`, { text: 'Deuxième message' });
    t = await waitThread(t.id);
    assert.match(t.messages.at(-1).text, /\(4 messages\)/, 'système + 1er échange + nouvelle question');
    assert.equal((await post(`/api/threads/${t.id}/turn`, { text: 'Modifie', mode: 'accept-edits', confirmEdit: true })).status, 400);
    assert.equal((await post(`/api/threads/${t.id}/turn`, { text: 'Avec accord', askPermissions: true })).status, 400);
  });

  it('avis d’une deuxième IA : l’IA locale peut relire une conversation', async () => {
    const created = await post('/api/threads', { title: 'Fil à relire', text: 'Question', participants: { a: { agent: 'local', nodeId: 'local' } } });
    await waitThread(created.body.thread.id);
    const r = await post(`/api/threads/${created.body.thread.id}/participants`, { kind: 'relire', participant: { agent: 'local', nodeId: 'local', effort: 'low' } });
    assert.ok([200, 202].includes(r.status), JSON.stringify(r.body));
    const t = await waitThread(created.body.thread.id);
    assert.equal(t.participants.b.agent, 'local');
    assert.equal(t.messages.at(-1).author, 'b');
  });

  it('carte prise (entraînement) : l’IA locale ne part pas, message clair, aucun appel au modèle', async () => {
    images.setGpuProbeForTests(async () => ({ procs: [{ pid: 4242, cmd: 'python.exe C:\\ia\\entrainer-lora.py --lot 3' }], dedicatedBytes: 14 * 1024 ** 3 }));
    seen.length = 0;
    try {
      const res = await post('/api/run/mission', { prompt: 'Pendant un entraînement', agent: 'local', nodeId: 'local' });
      const run = await waitRun(res.body.id);
      assert.equal(run.status, 'error');
      assert.match(run.entries[0].stderr, /L’IA locale ne part pas : Un autre travail Python.*entrainer-lora\.py/);
      assert.equal(seen.filter((s) => s.path === '/api/chat').length, 0);
    } finally {
      images.setGpuProbeForTests(async () => ({ procs: [], dedicatedBytes: 1024 ** 3 }));
    }
  });

  it('pendant une réponse de l’IA locale : la création d’images et la réécriture sont refusées', async () => {
    chatDelayMs = 1500;
    const fakeScript = path.join(tempRoot, 'faux-moteur.mjs');
    await fs.writeFile(fakeScript, 'process.exit(0);\n');
    images.setImageCommandForTests({ python: process.execPath, script: fakeScript, prefixArgs: [] });
    try {
      const res = await post('/api/run/mission', { prompt: 'Longue', agent: 'local', nodeId: 'local' });
      for (let i = 0; i < 50 && !gpuLock.localTextRunning(); i++) await sleep(50);
      assert.equal(gpuLock.localTextRunning(), true);
      const img = await post('/api/images', { prompt: 'Un lac', force: true });
      assert.equal(img.status, 409);
      assert.match(img.body.error, /IA locale est en train de répondre/);
      assert.ok((await api('/api/images/carte?force=1')).body.reasons.some((r) => /IA locale est en train de répondre/.test(r)));
      assert.equal((await post('/api/images/reformuler', { text: 'un lac' })).status, 409);
      await waitRun(res.body.id);
      assert.equal(gpuLock.localTextRunning(), false, 'verrou rendu à la fin');
    } finally {
      chatDelayMs = 0;
      images.setImageCommandForTests(null);
    }
  });

  it('contrôles de « Nouvelle demande » : Ollama et modèle installés ; modèle absent bloquant', async () => {
    const ok = await post('/api/demande/controle', { text: 'Bonjour', participants: { a: { agent: 'local', nodeId: 'local', effort: 'low' } } });
    const ollama = ok.body.checks.find((c) => c.id === 'ia-locale');
    assert.equal(ollama.etat, 'ok', JSON.stringify(ok.body));
    installed = ['gemma4:12b'];
    try {
      const autre = await post('/api/demande/controle', { text: 'Bonjour', participants: { a: { agent: 'local', nodeId: 'local', effort: 'low' } } });
      assert.match(autre.body.checks.find((c) => c.id === 'ia-locale').detail, /gemma4:12b installé/, 'par défaut : le modèle présent');
      const missing = await post('/api/demande/controle', { text: 'Bonjour', participants: { a: { agent: 'local', nodeId: 'local', effort: 'low', model: 'qwen3.5:9b' } } });
      assert.equal(missing.body.ok, false);
      assert.match(missing.body.checks.find((c) => c.id === 'ia-locale').detail, /qwen3\.5:9b n’est pas installé/);
    } finally {
      installed = ['qwen3.5:9b', 'gemma4:12b', 'nomic-embed-text:latest'];
    }
  });

  it('outils : nexus.mjs local demander et demander.mjs --agent local passent par NEXUS', async () => {
    const port = String(server.address().port);
    const env = { ...process.env, NEXUS_PORT: port };
    const a = await runTool([path.join(ROOT, 'outils', 'nexus.mjs'), 'local', 'demander', '--question', 'Par l’outil'], env);
    assert.equal(a.status, 0, a.stderr);
    assert.match(a.stdout, /j’ai lu « Par l’outil »/);
    assert.match(a.stdout, /à vérifier/);
    const b = await runTool([path.join(ROOT, 'outils', 'demander.mjs'), '--agent', 'local', '--simulation', '--question', 'essai'], env);
    assert.equal(b.status, 0, b.stderr);
    assert.match(b.stdout, /ia-locale --modele qwen3\.5:9b/);
  });
});

describe('Images : le modèle qui réécrit les descriptions est fixé', () => {
  it('gemma4:12b s’il est installé, sinon qwen3.5:9b, sinon le plus petit généraliste ; le modèle envoyé par la page est ignoré', async () => {
    seen.length = 0;
    const r = await post('/api/images/reformuler', { text: 'un lac de montagne', model: 'qwen3.5:9b' });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.model, 'gemma4:12b');
    assert.equal(seen.find((s) => s.path === '/api/generate').body.keep_alive, 0);
    assert.equal((await api('/api/images/ia-locale')).body.rewriteModel, 'gemma4:12b');
    installed = ['qwen3.5:9b'];
    assert.equal((await localAi.localModels()).rewriteModel, 'qwen3.5:9b');
    installed = ['autre:7b'];
    assert.equal((await localAi.localModels()).rewriteModel, 'autre:7b');
    installed = ['qwen3.5:9b', 'gemma4:12b', 'nomic-embed-text:latest'];
  });

  it('réglage « imagesModeleLocal » : impose un autre modèle installé', async () => {
    const file = path.join(dataDir, 'settings.json');
    const settings = JSON.parse(await fs.readFile(file, 'utf8'));
    await fs.writeFile(file, JSON.stringify({ ...settings, imagesModeleLocal: 'qwen3.5:9b' }), 'utf8');
    try {
      assert.equal((await localAi.localModels()).rewriteModel, 'qwen3.5:9b');
    } finally {
      await fs.writeFile(file, JSON.stringify(settings), 'utf8');
    }
  });
});
