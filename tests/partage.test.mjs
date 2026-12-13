import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs/promises';
import fsSync from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';

/**
 * Version partagée : ComfyUI seul (faux ComfyUI, aucune carte utilisée), modèles d'Ollama détectés, une seule IA.
 */
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
// Le plus petit PNG valide (1 × 1), rendu par le faux ComfyUI.
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');
let tmp;
let dataDir;
let comfyDir;
let comfy;
let server;
let baseUrl;
let images;
let models;
const recu = [];
const api = async (route, options = {}) => {
  const r = await fetch(baseUrl + route, { ...options, headers: { 'Content-Type': 'application/json' } });
  return { status: r.status, body: await r.json().catch(() => ({})) };
};
const put = (corps) => api('/api/settings', { method: 'PUT', body: JSON.stringify(corps) });
// Un vrai Python avec Pillow, comme celui de ComfyUI ; absent : le test du pont est sauté.
const python = (() => {
  const r = spawnSync('python', ['-I', '-c', 'import PIL, sys; print(sys.executable)'], { encoding: 'utf8', windowsHide: true });
  return r.status === 0 ? r.stdout.trim() : '';
})();

before(async () => {
  tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'nexus-partage-'));
  dataDir = path.join(tmp, 'data');
  comfyDir = path.join(tmp, 'ComfyUI');
  await fs.mkdir(path.join(comfyDir, 'models', 'checkpoints'), { recursive: true });
  await fs.mkdir(path.join(comfyDir, 'output'), { recursive: true });
  await fs.mkdir(dataDir, { recursive: true });
  comfy = http.createServer((req, res) => {
    let corps = '';
    req.on('data', (d) => { corps += d; });
    req.on('end', () => {
      const json = (x) => { res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify(x)); };
      if (req.url === '/prompt') {
        recu.push(JSON.parse(corps));
        fsSync.writeFileSync(path.join(comfyDir, 'output', 'nexus_00001_.png'), PNG);
        return json({ prompt_id: 'p1' });
      }
      if (req.url === '/history/p1') return json({ p1: { status: { status_str: 'success', completed: true }, outputs: { 7: { images: [{ filename: 'nexus_00001_.png', subfolder: '', type: 'output' }] } } } });
      if (req.url === '/queue') return json({ queue_running: [], queue_pending: [] });
      return json({});
    });
  });
  comfy.on('upgrade', (req, socket) => socket.destroy()); // pas de suivi en direct : le pont passe par l'historique
  await new Promise((r) => comfy.listen(0, '127.0.0.1', r));
  Object.assign(process.env, { NEXUS_DATA_DIR: dataDir, NEXUS_NO_QUOTA: '1', NEXUS_NO_DRIVE_WATCH: '1', NEXUS_OLLAMA_URL: 'http://127.0.0.1:11497' });
  images = await import('../server/images.mjs');
  models = await import('../public/js/models.mjs');
  images.setGpuProbeForTests(async () => ({ procs: [], dedicatedBytes: 1024 ** 3 }));
  images.setSharedMemorySamplerForTests(async () => 0);
  const { createNexusServer } = await import('../server/index.mjs');
  server = await createNexusServer();
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  baseUrl = `http://127.0.0.1:${server.address().port}`;
});

