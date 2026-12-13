import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import fsSync from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';

/**
 * Version 1.18.0 de NEXUS : « Masquer l'aperçu » d'une image, pour présenter NEXUS sans montrer certaines images.
 * Une image masquée n'est plus dans la galerie, les filtres, la recherche ni les préférées ; seulement dans
 * « Images masquées ». Aucune carte graphique ; descriptions inventées.
 */

let tempRoot;
let outDir;
let server;
let baseUrl;
let images;
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==', 'base64');
const putImage = async (id, meta = {}) => {
  await fs.writeFile(path.join(outDir, `${id}.png`), PNG);
  await fs.writeFile(path.join(outDir, `${id}.json`), JSON.stringify({ filename: `${id}.png`, prompt: 'Un phare inventé', seed: 7, width: 1024, height: 1024, steps: 9, ...meta }));
};
const state = async (qs = '') => (await (await fetch(`${baseUrl}/api/images${qs}`)).json());
const post = async (route, body) => {
  const res = await fetch(`${baseUrl}${route}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  return { status: res.status, body: await res.json().catch(() => ({})) };
};
const A = '2026-12-11_10-00-01_s1';
const B = '2026-12-11_10-00-02_s2';
const C = '2026-12-11_10-00-03_s3';

before(async () => {
  tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'nexus-v118-'));
  const dataDir = path.join(tempRoot, 'data');
  outDir = path.join(dataDir, 'images');
  await fs.mkdir(outDir, { recursive: true });
  process.env.NEXUS_DATA_DIR = dataDir;
  process.env.NEXUS_NO_QUOTA = '1';
  process.env.NEXUS_NO_DRIVE_WATCH = '1';
  process.env.NEXUS_OLLAMA_URL = 'http://127.0.0.1:11495';
  await fs.writeFile(path.join(dataDir, 'projects.json'), '[]', 'utf8');
  await putImage(A, { prompt: 'Un phare sous la pluie' });
  await putImage(B, { prompt: 'Un phare au soleil', favori: true });
  await putImage(C, { prompt: 'Une forêt de bouleaux' });
  // Faux pont de retouche (détourage) : copie la source, aucune carte graphique.
  const fakePont = path.join(tempRoot, 'faux-pont.mjs');
  await fs.writeFile(fakePont, [
    "import fs from 'node:fs';",
    "import path from 'node:path';",
    "const t = JSON.parse(fs.readFileSync(process.argv[2], 'utf8'));",
    "fs.copyFileSync(t.source, t.sortie);",
    "console.log('@@EVENT ' + JSON.stringify({ type: 'image_done', filename: path.basename(t.sortie), width: 1024, height: 1024, duration_s: 20, mode: t.mode }));",
    "console.log('@@EVENT ' + JSON.stringify({ type: 'done' }));",
  ].join('\n'), 'utf8');
  images = await import('../server/images.mjs');
  images.setGpuProbeForTests(async () => ({ procs: [], dedicatedBytes: 1024 ** 3, users: [] }));
  images.setImageCommandForTests({ python: process.execPath, script: fakePont, comfyScript: fakePont, retoucheScript: fakePont, prefixArgs: [] });
  const { createNexusServer } = await import('../server/index.mjs');
  server = await createNexusServer();
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  baseUrl = `http://127.0.0.1:${server.address().port}`;
});

