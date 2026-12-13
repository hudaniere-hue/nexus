import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import fsSync from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';

/**
 * Version 1.15.0 de NEXUS : panneau de la carte graphique (qui l'occupe), préférées et agrandissement groupé, menu Style
 * (styles officiels de Krea 2), plusieurs LoRA à la fois, « le style d'une de mes images ». Faux ponts node (mêmes
 * contrats que studio-comfy.py et studio-retoucher.py), aucune carte graphique ; descriptions inventées.
 */

let tempRoot;
let dataDir;
let outDir;
let server;
let baseUrl;
let images;
let pontTask;
let recDir;
let lorasDir;
let probe = { procs: [], dedicatedBytes: 1024 ** 3, users: [] };
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==', 'base64');

async function api(route, options = {}) {
  const res = await fetch(`${baseUrl}${route}`, { ...options, headers: { 'Content-Type': 'application/json', ...(options.headers || {}) } });
  return { status: res.status, body: await res.json().catch(() => ({})) };
}
const post = (route, body = {}) => api(route, { method: 'POST', body: JSON.stringify(body) });
const putImage = async (id, meta = {}) => {
  await fs.mkdir(outDir, { recursive: true });
  await fs.writeFile(path.join(outDir, `${id}.png`), PNG);
  await fs.writeFile(path.join(outDir, `${id}.json`), JSON.stringify({ filename: `${id}.png`, prompt: 'Un phare inventé', seed: 7, width: 1024, height: 1024, steps: 9, ...meta }));
};
const task = () => JSON.parse(fsSync.readFileSync(pontTask, 'utf8'));
const GO = 1024 ** 3;

