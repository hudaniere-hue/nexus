// Mise à jour par Git (server/mise-a-jour.mjs) : faux dépôt « distant » sur le disque, aucun réseau, aucun redémarrage.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { configurerMiseAJour, etatMiseAJour, finirMiseAJourAuDemarrage, lancerMiseAJour, marquerVu, notesDepuis, verifierMiseAJour } from '../server/mise-a-jour.mjs';

const git = (cwd, ...args) => execFileSync('git', ['-c', 'user.name=essai', '-c', 'user.email=essai@example.invalid', '-c', 'init.defaultBranch=main', '-c', 'core.autocrlf=false', ...args], { cwd, stdio: 'pipe', windowsHide: true }).toString().trim();
const ecrire = (dir, nom, texte) => { fs.mkdirSync(path.dirname(path.join(dir, nom)), { recursive: true }); fs.writeFileSync(path.join(dir, nom), texte); };

function changements(...versions) {
  return `# Changements\n\n${versions.map((v) => `## ${v} (01/01/2027) : version ${v}\n\n- Nouveauté de la ${v}.\n`).join('\n')}`;
}

function monter() {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'nexus-maj-'));
  const distant = path.join(tmp, 'distant.git');
  const source = path.join(tmp, 'source');
  const nexus = path.join(tmp, 'nexus');
  const data = path.join(tmp, 'data');
  git(tmp, 'init', '--bare', distant);
  git(tmp, 'clone', distant, source);
  ecrire(source, 'package.json', JSON.stringify({ name: 'nexus', version: '1.0.0' }));
  ecrire(source, 'CHANGEMENTS.md', changements('1.0.0'));
  ecrire(source, 'installation/installer-t3.mjs', 'const VERSION = "0.1.16";\n');
  ecrire(source, '.gitignore', '/data/\n');
  git(source, 'add', '-A');
  git(source, 'commit', '-m', 'v1.0.0');
  git(source, 'push', 'origin', 'HEAD:main');
  git(tmp, 'clone', distant, nexus);
  const relances = [];
  configurerMiseAJour({ root: nexus, dataDir: data, port: 4999, relancer: (x) => relances.push(x) });
  const publier = (version, { t3 = false } = {}) => {
    ecrire(source, 'package.json', JSON.stringify({ name: 'nexus', version }));
    ecrire(source, 'CHANGEMENTS.md', changements(version, '1.0.0'));
    if (t3) ecrire(source, 'installation/installer-t3.mjs', 'const VERSION = "0.1.17";\n');
    git(source, 'add', '-A');
    git(source, 'commit', '-m', `v${version}`);
    git(source, 'push', 'origin', 'HEAD:main');
  };
  return { tmp, source, nexus, data, relances, publier, head: () => git(nexus, 'rev-parse', 'HEAD') };
}

test('notesDepuis : seulement les versions plus récentes que la mienne', () => {
  const n = notesDepuis(changements('1.2.0', '1.1.0', '1.0.0'), '1.0.0');
  assert.match(n, /1\.2\.0/);
  assert.match(n, /1\.1\.0/);
  assert.doesNotMatch(n, /## 1\.0\.0/);
  assert.match(notesDepuis(changements('1.0.0'), ''), /1\.0\.0/);
  assert.equal(notesDepuis(changements('1.0.0'), '1.0.0'), '');
});

test('dossier sans Git : rien de possible, message clair', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'nexus-maj-'));
  configurerMiseAJour({ root: tmp, dataDir: path.join(tmp, 'data'), relancer: () => {} });
  const e = await etatMiseAJour();
  assert.equal(e.possible, false);
  assert.equal(e.raison, 'pas-git');
  await assert.rejects(lancerMiseAJour(), (err) => err.code === 'pas-git' && err.statusCode === 409);
});

