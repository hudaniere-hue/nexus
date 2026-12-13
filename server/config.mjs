import os from 'node:os';
import fs from 'node:fs';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { validateSafePort } from './security.mjs';

const execFileAsync = promisify(execFile);
const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

export const ROOT_DIR = path.resolve(__dirname, '..');
export const PUBLIC_DIR = path.join(ROOT_DIR, 'public');
export const HOST = '127.0.0.1';
export const SKILLS_DIR = path.join(os.homedir(), '.gemini', 'config', 'skills');

/**
 * Retourne les dossiers de données dynamiques (permet surcharge via NEXUS_DATA_DIR pour les tests).
 */
export function getDataPaths() {
  const dataDir = process.env.NEXUS_DATA_DIR
    ? path.resolve(process.env.NEXUS_DATA_DIR)
    : path.join(ROOT_DIR, 'data');
  return {
    dataDir,
    snapshotsDir: path.join(dataDir, 'snapshots'),
    exportsDir: path.join(dataDir, 'exports'),
  };
}

/**
 * Retourne le port HTTP configuré pour le serveur local.
 */
export function getConfiguredPort() {
  if (process.env.NEXUS_PORT !== undefined && process.env.NEXUS_PORT !== '') {
    return validateSafePort(process.env.NEXUS_PORT);
  }
  return 4242;
}

/**
 * Projets connus détectés sur la machine pour pré-peupler le premier démarrage.
 */
export function getSuggestedProjects() {
  const candidates = [
    {
      id: 'nexus-ia',
      name: 'NEXUS — Cockpit IA',
      path: ROOT_DIR,
      description: 'Ce poste de pilotage multi-IA local (Claude × Antigravity × SSH).',
      tag: 'NEXUS',
    },
  ];
  return candidates.filter((item) => {
    try {
      return fs.existsSync(item.path) && fs.statSync(item.path).isDirectory();
    } catch {
      return false;
    }
  });
}

async function probeTool(bin, args = ['--version']) {
  try {
    const { stdout, stderr } = await execFileAsync(bin, args, {
      timeout: 4000,
      windowsHide: true,
      maxBuffer: 128 * 1024,
    });
    const raw = (stdout || stderr || '').trim();
    const firstLine = raw.split(/\r?\n/).find((l) => l.trim().length > 0) || 'Disponible';
    return {
      available: true,
      version: firstLine.slice(0, 120),
    };
  } catch (err) {
    if (err && err.code === 'ENOENT') {
      return { available: false, version: 'Non installé' };
    }
    const fallback = (err?.stdout || err?.stderr || '').toString().trim();
    if (fallback) {
      return {
        available: true,
        version: fallback.split(/\r?\n/)[0].slice(0, 120),
      };
    }
    return { available: false, version: 'Indisponible' };
  }
}

/**
 * Détecte les caractéristiques matérielles de la machine et la disponibilité des CLI locales.
 */
export async function detectEnvironment({ force = false } = {}) {
  // Cinq programmes lancés à chaque détection : le résultat est gardé 10 minutes (les outils installés
  // ne changent pas d'une minute à l'autre). `force` : bouton « Revérifier » de la page.
  if (!force && envCache && Date.now() - envCache.at < ENV_CACHE_MS) {
    return { ...envCache.value, freeMemGB: Number((os.freemem() / 1024 ** 3).toFixed(1)) };
  }
  if (!envPending) {
    envPending = probeEnvironment().then((value) => {
      envCache = { at: Date.now(), value };
      return value;
    }).finally(() => { envPending = null; });
  }
  return envPending;
}

const ENV_CACHE_MS = 10 * 60 * 1000;
let envCache = null;
let envPending = null;

async function probeEnvironment() {
  const cpus = os.cpus();
  const [agy, claude, ssh, git, nodeInfo, python] = await Promise.all([
    probeTool('agy', ['--version']),
    probeTool('claude', ['--version']),
    probeTool('ssh', ['-V']),
    probeTool('git', ['--version']),
    Promise.resolve({ available: true, version: process.version }),
    probeTool('python', ['--version']),
  ]);

  return {
    host: os.hostname(),
    platform: `${os.type()} ${os.release()} (${os.arch()})`,
    cpu: cpus[0]?.model?.trim() || 'CPU inconnu',
    cores: cpus.length,
    totalMemGB: Number((os.totalmem() / 1024 ** 3).toFixed(1)),
    freeMemGB: Number((os.freemem() / 1024 ** 3).toFixed(1)),
    tools: {
      agy,
      claude,
      ssh,
      git,
      node: nodeInfo,
      python,
    },
  };
}
