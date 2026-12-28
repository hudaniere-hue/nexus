// Restauration d'une sauvegarde de projet : tout ou rien, et rien de remplacé sans copie. Fichiers fictifs.
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createSnapshot, executeRestore, listSnapshots, previewRestore } from '../server/snapshots.mjs';
import { setRenameForTests } from '../server/store.mjs';

const Mio = 1024 * 1024;

async function banc(t) {
  const racine = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'nx-restauration-')));
  const avant = { NEXUS_DATA_DIR: process.env.NEXUS_DATA_DIR, T3CODE_HOME: process.env.T3CODE_HOME };
  process.env.NEXUS_DATA_DIR = path.join(racine, 'donnees');
  process.env.T3CODE_HOME = path.join(racine, 'atelier');
  const projet = { id: 'essai', name: 'Essai', path: path.join(racine, 'projet') };
  await fs.mkdir(projet.path);
  t.after(async () => {
    setRenameForTests(null);
    for (const [k, v] of Object.entries(avant)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
    await fs.rm(racine, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });
  const f = (nom) => path.join(projet.path, nom);
  const ecrire = async (nom, texte) => { await fs.mkdir(path.dirname(f(nom)), { recursive: true }); await fs.writeFile(f(nom), texte); };
  const lire = (nom) => fs.readFile(f(nom), 'utf8');
  const copie = (id, nom) => path.join(process.env.NEXUS_DATA_DIR, 'snapshots', projet.id, id, 'files', nom);
  const restes = async () => (await fs.readdir(projet.path, { recursive: true })).filter((n) => n.includes('nexus-tmp'));
  return { racine, projet, f, ecrire, lire, copie, restes };
}

test('un fichier devenu trop gros pour une sauvegarde ordinaire est copié avant d’être remplacé, et se récupère', async (t) => {
  const { projet, ecrire, lire } = await banc(t);
  await ecrire('travail.txt', 'ancien');
  const s = await createSnapshot(projet, 'départ');
  const recent = 'récent' + 'b'.repeat(3 * Mio);
  await ecrire('travail.txt', recent);
  const r = await executeRestore(projet, s.id);
  assert.equal(await lire('travail.txt'), 'ancien');
  assert.deepEqual([r.remplaces, r.recrees], [1, 0]);
  await executeRestore(projet, r.safetyBackup.id);
  assert.equal(await lire('travail.txt'), recent, 'la version récente revient à l’identique');
});

test('la limite de 1 500 fichiers ne prive pas un fichier remplacé de sa copie', async (t) => {
  const { projet, ecrire, lire } = await banc(t);
  await ecrire('zz.txt', 'ancien');
  const s = await createSnapshot(projet, 'départ');
  await ecrire('zz.txt', 'récent');
  await Promise.all(Array.from({ length: 1501 }, (_, i) => ecrire(`a${i}.txt`, '')));
  const { safetyBackup } = await executeRestore(projet, s.id);
  assert.match(safetyBackup.incomplet, /1500 premiers/);
  await executeRestore(projet, safetyBackup.id);
  assert.equal(await lire('zz.txt'), 'récent');
});

test('une copie abîmée ou absente bloque tout, et l’aperçu la nomme', async (t) => {
  const { projet, ecrire, lire, copie } = await banc(t);
  await ecrire('bon.txt', 'bon'); await ecrire('sous/b.txt', 'b');
  const s = await createSnapshot(projet, 'départ');
  await ecrire('bon.txt', 'modifié'); await ecrire('sous/b.txt', 'modifié');
  await fs.writeFile(copie(s.id, 'sous/b.txt'), 'abîmé');
  assert.deepEqual((await previewRestore(projet, s.id)).abimes, ['sous/b.txt']);
  await assert.rejects(executeRestore(projet, s.id), { statusCode: 409, message: /abîmée \(sous\/b\.txt\)\. Rien n’a été modifié/ });
  await fs.rm(copie(s.id, 'sous/b.txt'));
  await assert.rejects(executeRestore(projet, s.id), /abîmée/);
  assert.deepEqual([await lire('bon.txt'), await lire('sous/b.txt')], ['modifié', 'modifié']);
  assert.equal((await listSnapshots(projet.id)).length, 1, 'aucune copie de sécurité inutile');
});

test('deux sauvegardes de même nom au même instant restent distinctes', async (t) => {
  const { projet, ecrire } = await banc(t);
  await ecrire('a.txt', 'a');
  const l = await Promise.all(Array.from({ length: 4 }, () => createSnapshot(projet, 'x'.repeat(200))));
  assert.equal(new Set(l.map((s) => s.id)).size, 4);
  assert.equal((await listSnapshots(projet.id)).length, 4);
  for (const s of l) assert.match(s.id, /^[a-zA-Z0-9_-]{1,80}$/);
});

test('écriture refusée au milieu : les fichiers déjà remplacés ou recréés reviennent à leur état d’avant', async (t) => {
  const { projet, f, ecrire, lire, restes } = await banc(t);
  for (const n of ['a.txt', 'b.txt', 'c.txt']) await ecrire(n, 'ancien ' + n);
  const s = await createSnapshot(projet, 'départ');
  await ecrire('a.txt', 'récent a'); await ecrire('b.txt', 'récent b');
  await fs.rm(f('c.txt'));
  setRenameForTests((de, vers) => (vers.endsWith('c.txt') ? Promise.reject(Object.assign(new Error('disque plein'), { code: 'ENOSPC' })) : fs.rename(de, vers)));
  await assert.rejects(executeRestore(projet, s.id), /annulée.*ENOSPC.*état d’avant/);
  assert.deepEqual([await lire('a.txt'), await lire('b.txt')], ['récent a', 'récent b']);
  await assert.rejects(fs.stat(f('c.txt')), { code: 'ENOENT' });
  assert.deepEqual(await restes(), []);
  setRenameForTests(null);
  await executeRestore(projet, s.id);
  assert.equal(await lire('c.txt'), 'ancien c.txt');
});

test('un fichier modifié pendant l’opération n’est jamais écrasé', async (t) => {
  const { projet, f, ecrire, lire } = await banc(t);
  await ecrire('a.txt', 'ancien a'); await ecrire('b.txt', 'ancien b');
  const s = await createSnapshot(projet, 'départ');
  await ecrire('a.txt', 'récent a'); await ecrire('b.txt', 'récent b');
  let fait = false;
  setRenameForTests(async (de, vers) => {
    if (!fait) { fait = true; await fs.writeFile(f(vers.endsWith('a.txt') ? 'b.txt' : 'a.txt'), 'écrit par une IA'); }
    return fs.rename(de, vers);
  });
  await assert.rejects(executeRestore(projet, s.id), /a changé pendant l’opération.*état d’avant/);
  assert.deepEqual([await lire('a.txt'), await lire('b.txt')].sort(), ['récent a', 'écrit par une IA'].sort());
});

test('un sous-dossier devenu un lien vers l’extérieur ne laisse rien écrire dehors', async (t) => {
  const { racine, projet, f, ecrire } = await banc(t);
  await ecrire('sous/a.txt', 'ancien');
  const s = await createSnapshot(projet, 'départ');
  const dehors = path.join(racine, 'dehors');
  await fs.mkdir(dehors); await fs.writeFile(path.join(dehors, 'a.txt'), 'ailleurs');
  await fs.rm(f('sous'), { recursive: true });
  await fs.symlink(dehors, f('sous'), 'junction');
  assert.deepEqual((await previewRestore(projet, s.id)).obstacles, ['sous/a.txt']);
  await assert.rejects(executeRestore(projet, s.id), /situé hors du projet\. Rien n’a été modifié/);
  assert.equal(await fs.readFile(path.join(dehors, 'a.txt'), 'utf8'), 'ailleurs');
});

test('un dossier à la place d’un fichier est un obstacle, pas un fichier manquant', async (t) => {
  const { projet, f, ecrire } = await banc(t);
  await ecrire('a.txt', 'ancien');
  const s = await createSnapshot(projet, 'départ');
  await fs.rm(f('a.txt')); await fs.mkdir(f('a.txt'));
  const p = await previewRestore(projet, s.id);
  assert.deepEqual([p.obstacles, p.willRecreate], [['a.txt'], []]);
  await assert.rejects(executeRestore(projet, s.id), /Rien n’a été modifié/);
});

test('les données de NEXUS et de T3 contenues dans un projet ne sont ni copiées ni restaurées', async (t) => {
  const { racine, projet, ecrire, copie } = await banc(t);
  projet.path = racine;
  await fs.mkdir(process.env.NEXUS_DATA_DIR, { recursive: true });
  await fs.mkdir(path.join(process.env.T3CODE_HOME, 'userdata'), { recursive: true });
  const fils = path.join(process.env.NEXUS_DATA_DIR, 'threads.json'), base = path.join(process.env.T3CODE_HOME, 'userdata', 'statev2.sqlite');
  await fs.writeFile(fils, 'fils du jour'); await fs.writeFile(base, 'base ouverte'); await ecrire('app.js', 'v1');
  const s = await createSnapshot(projet, 'départ');
  assert.equal(s.fileCount, 1);
  // Une sauvegarde d'avant la 1.30 contenait ces fichiers : le code se restaure, eux restent.
  const manifeste = path.join(path.dirname(path.dirname(copie(s.id, 'x'))), 'manifest.json');
  const m = JSON.parse(await fs.readFile(manifeste, 'utf8'));
  for (const rel of ['donnees/threads.json', 'atelier/userdata/statev2.sqlite']) {
    await fs.mkdir(path.dirname(copie(s.id, rel)), { recursive: true });
    await fs.writeFile(copie(s.id, rel), 'ancien');
    m.files.push({ relPath: rel, sizeBytes: 6, sha256: 'peu importe' });
  }
  await fs.writeFile(manifeste, JSON.stringify(m));
  await ecrire('app.js', 'v2');
  assert.equal((await previewRestore(projet, s.id)).reserves, 2);
  assert.equal((await executeRestore(projet, s.id)).remplaces, 1);
  assert.deepEqual([await fs.readFile(fils, 'utf8'), await fs.readFile(base, 'utf8')], ['fils du jour', 'base ouverte']);
});

test('ce qui n’est pas sauvegardé est dit, et une restauration inutile n’écrit rien', async (t) => {
  const { projet, ecrire } = await banc(t);
  await ecrire('a.txt', 'a'); await ecrire('photo.png', 'p'); await ecrire('gros.csv', 'g'.repeat(3 * Mio));
  const s = await createSnapshot(projet, 'départ');
  assert.match(s.incomplet, /1 fichier de plus de 2 Mo/);
  assert.match(s.horsCopie, /^1 fichier image/);
  const [l] = await listSnapshots(projet.id);
  assert.deepEqual([l.incomplet, l.horsCopie], [s.incomplet, s.horsCopie]);
  const r = await executeRestore(projet, s.id);
  assert.deepEqual([r.remplaces, r.recrees, r.safetyBackup], [0, 0, null]);
  await assert.rejects(executeRestore(projet, 'absente'), { statusCode: 404 });
});

test('une seule restauration à la fois par projet', async (t) => {
  const { projet, ecrire, lire } = await banc(t);
  await ecrire('a.txt', 'ancien');
  const s = await createSnapshot(projet, 'départ');
  await ecrire('a.txt', 'récent');
  const l = await Promise.allSettled([executeRestore(projet, s.id), executeRestore(projet, s.id)]);
  assert.deepEqual(l.map((x) => x.status), ['fulfilled', 'rejected']);
  assert.match(l[1].reason.message, /déjà en cours/);
  assert.equal(await lire('a.txt'), 'ancien');
});
