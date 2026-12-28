/**
 * Essai réel de installation/basculer-t3.mjs, avec de vrais programmes T3 dans de vrais dossiers (pas des jonctions).
 *
 *   node outils/banc-t3/banc-bascule.mjs --labo DOSSIER --nom bascule1 [--scenario temoin|passage|echec|occupe]
 *
 * temoin   sans protection : l'ancienne version est-elle effacée par la nouvelle ?
 * passage  bascule complète, reprise d'un ancien fil, puis retour à l'état d'origine
 * echec    T3 coupé pendant la transformation : le retour automatique rend-il l'état d'avant ?
 * occupe   accord en attente : la bascule refuse-t-elle sans rien arrêter ?
 */
import { DatabaseSync } from 'node:sqlite';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { attendre, commande, demarrerT3, ecrireReglages, envEtanche } from './commun.mjs';

const arg = (n, d = '') => { const i = process.argv.indexOf('--' + n); return i < 0 ? d : process.argv[i + 1]; };
const labo = path.resolve(arg('labo')), scenario = arg('scenario', 'passage'), port = Number(arg('port', '5895'));
const essai = path.join(labo, arg('nom', 'bascule-' + scenario)), home = path.join(essai, 't3', 'home'), projet = path.join(essai, 'projet');

if (!process.env.BANC_ETANCHE) {
  // basculer-t3.mjs transmet son environnement à T3 : tout le banc tourne donc dans un environnement étanche.
  if (fs.existsSync(essai)) throw Error('Ce dossier d’essai existe déjà : choisir un autre --nom.');
  for (const d of [home, projet]) fs.mkdirSync(d, { recursive: true });
  const env = { ...envEtanche(essai, home, path.join(labo, 'profil')), BANC_ETANCHE: '1', NEXUS_DATA_DIR: path.join(essai, 'donnees'), NEXUS_PORT: '5862', NEXUS_T3_PORT: String(port), NEXUS_T3_RELAIS_PORT: String(port + 1) };
  process.exit(spawnSync(process.execPath, process.argv.slice(1), { env, stdio: 'inherit', windowsHide: true }).status ?? 1);
}

const { basculer, revenir, lieux } = await import('../../installation/basculer-t3.mjs');
const { T3_CIBLE, binaireT3 } = await import('../../server/t3-version.mjs');
const { lireTete, versionPourBase, oublierBase } = await import('../../server/t3-base.mjs');
const { readThreadsFromSqlite } = await import('../../server/t3-projections.mjs');
const ancien = '0.1.16', env = process.env, l = lieux(home);

/** Vrais dossiers, sans doubler la place : chaque fichier est un lien physique vers le programme du labo. */
function cloner(de, vers) {
  fs.mkdirSync(vers, { recursive: true });
  for (const e of fs.readdirSync(de, { withFileTypes: true })) {
    const a = path.join(de, e.name), b = path.join(vers, e.name);
    if (e.isDirectory()) cloner(a, b); else if (e.name === '.install-complete') fs.copyFileSync(a, b); else fs.linkSync(a, b);
  }
}
const vieillir = (d) => { const t = new Date(Date.now() - 2 * 3600 * 1000); fs.utimesSync(path.join(d, '.install-complete'), t, t); };
const programme = (v) => path.join(labo, 't3-' + v, 'home', 'runtime', 'versions', v);
const versions = () => fs.readdirSync(l.versions).sort().join(', ');
let ko = 0;
const noter = (ok, titre, detail = '') => { if (!ok) ko++; console.log(`${ok ? '  OK  ' : 'ÉCHEC '} ${titre}${detail ? ' · ' + detail : ''}`); };
const t3 = async (v, args, input) => { const r = await commande(binaireT3(home, v), args, { env, input, delai: 60000, cwd: home }); if (r.code) throw Error((r.err || r.out).slice(0, 300)); return r.out; };
const demarrer = (v, delai) => demarrerT3({ exe: binaireT3(home, v), home, port, env, journal: path.join(essai, `t3-${v}.log`), delai });
const releve = async () => { oublierBase(); const i = await readThreadsFromSqlite(path.join(home, 'userdata', 'statev2.sqlite')); return JSON.stringify(i?.items.map((x) => [x.threadId, x.title, x.status, x.latestRunId, x.updatedAt]).sort()); };
const pareil = async (avant, titre) => {
  const apres = await releve();
  noter(apres === avant, titre, apres === avant ? '' : `\n        avant ${avant}\n        après ${apres}`);
};
async function repos() { for (let i = 0; i < 60; i++) { const r = await readThreadsFromSqlite(path.join(home, 'userdata', 'statev2.sqlite')); if (r && !r.occupe) break; await attendre(500); }
  // T3 réécrit encore la date du fil juste après la fin du tour : attendre deux relevés identiques.
  for (let avant = ''; ;) { const n = await releve(); if (n === avant) return; avant = n; await attendre(2500); } }

