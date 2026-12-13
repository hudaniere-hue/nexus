/**
 * Version 1.10.1 : images confidentielles. Noms neutres (sans la description) et outil de renommage
 * qui n'affiche jamais un nom ni une description.
 */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import fsSync from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { anonymizeImageFile, isNeutralImageName } from '../server/images.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const TOOL = path.join(ROOT, 'outils', 'images-noms-neutres.mjs');
const SECRET = 'chateau-secret-sous-la-lune';

let tmp;
before(async () => { tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'nexus-confid-')); });
after(async () => { await fs.rm(tmp, { recursive: true, force: true }); });

const put = async (dir, stem, meta) => {
  await fs.mkdir(dir, { recursive: true });
  await fs.writeFile(path.join(dir, `${stem}.png`), 'png');
  if (meta !== undefined) await fs.writeFile(path.join(dir, `${stem}.json`), typeof meta === 'string' ? meta : JSON.stringify({ filename: `${stem}.png`, prompt: 'Un château secret', ...meta }));
};

const runTool = (args, env = {}) => new Promise((resolve) => {
  const child = spawn(process.execPath, [TOOL, ...args], { env: { ...process.env, ...env }, windowsHide: true });
  let stdout = '';
  let stderr = '';
  child.stdout.on('data', (c) => { stdout += c; });
  child.stderr.on('data', (c) => { stderr += c; });
  child.on('close', (code) => resolve({ code, stdout, stderr }));
});

describe('Noms neutres des images (1.10.1)', () => {
  it('reconnaît un nom neutre', () => {
    assert.ok(isNeutralImageName('2026-12-10_14-05-09_s4211'));
    assert.ok(isNeutralImageName('2026-12-10_14-05-09_s4211_2'));
    assert.ok(isNeutralImageName('2026-12-10_14-05-09'));
    assert.ok(!isNeutralImageName(`2026-12-10_14-05-09_${SECRET}_s4211`));
    assert.ok(!isNeutralImageName('sans-fiche'));
  });

  it('renomme image et fiche, garde la date du nom et la graine ; la description reste dans la fiche', async () => {
    const dir = path.join(tmp, 'a');
    await put(dir, `2026-12-10_14-05-09_${SECRET}_s4211`, { seed: 4211 });
    const res = anonymizeImageFile(dir, `2026-12-10_14-05-09_${SECRET}_s4211.png`, { seed: 4211 });
    assert.equal(res, '2026-12-10_14-05-09_s4211');
    assert.deepEqual((await fs.readdir(dir)).sort(), ['2026-12-10_14-05-09_s4211.json', '2026-12-10_14-05-09_s4211.png']);
    const meta = JSON.parse(await fs.readFile(path.join(dir, `${res}.json`), 'utf8'));
    assert.equal(meta.filename, `${res}.png`);
    assert.equal(meta.prompt, 'Un château secret');
  });

  it('même date et même graine : suffixe _2 ; nom déjà neutre : rien ne bouge', async () => {
    const dir = path.join(tmp, 'b');
    await put(dir, '2026-12-10_14-05-09_s7', { seed: 7 });
    await put(dir, `2026-12-10_14-05-09_${SECRET}_s7`, { seed: 7 });
    assert.equal(anonymizeImageFile(dir, `2026-12-10_14-05-09_${SECRET}_s7.png`, { seed: 7 }), '2026-12-10_14-05-09_s7_2');
    assert.equal(anonymizeImageFile(dir, '2026-12-10_14-05-09_s7.png', { seed: 7 }), '2026-12-10_14-05-09_s7');
    assert.equal((await fs.readdir(dir)).length, 4);
  });

  it('sans date dans le nom ni fiche : date donnée, graine lue dans le nom ; fiche illisible déplacée telle quelle', async () => {
    const dir = path.join(tmp, 'c');
    await put(dir, `${SECRET}_s55`);
    const when = new Date(2026, 11, 9, 8, 7, 6);
    assert.equal(anonymizeImageFile(dir, `${SECRET}_s55.png`, { when }), '2026-12-09_08-07-06_s55');
    await put(dir, `2026-12-10_10-00-00_${SECRET}`, '{abîmée');
    assert.equal(anonymizeImageFile(dir, `2026-12-10_10-00-00_${SECRET}.png`, {}), '2026-12-10_10-00-00');
    assert.equal(await fs.readFile(path.join(dir, '2026-12-10_10-00-00.json'), 'utf8'), '{abîmée');
    assert.ok(!(await fs.readdir(dir)).some((f) => f.includes('secret')));
  });

  it('image introuvable : rend l’ancien nom sans rien casser', () => {
    assert.equal(anonymizeImageFile(path.join(tmp, 'vide'), `${SECRET}.png`, {}), SECRET);
  });
});

describe('Outil images-noms-neutres (1.10.1)', () => {
  it('sans --faire : seulement des nombres, rien ne change ; --faire : tout renommé, jamais un nom affiché', async () => {
    const dir = path.join(tmp, 'galerie');
    await put(dir, `2026-12-10_09-00-00_${SECRET}_s1`, { seed: 1 });
    await put(dir, `2026-12-10_09-00-01_${SECRET}_s2`, { seed: 2 });
    await put(dir, '2026-12-10_09-00-02_s3', { seed: 3 });
    await fs.mkdir(path.join(dir, 'corbeille'));
    await fs.writeFile(path.join(dir, 'corbeille', `${SECRET}.png`), 'png');
    const sim = await runTool(['--dossier', dir]);
    assert.equal(sim.code, 0, sim.stderr);
    assert.match(sim.stdout, /3 image\(s\) dans la galerie, dont 2 au nom encore tiré de la description/);
    assert.ok(!sim.stdout.includes('secret') && !sim.stdout.includes('château'));
    assert.equal((await fs.readdir(dir)).filter((f) => f.includes('secret')).length, 4, 'simulation : rien ne change');
    const run = await runTool(['--dossier', dir, '--faire'], { NEXUS_NOMS_SANS_CARTE: '1' });
    assert.equal(run.code, 0, run.stderr);
    assert.match(run.stdout, /^2 image\(s\) renommée\(s\)\. Plus aucun nom/);
    assert.ok(!run.stdout.includes('secret') && !run.stdout.includes('2026'));
    assert.deepEqual((await fs.readdir(dir)).filter((f) => f.endsWith('.png')).sort(), ['2026-12-10_09-00-00_s1.png', '2026-12-10_09-00-01_s2.png', '2026-12-10_09-00-02_s3.png']);
    assert.ok(fsSync.existsSync(path.join(dir, 'corbeille', `${SECRET}.png`)), 'la corbeille n’est pas touchée');
  });

  it('refuse pendant un lot de NEXUS', async () => {
    const dir = path.join(tmp, 'occupe');
    await put(dir, `${SECRET}_s1`, { seed: 1 });
    await fs.writeFile(path.join(dir, '_nexus_en_cours.json'), '{}');
    const res = await runTool(['--dossier', dir, '--faire'], { NEXUS_NOMS_SANS_CARTE: '1' });
    assert.equal(res.code, 1);
    assert.match(res.stderr, /NEXUS est en train de créer des images/);
    assert.ok(fsSync.existsSync(path.join(dir, `${SECRET}_s1.png`)));
  });
});
