import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';

/**
 * Version 1.17.4 de NEXUS : temps annoncé pour Z-Image Turbo (le 11/12, 2 min par image annoncées au lieu d'une dizaine
 * de secondes). Médiane des dernières images du moteur actuel (fp8) ; les anciennes, plus lentes, ne comptent plus.
 * Aucune carte graphique ; descriptions inventées.
 */

let tempRoot;
let outDir;
let server;
let baseUrl;
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==', 'base64');
const putImage = async (id, meta = {}) => {
  await fs.writeFile(path.join(outDir, `${id}.png`), PNG);
  await fs.writeFile(path.join(outDir, `${id}.json`), JSON.stringify({ filename: `${id}.png`, prompt: 'Un phare inventé', seed: 7, width: 1024, height: 1024, steps: 9, ...meta }));
};
const state = async () => (await (await fetch(`${baseUrl}/api/images`)).json());

before(async () => {
  tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'nexus-v1174-'));
  const dataDir = path.join(tempRoot, 'data');
  outDir = path.join(dataDir, 'images');
  await fs.mkdir(outDir, { recursive: true });
  process.env.NEXUS_DATA_DIR = dataDir;
  process.env.NEXUS_NO_QUOTA = '1';
  process.env.NEXUS_NO_DRIVE_WATCH = '1';
  process.env.NEXUS_OLLAMA_URL = 'http://127.0.0.1:11496';
  await fs.writeFile(path.join(dataDir, 'projects.json'), '[]', 'utf8');
  const { createNexusServer } = await import('../server/index.mjs');
  server = await createNexusServer();
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  baseUrl = `http://127.0.0.1:${server.address().port}`;
});

after(async () => {
  await new Promise((resolve) => server?.close(resolve));
  if (tempRoot) await fs.rm(tempRoot, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
});

describe('Temps annoncé pour Z-Image Turbo (1.17.4)', () => {
  it('sans image : 10 s mesurées', async () => {
    const s = await state();
    assert.equal(s.config.secondsPerImage, 10);
    assert.deepEqual(s.moteurs, [], 'moteur rapide absent : pas fourni avec NEXUS');
  });

  it('anciennes images lentes seules : la médiane, une image très lente isolée ne fausse pas tout', async () => {
    await putImage('2026-12-10_10-00-01_s1', { duration_s: 110, model: 'Z-Image-Turbo' });
    await putImage('2026-12-10_10-00-02_s2', { duration_s: 120, model: 'Z-Image-Turbo' });
    await putImage('2026-12-10_10-00-03_s3', { duration_s: 600, model: 'Z-Image-Turbo' });
    assert.equal((await state()).config.secondsPerImage, 120, 'médiane de 110, 120, 600 (la moyenne aurait donné 277)');
  });

  it('dès 3 images du moteur actuel (fp8) : seules elles comptent ; retouches et recettes ignorées', async () => {
    await putImage('2026-12-11_10-00-01_s4', { duration_s: 9.5, model: 'Z-Image-Turbo fp8' });
    await putImage('2026-12-11_10-00-02_s5', { duration_s: 11, model: 'Z-Image-Turbo fp8' });
    assert.equal((await state()).config.secondsPerImage, 110, 'deux images fp8 seulement : encore toutes les images');
    await putImage('2026-12-11_10-00-03_s6', { duration_s: 10.4, model: 'Z-Image-Turbo (bf16) fp8' });
    await putImage('2026-12-11_10-00-04_s7', { duration_s: 300, model: 'BEYOND REALITY v3 fp8 (Z-Image, ComfyUI)', recette: 'zimage-realiste' });
    await putImage('2026-12-11_10-00-05_s8', { duration_s: 95, model: 'Z-Image-Turbo fp8', retouche: { mode: 'affiner', source: '2026-12-11_10-00-01_s4' } });
    const s = await state();
    assert.equal(s.config.secondsPerImage, 10, 'médiane de 9,5, 10,4 et 11');
  });
});