cloner(programme(ancien), path.join(l.versions, ancien)); vieillir(path.join(l.versions, ancien));
ecrireReglages(home);
let s = await demarrer(ancien);
try {
  if (!s.pret) throw Error('T3 0.1.16 n’a pas démarré.');
  await t3(ancien, ['project', 'add', projet, '--title', 'Banc']);
  const fil = JSON.parse(await t3(ancien, ['thread', 'start', projet, '-', '--title', 'Avant la bascule', '--provider', 'claudeAgent', '--model', 'claude-sonnet-5-5', '--json'], 'Premier tour')).threadId;
  await attendre(1500); await repos();
  const avant = await releve();

  if (scenario === 'temoin') {
    await s.arreter();
    cloner(programme(T3_CIBLE), path.join(l.versions, T3_CIBLE)); vieillir(path.join(l.versions, T3_CIBLE));
    s = await demarrer(T3_CIBLE);
    for (let i = 0; i < 60 && fs.existsSync(binaireT3(home, ancien)); i++) await attendre(500);
    noter(!fs.existsSync(binaireT3(home, ancien)), `Témoin sans protection : T3 ${T3_CIBLE} efface ${ancien}`, versions());
  } else if (scenario === 'occupe') {
    cloner(programme(T3_CIBLE), path.join(l.preparation, 'runtime', 'versions', T3_CIBLE));
    await t3(ancien, ['thread', 'start', projet, '-', '--title', 'Occupé', '--provider', 'claudeAgent', '--model', 'claude-sonnet-5-5', '--json'], 'Demande [accord]');
    await attendre(4000);
    const refus = await basculer({ home, port }).then(() => '', (e) => e.message);
    noter(/attend une réponse/.test(refus), 'Accord en attente : bascule refusée', refus);
    const r = await fetch(`http://127.0.0.1:${port}/`).then((x) => x.status, () => 0);
    noter(r === 200 && lireTete(home).tete === 135 && !fs.existsSync(l.sauvegardes), 'T3 tourne toujours, base et dossiers intacts');
  } else {
    cloner(programme(T3_CIBLE), path.join(l.preparation, 'runtime', 'versions', T3_CIBLE));
    noter(versionPourBase(home).version === ancien, 'Avant : NEXUS choisit 0.1.16 d’après la base');
    if (scenario === 'echec') {
      const r = await basculer({ home, port, delaiMs: 1 });
      noter(r.ok === false, 'Transformation coupée : échec annoncé', r.raison);
      oublierBase();
      noter(lireTete(home).tete === 135, 'Retour automatique : base au format d’origine');
      await pareil(avant, 'Retour automatique : fils identiques');
      noter(versions() === ancien && fs.existsSync(path.join(l.versions, ancien, '.install-complete')), 'Seul 0.1.16 reste dans runtime\\versions (Dot ne voit que lui)', versions());
      s = await demarrer(ancien); noter(s.pret && lireTete(home).tete === 135, 'T3 0.1.16 repart normalement');
      await s.arreter();
      const r2 = await basculer({ home, port });
      noter(r2.ok === true, 'Une nouvelle bascule réussit ensuite', r2.raison || `${Math.round(r2.ms / 1000)} s`);
    } else {
      const r = await basculer({ home, port });
      noter(r.ok === true, 'Bascule réussie', r.raison || `${Math.round(r.ms / 1000)} s de transformation`);
      oublierBase();
      noter(versionPourBase(home).version === T3_CIBLE, 'Après : NEXUS choisit 0.1.18 sans autre réglage');
      await pareil(avant, 'Fils identiques après la transformation');
      s = await demarrer(T3_CIBLE); await attendre(20000);
      noter(fs.existsSync(binaireT3(home, ancien)), `Protection : ${ancien} n’est pas effacé après 20 s`, versions());
      await t3(T3_CIBLE, ['thread', 'send', fil, '-', '--json'], 'Tour après la bascule');
      await attendre(1500); await repos();
      const apres = await releve(); noter(apres !== avant, 'Un ancien fil reprend sous 0.1.18');
      await s.arreter();
      const v = await revenir({ home, port });
      await pareil(avant, 'Retour demandé : état d’origine à l’identique');
      noter(versions() === ancien, 'Après le retour, Dot ne voit que 0.1.16', versions());
      noter(fs.existsSync(path.join(v.range, 'userdata', 'statev2.sqlite')), 'Le travail fait sous 0.1.18 est rangé, pas effacé');
      s = await demarrer(ancien);
      await t3(ancien, ['thread', 'send', fil, '-', '--json'], 'Tour après le retour');
      await attendre(1500); await repos();
      const db = new DatabaseSync(path.join(home, 'userdata', 'statev2.sqlite'), { readOnly: true });
      const n = db.prepare('SELECT status FROM orchestration_v2_projection_runs WHERE thread_id=?').all(fil).map((x) => x.status); db.close();
      noter(n.length === 2 && n.every((x) => x === 'completed'), 'Le fil reprend sous 0.1.16 après le retour', n.join(', '));
    }
  }
} catch (e) { noter(false, 'Essai interrompu', e.stack?.slice(0, 700)); }
finally { await s?.arreter?.(); }
console.log(ko ? `\n${ko} échec(s).` : '\nTout est conforme.');
process.exit(ko ? 1 : 0);