before(async () => {
  tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'nexus-v115-'));
  dataDir = path.join(tempRoot, 'data');
  outDir = path.join(dataDir, 'images');
  recDir = path.join(tempRoot, 'recettes');
  lorasDir = path.join(tempRoot, 'loras');
  pontTask = path.join(tempRoot, 'tache-pont.json');
  await fs.mkdir(dataDir, { recursive: true });
  await fs.mkdir(recDir, { recursive: true });
  await fs.mkdir(lorasDir, { recursive: true });
  process.env.NEXUS_DATA_DIR = dataDir;
  process.env.NEXUS_NO_QUOTA = '1';
  process.env.NEXUS_NO_DRIVE_WATCH = '1';
  process.env.NEXUS_OLLAMA_URL = 'http://127.0.0.1:11497';
  await fs.writeFile(path.join(dataDir, 'projects.json'), '[]', 'utf8');
  const enc = { 6: { class_type: 'CLIPTextEncode', inputs: { text: '{{DESCRIPTION}}' } } };
  await fs.writeFile(path.join(recDir, 'krea2.json'), JSON.stringify({ _nexus: { titre: 'Krea 2', type: 'creation', mpx: 2, memoireGo: 14, lora: { modele: '10', encodeur: '6' } }, ...enc }));
  await fs.writeFile(path.join(recDir, 'krea2-style-image.json'), JSON.stringify({ _nexus: { titre: 'Krea 2 · style d’une de mes images', type: 'creation', styleImage: true, lora: { modele: '15', encodeur: '52', champ: 'prompt' } }, 52: { class_type: 'TextEncodeQwenImageEditPlus', inputs: { prompt: '{{DESCRIPTION}}' } }, 69: { class_type: 'LoadImage', inputs: { image: '{{IMAGE}}' } } }));
  await fs.writeFile(path.join(recDir, 'seedvr2-x2-rapide.json'), JSON.stringify({ _nexus: { titre: '×2 SeedVR2 rapide (3B)', type: 'agrandir', facteur: 2, estimationSec: 35, memoireGo: 5.5, maxPixels: 2400000 }, 1: { class_type: 'LoadImage', inputs: { image: '{{IMAGE}}' } } }));
  for (const f of ['krea2_softwatercolor', 'krea2_retroanime', 'krea2_style_reference', 'nexus-lea']) await fs.writeFile(path.join(lorasDir, `${f}.safetensors`), 'x');
  await fs.writeFile(path.join(lorasDir, 'nexus-lea.nexus.json'), JSON.stringify({ titre: 'Léa', declencheur: 'zqxlea', created_at: '2026-12-10T10:00:00' }));
  // Faux pont : création (un fichier par description), lot d'agrandissement (« lot » ou « recettes »), retouche simple.
  const fakePont = path.join(tempRoot, 'faux-pont.mjs');
  await fs.writeFile(fakePont, [
    "import fs from 'node:fs';",
    "import path from 'node:path';",
    "if (process.argv[2] === '--serve') {",
    "  const box = process.argv[4];",
    "  const say = (type, d = {}) => console.log('@@EVENT ' + JSON.stringify({ type, ...d }));",
    "  fs.writeFileSync(box + '.minutes', process.argv[3]);",
    "  say('warm_idle');",
    "  setInterval(() => {",
    "    if (fs.existsSync(path.join(box, 'stop'))) process.exit(0);",
    "    for (const f of fs.readdirSync(box).filter((x) => x.endsWith('.demande'))) {",
    "      const p = fs.readFileSync(path.join(box, f), 'utf8').trim();",
    "      fs.unlinkSync(path.join(box, f));",
    "      const t = JSON.parse(fs.readFileSync(p, 'utf8'));",
    `      fs.writeFileSync(${JSON.stringify(pontTask)}, JSON.stringify({ ...t, servi: process.pid }));`,
    "      if (t.prompts[0].includes('panne')) { say('error', { message: 'RuntimeError: panne simulée' }); say('warm_idle'); continue; }",
    "      const name = '2026-12-11_02-00-0' + (t.seed % 10) + '_s' + t.seed + '.png';",
    `      fs.writeFileSync(path.join(t.output_dir, name), Buffer.from('${PNG.toString('base64')}', 'base64'));`,
    "      const rec = { filename: name, prompt: t.prompts[0], seed: t.seed, width: 1024, height: 1024, steps: 9, model: 'Z-Image-Turbo (gardé prêt)' };",
    "      fs.writeFileSync(path.join(t.output_dir, name.replace('.png', '.json')), JSON.stringify(rec));",
    "      say('image_done', rec); say('done', {}); say('warm_idle');",
    "    }",
    "  }, 40);",
    "} else {",
    "const t = JSON.parse(fs.readFileSync(process.argv[2], 'utf8'));",
    `fs.writeFileSync(${JSON.stringify(pontTask)}, JSON.stringify(t));`,
    "const emit = (type, d = {}) => console.log('@@EVENT ' + JSON.stringify({ type, ...d }));",
    "if (t.mode === 'lot' || t.mode === 'recettes') {",
    "  t.items.forEach((it, k) => {",
    "    emit('image_start', { index: k + 1, total: t.items.length });",
    "    if (it.source.includes('casse')) return;",
    "    fs.copyFileSync(it.source, it.sortie);",
    "    emit('image_done', { index: k + 1, filename: path.basename(it.sortie), width: 2048, height: 2048, duration_s: 30, mode: 'agrandir' });",
    "  });",
    "} else if (t.mode === 'composer') {",
    "  fs.copyFileSync(t.source, t.sortie);",
    "  emit('image_done', { filename: path.basename(t.sortie), width: 1024, height: 1024, duration_s: 30, mode: 'composer' });",
    "} else if (t.mode === 'detailler') {",
    "  fs.copyFileSync(t.source, t.sortie);",
    "  emit('image_done', { filename: path.basename(t.sortie), width: 1024, height: 1024, duration_s: 40, mode: 'detailler', objets: 3, trouves: 5 });",
    "} else if (t.mode === 'zone' || t.mode === 'cadre') {",
    "  if (t.masque) fs.copyFileSync(t.masque, t.sortie + '.masque-vu');",
    "  fs.copyFileSync(t.source, t.sortie);",
    "  emit('image_done', { filename: path.basename(t.sortie), width: 1024 + (t.gauche || 0) + (t.droite || 0), height: 1024 + (t.haut || 0) + (t.bas || 0), duration_s: 25, mode: t.mode });",
    "} else if (t.mode === 'detourer') {",
    "  fs.copyFileSync(t.source, t.sortie);",
    "  emit('image_done', { filename: path.basename(t.sortie), width: 1024, height: 1024, duration_s: 20, mode: 'detourer', garde: 0.4 });",
    "} else {",
    "  const name = '2026-12-11_01-00-0' + (t.recette ? 1 : 0) + '_s' + t.seed + '.png';",
    `  fs.writeFileSync(path.join(t.output_dir, name), Buffer.from('${PNG.toString('base64')}', 'base64'));`,
    "  const rec = { filename: name, prompt: t.prompts[0], seed: t.seed, width: 1024, height: 1024, steps: 8, recette: path.basename(t.recette || 'x.json', '.json'), ...(t.loras ? { loras: t.loras.map((x) => ({ fichier: x.fichier, force: x.force })), lora: { fichier: t.loras[0].fichier, force: t.loras[0].force } } : {}), ...(t.style ? { style: t.style } : {}), ...(t.image_style_id ? { style_image: t.image_style_id } : {}) };",
    "  fs.writeFileSync(path.join(t.output_dir, name.replace('.png', '.json')), JSON.stringify(rec));",
    "  emit('image_done', rec);",
    "}",
    "emit('done', {});",
    "}",
  ].join('\n'), 'utf8');
  images = await import('../server/images.mjs');
  images.setGpuProbeForTests(async () => probe);
  images.setImageCommandForTests({ python: process.execPath, script: fakePont, comfyScript: fakePont, retoucheScript: fakePont, recettesDir: recDir, lorasDir, prefixArgs: [] });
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

