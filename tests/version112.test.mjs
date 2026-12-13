import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import fsSync from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';

/**
 * Version 1.12.0 de NEXUS : retouches d'images (agrandir, agrandir et affiner, modifier). Faux moteur node (même contrat
 * que studio-retoucher.py), aucune carte graphique utilisée ; descriptions inventées.
 */

let tempRoot;
let dataDir;
let outDir;
let sharedDir;
let server;
let baseUrl;
let images;
let fakeGen;
let fakeRet;
const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==';

async function api(route, options = {}) {
  const res = await fetch(`${baseUrl}${route}`, { ...options, headers: { 'Content-Type': 'application/json', ...(options.headers || {}) } });
  return { status: res.status, body: await res.json().catch(() => ({})) };
}
const post = (route, body = {}) => api(route, { method: 'POST', body: JSON.stringify(body) });
const retouch = (id, body) => post(`/api/images/${id}/retoucher`, body);
const putImage = async (dir, id, meta) => {
  await fs.mkdir(dir, { recursive: true });
  await fs.writeFile(path.join(dir, `${id}.png`), Buffer.from(PNG, 'base64'));
  await fs.writeFile(path.join(dir, `${id}.json`), JSON.stringify({ filename: `${id}.png`, seed: 7, width: 1024, height: 1024, steps: 9, duration_s: 9, model: 'Z-Image-Turbo fp8', ...meta }));
};

before(async () => {
  tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'nexus-v112-'));
  dataDir = path.join(tempRoot, 'data');
  outDir = path.join(dataDir, 'images');
  sharedDir = path.join(dataDir, 'partage-ia');
  await fs.mkdir(dataDir, { recursive: true });
  process.env.NEXUS_DATA_DIR = dataDir;
  process.env.NEXUS_NO_QUOTA = '1';
  process.env.NEXUS_NO_DRIVE_WATCH = '1';
  process.env.NEXUS_OLLAMA_URL = 'http://127.0.0.1:11497';
  await fs.writeFile(path.join(dataDir, 'projects.json'), '[]', 'utf8');
  fakeGen = path.join(tempRoot, 'faux-generateur.mjs');
  await fs.writeFile(fakeGen, "console.log('@@EVENT ' + JSON.stringify({ type: 'done' }));\n");
  fakeRet = path.join(tempRoot, 'faux-retoucheur.mjs');
  // Même contrat que studio-retoucher.py : tâche JSON en argument, sortie = PNG à l'endroit demandé, événements @@EVENT.
  await fs.writeFile(fakeRet, [
    "import fs from 'node:fs';",
    "import path from 'node:path';",
    "const t = JSON.parse(fs.readFileSync(process.argv[2], 'utf8'));",
    "const emit = (type, d = {}) => console.log('@@EVENT ' + JSON.stringify({ type, ...d }));",
    "fs.writeFileSync(path.join(path.dirname(process.argv[2]), 'derniere-tache.json'), JSON.stringify(t));",
    "if ((t.consigne || '').includes('PLANTE')) { console.error('RuntimeError: moteur en panne'); emit('error', { message: 'RuntimeError: moteur en panne' }); process.exit(1); }",
    "if ((t.consigne || '').includes('LENT')) await new Promise((r) => setTimeout(r, 1500));",
    "emit('phase', { phase: 'generating', message: 'Retouche…' });",
    "for (let s = 1; s <= 4; s++) emit('step', { index: 1, total: 1, step: s, steps: 4 });",
    "fs.copyFileSync(t.source, t.sortie);",
    "const f = t.mode === 'modifier' ? 1 : t.facteur;",
    "emit('image_done', { filename: path.basename(t.sortie), width: 1024 * f, height: 1024 * f, duration_s: 12.5, vram_gb: 3.9, mode: t.mode });",
    "emit('done', { total_duration_s: 12.5 });",
  ].join('\n'), 'utf8');
  images = await import('../server/images.mjs');
  images.setGpuProbeForTests(async () => ({ procs: [], dedicatedBytes: 1024 ** 3 }));
  images.setImageCommandForTests({ python: process.execPath, script: fakeGen, retoucheScript: fakeRet, prefixArgs: [] });
  const { createNexusServer } = await import('../server/index.mjs');
  server = await createNexusServer();
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  baseUrl = `http://127.0.0.1:${server.address().port}`;
});

