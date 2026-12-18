import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { createInterface } from 'node:readline';
import { killTree } from './proc.mjs';

// Le compte peut n'avoir qu'une fenêtre hebdomadaire, même dans « primary ».
// On ne conserve ni identifiant de compte, ni plan, ni données de facturation.
export function parseCodexQuota(result) {
  const limits = result?.rateLimitsByLimitId?.codex ?? result?.rateLimits;
  const quota = { known: false, fiveHour: null, weekly: null };
  if (!limits || (limits.limitId && limits.limitId !== 'codex')) return quota;
  for (const window of [limits.primary, limits.secondary]) {
    const key = window?.windowDurationMins === 300 ? 'fiveHour' : window?.windowDurationMins === 10080 ? 'weekly' : null;
    if (!key || !Number.isFinite(window.usedPercent) || window.usedPercent < 0 || window.usedPercent > 100) continue;
    const reset = Number.isFinite(window.resetsAt) && window.resetsAt > 0 ? new Date(window.resetsAt * 1000) : null;
    quota[key] = {
      remainingPct: Math.round(100 - window.usedPercent),
      resetAt: Number.isFinite(reset?.getTime()) ? reset.toISOString() : null,
    };
    quota.known = true;
  }
  return quota;
}

// Sous Windows, npm fournit un .cmd. Appeler directement le lanceur Node évite
// d'ouvrir une console et ne nécessite ni shell, ni lecture du fichier de connexion.
export function codexCommand() {
  if (process.platform === 'win32' && process.env.APPDATA) {
    const cli = path.join(process.env.APPDATA, 'npm/node_modules/@openai/codex/bin/codex.js');
    if (existsSync(cli)) return [process.execPath, cli];
  }
  return ['codex'];
}

function readLimits() {
  return new Promise((resolve) => {
    const [file, ...args] = codexCommand();
    const child = spawn(file, [...args, 'app-server', '--listen', 'stdio://'], {
      windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'],
    });
    const lines = createInterface({ input: child.stdout });
    const timeout = setTimeout(() => { killTree(child); resolve(null); }, 8000);
    child.once('close', () => { clearTimeout(timeout); resolve(null); });
    child.once('error', () => resolve(null));
    child.stdin.on('error', () => resolve(null));
    const send = (msg) => child.stdin.write(JSON.stringify(msg) + '\n');
    lines.on('line', (line) => {
      let msg;
      try { msg = JSON.parse(line); } catch { return; }
      if (msg?.id === 1 && msg.result) {
        send({ method: 'initialized' });
        send({ id: 2, method: 'account/rateLimits/read', params: null });
      } else if (msg?.id === 1 || msg?.id === 2) {
        lines.close();
        child.stdin.end();
        resolve(msg.id === 2 ? msg.result : null);
      }
    });
    send({ id: 1, method: 'initialize', params: { clientInfo: { name: 'nexus', version: '1.0' } } });
  });
}

export function createCodexQuotaReader(read = readLimits) {
  let cache, pending;
  return async ({ force = false } = {}) => {
    if (process.env.NEXUS_NO_QUOTA) return parseCodexQuota(null);
    if (pending) return pending;
    if (!force && cache && Date.now() - cache.at < 90_000) return cache.value;
    pending = Promise.resolve().then(read).catch(() => null).then((result) => {
      const value = { ...parseCodexQuota(result), readAt: new Date().toISOString() };
      cache = { at: Date.now(), value };
      return value;
    }).finally(() => { pending = null; });
    return pending;
  };
}

export const getCodexQuota = createCodexQuotaReader();
