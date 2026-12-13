import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import fsSync from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';

/**
 * Version 1.14.0 de NEXUS : import d'images et images de référence pour « Modifier ». Faux outils node (mêmes contrats que
 * outils/importer-image.py et studio-retoucher.py), aucune carte graphique ; descriptions inventées.
 */

let tempRoot;
let dataDir;
let outDir;
let sharedDir;
let server;
let baseUrl;
let images;
let lastTask;
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==', 'base64');
const JPEG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(40)]);

async function api(route, options = {}) {
  const res = await fetch(`${baseUrl}${route}`, { ...options, headers: { 'Content-Type': 'application/json', ...(options.headers || {}) } });
  return { status: res.status, body: await res.json().catch(() => ({})) };
}
const post = (route, body = {}) => api(route, { method: 'POST', body: JSON.stringify(body) });
const upload = (buf, query = '') => api(`/api/images/importer${query}`, { method: 'POST', body: buf, headers: { 'Content-Type': 'image/png' } });
const putImage = async (dir, id, meta = {}) => {
  await fs.mkdir(dir, { recursive: true });
  await fs.writeFile(path.join(dir, `${id}.png`), PNG);
  await fs.writeFile(path.join(dir, `${id}.json`), JSON.stringify({ filename: `${id}.png`, prompt: 'Un chat roux', seed: 7, width: 1024, height: 1024, steps: 9, ...meta }));
};

before(async () => {
  tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'nexus-v114-'));
  dataDir = path.join(tempRoot, 'data');
  outDir = path.join(dataDir, 'images');
  sharedDir = path.join(dataDir, 'partage-ia');
  await fs.mkdir(dataDir, { recursive: true });
  process.env.NEXUS_DATA_DIR = dataDir;
  process.env.NEXUS_NO_QUOTA = '1';
  process.env.NEXUS_NO_DRIVE_WATCH = '1';
  process.env.NEXUS_OLLAMA_URL = 'http://127.0.0.1:11497';
  await fs.writeFile(path.join(dataDir, 'projects.json'), '[]', 'utf8');
  lastTask = path.join(tempRoot, 'derniere-tache.json');
  // Faux outil d'import : même contrat (fichier reçu, PNG de sortie, note) ; « CASSE » dans la note = refus.
  const fakeImport = path.join(tempRoot, 'faux-import.mjs');
  await fs.writeFile(fakeImport, [
    "import fs from 'node:fs';",
    "import path from 'node:path';",
    "const [src, dst, note] = process.argv.slice(2);",
    "if ((note || '').includes('CASSE')) { console.log(JSON.stringify({ error: 'Image abîmée.' })); process.exit(1); }",
    "fs.writeFileSync(dst.replace(/\\.png$/, '.json'), JSON.stringify({ filename: path.basename(dst), prompt: note || 'Image importée', seed: null, width: 640, height: 480, model: 'Image importée', importee: true }));",
    "fs.copyFileSync(src, dst);",
    "console.log(JSON.stringify({ width: 640, height: 480 }));",
  ].join('\n'), 'utf8');
  const fakeRet = path.join(tempRoot, 'faux-retoucheur.mjs');
  await fs.writeFile(fakeRet, [
    "import fs from 'node:fs';",
    "import path from 'node:path';",
    "const t = JSON.parse(fs.readFileSync(process.argv[2], 'utf8'));",
    `fs.writeFileSync(${JSON.stringify(lastTask)}, JSON.stringify(t));`,
    "const emit = (type, d = {}) => console.log('@@EVENT ' + JSON.stringify({ type, ...d }));",
    "fs.copyFileSync(t.source, t.sortie);",
    "emit('image_done', { filename: path.basename(t.sortie), width: 1024, height: 1024, duration_s: 80, mode: t.mode });",
    "emit('done', { total_duration_s: 80 });",
  ].join('\n'), 'utf8');
  images = await import('../server/images.mjs');
  // 1.17.3 : légendes automatiques simulées (pas d'Ollama dans les tests).
  (await import('../server/local-ai.mjs')).setCaptionerForTests(({ type }) => `auto ${type}`);
  images.setGpuProbeForTests(async () => ({ procs: [], dedicatedBytes: 1024 ** 3 }));
  images.setImageCommandForTests({ python: process.execPath, script: fakeRet, retoucheScript: fakeRet, importScript: fakeImport, prefixArgs: [] });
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

