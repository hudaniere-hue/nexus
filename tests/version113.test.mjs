import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import fsSync from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';

/**
 * Version 1.13.0 de NEXUS : recettes ComfyUI (créer avec Krea 2, agrandir avec SeedVR2…). Faux pont node (même contrat
 * que studio-comfy.py), aucune carte graphique ni ComfyUI ; descriptions inventées.
 */

let tempRoot;
let dataDir;
let outDir;
let recettesDir;
let server;
let baseUrl;
let images;
let fakeComfy;
let lastTask;
const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==';

async function api(route, options = {}) {
  const res = await fetch(`${baseUrl}${route}`, { ...options, headers: { 'Content-Type': 'application/json', ...(options.headers || {}) } });
  return { status: res.status, body: await res.json().catch(() => ({})) };
}
const post = (route, body = {}) => api(route, { method: 'POST', body: JSON.stringify(body) });
const readTask = () => JSON.parse(fsSync.readFileSync(lastTask, 'utf8'));
const recipe = (meta, extra = {}) => JSON.stringify({ ...(meta ? { _nexus: meta } : {}), 3: { class_type: 'KSampler', inputs: { seed: '{{GRAINE}}' } }, ...extra });

before(async () => {
  tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'nexus-v113-'));
  dataDir = path.join(tempRoot, 'data');
  outDir = path.join(dataDir, 'images');
  recettesDir = path.join(tempRoot, 'recettes');
  await fs.mkdir(dataDir, { recursive: true });
  await fs.mkdir(recettesDir, { recursive: true });
  process.env.NEXUS_DATA_DIR = dataDir;
  process.env.NEXUS_NO_QUOTA = '1';
  process.env.NEXUS_NO_DRIVE_WATCH = '1';
  process.env.NEXUS_OLLAMA_URL = 'http://127.0.0.1:11497';
  await fs.writeFile(path.join(dataDir, 'projects.json'), '[]', 'utf8');
  // Recettes : une création avec réécriture, un agrandissement, et des fichiers à ignorer.
  await fs.writeFile(path.join(recettesDir, 'krea2.json'), recipe({ titre: 'Krea 2', type: 'creation', description: 'Très réaliste.', estimationSec: 35, mpx: 2, etapes: 8, modele: 'Krea 2 Turbo int8 (ComfyUI)', reecriture: { noeud: '16', encodeur: '6' } }, { 16: { inputs: { prompt: 'User: {{DESCRIPTION}}' } }, 5: { inputs: { width: '{{LARGEUR}}', height: '{{HAUTEUR}}' } } }));
  await fs.writeFile(path.join(recettesDir, 'seedvr2-x2.json'), recipe({ titre: '×2 SeedVR2 (très net)', type: 'agrandir', estimationSec: 60, facteur: 2, maxPixels: 2300000, modele: 'SeedVR2 7B int8 (ComfyUI)' }, { L: { inputs: { image: '{{IMAGE}}' } } }));
  await fs.writeFile(path.join(recettesDir, 'sans-trou.json'), recipe(null));
  await fs.writeFile(path.join(recettesDir, 'abîmée.json'), '{ pas du json');
  await fs.writeFile(path.join(recettesDir, 'cassee.json'), '{ pas du json');
  fakeComfy = path.join(tempRoot, 'faux-pont.mjs');
  lastTask = path.join(tempRoot, 'derniere-tache.json');
  // Même contrat que studio-comfy.py : création (PNG + fiche avec nom neutre dans output_dir) ou agrandissement (sortie).
  await fs.writeFile(fakeComfy, [
    "import fs from 'node:fs';",
    "import path from 'node:path';",
    `const PNG = Buffer.from('${PNG}', 'base64');`,
    "const t = JSON.parse(fs.readFileSync(process.argv[2], 'utf8'));",
    `fs.writeFileSync(${JSON.stringify(lastTask)}, JSON.stringify(t));`,
    "const emit = (type, d = {}) => console.log('@@EVENT ' + JSON.stringify({ type, ...d }));",
    "emit('comfy_prompt', { prompt_id: 'p-123' });",
    "if ((t.prompts || [])[0]?.includes('LENT')) await new Promise((r) => setTimeout(r, 1500));",
    "if (t.mode === 'recette') {",
    "  emit('image_start', { index: 1, total: 1 });",
    "  fs.writeFileSync(t.sortie, PNG);",
    "  emit('image_done', { filename: path.basename(t.sortie), width: 2048, height: 2048, duration_s: 48, mode: 'recette' });",
    "} else {",
    "  let i = 0;",
    "  for (const p of t.prompts) for (let k = 0; k < t.count_per_prompt; k++) {",
    "    i++; const seed = t.seed + i - 1;",
    "    emit('image_start', { index: i, total: t.prompts.length * t.count_per_prompt, prompt: p, seed });",
    "    for (let s = 1; s <= 8; s++) emit('step', { step: s, steps: 8 });",
    "    const name = `2026-12-10_21-00-0${i}_s${seed}`;",
    "    fs.writeFileSync(path.join(t.output_dir, name + '.png'), PNG);",
    "    const rec = { filename: name + '.png', prompt: p, seed, width: t.width, height: t.height, steps: 8, duration_s: 30, model: 'Krea 2 Turbo int8 (ComfyUI)', recette: 'krea2', ...(t.reecrire ? { prompt_reecrit: 'A detailed English version of: ' + p } : {}) };",
    "    fs.writeFileSync(path.join(t.output_dir, name + '.json'), JSON.stringify(rec));",
    "    emit('image_done', rec);",
    "  }",
    "}",
    "emit('done', { total_duration_s: 30 });",
  ].join('\n'), 'utf8');
  images = await import('../server/images.mjs');
  images.setGpuProbeForTests(async () => ({ procs: [], dedicatedBytes: 1024 ** 3 }));
  images.setImageCommandForTests({ python: process.execPath, script: path.join(tempRoot, 'faux-zimage-absent.mjs'), comfyScript: fakeComfy, recettesDir, prefixArgs: [] });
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

