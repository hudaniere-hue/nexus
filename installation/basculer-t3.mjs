/**
 * Passe l'Atelier T3 à la version T3_CIBLE, avec sauvegarde complète et retour possible. Jamais automatique.
 *
 *   node installation/basculer-t3.mjs                    état des lieux, ne change rien
 *   node installation/basculer-t3.mjs --preparer --oui   télécharge à part (environ 190 Mo, 480 Mo décompressés)
 *   node installation/basculer-t3.mjs --basculer --oui   NEXUS fermé : sauvegarde, transforme, vérifie, ou revient seul
 *   node installation/basculer-t3.mjs --retour --oui     NEXUS fermé : reprend la dernière sauvegarde
 *
 * Pourquoi un programme à part :
 *  - T3 transforme sa base au premier démarrage d'une nouvelle version, sans sauvegarde ;
 *  - une simple commande de la nouvelle version, T3 éteint, suffit à déclencher cette transformation ;
 *  - Dot utilise le programme T3 le plus récent présent dans runtime\versions. La nouvelle version attend donc dans
 *    t3\preparation et n'entre dans runtime\versions qu'une fois l'ancien serveur arrêté ;
 *  - la nouvelle version efface les anciennes au démarrage, si elles portent « .install-complete » depuis plus d'une
 *    heure. La marque de l'ancienne est mise de côté : le retour garde son programme, et Dot celui de son profil.
 *
 * Rien n'est effacé : la base d'avant, puis celle d'après un retour, restent dans t3\sauvegardes.
 */
import { createHash } from 'node:crypto';
import { execFile, spawn, spawnSync } from 'node:child_process';
import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { RACINE, arreter, drapeau, nodeSuffisant, option, portPris } from './outils-communs.mjs';
import { T3_CIBLE, T3_EMPREINTES, T3_SUPPORTEES, binaireT3 } from '../server/t3-version.mjs';
import { fichierBase, lireTete, oublierBase } from '../server/t3-base.mjs';
import { t3Config, t3Env } from '../server/t3-config.mjs';

const HOTE = '127.0.0.1';
const attendre = (ms) => new Promise((r) => setTimeout(r, ms));
const mo = (n) => `${Math.max(1, Math.round(n / 1048576))} Mo`;
const cible = T3_SUPPORTEES.find((v) => v.version === T3_CIBLE);
const stop = (message) => { throw Object.assign(new Error(message), { attendu: true }); };

export function lieux(home) {
  const base = path.dirname(home);
  return { user: path.join(home, 'userdata'), versions: path.join(home, 'runtime', 'versions'), preparation: path.join(base, 'preparation'), sauvegardes: path.join(base, 'sauvegardes') };
}

/** Taille d'un dossier, sans suivre les liens. Les journaux de T3 ne sont pas sauvegardés. */
const JOURNAUX = new Set(['logs']);
export function taille(dossier, racine = true) {
  let n = 0;
  for (const e of fs.readdirSync(dossier, { withFileTypes: true })) {
    if (racine && JOURNAUX.has(e.name)) continue;
    const f = path.join(dossier, e.name);
    if (e.isDirectory()) n += taille(f, false);
    else if (e.isFile()) n += fs.statSync(f).size;
  }
  return n;
}

function placeLibre(dossier) {
  const s = fs.statfsSync(dossier);
  return s.bavail * s.bsize;
}

const TABLES = ['projection_projects', 'orchestration_v2_projection_threads', 'orchestration_v2_projection_runs', 'orchestration_v2_projection_messages'];
/** Nombres de lignes et contrôle de structure. Aucun contenu n'est lu. */
export function controler(fichier, { complet = false } = {}) {
  const db = new DatabaseSync(fichier, { readOnly: true, timeout: 5000 });
  try {
    if (complet) {
      const r = db.prepare('PRAGMA quick_check(1)').all().map((x) => Object.values(x)[0]);
      if (r[0] !== 'ok') stop('La base de T3 a un défaut de structure. Rien n’est changé : fais-la examiner avec « t3 doctor » avant de continuer.');
    }
    return Object.fromEntries(TABLES.map((t) => [t, db.prepare(`SELECT COUNT(*) AS n FROM ${t}`).get().n]));
  } finally { db.close(); }
}