after(async () => {
  images?.setImageCommandForTests(null);
  images?.setGpuProbeForTests(null);
  await new Promise((resolve) => server?.close(resolve));
  if (tempRoot) await fs.rm(tempRoot, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
});

describe('Images masquées (1.18.0)', () => {
  it('rien de masqué : tout est là, compteur à 0', async () => {
    const s = await state();
    assert.equal(s.images.length, 3);
    assert.equal(s.masquees, 0);
    assert.equal(s.totalGalerie, 3);
    assert.ok(s.images.every((x) => x.masquee === false));
  });

  it('masquer : la fiche garde tout le reste ; l’image quitte galerie, filtres, recherche et préférées', async () => {
    const res = await post(`/api/images/${B}/masquer`, { masquee: true });
    assert.equal(res.status, 200);
    assert.deepEqual(res.body, { id: B, masquee: true });
    const side = JSON.parse(fsSync.readFileSync(path.join(outDir, `${B}.json`), 'utf8'));
    assert.equal(side.masquee, true);
    assert.equal(side.favori, true);
    assert.equal(side.prompt, 'Un phare au soleil');
    assert.ok(fsSync.existsSync(path.join(outDir, `${B}.png`)), 'l’image n’est pas déplacée');
    let s = await state();
    assert.deepEqual(s.images.map((x) => x.id).sort(), [A, C]);
    assert.equal(s.total, 2);
    assert.equal(s.totalGalerie, 2);
    assert.equal(s.masquees, 1);
    assert.deepEqual(s.favoris, [], 'une préférée masquée n’est plus listée (ni agrandie en lot)');
    s = await state('?q=phare');
    assert.deepEqual(s.images.map((x) => x.id), [A], 'la recherche ne la trouve pas');
    s = await state('?filtre=privees');
    assert.ok(!s.images.some((x) => x.id === B));
    s = await state('?filtre=creees');
    assert.ok(!s.images.some((x) => x.id === B));
  });

  it('« Images masquées » : seulement elles ; la recherche y marche aussi', async () => {
    let s = await state('?filtre=masquees');
    assert.equal(s.filtre, 'masquees');
    assert.deepEqual(s.images.map((x) => x.id), [B]);
    assert.equal(s.images[0].masquee, true);
    s = await state('?filtre=masquees&q=foret');
    assert.deepEqual(s.images, []);
  });

  it('remettre : l’image revient partout, étoile comprise, et le marqueur quitte la fiche', async () => {
    const res = await post(`/api/images/${B}/masquer`, { masquee: false });
    assert.deepEqual(res.body, { id: B, masquee: false });
    assert.ok(!('masquee' in JSON.parse(fsSync.readFileSync(path.join(outDir, `${B}.json`), 'utf8'))));
    const s = await state();
    assert.equal(s.images.length, 3);
    assert.equal(s.masquees, 0);
    assert.deepEqual(s.favoris.map((x) => x.id), [B]);
  });

  it('image inconnue ou identifiant dangereux : refusés', async () => {
    assert.equal((await post('/api/images/inconnue-xyz/masquer', { masquee: true })).status, 404);
    assert.equal((await post('/api/images/..%2F..%2Fsecret/masquer', { masquee: true })).status, 400);
  });

  it('la retouche d’une image masquée est masquée aussi (elle ne surgit pas dans la galerie)', async () => {
    await post(`/api/images/${C}/masquer`, { masquee: true });
    const res = await post(`/api/images/${C}/retoucher`, { type: 'detourer' });
    assert.equal(res.status, 202, JSON.stringify(res.body));
    await images.waitImageJobForTests();
    const hidden = await state('?filtre=masquees');
    const made = hidden.images.find((x) => x.retouche?.source === C);
    assert.ok(made, 'résultat dans « Images masquées »');
    assert.ok(!(await state()).images.some((x) => x.id === made.id || x.id === C));
    await post(`/api/images/${C}/masquer`, { masquee: false });
    await post(`/api/images/${made.id}/masquer`, { masquee: false });
  });

  it('une image sans fiche peut être masquée (fiche minimale créée)', async () => {
    const id = '2026-12-11_10-00-04_s4';
    await fs.writeFile(path.join(outDir, `${id}.png`), PNG);
    assert.equal((await post(`/api/images/${id}/masquer`, { masquee: true })).status, 200);
    const side = JSON.parse(fsSync.readFileSync(path.join(outDir, `${id}.json`), 'utf8'));
    assert.deepEqual(side, { filename: `${id}.png`, masquee: true });
    assert.ok(!(await state()).images.some((x) => x.id === id));
  });
});
