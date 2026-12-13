import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';
import { getDataPaths } from './config.mjs';

const execFileAsync = promisify(execFile);

/**
 * Accès à NEXUS depuis tes autres appareils, par Tailscale (une seule interface pour tous).
 *
 * NEXUS écoute toujours seulement sur 127.0.0.1. `tailscale serve` (configuré une fois sur ce PC)
 * le publie en HTTPS sur ton réseau Tailscale uniquement (https://<pc>.<tailnet>.ts.net), jamais
 * sur Internet, et ajoute à chaque requête l'en-tête `Tailscale-User-Login` (compte Tailscale de
 * l'appareil qui se connecte, impossible à falsifier de l'extérieur : Tailscale le remplace).
 *
 * Activé par `data/remote-access.json` : { "tailscale": true }. Au démarrage, NEXUS lit
 * `tailscale status --json` pour connaître le nom HTTPS de ce PC et le compte propriétaire ;
 * seules les requêtes portant CE nom et CE compte sont acceptées. Le reste du verrou anti-sites
 * tiers (Origin, Sec-Fetch-Site, JSON obligatoire) s'applique pareil.
 */

export const REMOTE_ACCESS_FILE = 'remote-access.json';

/** Lit l'état Tailscale de ce PC : nom HTTPS et compte propriétaire. */
export function parseTailscaleStatus(status) {
  const self = status?.Self;
  if (!self) return null;
  const host = String(self.DNSName || '').replace(/\.$/, '').toLowerCase();
  const login = String(status.User?.[String(self.UserID)]?.LoginName || '').toLowerCase();
  if (!host || !login) return null;
  const certOk = Array.isArray(status.CertDomains) && status.CertDomains.map((d) => String(d).toLowerCase()).includes(host);
  return { host, login, certOk };
}

/**
 * @returns {Promise<null | { host: string, login: string, certOk: boolean }>} null si désactivé ou indisponible
 */
export async function loadRemoteAccess() {
  let cfg;
  try {
    cfg = JSON.parse(await fs.readFile(path.join(getDataPaths().dataDir, REMOTE_ACCESS_FILE), 'utf8'));
  } catch {
    return null;
  }
  if (!cfg || cfg.tailscale !== true) return null;
  try {
    const { stdout } = await execFileAsync('tailscale', ['status', '--json'], { timeout: 8000, windowsHide: true, maxBuffer: 8 * 1024 * 1024 });
    return parseTailscaleStatus(JSON.parse(stdout));
  } catch {
    return null;
  }
}

/**
 * Vérifie une requête arrivée par Tailscale (Host = nom HTTPS de ce PC).
 * @returns {null | { status: number, message: string }} null = acceptée
 */
export function checkTailscaleRequest(req, remote) {
  const login = String(req.headers['tailscale-user-login'] || '').toLowerCase();
  if (!login) {
    return { status: 403, message: 'Accès refusé : requête sans identité Tailscale.' };
  }
  if (login !== remote.login) {
    return { status: 403, message: 'Accès refusé : seul le compte Tailscale propriétaire de ce PC peut utiliser NEXUS.' };
  }
  return null;
}