describe('Version 1.14.0 : import d’images', () => {
  it('importe dans la galerie PRIVÉE, nom neutre, fiche « importée », sans étapes', async () => {
    const res = await upload(PNG);
    assert.equal(res.status, 201, JSON.stringify(res.body));
    assert.match(res.body.id, /^\d{4}-\d{2}-\d{2}_\d{2}-\d{2}-\d{2}_import(_\d+)?$/);
    assert.ok(fsSync.existsSync(path.join(outDir, `${res.body.id}.png`)));
    const { body } = await api('/api/images');
    const item = body.images.find((x) => x.id === res.body.id);
    assert.equal(item.importee, true);
    assert.equal(item.partagee, false);
    assert.equal(item.etapes, null);
    assert.equal(item.prompt, 'Image importée');
    const second = await upload(JPEG);
    assert.equal(second.status, 201);
    assert.notEqual(second.body.id, res.body.id, 'deux imports dans la même seconde : deux noms');
  });

  it('refuse un fichier vide, un fichier qui n’est pas une image, et dit pourquoi l’outil a refusé', async () => {
    assert.equal((await upload(Buffer.alloc(0))).status, 400);
    const txt = await upload(Buffer.from('ceci n’est pas une image, mais un texte assez long'));
    assert.equal(txt.status, 400);
    assert.match(txt.body.error, /pas une image reconnue/);
    const broken = await upload(PNG, '?note=CASSE');
    assert.equal(broken.status, 400);
    assert.match(broken.body.error, /abîmée/);
    const left = fsSync.readdirSync(outDir).filter((n) => n.endsWith('.json')).map((n) => JSON.parse(fsSync.readFileSync(path.join(outDir, n), 'utf8')));
    assert.ok(!left.some((m) => m.prompt === 'CASSE'), 'pas de fiche orpheline');
    assert.ok(!fsSync.readdirSync(os.tmpdir()).some((n) => n.startsWith('nexus-import-') && fsSync.statSync(path.join(os.tmpdir(), n)).mtimeMs > Date.now() - 5000), 'fichier provisoire effacé');
  });

  it('sécurité : le type image n’est accepté QUE pour l’import, et jamais depuis un autre site', async () => {
    const other = await api('/api/images/src-x/retoucher', { method: 'POST', body: PNG, headers: { 'Content-Type': 'image/png' } });
    assert.equal(other.status, 415);
    const cross = await api('/api/images/importer', { method: 'POST', body: PNG, headers: { 'Content-Type': 'image/png', Origin: 'https://exemple.invalid' } });
    assert.equal(cross.status, 403);
    const plain = await api('/api/images/importer', { method: 'POST', body: PNG, headers: { 'Content-Type': 'text/plain' } });
    assert.equal(plain.status, 415);
  });

  it('refuse un fichier de plus de 40 Mo', async () => {
    const big = Buffer.concat([PNG, Buffer.alloc(41 * 1024 * 1024)]);
    const res = await fetch(`${baseUrl}/api/images/importer`, { method: 'POST', body: big, headers: { 'Content-Type': 'image/png' } }).catch((e) => ({ status: 'coupé', e }));
    assert.ok(res.status === 413 || res.status === 'coupé', String(res.status));
  });
});