test('à jour, puis une nouvelle version : disponible, version et notes du dépôt, T3 signalé', async () => {
  const m = monter();
  let v = await verifierMiseAJour();
  assert.equal(v.possible, true);
  assert.equal(v.disponible, false);
  assert.equal(v.versionLocale, '1.0.0');
  await assert.rejects(lancerMiseAJour(), (err) => err.code === 'a-jour');
  m.publier('1.1.0', { t3: true });
  v = await verifierMiseAJour();
  assert.equal(v.disponible, true);
  assert.equal(v.enRetard, 1);
  assert.equal(v.versionDistante, '1.1.0');
  assert.match(v.notes, /1\.1\.0/);
  assert.doesNotMatch(v.notes, /## 1\.0\.0/);
  assert.equal(v.t3Change, true);
  // Sans réseau : le résultat gardé est rendu.
  const e = await etatMiseAJour();
  assert.equal(e.disponible, true);
});

test('refus : IA qui tourne, fichier modifié à la main ; rien ne change', async () => {
  const m = monter();
  m.publier('1.1.0');
  const avant = m.head();
  await assert.rejects(lancerMiseAJour({ occupe: async () => ['Une IA répond.'] }), (err) => err.code === 'occupe' && /Une IA répond/.test(err.message));
  ecrire(m.nexus, 'package.json', '{"name":"nexus","version":"1.0.0","modifie":true}');
  await assert.rejects(lancerMiseAJour(), (err) => err.code === 'modifs-locales' && err.fichiers.includes('package.json'));
  assert.equal(m.head(), avant);
  assert.equal(m.relances.length, 0);
});

test('fichier non suivi qui serait écrasé : Git refuse, rien ne change', async () => {
  const m = monter();
  ecrire(m.source, 'nouveau.txt', 'du dépôt');
  m.publier('1.1.0');
  ecrire(m.nexus, 'nouveau.txt', 'à moi');
  const avant = m.head();
  await assert.rejects(lancerMiseAJour(), (err) => err.code === 'git' && /rien n’a changé/.test(err.message));
  assert.equal(m.head(), avant);
  assert.equal(fs.readFileSync(path.join(m.nexus, 'nouveau.txt'), 'utf8'), 'à moi');
});

test('mise à jour, démarrage noté réussi, retour à la version d’avant, pas de second retour', async () => {
  const m = monter();
  m.publier('1.1.0');
  const avant = m.head();
  const r = await lancerMiseAJour({ occupe: async () => [] });
  assert.equal(r.versionAvant, '1.0.0');
  assert.equal(r.versionApres, '1.1.0');
  assert.notEqual(m.head(), avant);
  assert.equal(m.relances.length, 1);
  let suivi = JSON.parse(fs.readFileSync(path.join(m.data, 'mise-a-jour.json'), 'utf8'));
  assert.equal(suivi.etat, 'en-cours');
  assert.match(suivi.notes, /1\.1\.0/);
  await assert.rejects(lancerMiseAJour(), (err) => err.code === 'maj-en-cours');

  // Le nouveau serveur démarre (nouvelle configuration, comme au lancement).
  configurerMiseAJour({ root: m.nexus, dataDir: m.data, relancer: (x) => m.relances.push(x) });
  await finirMiseAJourAuDemarrage();
  let e = await etatMiseAJour();
  assert.equal(e.suivi.etat, 'ok');
  assert.equal(e.versionLocale, '1.1.0');

  // L'ancienne version pourrait nettoyer des livrables annotés : le retour en garde d'abord une copie.
  ecrire(m.data, 'apercus/index.json', '[{"id":"ap-1","valide":true}]');
  ecrire(m.data, 'apercus/ap-1/contenu.md', '# Version validée');
  await lancerMiseAJour({ retour: true });
  assert.equal(m.head(), avant);
  const [copie] = fs.readdirSync(path.join(m.data, 'sauvegardes-maj'));
  assert.match(copie, /^apercus-1\.1\.0-/);
  assert.equal(fs.readFileSync(path.join(m.data, 'sauvegardes-maj', copie, 'ap-1', 'contenu.md'), 'utf8'), '# Version validée');
  assert.ok(fs.existsSync(path.join(m.data, 'apercus', 'ap-1', 'contenu.md')), 'les données en place ne bougent pas');
  configurerMiseAJour({ root: m.nexus, dataDir: m.data, relancer: (x) => m.relances.push(x) });
  await finirMiseAJourAuDemarrage();
  e = await etatMiseAJour();
  assert.equal(e.suivi.sens, 'retour-manuel');
  assert.equal(e.suivi.etat, 'ok');
  await assert.rejects(lancerMiseAJour({ retour: true }), (err) => err.code === 'pas-de-retour');
  // Revenu en arrière : la mise à jour est de nouveau proposée.
  assert.equal((await verifierMiseAJour()).disponible, true);
  await marquerVu();
  assert.equal((await etatMiseAJour()).suivi, null);
});

test('commit fait sur ce PC et absent du dépôt : pas de mise à jour automatique', async () => {
  const m = monter();
  m.publier('1.1.0');
  ecrire(m.nexus, 'a-moi.txt', 'x');
  git(m.nexus, 'add', '-A');
  git(m.nexus, 'commit', '-m', 'local');
  const v = await verifierMiseAJour();
  assert.equal(v.disponible, false);
  assert.equal(v.enAvance, 1);
  assert.match(v.message, /git status/);
  await assert.rejects(lancerMiseAJour(), (err) => err.code === 'diverge');
});

test('version qui a déjà échoué sur ce PC (retour automatique) : signalée', async () => {
  const m = monter();
  m.publier('1.1.0');
  const distant = git(m.source, 'rev-parse', 'HEAD');
  fs.mkdirSync(m.data, { recursive: true });
  fs.writeFileSync(path.join(m.data, 'mise-a-jour.json'), JSON.stringify({ etat: 'retour', sens: 'mise-a-jour', avant: m.head(), apres: distant, message: 'n’a pas démarré' }));
  await verifierMiseAJour();
  const e = await etatMiseAJour();
  assert.equal(e.disponible, true);
  assert.equal(e.dejaEchouee, true);
  assert.equal(e.suivi.etat, 'retour');
});

test('Mac · seul origin/macos peut fournir une mise à jour, les données restent intactes', async t => {
  const { tmp, source, nexus, data, head, relances } = monter();
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5 }));
  const avant = head();
  configurerMiseAJour({ root: nexus, dataDir: data, canalMac: true, relancer: x => relances.push(x) });
  assert.equal((await verifierMiseAJour()).raison, 'canal-mac');
  await assert.rejects(lancerMiseAJour(), e => e.code === 'canal-mac');
  assert.equal(head(), avant);
  git(source, 'switch', '-c', 'macos');
  git(source, 'push', 'origin', 'macos');
  git(nexus, 'fetch', 'origin');
  git(nexus, 'switch', '--track', 'origin/macos');
  ecrire(data, 'memoire.txt', 'préservée');
  ecrire(source, 'package.json', JSON.stringify({ version: '1.0.1' }));
  git(source, 'commit', '-am', 'Mise à jour de la branche Mac');
  git(source, 'push', 'origin', 'macos');
  assert.equal((await verifierMiseAJour()).disponible, true);
  await lancerMiseAJour();
  assert.equal(head(), git(source, 'rev-parse', 'HEAD'));
  assert.equal(git(nexus, 'rev-parse', 'main'), avant);
  assert.equal(fs.readFileSync(path.join(data, 'memoire.txt'), 'utf8'), 'préservée');
  assert.equal(relances.length, 1);
});
