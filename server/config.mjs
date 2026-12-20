import os from 'node:os';
import fs from 'node:fs';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { validateSafePort } from './security.mjs';
import { codexCommand } from './codex-quota.mjs';
import { agyQuietEnv } from './quota.mjs';
import { parseAgyModels, setAgyModels } from '../public/js/models.mjs';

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
  if (process.env.NEXUS_MAC_BUNDLE === '1') return []; // Le paquet signé reste hors des projets modifiables.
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

const PROBE_TIMEOUT_MS = 12000;
const ENV_CACHE_MS = 10 * 60 * 1000;
const ENV_RETRY_CACHE_MS = 30 * 1000;
let envCache = null;
let envPending = null;
let customProbeForTests = null;

/** Tests seulement : remplace le lancement réel de `--version` (vide le cache si `reset` est vrai). */
export function setProbeToolForTests(fn = null, { reset = !fn } = {}) {
  customProbeForTests = fn;
  if (reset) envCache = null;
  envPending = null;
}

export async function probeTool(bin, args = ['--version'], timeoutMs = PROBE_TIMEOUT_MS) {
  if (customProbeForTests) return customProbeForTests(bin, args, timeoutMs);
  // Sur un Mac neuf, les relais /usr/bin/git et python3 peuvent demander les outils Xcode.
  if (process.platform === 'darwin' && ['git', 'python3'].includes(bin) &&
      !fs.existsSync('/Library/Developer/CommandLineTools/usr/bin/git') &&
      !fs.existsSync('/Applications/Xcode.app/Contents/Developer/usr/bin/git') &&
      !(process.env.PATH || '').split(':').some(d => d && d !== '/usr/bin' && fs.existsSync(path.join(d, bin)))) {
    return { available: false, version: 'Non installé' };
  }
  try {
    const [file, ...prefix] = bin === 'codex' ? codexCommand() : [bin];
    const { stdout, stderr } = await execFileAsync(file, [...prefix, ...args], {
      timeout: timeoutMs,
      windowsHide: true,
      maxBuffer: 128 * 1024,
      // agy : sans sa vérification de mise à jour, qui ouvre une fenêtre console (voir agyQuietEnv, quota.mjs).
      ...(bin === 'agy' ? { env: agyQuietEnv() } : {}),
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
    const timedOut = Boolean(err?.killed || err?.code === 'ETIMEDOUT' || err?.signal === 'SIGTERM');
    return {
      available: false,
      version: timedOut ? 'Délai dépassé' : 'Indisponible',
      transient: timedOut,
    };
  }
}

/**
 * Détecte les caractéristiques matérielles de la machine et la disponibilité des CLI locales.
 */
export async function detectEnvironment({ force = false } = {}) {
  // Six programmes lancés à chaque détection : le résultat est gardé 10 minutes quand tout va bien,
  // mais seulement 30 s si un outil installé (agy/claude/codex) a dépassé le délai sous forte charge disque/mémoire.
  const ttl = envCache?.transient ? ENV_RETRY_CACHE_MS : ENV_CACHE_MS;
  if (!force && envCache && Date.now() - envCache.at < ttl) {
    return { ...envCache.value, freeMemGB: Number((os.freemem() / 1024 ** 3).toFixed(1)) };
  }
  if (!envPending) {
    const previous = envCache?.value?.tools || null;
    envPending = probeEnvironment(previous).then(({ value, transient }) => {
      envCache = { at: Date.now(), value, transient };
      return value;
    }).finally(() => { envPending = null; });
  }
  return envPending;
}

function keepIfTransient(probed, prev) {
  if (!probed.available && probed.transient && prev?.available) {
    return { available: true, version: prev.version };
  }
  const { available, version } = probed;
  return { available, version };
}

// Même cache et même actualisation manuelle que la détection des outils.
async function probeAgyModels() {
  const previous = envCache?.value?.agyModels || [];
  if (customProbeForTests || process.env.NODE_TEST_CONTEXT || process.env.NEXUS_NO_QUOTA) return previous;
  try {
    const { stdout } = await execFileAsync('agy', ['models'], {
      env: agyQuietEnv(), windowsHide: true, timeout: 4000, maxBuffer: 128 * 1024,
    });
    const ids = parseAgyModels(stdout);
    if (setAgyModels(ids)) return ids;
  } catch { /* Hors ligne, absent ou trop lent. */ }
  return previous;
}

async function probeEnvironment(previousTools = null) {
  const cpus = os.cpus();
  const [agyModels, agyRaw, claudeRaw, codexRaw, sshRaw, gitRaw, nodeInfo, pythonRaw] = await Promise.all([
    probeAgyModels(),
    probeTool('agy', ['--version']),
    probeTool('claude', ['--version']),
    probeTool('codex'),
    probeTool('ssh', ['-V']),
    probeTool('git', ['--version']),
    Promise.resolve({ available: true, version: process.version }),
    probeTool(process.platform === 'darwin' ? 'python3' : 'python', ['--version']),
  ]);

  const transient = Boolean(agyRaw.transient || claudeRaw.transient || codexRaw.transient || sshRaw.transient || gitRaw.transient || pythonRaw.transient);

  return {
    transient,
    value: {
      agyModels,
      host: os.hostname(),
      platform: `${os.type()} ${os.release()} (${os.arch()})`,
      cpu: cpus[0]?.model?.trim() || 'CPU inconnu',
      cores: cpus.length,
      totalMemGB: Number((os.totalmem() / 1024 ** 3).toFixed(1)),
      freeMemGB: Number((os.freemem() / 1024 ** 3).toFixed(1)),
      tools: {
        agy: keepIfTransient(agyRaw, previousTools?.agy),
        claude: keepIfTransient(claudeRaw, previousTools?.claude),
        codex: keepIfTransient(codexRaw, previousTools?.codex),
        ssh: keepIfTransient(sshRaw, previousTools?.ssh),
        git: keepIfTransient(gitRaw, previousTools?.git),
        node: nodeInfo,
        python: keepIfTransient(pythonRaw, previousTools?.python),
      },
    },
  };
}
