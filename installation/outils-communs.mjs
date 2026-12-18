/** Petites fonctions partagées par les scripts d'installation. Aucune dépendance. */
import { agyQuietEnv } from '../server/quota.mjs';
import { spawnSync } from 'node:child_process';
import net from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const RACINE = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const T3_VERSION = '0.1.16'; // figée : l'Atelier dépend du format de cette version
export const NODE_MIN = [22, 16];

export function option(nom, defaut = '') {
  const i = process.argv.indexOf(`--${nom}`);
  return i < 0 ? defaut : (process.argv[i + 1] || '');
}
export const drapeau = (nom) => process.argv.includes(`--${nom}`);

/** Lance un programme et rend sa première ligne utile, ou '' s'il est absent. */
export function versionDe(programme, args = ['--version']) {
  const r = spawnSync(programme, args, { encoding: 'utf8', windowsHide: true, timeout: 15000, ...(programme === 'agy' ? { env: agyQuietEnv() } : {}) });
  if (r.error || r.status !== 0) return '';
  return String(r.stdout || r.stderr || '').split(/\r?\n/).map((l) => l.trim()).find(Boolean) || 'présent';
}

export async function lireJson(url, ms = 3000) {
  try {
    const r = await fetch(url, { signal: AbortSignal.timeout(ms) });
    return r.ok ? await r.json() : null;
  } catch { return null; }
}

export function portPris(port) {
  return new Promise((resolve) => {
    const s = net.connect({ host: '127.0.0.1', port });
    const fin = (v) => { s.destroy(); resolve(v); };
    s.setTimeout(1500, () => fin(false));
    s.on('connect', () => fin(true));
    s.on('error', () => fin(false));
  });
}

export function nodeSuffisant(v = process.versions.node) {
  const [a, b] = v.split('.').map(Number);
  return a > NODE_MIN[0] || (a === NODE_MIN[0] && b >= NODE_MIN[1]);
}

/** Message d'arrêt sans pile d'appels : ces scripts sont lus par une personne ou par son IA. */
export function arreter(message) {
  console.error(`\n[ARRÊT] ${message}`);
  process.exit(1);
}
