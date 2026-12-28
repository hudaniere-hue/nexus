// Choix du programme T3 d'après la base, et bascule sauvegardée. Aucun T3 réel : voir outils/banc-t3 pour les vrais programmes.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { DatabaseSync } from 'node:sqlite';
import { T3_CIBLE, T3_EMPREINTES, T3_SUPPORTEES, T3_VERSION, binaireT3 } from '../server/t3-version.mjs';
import { epinglerVersion, lireTete, oublierBase, versionPourBase } from '../server/t3-base.mjs';
import { diagnosticT3, t3Program } from '../server/t3-config.mjs';
import { basculer, controler, derniereSauvegarde, lieux, remettre, revenir } from '../installation/basculer-t3.mjs';
import { t3Version as programmeDot } from '../dot-hub/integration/nexus/threads.mjs';

const migration = (v) => T3_SUPPORTEES.find((x) => x.version === v).migration;

function atelier(t, { versions = [T3_VERSION], tete } = {}) {
  const racine = fs.mkdtempSync(path.join(os.tmpdir(), 'nx-bascule-'));
  const home = path.join(racine, 't3', 'home');
  const avant = { ...process.env };
  Object.assign(process.env, { T3CODE_HOME: home, NEXUS_T3_CLI: '', NEXUS_T3_PORT: '54871', NEXUS_DATA_DIR: path.join(racine, 'data') });
  const poser = (v, ici = path.join(home, 'runtime', 'versions')) => {
    const exe = path.join(ici, v, process.platform === 'win32' ? 't3.exe' : 't3');
    fs.mkdirSync(path.dirname(exe), { recursive: true });
    fs.writeFileSync(exe, 'programme ' + v);
    fs.writeFileSync(path.join(path.dirname(exe), '.install-complete'), v + '\n');
  };
  const base = (n, lignes = 1) => {
    const f = path.join(home, 'userdata', 'statev2.sqlite');
    fs.mkdirSync(path.dirname(f), { recursive: true });
    fs.rmSync(f, { force: true });
    const db = new DatabaseSync(f);
    db.exec('CREATE TABLE effect_sql_migrations(migration_id INTEGER, name TEXT)');
    if (n !== null) db.prepare('INSERT INTO effect_sql_migrations VALUES (?, ?)').run(n, 'x');
    for (const table of ['projection_projects', 'orchestration_v2_projection_threads', 'orchestration_v2_projection_runs', 'orchestration_v2_projection_messages']) {
      db.exec(`CREATE TABLE ${table}(x)`);
      for (let i = 0; i < lignes; i++) db.exec(`INSERT INTO ${table} VALUES (${i})`);
    }
    db.close();
    oublierBase();
  };
  versions.forEach((v) => poser(v));
  if (tete !== undefined) base(tete);
  oublierBase();
  t.after(() => {
    epinglerVersion();
    for (const k of ['T3CODE_HOME', 'NEXUS_T3_CLI', 'NEXUS_T3_PORT', 'NEXUS_DATA_DIR']) { if (avant[k] === undefined) delete process.env[k]; else process.env[k] = avant[k]; }
    fs.rmSync(racine, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });
  return { racine, home, poser, base, l: lieux(home) };
}

test('la version installée par défaut reste celle que Dot connaît, et la cible est prise en charge', () => {
  assert.equal(T3_VERSION, '0.1.16');
  assert.ok(T3_SUPPORTEES.some((v) => v.version === T3_CIBLE));
  assert.match(T3_EMPREINTES.npm, /^sha512-/);
  assert.match(T3_EMPREINTES['win32-x64'], /^[0-9a-f]{64}$/);
  const dot = fs.readFileSync(new URL('../installation/dot-hub.mjs', import.meta.url), 'utf8');
  assert.ok(dot.includes(`version: '${T3_VERSION}'`), 'le profil de Dot et l’installateur visent la même version');
});

test('le programme suit la base, jamais le plus grand numéro installé', async (t) => {
  const a = atelier(t, { versions: [T3_VERSION, T3_CIBLE] });
  assert.equal(versionPourBase(a.home).etat, 'neuve');
  assert.equal(t3Program().bin, binaireT3(a.home, T3_VERSION));
  a.base(migration('0.1.16'));
  assert.equal(t3Program().bin, binaireT3(a.home, '0.1.16'));
  a.base(migration('0.1.18'));
  assert.equal(t3Program().bin, binaireT3(a.home, '0.1.18'));
  // Une base plus ancienne garde le comportement d'avant : la plus ancienne version prise en charge la transforme.
  a.base(120);
  assert.equal(versionPourBase(a.home).etat, 'ancienne');
  assert.equal(t3Program().bin, binaireT3(a.home, '0.1.16'));
  assert.equal(lireTete(a.home).tete, 120);
});

test('base trop récente, inachevée ou illisible : rien n’est lancé et la raison est dite', async (t) => {
  const a = atelier(t, { versions: [T3_VERSION, T3_CIBLE] });
  for (const [n, mot] of [[999, /plus récent/], [migration('0.1.16') + 7, /n’est pas terminé/]]) {
    a.base(n);
    assert.equal(t3Program(), null);
    const d = await diagnosticT3();
    assert.equal(d.lectureSeule, true);
    assert.match(d.diagnostic, mot);
  }
  fs.writeFileSync(path.join(a.home, 'userdata', 'statev2.sqlite'), 'ceci n’est pas une base');
  oublierBase();
  assert.equal(versionPourBase(a.home).etat, 'illisible');
  assert.equal(t3Program(), null);
});

test('première ouverture : les numéros intermédiaires ne changent pas la version lancée', (t) => {
  const a = atelier(t);
  epinglerVersion(a.home, T3_VERSION);
  for (const n of [null, 12, migration('0.1.16') + 3]) {
    a.base(n);
    assert.deepEqual([versionPourBase(a.home).version, versionPourBase(a.home).etat], [T3_VERSION, 'demarrage']);
  }
  a.base(migration(T3_VERSION));
  epinglerVersion();
  assert.equal(versionPourBase(a.home).etat, 'connue');
});

test('refus avant toute écriture : pas de base, déjà faite, départ inconnu, programme absent ou différent', async (t) => {
  const a = atelier(t);
  const appel = () => basculer({ home: a.home, port: 54871 });
  await assert.rejects(appel, /Aucune base/);
  a.base(migration(T3_CIBLE));
  await assert.rejects(appel, /correspond déjà/);
  a.base(migration('0.1.16') + 7);
  await assert.rejects(appel, /départ non prévu/);
  a.base(999);
  await assert.rejects(appel, /plus récent/);
  a.base(migration('0.1.16'));
  await assert.rejects(appel, /n’est pas prêt/);
  a.poser(T3_CIBLE, path.join(a.l.preparation, 'runtime', 'versions'));
  if (T3_EMPREINTES[`${process.platform}-${process.arch}`]) await assert.rejects(appel, /pas celui examiné/);
  fs.rmSync(path.join(a.l.versions, '0.1.16'), { recursive: true });
  await assert.rejects(appel, /aucun retour ne serait possible/);
  assert.equal(fs.existsSync(a.l.sauvegardes), false);
  assert.deepEqual(fs.readdirSync(a.l.versions), []);
});

test('retour : base, programme et marque remis, état d’après rangé, Dot revoit l’ancienne version', async (t) => {
  const a = atelier(t, { versions: [T3_VERSION, T3_CIBLE], tete: migration('0.1.16') });
  const sauvegarde = path.join(a.l.sauvegardes, '2026-12-28-10-00-00-avant-' + T3_CIBLE);
  fs.cpSync(a.l.user, path.join(sauvegarde, 'userdata'), { recursive: true });
  fs.writeFileSync(path.join(sauvegarde, 'sauvegarde.json'), JSON.stringify({ depuis: '0.1.16', migration: migration('0.1.16') }));
  // Après une bascule : base transformée, travail en plus, marque de l'ancienne version mise de côté.
  a.base(migration(T3_CIBLE), 4);
  const marque = path.join(a.l.versions, '0.1.16', '.install-complete');
  fs.renameSync(marque, marque + '-nexus');
  assert.equal(programmeDot(a.home, '0.1.16'), T3_CIBLE, 'Dot suit la nouvelle version après une bascule');
  assert.equal(derniereSauvegarde(a.home), sauvegarde);
  const r = await revenir({ home: a.home, port: 54871 });
  assert.equal(r.depuis, '0.1.16');
  assert.equal(lireTete(a.home).tete, migration('0.1.16'));
  assert.deepEqual(Object.values(controler(path.join(a.home, 'userdata', 'statev2.sqlite'), { complet: true })), [1, 1, 1, 1]);
  assert.deepEqual(Object.values(controler(path.join(r.range, 'userdata', 'statev2.sqlite'))), [4, 4, 4, 4], 'le travail récent est rangé, pas effacé');
  assert.ok(fs.existsSync(marque));
  assert.deepEqual(fs.readdirSync(a.l.versions), ['0.1.16']);
  assert.ok(fs.existsSync(binaireT3(a.l.preparation, T3_CIBLE)));
  assert.equal(programmeDot(a.home, '0.1.16'), '0.1.16', 'Dot revoit l’ancienne version');
  assert.ok(fs.existsSync(path.join(sauvegarde, 'userdata', 'statev2.sqlite')), 'la sauvegarde sert encore');
});

test('sauvegarde illisible : le retour échoue sans toucher à l’état actuel', (t) => {
  const a = atelier(t, { tete: migration(T3_CIBLE) });
  const avant = fs.readFileSync(path.join(a.l.user, 'statev2.sqlite'));
  assert.throws(() => remettre({ home: a.home, sauvegarde: path.join(a.racine, 'absente'), motif: 'essai', depuis: '0.1.16' }));
  assert.deepEqual(fs.readFileSync(path.join(a.l.user, 'statev2.sqlite')), avant);
});