describe('Version 1.14.0 : images de référence pour « Modifier »', () => {
  it('passe les fichiers des références au moteur, les garde dans la fiche, annonce une durée plus longue', async () => {
    await putImage(outDir, 'src-a');
    await putImage(outDir, 'ref-b');
    await putImage(outDir, 'ref-c');
    const res = await post('/api/images/src-a/retoucher', { type: 'modifier', consigne: 'Mets la personne de l’image 2 dans la scène', references: ['ref-b', 'ref-c'] });
    assert.equal(res.status, 202, JSON.stringify(res.body));
    assert.equal(res.body.job.estimateSec, 90 + 80);
    const last = await images.waitImageJobForTests();
    assert.equal(last.error, '');
    const t = JSON.parse(fsSync.readFileSync(lastTask, 'utf8'));
    assert.deepEqual(t.references, [path.join(outDir, 'ref-b.png'), path.join(outDir, 'ref-c.png')]);
    const made = (await api('/api/images')).body.images.find((x) => x.retouche?.references?.length === 2);
    assert.deepEqual(made.retouche.references, ['ref-b', 'ref-c']);
  });

  it('sans référence : rien ne change pour le moteur', async () => {
    const res = await post('/api/images/src-a/retoucher', { type: 'modifier', consigne: 'Rends le ciel orange' });
    assert.equal(res.status, 202);
    await images.waitImageJobForTests();
    assert.deepEqual(JSON.parse(fsSync.readFileSync(lastTask, 'utf8')).references, []);
  });

  it('refuse plus de 2 références, la même image, une référence introuvable', async () => {
    await putImage(outDir, 'ref-d');
    let res = await post('/api/images/src-a/retoucher', { type: 'modifier', consigne: 'x', references: ['ref-b', 'ref-c', 'ref-d'] });
    assert.equal(res.status, 400);
    assert.match(res.body.error, /2 images de référence au plus/);
    res = await post('/api/images/src-a/retoucher', { type: 'modifier', consigne: 'x', references: ['src-a'] });
    assert.equal(res.status, 400);
    res = await post('/api/images/src-a/retoucher', { type: 'modifier', consigne: 'x', references: ['absente'] });
    assert.equal(res.status, 404);
    res = await post('/api/images/src-a/retoucher', { type: 'modifier', consigne: 'x', references: ['../ref-b'] });
    assert.ok([400, 404].includes(res.status));
  });

  it('image partagée + référence privée : le résultat va dans la galerie PRIVÉE', async () => {
    await putImage(sharedDir, 'partagee-e');
    const res = await post('/api/images/partagee-e/retoucher', { type: 'modifier', consigne: 'Ajoute le chapeau de l’image 2', references: ['ref-b'] });
    assert.equal(res.status, 202);
    await images.waitImageJobForTests();
    const t = JSON.parse(fsSync.readFileSync(lastTask, 'utf8'));
    assert.equal(path.dirname(t.sortie), outDir);
    const made = (await api('/api/images')).body.images.find((x) => x.retouche?.source === 'partagee-e');
    assert.equal(made.partagee, false);
  });

  it('image partagée + référence partagée : le résultat reste partagé', async () => {
    await putImage(sharedDir, 'partagee-f');
    const res = await post('/api/images/partagee-f/retoucher', { type: 'modifier', consigne: 'Même style que l’image 2', references: ['partagee-e'] });
    assert.equal(res.status, 202);
    await images.waitImageJobForTests();
    assert.equal(path.dirname(JSON.parse(fsSync.readFileSync(lastTask, 'utf8')).sortie), sharedDir);
  });
});

