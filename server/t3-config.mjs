/**
 * Réglages de T3 Code dans NEXUS (version 1.19.0).
 *
 * Ordre : variables d'environnement (banc d'essai, tests), puis `t3` dans data/settings.json (vrai service), puis défauts.
 *   "t3": { "home": "C:\\NEXUS\\t3\\home", "cli": "C:\\NEXUS\\t3\\lanceur\\node_modules\\t3\\bin\\t3.mjs", "port": 4770, "relais": 4771, "actif": true }
 * Ce réglage désigne un programme à lancer : il n'est JAMAIS modifiable par l'API (voir PUT /api/settings).
 */
import fs from 'node:fs';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { getConfiguredPort, HOST } from './config.mjs';
import { T3_CIBLE, T3_VERSION, binaireT3 } from './t3-version.mjs';
import { MESSAGES_BASE, versionPourBase } from './t3-base.mjs';

export const T3_PORT = 4770;
export const T3_RELAIS_PORT = 4771;

let saved = {};
/** Pose les réglages lus dans settings.json (au démarrage du serveur). */
export function configureT3(value) {
  saved = value && typeof value === 'object' && !Array.isArray(value) ? value : {};
}

const portOf = (...values) => {
  for (const v of values) {
    const n = Number(v);
    if (Number.isInteger(n) && n >= 1024 && n <= 65535) return n;
  }
  return 0;
};

export function t3Config() {
  const home = String(process.env.T3CODE_HOME ?? saved.home ?? '').trim();
  const cli = String(process.env.NEXUS_T3_CLI ?? saved.cli ?? '').trim();
  const port = portOf(process.env.NEXUS_T3_PORT, saved.port, T3_PORT);
  const relais = portOf(process.env.NEXUS_T3_RELAIS_PORT, saved.relais, T3_RELAIS_PORT);
  return {
    home,
    cli,
    port,
    relais,
    actif: saved.actif !== false,
    page: String(process.env.NEXUS_T3_URL || `http://${HOST}:${relais}`).replace(/\/+$/, ''),
    serveur: String(process.env.NEXUS_T3_SERVER_URL || `http://${HOST}:${port}`).replace(/\/+$/, ''),
  };
}

const version = (s) => typeof s === 'string' && /^\d+\.\d+\.\d+(?:[-+][\w.-]+)?$/.test(s) ? s : '';
const fichier = (p) => { try { return fs.statSync(p).isFile(); } catch { return false; } };

/** Version de T3 à utiliser ici : celle qui correspond à la base de la personne, '' si aucune ne convient. */
export const versionT3 = (home = t3Config().home) => (home ? versionPourBase(home).version : T3_VERSION);

/** Un lanceur npm peut télécharger un autre runtime. Seul l’installateur est autorisé à le lancer. */
export function t3Program() {
  const { home, cli } = t3Config();
  const v = versionT3(home);
  if (home && v && fichier(binaireT3(home, v))) return { bin: binaireT3(home, v), prefix: [] };
  // Les bancs d’essai fournissent explicitement un script autonome, sans installation npm.
  if (process.env.NEXUS_T3_CLI && cli && !/[\\/]bin[\\/]t3\.m?js$/i.test(cli) && fichier(cli)) {
    return { bin: process.execPath, prefix: [cli] };
  }
  return null;
}

function versionServeurActif({ home, port }) {
  if (!home) return '';
  try {
    const r = JSON.parse(fs.readFileSync(path.join(home, 'userdata', 'server-runtime.json'), 'utf8'));
    if (Number(r.port) !== port || !Number.isSafeInteger(r.pid) || r.pid <= 0) return '';
    process.kill(r.pid, 0); // Ne pas confondre un ancien fichier resté sur disque avec le serveur actif.
    return version(r.version) || version(r.serverVersion);
  } catch { return ''; }
}

// Identité vérifiée à chaque échange de la session éphémère. Le contrôle
// de version d’affichage tolère les anciens formats, l’envoi suit le schéma commun aux versions de T3_SUPPORTEES.
export function identiteServeurT3({home, port, serveur} = t3Config()) {
  if (!home || serveur !== 'http://127.0.0.1:' + port) return '';
  try {
    const r = JSON.parse(fs.readFileSync(path.join(home, 'userdata', 'server-runtime.json'), 'utf8'));
    if (r.version !== 1 || r.port !== port || r.origin !== serveur || (r.host && r.host !== HOST)
        || r.serverVersion !== versionT3(home) || !Number.isSafeInteger(r.pid) || r.pid <= 0
        || typeof r.startedAt !== 'string' || !Number.isFinite(Date.parse(r.startedAt))) return '';
    process.kill(r.pid,0);
    return JSON.stringify([home,r.pid,r.origin,r.startedAt,r.serverVersion]);
  } catch { return ''; }
}