describe('Version 1.15.0 : qui occupe la carte graphique', () => {
  it('classe les programmes : Windows, applis connues, NEXUS, jeu inconnu (≥ 1 Go), petit programme inconnu', () => {
    const users = images.classifyGpuUsers([
      { pid: 1, name: 'dwm', bytes: 2.6 * GO },
      { pid: 2, name: 'Discord', bytes: 0.5 * GO },
      { pid: 3, name: 'ForzaHorizon6', title: 'Forza Horizon 6', bytes: 10.3 * GO },
      { pid: 4, name: 'python', bytes: 12 * GO },
      { pid: 5, name: 'outilbizarre', bytes: 0.2 * GO },
    ], { ownPids: [4] });
    const by = Object.fromEntries(users.map((u) => [u.pid, u]));
    assert.equal(by[1].famille, 'windows');
    assert.equal(by[2].famille, 'appli');
    assert.equal(by[3].famille, 'jeu');
    assert.equal(by[3].nom, 'Forza Horizon 6');
    assert.equal(by[4].famille, 'nexus-lot');
    assert.equal(by[5].famille, 'autre');
    assert.deepEqual(users.map((u) => u.pid), [4, 3, 1, 2, 5], 'les plus gros d’abord');
  });

  it('un jeu ouvert bloque la création avec son nom ; le panneau reçoit place libre et programmes', async () => {
    probe = { procs: [], dedicatedBytes: 13 * GO, sharedBytes: 0.4 * GO, users: [{ pid: 3, name: 'ForzaHorizon6', title: 'Forza Horizon 6', bytes: 10.3 * GO }, { pid: 1, name: 'dwm', bytes: 2.6 * GO }] };
    const { body } = await api('/api/images/carte?force=1');
    assert.equal(body.jeu, true);
    assert.match(body.reasons.join(' '), /Forza Horizon 6 \(10,3 Go\)/);
    assert.equal(body.totalBytes, 16 * GO);
    assert.equal(body.libreBytes, 3 * GO);
    assert.equal(body.users.length, 2);
    const refused = await post('/api/images', { prompt: 'Un phare inventé' });
    assert.equal(refused.status, 409);
    assert.equal(refused.body.code, 'gpu-busy');
    probe = { procs: [], dedicatedBytes: 1 * GO, users: [] };
    assert.deepEqual((await api('/api/images/carte?force=1')).body.reasons, []);
  });

  it('chaque moteur dit la mémoire qu’il lui faut (memoireGo)', async () => {
    const { body } = await api('/api/images');
    assert.equal(body.moteurs.find((m) => m.id === 'zimage').memoireGo, 13);
    assert.equal(body.moteurs.find((m) => m.id === 'recette:krea2').memoireGo, 14);
    assert.equal(body.agrandisseurs.find((m) => m.id === 'recette:seedvr2-x2-rapide').memoireGo, 5.5);
  });
});

describe('Version 1.15.0 : préférées et agrandissement groupé', () => {
  before(async () => {
    for (const id of ['2026-12-11_00-00-01_s1', '2026-12-11_00-00-02_s2', '2026-12-11_00-00-03_s3']) await putImage(id);
    await putImage('2026-12-11_00-00-04_s4', { width: 4096, height: 4096 });
  });

  it('étoile : posée, listée dans « favoris », retirée ; le reste de la fiche ne change pas', async () => {
    const id = '2026-12-11_00-00-01_s1';
    let res = await post(`/api/images/${id}/favori`, { favori: true });
    assert.equal(res.status, 200);
    assert.deepEqual(res.body, { id, favori: true });
    const side = JSON.parse(fsSync.readFileSync(path.join(outDir, `${id}.json`), 'utf8'));
    assert.equal(side.favori, true);
    assert.equal(side.prompt, 'Un phare inventé');
    let { body } = await api('/api/images');
    assert.deepEqual(body.favoris.map((x) => x.id), [id]);
    assert.equal(body.images.find((x) => x.id === id).favori, true);
    await post(`/api/images/${id}/favori`, { favori: false });
    ({ body } = await api('/api/images'));
    assert.deepEqual(body.favoris, []);
    assert.ok(!('favori' in JSON.parse(fsSync.readFileSync(path.join(outDir, `${id}.json`), 'utf8'))));
    assert.equal((await post('/api/images/inconnue-xyz/favori', { favori: true })).status, 404);
    assert.equal((await post('/api/images/..%2F..%2Fsecret/favori', { favori: true })).status, 400);
  });

  it('lot Real-ESRGAN : un seul travail, une nouvelle image par original, originaux intacts, trop grande écartée', async () => {
    const ids = ['2026-12-11_00-00-01_s1', '2026-12-11_00-00-02_s2', '2026-12-11_00-00-04_s4'];
    const res = await post('/api/images/agrandir-lot', { ids, type: 'agrandir2' });
    assert.equal(res.status, 202, JSON.stringify(res.body));
    assert.equal(res.body.job.total, 2);
    assert.equal(res.body.job.lotAgrandir, true);
    await images.waitImageJobForTests();
    const t = task();
    assert.equal(t.mode, 'lot');
    assert.equal(t.facteur, 2);
    assert.equal(t.items.length, 2);
    assert.ok(t.items.every((x) => path.dirname(x.sortie) === outDir && !ids.some((id) => x.sortie.includes(id))), 'jamais par-dessus un original');
    const { body } = await api('/api/images');
    const made = body.images.filter((x) => x.retouche && x.retouche.mode === 'agrandir');
    assert.equal(made.length, 2);
    assert.deepEqual(made.map((x) => x.retouche.source).sort(), ids.slice(0, 2).sort());
    assert.equal(body.last.done, 2);
    for (const id of ids) assert.ok(fsSync.existsSync(path.join(outDir, `${id}.png`)));
  });

  it('lot avec une recette ComfyUI (SeedVR2 rapide) : mode « recettes », fichier de la recette', async () => {
    const res = await post('/api/images/agrandir-lot', { ids: ['2026-12-11_00-00-03_s3'], type: 'recette:seedvr2-x2-rapide' });
    assert.equal(res.status, 202, JSON.stringify(res.body));
    await images.waitImageJobForTests();
    const t = task();
    assert.equal(t.mode, 'recettes');
    assert.equal(path.basename(t.recette), 'seedvr2-x2-rapide.json');
  });

  it('refus : liste vide, type inconnu, trop d’images, seulement des images trop grandes', async () => {
    assert.equal((await post('/api/images/agrandir-lot', { ids: [], type: 'agrandir2' })).status, 400);
    assert.equal((await post('/api/images/agrandir-lot', { ids: ['2026-12-11_00-00-01_s1'], type: 'magie' })).status, 400);
    assert.equal((await post('/api/images/agrandir-lot', { ids: ['2026-12-11_00-00-01_s1'], type: 'recette:inconnue' })).status, 400);
    assert.equal((await post('/api/images/agrandir-lot', { ids: Array.from({ length: 25 }, (_, i) => `x${i}`), type: 'agrandir2' })).status, 400);
    const big = await post('/api/images/agrandir-lot', { ids: ['2026-12-11_00-00-04_s4'], type: 'agrandir2' });
    assert.equal(big.status, 400);
    assert.match(big.body.error, /trop grande/);
  });
});