describe('Version 1.14.0 : LoRA et entraînement (faux pont, sans carte)', () => {
  let lorasDir;
  let recDir;
  let trainModel;
  let pontTask;
  before(async () => {
    lorasDir = path.join(tempRoot, 'loras');
    recDir = path.join(tempRoot, 'recettes');
    trainModel = path.join(tempRoot, 'modeles', 'z_image_int8_convrot.safetensors');
    pontTask = path.join(tempRoot, 'tache-pont.json');
    await fs.mkdir(lorasDir, { recursive: true });
    await fs.mkdir(recDir, { recursive: true });
    await fs.writeFile(path.join(recDir, 'krea-essai.json'), JSON.stringify({ _nexus: { titre: 'Krea essai', type: 'creation', lora: { modele: '10', encodeur: '6' } }, 6: { class_type: 'CLIPTextEncode', inputs: { text: '{{DESCRIPTION}}' } } }));
    await fs.writeFile(path.join(recDir, 'krea-fam.json'), JSON.stringify({ _nexus: { titre: 'Krea famille', type: 'creation', modele: 'Krea 2 Turbo int8 (ComfyUI)', lora: { modele: '10', encodeur: '6' } }, 6: { class_type: 'CLIPTextEncode', inputs: { text: '{{DESCRIPTION}}' } } }));
    await fs.writeFile(path.join(recDir, 'z-fam.json'), JSON.stringify({ _nexus: { titre: 'Z famille', type: 'creation', famille: 'zimage', lora: { modele: '1', encodeur: '6' } }, 6: { class_type: 'CLIPTextEncode', inputs: { text: '{{DESCRIPTION}}' } } }));
    await fs.writeFile(path.join(recDir, 'sans-lora.json'), JSON.stringify({ _nexus: { titre: 'Sans LoRA', type: 'creation' }, 6: { class_type: 'CLIPTextEncode', inputs: { text: '{{DESCRIPTION}}' } } }));
    await fs.writeFile(path.join(lorasDir, 'style-telecharge.safetensors'), 'x');
    await fs.writeFile(path.join(lorasDir, 'nexus-ancienne.safetensors'), 'x');
    await fs.writeFile(path.join(lorasDir, 'nexus-ancienne.nexus.json'), JSON.stringify({ titre: 'Ancienne', declencheur: 'zqxold', created_at: '2026-12-01T10:00:00' }));
    const fakePont = path.join(tempRoot, 'faux-pont.mjs');
    await fs.writeFile(fakePont, [
      "import fs from 'node:fs';",
      "import path from 'node:path';",
      "const t = JSON.parse(fs.readFileSync(process.argv[2], 'utf8'));",
      `fs.writeFileSync(${JSON.stringify(pontTask)}, JSON.stringify(t));`,
      "const emit = (type, d = {}) => console.log('@@EVENT ' + JSON.stringify({ type, ...d }));",
      "if (t.mode === 'entrainement') {",
      "  for (let i = 1; i <= 3; i++) emit('step', { step: i, steps: t.etapes });",
      "  fs.writeFileSync(t.sortie, 'LORA');",
      "  emit('image_done', { filename: path.basename(t.sortie), width: 0, height: 0, duration_s: 1200, mode: 'entrainement' });",
      "} else {",
      "  const name = '2026-12-10_23-00-00_s' + t.seed + '.png';",
      `  fs.writeFileSync(path.join(t.output_dir, name), Buffer.from('${PNG.toString('base64')}', 'base64'));`,
      "  const rec = { filename: name, prompt: t.prompts[0], seed: t.seed, width: 1024, height: 1024, steps: 8, recette: 'krea-essai', ...(t.lora ? { lora: { fichier: t.lora.fichier, force: t.lora.force } } : {}) };",
      "  fs.writeFileSync(path.join(t.output_dir, name.replace('.png', '.json')), JSON.stringify(rec));",
      "  emit('image_done', rec);",
      "}",
      "emit('done', {});",
    ].join('\n'), 'utf8');
    images.setImageCommandForTests({ python: process.execPath, script: fakePont, comfyScript: fakePont, retoucheScript: fakePont, recettesDir: recDir, lorasDir, trainModelFile: trainModel, prefixArgs: [] });
  });

  it('état : liste des LoRA (celles de NEXUS d’abord), recettes « LoRA possible », modèle d’entraînement absent', async () => {
    const { body } = await api('/api/images');
    assert.deepEqual(body.loras.map((l) => [l.fichier, l.nexus, l.declencheur]), [['nexus-ancienne.safetensors', true, 'zqxold'], ['style-telecharge.safetensors', false, '']]);
    assert.equal(body.moteurs.find((m) => m.id === 'recette:krea-essai').lora, true);
    assert.equal(body.moteurs.find((m) => m.id === 'recette:sans-lora').lora, false);
    assert.equal(body.entrainement.modelePresent, false);
    assert.deepEqual(body.entrainement.reglages.map((r) => r.id), ['rapide', 'normal', 'soigne']);
  });

  it('création avec une LoRA : le pont reçoit fichier, force bornée et mot déclencheur ; la fiche la garde', async () => {
    const res = await post('/api/images', { prompt: 'Un phare au crépuscule', moteur: 'recette:krea-essai', lora: { fichier: 'nexus-ancienne.safetensors', force: 3 } });
    assert.equal(res.status, 202, JSON.stringify(res.body));
    assert.deepEqual(res.body.job.lora, { fichier: 'nexus-ancienne.safetensors', titre: 'Ancienne', force: 1.5 });
    await images.waitImageJobForTests();
    const t = JSON.parse(fsSync.readFileSync(pontTask, 'utf8'));
    assert.deepEqual(t.lora, { fichier: 'nexus-ancienne.safetensors', force: 1.5, declencheur: 'zqxold' });
    const made = (await api('/api/images')).body.images.find((x) => x.lora);
    assert.deepEqual(made.lora, { fichier: 'nexus-ancienne.safetensors', force: 1.5 });
  });

  it('LoRA refusée : sur Z-Image, sur une recette sans branchement, LoRA inconnue', async () => {
    assert.equal((await post('/api/images', { prompt: 'x', lora: { fichier: 'nexus-ancienne.safetensors' } })).status, 400);
    assert.equal((await post('/api/images', { prompt: 'x', moteur: 'recette:sans-lora', lora: { fichier: 'nexus-ancienne.safetensors' } })).status, 400);
    assert.equal((await post('/api/images', { prompt: 'x', moteur: 'recette:krea-essai', lora: { fichier: '../../secret.safetensors' } })).status, 404);
  });

  it('entraînement : refusé tant que le modèle n’est pas là, puis contrôles (nombre d’images, mot déclencheur)', async () => {
    const four = ['src-a', 'ref-b', 'ref-c', 'ref-d'].map((id) => ({ id }));
    let res = await post('/api/images/entrainer', { titre: 'Léa', declencheur: 'zqxlea', images: four });
    assert.equal(res.status, 409);
    assert.equal(res.body.code, 'train-model-missing');
    await fs.mkdir(path.dirname(trainModel), { recursive: true });
    await fs.writeFile(trainModel, 'x');
    assert.equal((await api('/api/images')).body.entrainement.modelePresent, true);
    res = await post('/api/images/entrainer', { titre: 'Léa', declencheur: 'zqxlea', images: four.slice(0, 3) });
    assert.equal(res.status, 400);
    assert.match(res.body.error, /au moins 4 images/);
    res = await post('/api/images/entrainer', { titre: 'Léa', declencheur: 'deux mots', images: four });
    assert.equal(res.status, 400);
    res = await post('/api/images/entrainer', { titre: '', declencheur: 'zqxlea', images: four });
    assert.equal(res.status, 400);
    res = await post('/api/images/entrainer', { titre: 'Léa', declencheur: 'zqxlea', images: [...four.slice(0, 3), { id: 'absente' }] });
    assert.equal(res.status, 404);
  });

  it('entraînement : la tâche du pont (photos, légendes, réglage), la LoRA rangée avec sa fiche, nom déjà pris', async () => {
    const imgs = [{ id: 'src-a', legende: 'assise sur un banc' }, { id: 'ref-b' }, { id: 'ref-c' }, { id: 'partagee-e' }];
    const res = await post('/api/images/entrainer', { titre: 'Léa à la plage', declencheur: 'zqxlea', type: 'personne', reglage: 'rapide', images: imgs });
    assert.equal(res.status, 202, JSON.stringify(res.body));
    assert.equal(res.body.job.kind, 'entrainement');
    assert.equal(res.body.job.stepTotal, 400);
    assert.match(res.body.job.modele, /Z-Image de base/);
    await images.waitImageJobForTests();
    const t = JSON.parse(fsSync.readFileSync(pontTask, 'utf8'));
    assert.equal(t.mode, 'entrainement');
    assert.equal(t.sortie, path.join(lorasDir, 'nexus-lea-a-la-plage.safetensors'));
    assert.deepEqual([t.etapes, t.rang, t.cote, t.declencheur], [400, 16, 512, 'zqxlea']);
    assert.equal(t.modele_brut, 'z_image_int8_convrot.safetensors');
    assert.deepEqual(t.images.map((i) => [path.basename(i.fichier), i.legende]), [['src-a.png', 'assise sur un banc'], ['ref-b.png', 'auto personne'], ['ref-c.png', 'auto personne'], ['partagee-e.png', 'auto personne']]);
    // 1.17.3 : la légende écrite est gardée ; les autres sont faites par l'IA locale (simulée ici).
    assert.deepEqual((await api('/api/images')).body.last.legendesAuto, { faites: 3, total: 3 });
    const side = JSON.parse(fsSync.readFileSync(path.join(lorasDir, 'nexus-lea-a-la-plage.nexus.json'), 'utf8'));
    assert.equal(side.titre, 'Léa à la plage');
    assert.equal(side.declencheur, 'zqxlea');
    assert.equal(side.photos, 4);
    assert.equal(side.famille, 'zimage');
    assert.ok(!JSON.stringify(side).includes('banc'), 'la fiche ne garde rien des légendes');
    const st = (await api('/api/images')).body;
    assert.equal(st.loras[0].fichier, 'nexus-lea-a-la-plage.safetensors');
    assert.equal(st.last.loraFaite, 'nexus-lea-a-la-plage.safetensors');
    // 1.17.0 : une LoRA Z-Image est refusée avec une recette Krea 2, acceptée avec une recette Z-Image.
    assert.equal(st.loras[0].famille, 'zimage');
    assert.equal(st.moteurs.find((m) => m.id === 'recette:krea-fam').famille, 'krea2');
    const wrong = await post('/api/images', { prompt: 'Un phare', moteur: 'recette:krea-fam', lora: { fichier: 'nexus-lea-a-la-plage.safetensors' } });
    assert.equal(wrong.status, 400);
    assert.equal(wrong.body.code, 'lora-famille');
    const ok = await post('/api/images', { prompt: 'Un phare', moteur: 'recette:z-fam', lora: { fichier: 'nexus-lea-a-la-plage.safetensors' } });
    assert.equal(ok.status, 202, JSON.stringify(ok.body));
    await images.waitImageJobForTests();
    // 1.17.1 (audit B10.1) : comparer avec une recette Krea 2 : la LoRA Z-Image n'est pas passée au 2e moteur.
    const cmp = await post('/api/images', { prompt: 'Un phare', moteur: 'recette:z-fam', comparer: 'recette:krea-fam', lora: { fichier: 'nexus-lea-a-la-plage.safetensors' } });
    assert.equal(cmp.status, 202, JSON.stringify(cmp.body));
    await images.waitImageJobForTests();
    for (let i = 0; i < 200 && !(await api('/api/images')).body.job; i++) await new Promise((r) => setTimeout(r, 25));
    await images.waitImageJobForTests();
    const after = (await api('/api/images')).body.last;
    assert.ok(!after.error, after.error);
    const t2 = JSON.parse(fsSync.readFileSync(pontTask, 'utf8'));
    assert.match(String(t2.recette), /krea-fam/, 'la 2e étape a bien tourné');
    assert.equal(t2.loras, undefined, '2e moteur sans la LoRA Z-Image');
    assert.ok(!JSON.stringify(side).includes('auto personne'), 'la fiche ne garde rien des légendes automatiques');
    const again = await post('/api/images/entrainer', { titre: 'Léa à la plage', declencheur: 'zqxlea', images: imgs });
    assert.equal(again.status, 409);
    assert.equal(again.body.code, 'lora-exists');
    const replace = await post('/api/images/entrainer', { titre: 'Léa à la plage', declencheur: 'zqxlea', type: 'style', images: imgs, remplacer: true, legendesAuto: false });
    assert.equal(replace.status, 202);
    await images.waitImageJobForTests();
    assert.equal(JSON.parse(fsSync.readFileSync(pontTask, 'utf8')).images[1].legende, '', 'case décochée : pas de légende automatique');
  });

  it('supprimer : seulement une LoRA faite par NEXUS', async () => {
    assert.equal((await api('/api/images/loras/style-telecharge.safetensors', { method: 'DELETE' })).status, 403);
    assert.equal((await api(`/api/images/loras/${encodeURIComponent('..\\x.safetensors')}`, { method: 'DELETE' })).status, 400);
    const res = await api('/api/images/loras/nexus-lea-a-la-plage.safetensors', { method: 'DELETE' });
    assert.equal(res.status, 200);
    assert.ok(!fsSync.existsSync(path.join(lorasDir, 'nexus-lea-a-la-plage.safetensors')));
    assert.ok(!fsSync.existsSync(path.join(lorasDir, 'nexus-lea-a-la-plage.nexus.json')));
    assert.ok(fsSync.existsSync(path.join(lorasDir, 'style-telecharge.safetensors')));
  });
});