/** Un travail en cours ou une demande d'accord serait perdu à l'arrêt de T3. */
async function verifierRepos(home) {
  const { readThreadsFromSqlite } = await import('../server/t3-projections.mjs');
  const i = await readThreadsFromSqlite(fichierBase(home));
  if (!i || i.incomplet) stop('Impossible de vérifier que T3 est au repos. Rien n’est changé.');
  if (i.occupe) stop('T3 travaille ou attend une réponse (fil actif, accord, question ou surveillance d’une PR). Termine ou arrête ce travail, puis recommence.');
}

/** Serveur T3 de CE dossier : { pid, version } ou null. Le nom du programme seul ne suffit jamais. */
export async function serveurActif(home, port) {
  let r;
  try { r = JSON.parse(fs.readFileSync(path.join(home, 'userdata', 'server-runtime.json'), 'utf8')); } catch { r = null; }
  const ouvert = await portPris(port);
  let vivant = false;
  if (Number.isSafeInteger(r?.pid) && r.pid > 0 && Number(r.port) === port) {
    try { process.kill(r.pid, 0); vivant = true; } catch (e) { vivant = e.code === 'EPERM'; }
  }
  if (!vivant) {
    if (ouvert) stop(`Le port ${port} est occupé, sans que T3 de ce dossier soit reconnu. Rien n’est changé.`);
    return null;
  }
  const chemin = await cheminProcessus(r.pid);
  const attendu = path.join(home, 'runtime', 'versions') + path.sep;
  const pareil = process.platform === 'win32' ? chemin.toLowerCase().startsWith(attendu.toLowerCase()) : chemin.startsWith(attendu);
  if (!pareil) {
    if (ouvert) stop('Le programme qui répond à la place de T3 n’est pas celui de ce dossier. Rien n’est changé.');
    return null; // ancien fichier d'état, PID repris par un autre programme
  }
  return { pid: r.pid, version: String(r.serverVersion || '') };
}

function cheminProcessus(pid) {
  return new Promise((resolve) => {
    if (process.platform !== 'win32') {
      execFile('ps', ['-p', String(pid), '-o', 'comm='], (e, out) => resolve(e ? '' : String(out).trim()));
      return;
    }
    const cmd = `[Console]::OutputEncoding=[Text.Encoding]::UTF8; (Get-CimInstance Win32_Process -Filter "ProcessId=${Number(pid)}").ExecutablePath`;
    execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', cmd], { windowsHide: true, timeout: 30000 }, (e, out) => resolve(e ? '' : String(out).trim()));
  });
}

async function arreterProcessus(pid, port) {
  if (process.platform === 'win32') await new Promise((r) => execFile('taskkill', ['/PID', String(pid), '/T', '/F'], { windowsHide: true }, () => r()));
  else process.kill(pid, 'SIGTERM');
  for (let i = 0; i < 150; i++) {
    let vivant = true;
    try { process.kill(pid, 0); } catch (e) { vivant = e.code === 'EPERM'; }
    if (!vivant && !await portPris(port)) return;
    await attendre(200);
  }
  stop('T3 ne s’est pas arrêté. Rien d’autre n’est changé.');
}

async function nexusFerme() {
  const port = Number(option('port-nexus', process.env.NEXUS_PORT || '4242'));
  if (await portPris(port)) stop(`NEXUS répond encore sur le port ${port}. Ferme-le d’abord (et son gardien s’il s’ouvre avec Windows), Dot compris : sinon il relancerait T3 pendant l’opération.`);
  try {
    const age = Date.now() - fs.statSync(path.join(process.env.NEXUS_DATA_DIR || path.join(RACINE, 'data'), 'logs', 'gardien.vivant')).mtimeMs;
    if (age < 90000) stop('Le gardien de NEXUS tourne encore et le relancerait. Ferme-le, attends 90 secondes, puis recommence.');
  } catch (e) { if (e.attendu) throw e; }
}