// Une seule sonde par exécutable. Ne jamais sonder le lanceur npm ou un script de test.
let sonde;
function versionBinaire(bin) {
  let stat;
  try { stat = fs.statSync(bin); } catch { return ''; }
  const cle = JSON.stringify([bin, stat.size, stat.mtimeMs, stat.ino]);
  if (sonde?.cle === cle && sonde.expire > Date.now()) return sonde.resultat;
  const resultat = new Promise((resolve) => {
    execFile(bin, ['--version'], { env: t3Env(), windowsHide: true, timeout: 3000, maxBuffer: 8192 }, (err, out, stderr) => {
      const m = !err && String(out || stderr).trim().match(/^(?:t3(?:\s*code)?\s+)?v?([0-9]+\.[0-9]+\.[0-9]+(?:[-+][\w.-]+)?)(?:\s|$)/i);
      resolve(m ? m[1] : '');
    });
  }).catch(() => '');
  sonde = { cle, resultat, expire: Date.now() + 60000 };
  return resultat;
}

/** Aucune adresse de fichier, sortie de commande ni donnée d’authentification dans le diagnostic public. */
export async function diagnosticT3() {
  const { home, cli, port, actif } = t3Config();
  const base = home ? versionPourBase(home) : { version: T3_VERSION, etat: 'neuve' };
  const attendue = base.version;
  const blocage = MESSAGES_BASE[base.etat] || '';
  const programme = t3Program();
  const natif = programme && !programme.prefix.length;
  let lanceur = '';
  if (cli && fichier(cli)) {
    try {
      const pkg = JSON.parse(fs.readFileSync(path.resolve(path.dirname(cli), '..', 'package.json'), 'utf8'));
      if (pkg.name === 't3' || /[\\/]bin[\\/]t3\.m?js$/i.test(cli)) lanceur = version(pkg.version);
    } catch { /* script autonome ou manifeste absent */ }
  }
  const installees = [];
  if (home && !programme) {
    try {
      for (const v of fs.readdirSync(path.join(home, 'runtime', 'versions'))) {
        if (version(v) && fichier(binaireT3(home, v))) installees.push(v);
      }
    } catch { /* aucune installation */ }
  }
  const binaire = actif && natif ? await versionBinaire(programme.bin) : '';
  const serveur = versionServeurActif({ home, port });
  const effective = serveur || binaire;
  const autre = [serveur, binaire].find((v) => v && v !== attendue)
    || (!programme && (installees[0] || (lanceur !== attendue && lanceur)));
  const compatible = blocage || autre ? false : effective ? true : null;
  const diagnostic = blocage || (autre
    ? `T3 ${autre} détecté. L’Atelier reste en lecture seule. La version requise est ${attendue}.`
    : !programme ? `Le programme T3 ${attendue} est introuvable.`
      : !effective ? `Version de T3 non vérifiée. Version attendue : ${attendue}.` : '');
  return {
    versionAttendue: attendue, versionCible: T3_CIBLE, basculePossible: base.etat === 'connue' && attendue !== T3_CIBLE, versionEffective: effective, versionServeur: serveur,
    versionBinaire: binaire, versionLanceur: lanceur, versionsInstallees: natif ? [attendue] : installees,
    compatible, lectureSeule: compatible === false, diagnostic,
  };
}

export async function verifierEcritureT3() {
  const info = await diagnosticT3();
  if (info.lectureSeule) throw Object.assign(new Error(info.diagnostic), { statusCode: 409, code: 't3-incompatible' });
  if (!t3Config().actif) throw Object.assign(new Error('T3 est désactivé dans NEXUS.'), { statusCode: 409 });
}

/**
 * Environnement donné à T3 et à ses commandes. Les variables de Claude sont retirées (NEXUS peut avoir été lancé
 * depuis une session Claude) ; NEXUS_PORT reste, pour que `nexus.mjs` lancé par une IA de T3 vise CE NEXUS.
 */
export function t3Env() {
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(CLAUDE|ANTHROPIC)/i.test(k)));
  const { home } = t3Config();
  if (home) env.T3CODE_HOME = home;
  env.T3CODE_TELEMETRY_ENABLED = 'false';
  env.DO_NOT_TRACK = '1';
  env.NEXUS_PORT = String(getConfiguredPort());
  return env;
}
