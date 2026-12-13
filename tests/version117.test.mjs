import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';

/**
 * Version 1.17.3 de NEXUS : recherche et filtre de la galerie (faits par le serveur sur toutes les images), format
 * retrouvé pour une image d'une recette ComfyUI (≈ 2 Mpx). Aucune carte graphique ; descriptions inventées.
 */

let tempRoot;
let dataDir;
let outDir;
let server;
let baseUrl;
let images;
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==', 'base64');

async function api(route) {
  const res = await fetch(`${baseUrl}${route}`);
  return { status: res.status, body: await res.json().catch(() => ({})) };
}
const putImage = async (id, meta = {}) => {
  await fs.writeFile(path.join(outDir, `${id}.png`), PNG);
  await fs.writeFile(path.join(outDir, `${id}.json`), JSON.stringify({ filename: `${id}.png`, prompt: 'Un phare inventé', seed: 7, width: 1024, height: 1024, steps: 9, ...meta }));
};

before(async () => {
  tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'nexus-v117-'));
  dataDir = path.join(tempRoot, 'data');
  outDir = path.join(dataDir, 'images');
  await fs.mkdir(outDir, { recursive: true });
  process.env.NEXUS_DATA_DIR = dataDir;
  process.env.NEXUS_NO_QUOTA = '1';
  process.env.NEXUS_NO_DRIVE_WATCH = '1';
  process.env.NEXUS_OLLAMA_URL = 'http://127.0.0.1:11497';
  await fs.writeFile(path.join(dataDir, 'projects.json'), '[]', 'utf8');
  await putImage('2026-12-11_10-00-01_s1', { prompt: 'Un phare breton sous la pluie', seed: 1 });
  await putImage('2026-12-11_10-00-02_s2', { prompt: 'Une forêt d’automne, brume légère', seed: 2, recette: 'zimage-realiste', width: 1824, height: 1088 });
  await putImage('2026-12-11_10-00-03_s3', { prompt: 'Un Phare au crépuscule', seed: 3, recette: 'krea2', width: 1408, height: 1408, lora: { fichier: 'nexus-essai.safetensors', force: 1 } });
  await putImage('2026-12-11_10-00-04_import', { prompt: 'Image importée', importee: true, width: 1100, height: 700 });
  await putImage('2026-12-11_10-00-05_s4', { prompt: 'Un phare breton sous la pluie', seed: 4, retouche: { mode: 'agrandir2', source: '2026-12-11_10-00-01_s1' }, width: 2048, height: 2048 });
  await putImage('2026-12-11_10-00-06_s5', { prompt: 'Un marché inventé', seed: 5, width: 1200, height: 720 });
  images = await import('../server/images.mjs');
  const { createNexusServer } = await import('../server/index.mjs');
  server = await createNexusServer();
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  baseUrl = `http://127.0.0.1:${server.address().port}`;
});

after(async () => {
  await new Promise((resolve) => server?.close(resolve));
  if (tempRoot) await fs.rm(tempRoot, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
});

describe('Galerie : recherche et filtre (1.17.3)', () => {
  it('cherche dans toutes les descriptions, sans tenir compte des accents ni des majuscules', async () => {
    const r = await api('/api/images?q=phare');
    assert.equal(r.status, 200);
    assert.deepEqual(r.body.images.map((x) => x.graine).sort(), [1, 3, 4]);
    assert.equal(r.body.total, 3);
    assert.equal(r.body.totalGalerie, 6);
    assert.equal(r.body.recherche, 'phare');
    assert.deepEqual((await api('/api/images?q=CREPUSCULE')).body.images.map((x) => x.graine), [3]);
    assert.deepEqual((await api('/api/images?q=phare%20pluie')).body.images.map((x) => x.graine).sort(), [1, 4], 'tous les mots doivent y être');
    assert.equal((await api('/api/images?q=licorne')).body.total, 0);
  });
  it('filtre par sorte d’image, et combine avec la recherche', async () => {
    const ids = async (q) => (await api(`/api/images?${q}`)).body.images.map((x) => x.id).sort();
    assert.deepEqual(await ids('filtre=importees'), ['2026-12-11_10-00-04_import']);
    assert.deepEqual(await ids('filtre=retouchees'), ['2026-12-11_10-00-05_s4']);
    assert.deepEqual(await ids('filtre=lora'), ['2026-12-11_10-00-03_s3']);
    assert.equal((await ids('filtre=creees')).length, 4);
    assert.deepEqual(await ids('filtre=creees&q=phare'), ['2026-12-11_10-00-01_s1', '2026-12-11_10-00-03_s3']);
    assert.equal((await api('/api/images?filtre=partagees')).body.total, 0);
    const unknown = await api('/api/images?filtre=nimportequoi');
    assert.equal(unknown.body.total, 6, 'un filtre inconnu montre tout');
    assert.equal(unknown.body.filtre, '');
  });
  it('les préférées et le total de la galerie ne dépendent pas du filtre', async () => {
    const r = await api('/api/images?filtre=importees');
    assert.equal(r.body.totalGalerie, 6);
    assert.ok(Array.isArray(r.body.favoris));
  });
});

describe('Format d’une image de recette (1.17.3)', () => {
  it('une image ComfyUI aux proportions d’un format garde ce format ; Z-Image sur mesure reste « libre »', async () => {
    const all = (await api('/api/images?limit=50')).body.images;
    const fmt = (seed) => all.find((x) => x.graine === seed).format;
    assert.equal(fmt(2), 'paysage', '1824 × 1088 ≈ 5:3 comme 1280 × 768');
    assert.equal(fmt(3), 'carre');
    assert.equal(fmt(1), 'carre', 'taille exacte d’un format');
    assert.equal(fmt(5), 'libre', 'Z-Image 1200 × 720 sans recette : sur mesure');
  });
});