describe('Version 1.15.0 : menu Style et plusieurs LoRA', () => {
  it('les styles officiels ont un nom français et leur phrase ; la LoRA de référence de style est cachée', async () => {
    const { body } = await api('/api/images');
    const by = Object.fromEntries(body.loras.map((l) => [l.fichier, l]));
    assert.equal(by['krea2_softwatercolor.safetensors'].titre, 'Aquarelle douce');
    assert.equal(by['krea2_softwatercolor.safetensors'].declencheur, 'art deco watercolor style');
    assert.equal(by['krea2_softwatercolor.safetensors'].style, true);
    assert.equal(by['nexus-lea.safetensors'].style, false);
    assert.ok(!by['krea2_style_reference.safetensors']);
    assert.equal(body.loras[0].fichier, 'nexus-lea.safetensors', 'les LoRA de NEXUS d’abord');
  });

  it('un style + une LoRA à soi : le pont reçoit les deux phrases ; la fiche garde la liste et le style', async () => {
    const res = await post('/api/images', { prompt: 'Une femme sur un quai', moteur: 'recette:krea2', loras: [{ fichier: 'krea2_retroanime.safetensors', force: 0.8 }, { fichier: 'nexus-lea.safetensors', force: 1 }] });
    assert.equal(res.status, 202, JSON.stringify(res.body));
    assert.equal(res.body.job.lora.titre, 'Anime rétro + Léa');
    await images.waitImageJobForTests();
    const t = task();
    assert.deepEqual(t.loras, [{ fichier: 'krea2_retroanime.safetensors', force: 0.8, declencheur: 'purple retro anime style' }, { fichier: 'nexus-lea.safetensors', force: 1, declencheur: 'zqxlea' }]);
    assert.equal(t.style, 'Anime rétro');
    const made = (await api('/api/images')).body.images.find((x) => x.style);
    assert.equal(made.style, 'Anime rétro');
    assert.equal(made.loras.length, 2);
  });

  it('refus : plus de trois LoRA ; un style sur Z-Image', async () => {
    const four = ['krea2_retroanime', 'krea2_softwatercolor', 'nexus-lea', 'krea2_retroanime'].map((f) => ({ fichier: `${f}.safetensors` }));
    assert.equal((await post('/api/images', { prompt: 'x', moteur: 'recette:krea2', loras: four })).status, 400);
    assert.equal((await post('/api/images', { prompt: 'x', loras: [{ fichier: 'krea2_retroanime.safetensors' }] })).status, 400);
  });

  it('« style d’une de mes images » : image exigée, trouvée dans la galerie, passée au pont, notée dans la fiche', async () => {
    const { body } = await api('/api/images');
    assert.equal(body.moteurs.find((m) => m.id === 'recette:krea2-style-image').styleImage, true);
    assert.equal(body.moteurs.find((m) => m.id === 'recette:krea2').styleImage, false);
    assert.equal((await post('/api/images', { prompt: 'Un renard', moteur: 'recette:krea2-style-image' })).status, 400);
    assert.equal((await post('/api/images', { prompt: 'Un renard', moteur: 'recette:krea2-style-image', styleImage: 'absente-xyz' })).status, 404);
    const res = await post('/api/images', { prompt: 'Un renard', moteur: 'recette:krea2-style-image', styleImage: '2026-12-11_00-00-02_s2' });
    assert.equal(res.status, 202, JSON.stringify(res.body));
    await images.waitImageJobForTests();
    const t = task();
    assert.equal(t.image_style, path.join(outDir, '2026-12-11_00-00-02_s2.png'));
    assert.equal(t.image_style_id, '2026-12-11_00-00-02_s2');
    const made = (await api('/api/images')).body.images.find((x) => x.styleImage);
    assert.equal(made.styleImage, '2026-12-11_00-00-02_s2');
  });
});

