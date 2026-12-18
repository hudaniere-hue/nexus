/**
 * Réglages de T3 Code dans NEXUS (version 1.19.0).
 *
 * Ordre : variables d'environnement (banc d'essai, tests), puis `t3` dans data/settings.json (vrai service), puis défauts.
 *   "t3": { "home": "C:\\NEXUS\\t3\\home", "cli": "C:\\NEXUS\\t3\\lanceur\\node_modules\\t3\\bin\\t3.mjs", "port": 4770, "relais": 4771, "actif": true }
 * Ce réglage désigne un programme à lancer : il n'est JAMAIS modifiable par l'API (voir PUT /api/settings).
 */
import fs from 'node:fs';
import path from 'node:path';
import { getConfiguredPort, HOST } from './config.mjs';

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
  const home = String(process.env.T3CODE_HOME || saved.home || '').trim();
  const cli = String(process.env.NEXUS_T3_CLI || saved.cli || '').trim();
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

function versionKey(name) {
  return name.split(/[.-]/).map((x) => (/^\d+$/.test(x) ? x.padStart(6, '0') : x)).join('.');
}

/** Programme T3 à lancer : { bin, prefix }, ou null si T3 n'est pas installé. */
export function t3Program() {
  const { home, cli } = t3Config();
  const exe = process.platform === 'win32' ? 't3.exe' : 't3';
  if (home) {
    const dir = path.join(home, 'runtime', 'versions');
    if (process.platform === 'darwin' && !cli) {
      const bin = path.join(dir, '0.1.16', 't3');
      return fs.existsSync(bin) ? { bin, prefix: [] } : null;
    }
    // La version du lanceur d'abord : T3 ne change pas de version tout seul dans NEXUS.
    try {
      const { version } = JSON.parse(fs.readFileSync(path.resolve(path.dirname(cli), '..', 'package.json'), 'utf8'));
      const bin = path.join(dir, version, exe);
      if (cli && fs.existsSync(bin)) return { bin, prefix: [] };
    } catch { /* pas de lanceur : on prend la version installée la plus récente */ }
    try {
      const found = fs.readdirSync(dir).filter((v) => fs.existsSync(path.join(dir, v, exe))).sort((a, b) => versionKey(a).localeCompare(versionKey(b))).pop();
      if (found) return { bin: path.join(dir, found, exe), prefix: [] };
    } catch { /* aucun programme dans ce dossier */ }
  }
  if (cli && fs.existsSync(cli)) return { bin: process.execPath, prefix: [cli] };
  return null;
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