describe('Version 1.13.0 : recettes ComfyUI', () => {
  it('liste les moteurs (Z-Image + recettes de création) et les agrandisseurs, sans les fichiers abîmés ni sans trou, sans chemin', async () => {
    const { status, body } = await api('/api/images');
    assert.equal(status, 200);
    assert.deepEqual(body.moteurs.map((m) => m.id), ['zimage', 'recette:krea2']);
    assert.equal(body.moteurs[1].titre, 'Krea 2');
    assert.equal(body.moteurs[1].reecriture, true);
    assert.deepEqual(body.agrandisseurs.map((m) => m.id), ['recette:seedvr2-x2']);
    assert.ok(!JSON.stringify(body.moteurs).includes(recettesDir.replace(/\\/g, '\\\\')), 'aucun chemin de fichier dans la page');
    assert.equal(body.agrandisseurs[0].file, undefined);
    assert.equal(body.comfyLimits.dimMax, 2048);
  });

  it('crée avec Krea 2 : taille ramenée à ~2 Mpx, 8 étapes, réécriture demandée, fiche avec description réécrite', async () => {
    const res = await post('/api/images', { prompt: 'Un phare sous la tempête, la nuit', format: 'paysage', moteur: 'recette:krea2', nombre: 2, graine: 50 });
    assert.equal(res.status, 202, JSON.stringify(res.body));
    const last = await images.waitImageJobForTests();
    assert.equal(last.error, '');
    assert.equal(last.done, 2);
    const t = readTask();
    assert.equal(t.recette, path.join(recettesDir, 'krea2.json'));
    assert.equal(t.reecrire, true);
    assert.equal(t.steps, 8);
    assert.equal(t.width % 16, 0);
    assert.equal(t.height % 16, 0);
    const mpx = (t.width * t.height) / 1e6;
    assert.ok(mpx > 1.85 && mpx < 2.15, `surface ${mpx}`);
    assert.ok(t.width > t.height);
    const { body } = await api('/api/images');
    const made = body.images.find((x) => x.graine === 50);
    assert.equal(made.recette, 'krea2');
    assert.match(made.promptReecrit, /^A detailed English version of: Un phare/);
    assert.equal(made.etapes, 8);
    // La durée par image de Z-Image ne compte pas les images de recettes.
    assert.equal(body.config.secondsPerImage, 10, '1.17.4 : 10 s mesurées par défaut');
    assert.equal(body.moteurs[0].estimationSec, 10);
  });

  it('sans réécriture, et « sur mesure » borné à 2048 et ~4,2 Mpx', async () => {
    let res = await post('/api/images', { prompt: 'Une forêt de bouleaux', largeur: 3000, hauteur: 3000, moteur: 'recette:krea2', reecrire: false });
    assert.equal(res.status, 202, JSON.stringify(res.body));
    await images.waitImageJobForTests();
    let t = readTask();
    assert.equal(t.reecrire, false);
    assert.ok(t.width <= 2048 && t.height <= 2048);
    assert.ok(t.width * t.height <= 4200000, `${t.width} × ${t.height}`);
    res = await post('/api/images', { prompt: 'Rapide', format: 'rapide', moteur: 'recette:krea2' });
    assert.equal(res.status, 202);
    await images.waitImageJobForTests();
    t = readTask();
    assert.ok(Math.abs(t.width * t.height - 1e6) < 0.12e6, `${t.width} × ${t.height}`);
  });

  it('refuse un moteur inconnu, une recette d’agrandissement en création, un chemin dans le nom', async () => {
    for (const moteur of ['recette:inconnue', 'recette:seedvr2-x2', 'recette:../krea2', 'flux']) {
      const res = await post('/api/images', { prompt: 'Un chat', moteur });
      assert.equal(res.status, 400, moteur);
      assert.match(res.body.error, /Moteur inconnu/);
    }
  });

  it('agrandit par recette : nouvelle image dans le même dossier, fiche avec la recette, originale intacte', async () => {
    const { body: before1 } = await api('/api/images');
    const src = before1.images.find((x) => x.graine === 50);
    const res = await post(`/api/images/${src.id}/retoucher`, { type: 'recette:seedvr2-x2' });
    assert.equal(res.status, 202, JSON.stringify(res.body));
    assert.equal(res.body.job.estimateSec, 60);
    const last = await images.waitImageJobForTests();
    assert.equal(last.error, '');
    const t = readTask();
    assert.equal(t.mode, 'recette');
    assert.equal(t.recette, path.join(recettesDir, 'seedvr2-x2.json'));
    assert.equal(path.dirname(t.sortie), outDir);
    assert.ok(fsSync.existsSync(path.join(outDir, `${src.id}.png`)), 'originale gardée');
    const { body } = await api('/api/images');
    const made = body.images.find((x) => x.retouche?.recette === 'seedvr2-x2');
    assert.ok(made);
    assert.equal(made.retouche.mode, 'agrandir');
    assert.equal(made.retouche.facteur, 2);
    assert.equal(made.retouche.source, src.id);
    assert.equal(made.modele, 'SeedVR2 7B int8 (ComfyUI)');
    assert.equal(made.largeur, 2048);
  });

  it('refuse l’agrandissement par recette d’une image trop grande, et une recette inconnue', async () => {
    const id = '2026-12-10_21-30-00_s9';
    await fs.writeFile(path.join(outDir, `${id}.png`), Buffer.from(PNG, 'base64'));
    await fs.writeFile(path.join(outDir, `${id}.json`), JSON.stringify({ filename: `${id}.png`, prompt: 'Grande', seed: 9, width: 2048, height: 2048, steps: 8 }));
    let res = await post(`/api/images/${id}/retoucher`, { type: 'recette:seedvr2-x2' });
    assert.equal(res.status, 400);
    assert.match(res.body.error, /2,3 Mpx au plus/);
    res = await post(`/api/images/${id}/retoucher`, { type: 'recette:krea2' });
    assert.equal(res.status, 400);
    assert.match(res.body.error, /Recette d’agrandissement inconnue/);
  });

  it('une seule chose à la fois : une création Z-Image est refusée pendant une recette', async () => {
    const res = await post('/api/images', { prompt: 'LENT : une rivière', moteur: 'recette:krea2' });
    assert.equal(res.status, 202);
    await new Promise((r) => setTimeout(r, 500));
    assert.equal((await api('/api/images')).body.job.comfyPromptId, 'p-123', 'numéro du travail ComfyUI retenu pour « Arrêter »');
    const other = await post('/api/images', { prompt: 'Un pont' });
    assert.equal(other.status, 409);
    await images.waitImageJobForTests();
  });
  it('1.13.2 : image vue sans sa fiche relue quand la fiche arrive ; repère de version qui change avec le fichier', async () => {
    const id = '2026-12-10_23-00-00_s77';
    await fs.writeFile(path.join(outDir, `${id}.png`), Buffer.from(PNG, 'base64'));
    let item = (await api('/api/images')).body.images.find((x) => x.id === id);
    assert.equal(item.prompt, id, 'sans fiche : le nom');
    assert.ok(item.version);
    await fs.writeFile(path.join(outDir, `${id}.json`), JSON.stringify({ filename: `${id}.png`, prompt: 'Un moulin', seed: 77, width: 2048, height: 2048, steps: 8 }));
    item = (await api('/api/images')).body.images.find((x) => x.id === id);
    assert.equal(item.prompt, 'Un moulin', 'fiche relue');
    const v1 = item.version;
    await new Promise((r) => setTimeout(r, 30));
    await fs.writeFile(path.join(outDir, `${id}.png`), Buffer.concat([Buffer.from(PNG, 'base64'), Buffer.alloc(10)]));
    item = (await api('/api/images')).body.images.find((x) => x.id === id);
    assert.notEqual(item.version, v1, 'repère changé');
    const res = await fetch(`${baseUrl}/api/images/${id}/fichier?v=${item.version}`);
    assert.equal(res.status, 200, 'le repère dans l’adresse ne gêne pas');
  });
});