describe('Version 1.15.0 : comparer deux moteurs', () => {
  it('le second moteur part tout seul, même graine ; les images des deux portent le même repère', async () => {
    const res = await post('/api/images', { prompt: 'Un moulin inventé', graine: 4321, comparer: 'recette:krea2' });
    assert.equal(res.status, 202, JSON.stringify(res.body));
    assert.equal(res.body.job.comparaison.etape, 1);
    assert.ok(!('suite' in res.body.job), 'la suite reste côté serveur');
    await images.waitImageJobForTests();
    for (let i = 0; i < 50 && !(images.imageJobRunning() || task().recette); i++) await new Promise((r) => setTimeout(r, 20));
    await images.waitImageJobForTests();
    const t = task();
    assert.equal(path.basename(t.recette), 'krea2.json', 'le second lot est celui de Krea 2');
    assert.equal(t.seed, 4321);
    const made = (await api('/api/images')).body.images.filter((x) => x.prompt === 'Un moulin inventé');
    assert.equal(made.length, 2);
    assert.ok(made[0].comparaison && made[0].comparaison === made[1].comparaison);
  });

  it('refus : même moteur des deux côtés, moteur inconnu, trop d’images', async () => {
    assert.equal((await post('/api/images', { prompt: 'x', comparer: 'zimage' })).status, 400);
    assert.equal((await post('/api/images', { prompt: 'x', comparer: 'recette:inconnue' })).status, 400);
    assert.equal((await post('/api/images', { prompt: 'x', comparer: 'recette:krea2-style-image' })).status, 400);
    assert.equal((await post('/api/images', { prompt: 'x || y || z', nombre: 2, comparer: 'recette:krea2' })).status, 400);
  });
});

describe('Version 1.16.0 : détourer', () => {
  it('passe par le pont ComfyUI avec fond et précision ; la fiche dit « transparent » ; réglages inconnus ramenés au défaut', async () => {
    await putImage('2026-12-11_00-00-05_s5');
    let res = await post('/api/images/2026-12-11_00-00-05_s5/retoucher', { type: 'detourer', fond: 'transparent', precision: 'fin' });
    assert.equal(res.status, 202, JSON.stringify(res.body));
    assert.match(res.body.job.prompt, /Détourer \(fond transparent\), détails fins/);
    await images.waitImageJobForTests();
    let t = task();
    assert.equal(t.mode, 'detourer');
    assert.equal(t.fond, 'transparent');
    assert.equal(t.precision, 'fin');
    assert.equal(path.dirname(t.sortie), outDir);
    const made = (await api('/api/images')).body.images.find((x) => x.retouche?.mode === 'detourer');
    assert.equal(made.transparent, true);
    assert.equal(made.retouche.source, '2026-12-11_00-00-05_s5');
    assert.deepEqual(made.retouche.reglages, { fond: 'transparent', precision: 'fin' });
    res = await post('/api/images/2026-12-11_00-00-05_s5/retoucher', { type: 'detourer', fond: '<script>', precision: 42 });
    assert.equal(res.status, 202);
    await images.waitImageJobForTests();
    t = task();
    assert.equal(t.fond, 'transparent');
    assert.equal(t.precision, 'normal');
    // 1.17.1 : fonds noir et flou (annoncés au README depuis la 1.15.0) ; pas de transparence.
    res = await post('/api/images/2026-12-11_00-00-05_s5/retoucher', { type: 'detourer', fond: 'flou' });
    assert.equal(res.status, 202);
    assert.match(res.body.job.prompt, /Détourer \(fond flou\)/);
    await images.waitImageJobForTests();
    assert.equal(task().fond, 'flou');
    const flou = (await api('/api/images')).body.images.find((x) => x.retouche?.reglages?.fond === 'flou');
    assert.ok(flou && !flou.transparent);
  });
});