const empreinteFichier = (f) => new Promise((resolve, reject) => {
  const h = createHash('sha256');
  fs.createReadStream(f).on('data', (d) => h.update(d)).on('end', () => resolve(h.digest('hex'))).on('error', reject);
});
async function verifierProgramme(fichier) {
  if (!fs.existsSync(fichier)) stop(`T3 ${T3_CIBLE} n’est pas prêt. Lance d’abord --preparer --oui.`);
  const attendue = T3_EMPREINTES[`${process.platform}-${process.arch}`];
  if (!attendue) { console.log('       Empreinte non connue pour ce système : seule la vérification de T3 (SHA256SUMS) s’applique.'); return; }
  if (await empreinteFichier(fichier) !== attendue) stop('Le programme T3 reçu n’est pas celui examiné pour cette version de NEXUS. Rien n’est changé.');
}

export async function preparer({ home, npm = true } = {}) {
  const { preparation } = lieux(home);
  const lanceur = path.join(preparation, 'lanceur');
  const cli = path.join(lanceur, 'node_modules', 't3', 'bin', 't3.mjs');
  fs.mkdirSync(lanceur, { recursive: true });
  if (npm) {
    fs.writeFileSync(path.join(lanceur, 'package.json'), `${JSON.stringify({ name: 'nexus-t3-lanceur', private: true, dependencies: { t3: T3_CIBLE } }, null, 2)}\n`);
    const r = spawnSync('npm install --ignore-scripts --no-audit --no-fund', { cwd: lanceur, shell: true, stdio: 'inherit' });
    if (r.status !== 0 || !fs.existsSync(cli)) stop('npm n’a pas pu installer le lanceur de T3 (voir le message au-dessus).');
    const verrou = JSON.parse(fs.readFileSync(path.join(lanceur, 'package-lock.json'), 'utf8')).packages?.['node_modules/t3'];
    if (verrou?.version !== T3_CIBLE || verrou?.integrity !== T3_EMPREINTES.npm) stop('Le lanceur reçu n’est pas celui attendu (empreinte différente). Rien n’est lancé.');
    // T3CODE_HOME vise le dossier de préparation : l'installation en service n'est ni lue ni modifiée.
    const env = { ...t3Env(), T3CODE_HOME: preparation };
    if (spawnSync(process.execPath, [cli, '--version'], { env, stdio: 'inherit', windowsHide: true }).status !== 0) stop('T3 n’a pas pu être téléchargé. Relance la même commande.');
  }
  await verifierProgramme(binaireT3(preparation, T3_CIBLE));
}

