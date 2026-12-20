import { spawn, execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { fail, check } from '../core.mjs';

// La CLI gère sa propre connexion. Aucune clé ni variable d'un agent parent.
export function cleanEnv(env = process.env) {
  const keys = [
    'AppData',
    'LocalAppData',
    'Home',
    'UserProfile',
    'HomeDrive',
    'HomePath',
    'Path',
    'PathExt',
    'ProgramData',
    'ProgramFiles',
    'ProgramFiles(x86)',
    'SystemRoot',
    'SystemDrive',
    'WinDir',
    'ComSpec',
    'TMP',
    'TEMP',
    'TMPDIR',
    'Lang',
    'LC_ALL',
    'TZ',
    'OSTYPE',
    'PROCESSOR_ARCHITECTURE',
    'USERNAME',
    'USER',
    'USERDOMAIN',
    'XDG_CONFIG_HOME',
  ];
  const set = new Set(keys.map((k) => k.toLowerCase()));
  return {
    ...Object.fromEntries(Object.entries(env).filter(([k]) => set.has(k.toLowerCase()))),
    AGY_CLI_DISABLE_AUTO_UPDATE: 'true',
    NO_COLOR: '1',
  };
}
export function binary(kind) {
  check(['agy', 'codex'].includes(kind), 'Exécutable non autorisé.', 403);
  if (process.platform !== 'win32') return kind;
  const file =
    kind === 'agy'
      ? join(process.env.LOCALAPPDATA, 'agy', 'bin', 'agy.exe')
      : join(
          process.env.APPDATA,
          'npm/node_modules/@openai/codex/node_modules/@openai/codex-win32-x64/vendor/x86_64-pc-windows-msvc/bin/codex.exe',
        );
  check(existsSync(file), 'La CLI ' + kind + ' n’est pas disponible à l’emplacement attendu.', 503);
  return file;
}
export async function inspect(kind, what, signal, profile) {
  check(kind === 'agy' && ['usage', 'models', '--version', '--help'].includes(what), 'Sonde inconnue.');
  try {
    const { stdout, stderr } = await promisify(execFile)(binary(kind), [what], {
      env: profile?.env || cleanEnv(),
      cwd: profile?.cwd || tmpdir(),
      windowsHide: true,
      shell: false,
      timeout: 45000,
      maxBuffer: 256 * 1024,
      signal,
      encoding: 'utf8',
    });
    return what === '--help' ? stdout + stderr : stdout;
  } catch {
    signal?.throwIfAborted();
    throw fail('Antigravity ne répond pas à la vérification ' + what + '.', 503);
  }
}
export async function temporary(fn) {
  const cwd = await mkdtemp(join(tmpdir(), 'dot-v6-'));
  try {
    return await fn(cwd);
  } finally {
    // Répertoire aléatoire créé ici, aucun chemin fourni par la conversation.
    await rm(cwd, { recursive: true, force: true, maxRetries: 4, retryDelay: 80 }).catch(() => {});
  }
}

// Cadre commun des protocoles JSON par ligne. Les messages invalides et le
// dépassement de capacité interrompent le processus avant tout traitement.
export function channel({ kind, args, cwd, signal, onMessage, launch = spawn, env = cleanEnv() }) {
  signal.throwIfAborted();
  const child = launch(launch === spawn ? binary(kind) : kind, args, {
    env,
    cwd,
    windowsHide: true,
    shell: false,
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  let buffer = '',
    stopped = false,
    aborted = false,
    received = 0;
  let reject, close;
  const closed = new Promise((r) => (close = r));
  const failure = new Promise((_, r) => (reject = r));
  failure.catch(() => {});
  const stop = (err) => {
    if (stopped) return;
    stopped = true;
    signal.removeEventListener('abort', cancel);
    if (err) reject(err);
    child.stdin.end();
    if (err && child.exitCode == null && child.signalCode == null) child.kill();
  };
  const cancel = () => {
    aborted = true;
    stop(signal.reason);
  };
  const bad = () => stop(fail('Connexion à ' + kind + ' interrompue. Aucun nouvel essai automatique.', 503));
  const send = (message) => {
    check(!stopped && !aborted, 'Connexion fermée.', 409);
    child.stdin.write(JSON.stringify(message) + '\n');
  };
  signal.addEventListener('abort', cancel, { once: true });
  child.on('error', () => {
    bad();
    close();
  });
  child.once('close', () => {
    bad();
    close();
  });
  child.stdin.on('error', bad);
  child.stderr.resume(); // Jamais de journal du texte, des identifiants ou des erreurs brutes du fournisseur.
  child.stdout.setEncoding('utf8');
  child.stdout.on('data', (data) => {
    if (stopped) return;
    received += data.length;
    if (received > 12_000_000) return bad();
    buffer += data;
    let end;
    while (!stopped && (end = buffer.indexOf('\n')) >= 0) {
      const row = buffer.slice(0, end).trim();
      buffer = buffer.slice(end + 1);
      if (!row) continue;
      try {
        onMessage(JSON.parse(row), send);
      } catch (e) {
        return e?.expose ? stop(e) : bad();
      }
    }
    if (buffer.length > 2_000_000) bad();
  });
  return {
    send,
    wait: (p) => Promise.race([p, failure]),
    async close() {
      stop();
      const timer = setTimeout(() => {
        if (child.exitCode == null && child.signalCode == null) child.kill();
      }, 1300);
      await closed;
      clearTimeout(timer);
    },
  };
}

export function remaining(quota) {
  if (!quota?.known || quota.stale || quota.exhaustedUntil) return null;
  const windows = [quota.fiveHour, quota.weekly].filter((x) => x != null);
  if (windows.some((x) => x.resetAt != null && !(Date.parse(x.resetAt) > Date.now()))) return null;
  const values = windows.map((x) => x.remainingPct);
  return values.length && values.every((v) => Number.isFinite(v) && v >= 0 && v <= 100)
    ? Math.min(...values)
    : null;
}
export function enforce(quota, background = false, reserve = 20) {
  const n = remaining(quota);
  check(n !== null, 'Quota illisible. Aucune demande envoyée.', 503);
  check(
    n > Math.max(reserve, background ? 25 : 0),
    'Réserve atteinte (' + n + ' % restants). Aucune demande envoyée.',
    409,
  );
}
export function tokens(value) {
  return Number.isSafeInteger(value) && value >= 0 ? value : null;
}