after(async () => {
  images?.setGpuProbeForTests(null);
  images?.setSharedMemorySamplerForTests(null);
  await new Promise((r) => server.close(r));
  await new Promise((r) => comfy.close(r));
  await fs.rm(tmp, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
});

describe('Images : ComfyUI seul suffit', () => {
  it('trouve le Python des trois installations de ComfyUI', async () => {
    for (const [nom, rel] of [['depot', 'ComfyUI/venv/Scripts'], ['desktop', 'ComfyUI/.venv/Scripts'], ['portable', 'python_embeded']]) {
      const base = path.join(tmp, nom);
      await fs.mkdir(path.join(base, 'ComfyUI'), { recursive: true });
      assert.equal(images.findComfyPython(path.join(base, 'ComfyUI')), '');
      await fs.mkdir(path.join(base, rel), { recursive: true });
      await fs.writeFile(path.join(base, rel, 'python.exe'), '');
      assert.equal(images.findComfyPython(path.join(base, 'ComfyUI')), path.join(base, rel, 'python.exe'));
    }
  });

  it('sans réglage : la page dit que c’est facultatif ; les options dangereuses sont refusées', async () => {
    const s = (await api('/api/images')).body;
    assert.equal(s.config.ready, false);
    assert.match(s.config.reason, /facultatif/);
    for (const mauvais of [{ comfyOptions: '--listen 0.0.0.0' }, { comfyOptions: '--lowvram & calc' }, { comfyPython: 'C:\\Windows\\System32\\cmd.exe' }, { comfyDir: 'relatif' }]) {
      assert.equal((await put({ images: mauvais })).status, 400, JSON.stringify(mauvais));
    }
  });

  it('branché sans recette : le dit ; avec la recette d’exemple : un moteur, pas de Z-Image ni d’outils sans modèles', async () => {
    const faux = path.join(comfyDir, 'python.exe');
    await fs.writeFile(faux, '');
    const images0 = { comfyDir, comfyPython: python || faux, comfyPort: comfy.address().port, comfyOptions: '--lowvram' };
    assert.equal((await put({ images: images0 })).status, 200);
    const vide = (await api('/api/images')).body;
    assert.equal(vide.config.ready, false);
    assert.match(vide.config.reason, /aucune recette/);
    await fs.mkdir(path.join(dataDir, 'recettes'), { recursive: true });
    await fs.copyFile(path.join(ROOT, 'recettes', 'exemple-simple.json'), path.join(dataDir, 'recettes', 'exemple-simple.json'));
    await new Promise((r) => setTimeout(r, 3100)); // la liste des recettes est gardée 3 s
    const s = (await api('/api/images')).body;
    assert.equal(s.config.ready, true, s.config.reason);
    assert.deepEqual(s.moteurs.map((m) => m.id), ['recette:exemple-simple']);
    assert.ok(Object.values(s.outils).every((x) => x === false), 'aucun modèle de retouche : aucun outil');
    const refus = await api('/api/images', { method: 'POST', body: JSON.stringify({ prompt: 'Un phare', moteur: 'zimage' }) });
    assert.equal(refus.status, 400);
  });

  it('une image de bout en bout par le vrai pont', { skip: !python }, async () => {
    const r = await api('/api/images', { method: 'POST', body: JSON.stringify({ prompt: 'Un phare inventé', format: 'carre', graine: 7 }) });
    assert.equal(r.status, 202, JSON.stringify(r.body));
    const fin = Date.now() + 60000;
    let s;
    do { await new Promise((x) => setTimeout(x, 300)); s = (await api('/api/images')).body; } while (s.job && Date.now() < fin);
    assert.ok(!s.last?.error, s.last?.error);
    assert.equal(s.total, 1);
    const graphe = recu[0].prompt;
    assert.equal(graphe['2'].inputs.text, 'Un phare inventé');
    assert.equal(graphe['5'].inputs.seed, 7);
    assert.equal(graphe._nexus, undefined);
    assert.equal(fsSync.existsSync(path.join(comfyDir, 'output', 'nexus_00001_.png')), false, 'copie effacée de ComfyUI');
  });
});

describe('IA locale : les modèles installés', () => {
  it('liste vide : nom libre admis et choix automatique ; liste connue : seulement elle', () => {
    models.setLocalModels({});
    assert.equal(models.resolveModelChoice('local', '', 'low').modelArg, 'auto');
    assert.equal(models.resolveModelChoice('local', 'mistral-small:24b', 'low').modelArg, 'mistral-small:24b');
    assert.throws(() => models.resolveModelChoice('local', '--nom', 'low'));
    models.setLocalModels({ models: [{ name: 'petit:3b', sizeGo: 2, think: false }, { name: 'moyen:8b', sizeGo: 5.2, think: true }], suggested: 'moyen:8b' });
    assert.equal(models.resolveModelChoice('local', '', 'medium').modelArg, 'moyen:8b');
    assert.equal(models.resolveModelChoice('local', 'petit:3b', 'medium').think, false, 'ne sait pas réfléchir');
    assert.throws(() => models.resolveModelChoice('local', 'absent:1b', 'low'), /catalogue/);
    models.setLocalModels({});
  });

  it('modèle proposé : le plus petit d’au moins 5 Go, sinon le plus gros des petits', () => {
    assert.equal(models.suggestLocalModel([{ name: 'a:1b', sizeGo: 1 }, { name: 'b:8b', sizeGo: 5 }, { name: 'c:14b', sizeGo: 9 }]), 'b:8b');
    assert.equal(models.suggestLocalModel([{ name: 'a:1b', sizeGo: 1 }, { name: 'b:4b', sizeGo: 3 }]), 'b:4b');
    assert.equal(models.suggestLocalModel([]), '');
  });
});