describe('Version 1.16.0 : retoucher une zone et agrandir le cadre', () => {
  const MASK = 'data:image/png;base64,' + PNG.toString('base64');
  it('zone : le masque peint est transmis au pont puis effacé ; description et inversion gardées dans la fiche', async () => {
    await putImage('2026-12-11_00-00-06_s6');
    const res = await post('/api/images/2026-12-11_00-00-06_s6/retoucher', { type: 'zone', masque: MASK, description: 'a white swan', inverse: true });
    assert.equal(res.status, 202, JSON.stringify(res.body));
    assert.match(res.body.job.prompt, /Refaire autour de la zone : « a white swan »/);
    assert.equal('tempFiles' in res.body.job, false, 'chemins internes non montrés à la page');
    await images.waitImageJobForTests();
    const t = task();
    assert.equal(t.mode, 'zone');
    assert.equal(t.description, 'a white swan');
    assert.equal(t.inverse, true);
    assert.ok(fsSync.existsSync(t.sortie + '.masque-vu'), 'le pont a reçu le masque');
    assert.equal(fsSync.existsSync(t.masque), false, 'masque temporaire effacé après le travail');
    const made = (await api('/api/images')).body.images.find((x) => x.retouche?.mode === 'zone');
    assert.deepEqual(made.retouche.reglages, { description: 'a white swan', inverse: true });
  });
  it('zone : refusée sans masque, avec un masque qui n’est pas un PNG, trop lourd, ou sans description', async () => {
    const id = '2026-12-11_00-00-06_s6';
    for (const [body, re] of [
      [{ type: 'zone', description: 'x' }, /Peins d’abord/],
      [{ type: 'zone', masque: 'data:image/png;base64,' + Buffer.from('pas une image').toString('base64'), description: 'x' }, /PNG attendu/],
      [{ type: 'zone', masque: 'data:image/png;base64,' + Buffer.concat([PNG, Buffer.alloc(720 * 1024)]).toString('base64'), description: 'x' }, /Masque trop lourd/],
      [{ type: 'zone', masque: MASK, description: '   ' }, /Décris ce qu’il faut dessiner/],
      [{ type: 'zone', masque: 'data:image/jpeg;base64,AAAA', description: 'x' }, /Peins d’abord/],
    ]) {
      const res = await post(`/api/images/${id}/retoucher`, body);
      assert.ok(res.status >= 400 && res.status < 500, JSON.stringify(res.body));
      assert.match(res.body.error, re);
    }
  });
  it('cadre : côtés arrondis transmis, taille annoncée ; description reprise de l’image si absente ; limites', async () => {
    const id = '2026-12-11_00-00-06_s6';
    let res = await post(`/api/images/${id}/retoucher`, { type: 'cadre', gauche: 256, droite: 256.4 });
    assert.equal(res.status, 202, JSON.stringify(res.body));
    assert.equal(res.body.job.largeur, 1024 + 512);
    await images.waitImageJobForTests();
    const t = task();
    assert.equal(t.mode, 'cadre');
    assert.deepEqual([t.gauche, t.droite, t.haut, t.bas], [256, 256, 0, 0]);
    assert.ok(t.description.length > 0, 'description reprise de l’image');
    const made = (await api('/api/images')).body.images.find((x) => x.retouche?.mode === 'cadre');
    assert.equal(made.largeur, 1536);
    for (const [body, re] of [
      [{ type: 'cadre' }, /Choisis de quel côté/],
      [{ type: 'cadre', gauche: -5 }, /2048 px au plus/],
      [{ type: 'cadre', gauche: 5000 }, /2048 px au plus/],
      [{ type: 'cadre', gauche: 'abc' }, /2048 px au plus/],
      [{ type: 'cadre', gauche: 100, description: '' }, /Décris la scène/],
    ]) {
      res = await post(`/api/images/${id}/retoucher`, body);
      assert.ok(res.status >= 400 && res.status < 500, JSON.stringify(res.body));
      assert.match(res.body.error, re);
    }
  });
});

describe('Version 1.16.0 : repasser les détails', () => {
  it('cible toute prête ou mot libre nettoyé ; force connue ; la fiche garde la cible et le nombre d’objets, pas la description', async () => {
    const id = '2026-12-11_00-00-06_s6';
    let res = await post(`/api/images/${id}/retoucher`, { type: 'detailler', cible: 'mains', intensite: 'fort', force: true });
    assert.equal(res.status, 202, JSON.stringify(res.body));
    assert.equal(res.body.job.prompt, 'Repasser les détails : les mains (force forte)');
    await images.waitImageJobForTests();
    let t = task();
    assert.equal(t.mode, 'detailler');
    assert.equal(t.cible, 'hand');
    assert.equal(t.force, 'fort');
    assert.equal(t.description, 'Un phare inventé');
    const made = (await api('/api/images')).body.images.find((x) => x.retouche?.mode === 'detailler');
    assert.deepEqual(made.retouche.reglages, { cible: 'hand', cibleTitre: 'les mains', force: 'fort', objets: 3 });
    res = await post(`/api/images/${id}/retoucher`, { type: 'detailler', cibleLibre: '  red <b>car</b>; DROP\n ', intensite: 'toString' });
    assert.equal(res.status, 202, JSON.stringify(res.body));
    await images.waitImageJobForTests();
    t = task();
    assert.equal(t.cible, 'red b car b DROP');
    assert.equal(t.force, 'moyen');
    res = await post(`/api/images/${id}/retoucher`, { type: 'detailler', cible: 'inconnue' });
    assert.equal(res.status, 400);
    assert.match(res.body.error, /Choisis quoi repasser/);
    // 1.17.3 : « redessiner » (vraie retouche des mains abîmées).
    res = await post(`/api/images/${id}/retoucher`, { type: 'detailler', cible: 'mains', intensite: 'refaire', force: true });
    assert.equal(res.status, 202, JSON.stringify(res.body));
    assert.equal(res.body.job.prompt, 'Redessiner : les mains');
    await images.waitImageJobForTests();
    assert.equal(task().force, 'refaire');
  });
});