/** Démarre la nouvelle version, laisse la transformation se finir, contrôle, puis l'arrête. */
async function transformer({ home, port, avant, delaiMs }) {
  const env = t3Env();
  const p = spawn(binaireT3(home, T3_CIBLE), ['serve', '--host', HOTE, '--port', String(port), '--no-browser'], { cwd: home, env: { ...env, T3CODE_HOME: home }, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
  let fin = null, erreur = '', dernier = '';
  p.on('error', (e) => { fin = -1; erreur = e.message; });
  p.on('exit', (code) => { fin ??= code ?? -1; });
  // La sortie contient un jeton de connexion : ne garder que l'avancement et le motif d'un refus.
  const lire = (d) => {
    for (const l of String(d).split(/\r?\n/)) {
      const m = l.match(/(\d+) of (\d+)/);
      // Une ligne toutes les dix étapes : une grosse base peut rester longtemps sur la même.
      if (m && /migration|database/i.test(l) && m[0] !== dernier) { dernier = m[0]; if (m[1] % 10 === 0 || m[1] === '1') console.log(`       Transformation ${m[1]} sur ${m[2]}…`); }
      if (/MigrationError|does not support database|ServerAlreadyRunning/i.test(l) && !/token/i.test(l)) erreur ||= l.trim().slice(0, 300);
    }
  };
  p.stdout.on('data', lire); p.stderr.on('data', lire);
  try {
    const debut = Date.now();
    let pret = false;
    while (!pret && fin === null && Date.now() - debut < delaiMs) {
      await attendre(500);
      try {
        const r = await fetch(`http://${HOTE}:${port}/`, { signal: AbortSignal.timeout(3000), headers: { accept: 'text/html' } });
        await r.arrayBuffer();
        pret = r.status === 200;
      } catch { /* il démarre encore */ }
    }
    if (!pret) stop(fin !== null ? `T3 ${T3_CIBLE} s’est arrêté pendant l’opération. ${erreur}` : 'La transformation dépasse le délai prévu.');
    await attendre(2000);
    const { tete } = lireTete(home);
    if (tete !== cible.migration) stop(`La base est au numéro ${tete ?? 'inconnu'} au lieu de ${cible.migration}.`);
    const apres = controler(fichierBase(home));
    const perdues = TABLES.filter((t) => apres[t] < avant[t]);
    if (perdues.length) stop('Des lignes manquent après la transformation : ' + perdues.join(', '));
    const { readThreadsFromSqlite } = await import('../server/t3-projections.mjs');
    const i = await readThreadsFromSqlite(fichierBase(home));
    if (!i || i.incomplet) stop('NEXUS ne sait pas relire la base transformée.');
    const r = JSON.parse(fs.readFileSync(path.join(home, 'userdata', 'server-runtime.json'), 'utf8'));
    if (r.serverVersion !== T3_CIBLE || Number(r.port) !== port) stop('Le serveur démarré n’est pas celui attendu.');
    return { ms: Date.now() - debut, apres };
  } finally {
    if (fin === null) await arreterProcessus(p.pid, port);
  }
}

/** T3 n'efface que les versions marquées complètes. Sans la marque, le programme reste utilisable et n'est plus effacé. */
const MARQUE = '.install-complete', MARQUE_GARDEE = '.install-complete-nexus';
function marquer(home, version, active) {
  const d = path.join(lieux(home).versions, version);
  const [de, vers] = active ? [MARQUE_GARDEE, MARQUE] : [MARQUE, MARQUE_GARDEE];
  if (fs.existsSync(path.join(d, de))) fs.renameSync(path.join(d, de), path.join(d, vers));
}

const horodatage = () => new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-');

/** Remet la sauvegarde en place. Le dossier actuel est rangé à côté, jamais effacé. */
export function remettre({ home, sauvegarde, motif, depuis }) {
  const { user, versions, preparation, sauvegardes } = lieux(home);
  const range = path.join(sauvegardes, `${horodatage()}-${motif}`);
  fs.mkdirSync(range, { recursive: true });
  // Copier d'abord : tant que la copie n'est pas complète, l'état actuel reste en place.
  const neuf = `${user}.retour`;
  fs.rmSync(neuf, { recursive: true, force: true });
  fs.cpSync(path.join(sauvegarde, 'userdata'), neuf, { recursive: true });
  fs.renameSync(user, path.join(range, 'userdata'));
  fs.renameSync(neuf, user);
  // Dot choisit le programme le plus récent installé : la nouvelle version doit quitter runtime\versions.
  const installe = path.join(versions, T3_CIBLE), attente = path.join(preparation, 'runtime', 'versions', T3_CIBLE);
  if (fs.existsSync(installe)) {
    fs.mkdirSync(path.dirname(attente), { recursive: true });
    if (fs.existsSync(attente)) fs.renameSync(installe, path.join(range, `t3-${T3_CIBLE}`));
    else fs.renameSync(installe, attente);
  }
  marquer(home, depuis, true);
  oublierBase();
  return range;
}

export async function basculer({ home, port, delaiMs = 2 * 60 * 60 * 1000, avantTransformation = null }) {
  const { user, versions, preparation, sauvegardes } = lieux(home);
  const etat = lireTete(home);
  if (!etat.presente) stop('Aucune base T3 à transformer. Pour une première installation : node installation/installer-t3.mjs --oui');
  if (etat.tete === cible.migration) stop(`La base correspond déjà à T3 ${T3_CIBLE}. Rien à faire.`);
  const depart = T3_SUPPORTEES.find((v) => v.migration === etat.tete);
  if (!depart) stop(etat.tete > cible.migration ? 'La base vient d’un T3 plus récent. Rien n’est changé.' : `Base au numéro ${etat.tete ?? 'illisible'} : départ non prévu. Reprends la dernière sauvegarde avec --retour, ou demande un examen.`);
  const installe = path.join(versions, T3_CIBLE), attente = path.join(preparation, 'runtime', 'versions', T3_CIBLE);
  if (!fs.existsSync(binaireT3(home, depart.version))) stop(`T3 ${depart.version} n’est plus installé : aucun retour ne serait possible. Rien n’est changé.`);
  await verifierProgramme(binaireT3(fs.existsSync(attente) ? preparation : home, T3_CIBLE));

  console.log('1/5  T3 au repos ?');
  const actif = await serveurActif(home, port);
  // T3 éteint n'a rien à perdre : une base marquée « en cours » vient alors d'un arrêt brutal, que T3 sait reprendre.
  if (actif) await verifierRepos(home);
  const poids = taille(user), libre = placeLibre(path.dirname(home));
  // Une copie, puis index et journal : 1,5 Go de base synthétique a demandé 140 Mo de plus. Garder une marge large.
  if (libre < poids * 2 + 1024 ** 3) stop(`Il faut environ ${mo(poids * 2 + 1024 ** 3)} libres (${mo(libre)} disponibles). Rien n’est changé.`);

  console.log(`2/5  Arrêt de T3 ${actif?.version || depart.version}${actif ? '' : ' (déjà éteint)'}…`);
  if (actif) await arreterProcessus(actif.pid, port);

  console.log(`3/5  Sauvegarde (${mo(poids)})…`);
  const sauvegarde = path.join(sauvegardes, `${horodatage()}-avant-${T3_CIBLE}`);
  fs.mkdirSync(sauvegarde, { recursive: true });
  fs.cpSync(user, path.join(sauvegarde, 'userdata'), { recursive: true, filter: (s) => !JOURNAUX.has(path.relative(user, s)) });
  const copie = path.join(sauvegarde, 'userdata', 'statev2.sqlite');
  const avant = controler(copie, { complet: true });
  const { tete: teteCopie } = lireTete(sauvegarde);
  if (teteCopie !== etat.tete) stop('La sauvegarde n’est pas identique à la base. Rien n’est changé.');
  fs.writeFileSync(path.join(sauvegarde, 'sauvegarde.json'), JSON.stringify({ depuis: depart.version, vers: T3_CIBLE, migration: etat.tete, lignes: avant, creeLe: new Date().toISOString() }, null, 2));

  console.log(`4/5  T3 ${T3_CIBLE} transforme la base. Ne ferme pas cette fenêtre, cela peut durer plusieurs minutes…`);
  try {
    if (fs.existsSync(attente)) {
      if (fs.existsSync(installe)) stop('T3 est présent deux fois. Rien n’est lancé.');
      fs.mkdirSync(versions, { recursive: true });
      fs.renameSync(attente, installe);
    }
    marquer(home, depart.version, false);
    await avantTransformation?.();
    const r = await transformer({ home, port, avant, delaiMs });
    if (!fs.existsSync(binaireT3(home, depart.version))) stop(`T3 ${depart.version} a disparu pendant l’opération.`);
    oublierBase();
    console.log(`5/5  Contrôles réussis (${Math.round(r.ms / 1000)} s). Sauvegarde gardée : ${sauvegarde}`);
    return { ok: true, sauvegarde, lignes: r.apres, ms: r.ms };
  } catch (e) {
    console.error(`       Échec : ${e.message}`);
    console.error('5/5  Retour automatique à l’état d’avant…');
    const range = remettre({ home, sauvegarde, motif: `echec-${T3_CIBLE}`, depuis: depart.version });
    const { tete } = lireTete(home);
    if (tete !== etat.tete || !fs.existsSync(binaireT3(home, depart.version))) throw Object.assign(new Error(`Le retour automatique n’a pas pu être vérifié. Sauvegarde intacte : ${sauvegarde}`), { attendu: true });
    return { ok: false, raison: e.message, sauvegarde, range };
  }
}

export function derniereSauvegarde(home) {
  const { sauvegardes } = lieux(home);
  if (!fs.existsSync(sauvegardes)) return '';
  return fs.readdirSync(sauvegardes).filter((n) => /-avant-\d/.test(n) && fs.existsSync(path.join(sauvegardes, n, 'sauvegarde.json'))).sort().map((n) => path.join(sauvegardes, n)).at(-1) || '';
}

export async function revenir({ home, port, sauvegarde = derniereSauvegarde(home) }) {
  if (!sauvegarde) stop('Aucune sauvegarde de bascule dans t3\\sauvegardes.');
  const info = JSON.parse(fs.readFileSync(path.join(sauvegarde, 'sauvegarde.json'), 'utf8'));
  if (!fs.existsSync(binaireT3(home, info.depuis))) stop(`T3 ${info.depuis} n’est plus installé : le retour ne servirait à rien. Réinstalle-le d’abord avec la version précédente de NEXUS.`);
  const actif = await serveurActif(home, port);
  if (actif) { await verifierRepos(home); await arreterProcessus(actif.pid, port); }
  const range = remettre({ home, sauvegarde, motif: `apres-${T3_CIBLE}`, depuis: info.depuis });
  const { tete } = lireTete(home);
  if (tete !== info.migration) stop(`Retour non vérifié. Sauvegarde intacte : ${sauvegarde}`);
  return { depuis: info.depuis, range };
}

async function etatDesLieux(home, port) {
  const { user, versions, preparation } = lieux(home);
  const { presente, tete } = lireTete(home);
  const v = T3_SUPPORTEES.find((x) => x.migration === tete);
  const presents = fs.existsSync(versions) ? fs.readdirSync(versions).filter((x) => fs.existsSync(binaireT3(home, x))) : [];
  const actif = await serveurActif(home, port).catch((e) => ({ version: e.message }));
  console.log(`Version de bascule      : ${T3_CIBLE}`);
  console.log(`Programmes installés    : ${presents.join(', ') || 'aucun'}`);
  console.log(`Prêt dans t3\\preparation : ${fs.existsSync(binaireT3(preparation, T3_CIBLE)) ? T3_CIBLE : 'non'}`);
  console.log(`Serveur actif           : ${actif?.version || 'aucun'}`);
  console.log(`Base                    : ${presente ? `numéro ${tete ?? 'illisible'}${v ? ` (T3 ${v.version})` : ''}, ${mo(taille(user))} à sauvegarder` : 'aucune'}`);
  console.log(`Place libre             : ${mo(placeLibre(path.dirname(home)))}`);
  console.log(`Dernière sauvegarde     : ${derniereSauvegarde(home) || 'aucune'}`);
  if (presente && presents.includes(T3_CIBLE) && tete !== cible.migration) console.log('\nATTENTION : la nouvelle version est déjà dans runtime\\versions alors que la base est ancienne. Dot l’utiliserait. Bascule ou retire-la.');
}

async function main() {
  if (!nodeSuffisant()) arreter('Node.js est trop ancien : lance d’abord installation/diagnostic.mjs.');
  const { configureT3 } = await import('../server/t3-config.mjs');
  const { getSettings } = await import('../server/store.mjs');
  configureT3((await getSettings()).t3);
  const { home, port } = t3Config();
  if (!home || !fs.existsSync(home)) arreter('L’Atelier T3 n’est pas installé dans NEXUS. Première installation : installation/installer-t3.mjs');
  const oui = drapeau('oui');
  if (drapeau('preparer')) {
    if (!oui) arreter(`T3 ${T3_CIBLE} va être téléchargé depuis npm et GitHub (environ 190 Mo, 480 Mo décompressés, licence MIT), à part et sans rien remplacer. Avec l’accord de la personne, relance avec --oui.`);
    await preparer({ home });
    console.log(`\nT3 ${T3_CIBLE} est prêt dans t3\\preparation. L’Atelier et Dot utilisent toujours la version actuelle.`);
  } else if (drapeau('basculer')) {
    if (!oui) arreter('T3 va être arrêté, sauvegardé, puis transformé. Ferme NEXUS et Dot. Avec l’accord de la personne, relance avec --oui.');
    await nexusFerme();
    const r = await basculer({ home, port });
    console.log(r.ok ? `\nT3 ${T3_CIBLE} est en place. Rouvre NEXUS, puis lance installation/verifier.mjs.` : `\nLa version précédente est rétablie. Rouvre NEXUS : rien n’a changé pour toi. Motif : ${r.raison}`);
    if (!r.ok) process.exitCode = 1;
  } else if (drapeau('retour')) {
    if (!oui) arreter('Les fils et réponses créés depuis la bascule ne seront plus visibles (ils restent rangés dans t3\\sauvegardes). Avec l’accord de la personne, relance avec --oui.');
    await nexusFerme();
    const r = await revenir({ home, port, sauvegarde: option('sauvegarde') || undefined });
    console.log(`\nT3 ${r.depuis} est rétabli. L’état d’après la bascule est rangé dans ${r.range}. Rouvre NEXUS.`);
  } else await etatDesLieux(home, port);
}

if (process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url) {
  main().catch((e) => { console.error(`\n[ARRÊT] ${e.message}`); process.exitCode = 1; });
}