after(async () => {
  images?.setImageCommandForTests(null);
  images?.setGpuProbeForTests(null);
  if (server) await new Promise((resolve) => server.close(resolve));
  if (tempRoot) await fs.rm(tempRoot, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
});

const lastTask = () => JSON.parse(fsSync.readFileSync(path.join(dataDir, ['images', 'travail'].join('-'), 'derniere-tache.json'), 'utf8'));

describe('1.12.0 : retouches d’images', () => {
  it('agrandir ×2 : nouvelle image à côté de l’originale (intacte), nom neutre, fiche qui dit d’où elle vient', async () => {
    await putImage(outDir, '2026-12-10_10-00-00_s7', { prompt: 'Un phare inventé sous la pluie' });
    const before = fsSync.readFileSync(path.join(outDir, '2026-12-10_10-00-00_s7.png'));
    const r = await retouch('2026-12-10_10-00-00_s7', { type: 'agrandir2' });
    assert.equal(r.status, 202, JSON.stringify(r.body));
    assert.equal(r.body.job.kind, 'retouche');
    assert.equal(r.body.job.prompt, 'Agrandir ×2 (fidèle)');
    const done = await images.waitImageJobForTests();
    assert.equal(done.error, '');
    assert.equal(done.images.length, 1);
    const id = done.images[0];
    assert.ok(images.isNeutralImageName(id), id);
    const meta = JSON.parse(fsSync.readFileSync(path.join(outDir, `${id}.json`), 'utf8'));
    assert.deepEqual(meta.retouche, { mode: 'agrandir', facteur: 2, consigne: '', source: '2026-12-10_10-00-00_s7' });
    assert.equal(meta.prompt, 'Un phare inventé sous la pluie');
    assert.deepEqual([meta.width, meta.height, meta.model], [2048, 2048, 'Real-ESRGAN ×2']);
    assert.deepEqual(fsSync.readFileSync(path.join(outDir, '2026-12-10_10-00-00_s7.png')), before, 'originale intacte');
    const task = lastTask();
    assert.deepEqual([task.mode, task.facteur, task.description], ['agrandir', 2, 'Un phare inventé sous la pluie']);
    const state = (await api('/api/images')).body;
    const item = state.images.find((x) => x.id === id);
    assert.equal(item.retouche.mode, 'agrandir');
    assert.equal(item.largeur, 2048);
    assert.equal(state.config.secondsPerImage, 9, 'la durée d’une retouche ne fausse pas l’estimation des créations');
    assert.ok(!fsSync.existsSync(path.join(outDir, '_nexus_en_cours.json')), 'verrou retiré');
  });

  it('modifier : la consigne passe au moteur et reste dans la fiche ; image partagée → résultat partagé', async () => {
    await putImage(sharedDir, '2026-12-10_11-00-00_s8', { prompt: 'Une boulangerie inventée' });
    const r = await retouch('2026-12-10_11-00-00_s8', { type: 'modifier', consigne: '  écris « FERMÉ »\nsur l’ardoise  ' });
    assert.equal(r.status, 202);
    assert.equal(r.body.job.partage, true);
    assert.equal(r.body.job.prompt, 'Modifier : « écris « FERMÉ » sur l’ardoise »');
    const done = await images.waitImageJobForTests();
    const id = done.images[0];
    assert.ok(fsSync.existsSync(path.join(sharedDir, `${id}.png`)), 'dans le dossier partagé, comme l’originale');
    assert.ok(!fsSync.existsSync(path.join(outDir, `${id}.png`)));
    assert.equal(JSON.parse(fsSync.readFileSync(path.join(sharedDir, `${id}.json`), 'utf8')).retouche.consigne, 'écris « FERMÉ » sur l’ardoise');
    assert.equal(lastTask().consigne, 'écris « FERMÉ » sur l’ardoise');
  });

  it('refus : type inconnu, consigne vide ou trop longue, image introuvable, affiner une image trop grande', async () => {
    const id = '2026-12-10_10-00-00_s7';
    assert.equal((await retouch(id, { type: 'peindre' })).status, 400);
    assert.match((await retouch(id, { type: 'modifier', consigne: '   ' })).body.error, /Écris ce qu’il faut changer/);
    assert.match((await retouch(id, { type: 'modifier', consigne: 'x'.repeat(1001) })).body.error, /trop longue/);
    assert.equal((await retouch('2026-01-01_00-00-00_s1', { type: 'agrandir2' })).status, 404);
    await putImage(outDir, '2026-12-10_12-00-00_s9', { prompt: 'Grande image inventée', width: 2048, height: 2048 });
    assert.match((await retouch('2026-12-10_12-00-00_s9', { type: 'affiner' })).body.error, /1536 px de côté au plus/);
    await putImage(outDir, '2026-12-10_12-00-01_s9', { prompt: 'Très grande image inventée', width: 4096, height: 4096 });
    assert.match((await retouch('2026-12-10_12-00-01_s9', { type: 'agrandir4' })).body.error, /déjà très grande/);
    assert.equal((await retouch('2026-12-10_12-00-01_s9', { type: 'modifier', consigne: 'un ciel bleu' })).status, 202, 'modifier reste possible');
    await images.waitImageJobForTests();
  });

  it('une seule chose à la fois sur la carte : retouche et création refusées pendant une retouche', async () => {
    const r = await retouch('2026-12-10_10-00-00_s7', { type: 'modifier', consigne: 'LENT : un ciel rose' });
    assert.equal(r.status, 202);
    assert.equal((await retouch('2026-12-10_10-00-00_s7', { type: 'agrandir2' })).status, 409);
    assert.equal((await post('/api/images', { prompt: 'Une image inventée', force: true })).status, 409);
    const state = (await api('/api/images')).body;
    assert.equal(state.job.kind, 'retouche');
    await images.waitImageJobForTests();
  });

  it('panne du moteur : erreur claire, verrou retiré, aucune image fantôme', async () => {
    const count = fsSync.readdirSync(outDir).filter((f) => f.endsWith('.png')).length;
    await retouch('2026-12-10_10-00-00_s7', { type: 'modifier', consigne: 'PLANTE' });
    const done = await images.waitImageJobForTests();
    assert.match(done.error, /moteur en panne/);
    assert.equal(fsSync.readdirSync(outDir).filter((f) => f.endsWith('.png')).length, count);
    assert.ok(!fsSync.existsSync(path.join(outDir, '_nexus_en_cours.json')));
    assert.equal((await api('/api/images')).body.last.kind, 'retouche');
  });

  it('moteur de retouche absent sur le vrai réglage : refus clair', async () => {
    images.setImageCommandForTests(null);
    const fakePython = path.join(tempRoot, 'python.exe');
    await fs.writeFile(fakePython, '');
    const script = path.join(tempRoot, 'moteur', 'studio-generer.py');
    await fs.mkdir(path.dirname(script), { recursive: true });
    await fs.writeFile(script, '');
    assert.equal((await api('/api/settings', { method: 'PUT', body: JSON.stringify({ images: { python: fakePython, script } }) })).status, 200);
    const r = await retouch('2026-12-10_10-00-00_s7', { type: 'agrandir2' });
    assert.equal(r.status, 400);
    assert.match(r.body.error, /n’est pas disponible sur ce PC/);
    images.setImageCommandForTests({ python: process.execPath, script: fakeGen, retoucheScript: fakeRet, prefixArgs: [] });
  });
});