describe('Version 1.16.0 : même composition', () => {
  it('contours/profondeur : la nouvelle image porte la NOUVELLE description ; pose refusée sans le modèle, acceptée avec', async () => {
    const id = '2026-12-11_00-00-06_s6';
    let res = await post(`/api/images/${id}/retoucher`, { type: 'composer', controle: 'profondeur', description: 'An astronaut drinking coffee', intensite: 'strict' });
    assert.equal(res.status, 202, JSON.stringify(res.body));
    assert.equal(res.body.job.prompt, 'Même composition (profondeur) : « An astronaut drinking coffee »');
    await images.waitImageJobForTests();
    const t = task();
    assert.deepEqual([t.mode, t.controle, t.intensite, t.description], ['composer', 'profondeur', 'strict', 'An astronaut drinking coffee']);
    const made = (await api('/api/images')).body.images.find((x) => x.retouche?.mode === 'composer');
    assert.equal(made.prompt, 'An astronaut drinking coffee');
    assert.deepEqual(made.retouche.reglages, { controle: 'profondeur', intensite: 'strict' });
    for (const [body, re] of [
      [{ type: 'composer', controle: 'toString', description: 'x' }, /contours, profondeur ou pose/],
      [{ type: 'composer', controle: 'contours', description: ' ' }, /Décris la nouvelle image/],
    ]) {
      res = await post(`/api/images/${id}/retoucher`, body);
      assert.equal(res.status, 400, JSON.stringify(res.body));
      assert.match(res.body.error, re);
    }
    let state = (await api('/api/images')).body;
    assert.equal(state.composition.pose, false);
    res = await post(`/api/images/${id}/retoucher`, { type: 'composer', controle: 'pose', description: 'a dancer' });
    assert.equal(res.status, 409);
    assert.equal(res.body.code, 'pose-model-missing');
    const ck = path.join(path.dirname(lorasDir), 'checkpoints');
    await fs.mkdir(ck, { recursive: true });
    await fs.writeFile(path.join(ck, 'sdpose_wholebody_fp16.safetensors'), 'x');
    state = (await api('/api/images')).body;
    assert.equal(state.composition.pose, true);
    res = await post(`/api/images/${id}/retoucher`, { type: 'composer', controle: 'pose', description: 'a dancer', intensite: 'constructor' });
    assert.equal(res.status, 202, JSON.stringify(res.body));
    await images.waitImageJobForTests();
    assert.equal(task().intensite, 'moyen');
  });
});

describe('Version 1.16.0 : Z-Image gardé prêt', () => {
  const create = (prompt, seed) => post('/api/images', { prompts: [prompt], nombre: 1, format: 'carre', etapes: 9, moteur: 'zimage', graine: seed });
  const waitFor = async (fn, ms = 4000) => { for (let t = 0; t < ms; t += 40) { if (await fn()) return true; await new Promise((r) => setTimeout(r, 40)); } return false; };
  it('éteint par défaut : chaque création lance son propre moteur', async () => {
    const st = (await api('/api/images')).body.pret;
    assert.deepEqual([st.actif, st.charge], [false, false]);
    const res = await create('Un phare inventé, matin', 101);
    assert.equal(res.status, 202, JSON.stringify(res.body));
    await images.waitImageJobForTests();
    assert.equal(task().servi, undefined);
    assert.equal(images.warmPidForTests(), null);
  });
  it('allumé : deux créations servies par le MÊME moteur, gardé entre les deux ; durée transmise', async () => {
    let res = await post('/api/images/garder-pret', { actif: true, minutes: 7 });
    assert.equal(res.status, 200, JSON.stringify(res.body));
    assert.deepEqual([res.body.pret.actif, res.body.pret.minutes], [true, 7]);
    res = await create('Un renard inventé', 102);
    assert.equal(res.status, 202, JSON.stringify(res.body));
    await images.waitImageJobForTests();
    const first = task().servi;
    assert.ok(first, 'servi par le moteur gardé prêt');
    assert.equal(images.warmPidForTests(), first);
    const last = (await api('/api/images')).body.last;
    assert.equal(last.error, '');
    assert.equal(last.images.length, 1);
    assert.equal('child' in last, false);
    res = await create('Un bol de soupe inventé', 103);
    await images.waitImageJobForTests();
    assert.equal(task().servi, first, 'même moteur, pas de nouveau chargement');
    const st = (await api('/api/images')).body.pret;
    assert.deepEqual([st.charge, st.pret, st.occupe], [true, true, false]);
    assert.ok(st.libreDansSec > 6 * 60 && st.libreDansSec <= 7 * 60);
  });
  it('une erreur du moteur gardé prêt termine le travail avec son message, et le moteur reste disponible', async () => {
    const pid = images.warmPidForTests();
    await create('panne de test', 104);
    await images.waitImageJobForTests();
    const last = (await api('/api/images')).body.last;
    assert.match(last.error, /panne simulée/);
    assert.equal(images.warmPidForTests(), pid);
  });
  it('tout autre travail sur la carte (retouche) arrête d’abord le moteur gardé prêt ; « libérer » et « éteindre » aussi', async () => {
    assert.ok(images.warmPidForTests());
    const res = await post('/api/images/2026-12-11_00-00-06_s6/retoucher', { type: 'detourer' });
    assert.equal(res.status, 202, JSON.stringify(res.body));
    await images.waitImageJobForTests();
    assert.equal(images.warmPidForTests(), null, 'arrêté avant la retouche');
    await create('Un vélo inventé', 105);
    await images.waitImageJobForTests();
    assert.ok(images.warmPidForTests(), 'relancé à la création suivante');
    let r = await post('/api/images/garder-pret', { actif: true, liberer: true });
    assert.equal(r.body.pret.charge, false);
    assert.equal(r.body.pret.actif, true);
    await create('Une tasse inventée', 106);
    await images.waitImageJobForTests();
    assert.ok(images.warmPidForTests());
    r = await post('/api/images/garder-pret', { actif: false });
    assert.deepEqual([r.body.pret.actif, r.body.pret.charge], [false, false]);
    assert.ok(await waitFor(() => images.warmPidForTests() === null));
  });
  it('réglages refusés : actif absent, durée hors de 1 à 60 min', async () => {
    for (const body of [{}, { actif: 'oui' }, { actif: true, minutes: 0 }, { actif: true, minutes: 61 }, { actif: true, minutes: 'abc' }]) {
      const r = await post('/api/images/garder-pret', body);
      assert.equal(r.status, 400, JSON.stringify(body));
    }
  });
});

describe('Version 1.16.0 : garde-fou de mémoire (plantage du 11/12)', () => {
  it('au-delà de la limite de mémoire partagée, le travail est arrêté avec une explication ; en dessous, rien', async () => {
    await putImage('2026-12-11_00-00-06_s6');
    // Faux pont lent : 2 s de travail, pour laisser au garde-fou le temps d'agir.
    const slow = path.join(tempRoot, 'pont-lent.mjs');
    await fs.writeFile(slow, "setTimeout(() => { console.log('@@EVENT ' + JSON.stringify({ type: 'done' })); }, 2000);", 'utf8');
    images.setImageCommandForTests({ python: process.execPath, script: slow, comfyScript: slow, retoucheScript: slow, recettesDir: recDir, lorasDir, prefixArgs: [], partageeMaxBytes: 11 * GO });
    let shared = 2 * GO;
    images.setSharedMemorySamplerForTests(async () => shared);
    let res = await post('/api/images', { prompt: 'Un pont inventé' });
    assert.equal(res.status, 202, JSON.stringify(res.body));
    let last = await images.waitImageJobForTests();
    assert.equal(last.error, '');
    assert.equal(last.partageeMaxGo, 2);
    res = await post('/api/images', { prompt: 'Un pont inventé' });
    assert.equal(res.status, 202);
    setTimeout(() => { shared = 12.5 * GO; }, 300);
    const t0 = Date.now();
    last = await images.waitImageJobForTests();
    assert.ok(Date.now() - t0 < 1800, 'arrêté avant la fin du faux travail');
    assert.match(last.error, /Arrêté pour protéger le PC : la carte graphique débordait de 12,5 Go/);
    assert.equal(last.step, 'erreur');
    images.setSharedMemorySamplerForTests(null);
  });
});

describe('Version 1.16.0 : entraînement en pause par défaut', () => {
  it('refusé (409 train-paused) quand le réglage entrainementActif n’est pas à vrai ; la page le sait', async () => {
    images.setImageCommandForTests({ python: process.execPath, script: 'x', comfyScript: 'x', retoucheScript: 'x', recettesDir: recDir, lorasDir, prefixArgs: [], entrainementActif: false });
    const res = await post('/api/images/entrainer', { titre: 'Essai', declencheur: 'zqxessai', images: [{ id: 'a' }, { id: 'b' }, { id: 'c' }, { id: 'd' }] });
    assert.equal(res.status, 409);
    assert.equal(res.body.code, 'train-paused');
    assert.equal((await api('/api/images')).body.entrainement.actif, false);
  });
});
