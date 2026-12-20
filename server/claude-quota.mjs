import { lstat, readFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import path from 'node:path';

const HOUR = 3_600_000;

// Claude Code enregistre le taux consommé pour chaque période.
// Ce format local peut changer. Ne jamais renvoyer le fichier ou l'identité.
export function parseClaudeQuota(config, now = Date.now()) {
  const unknown = { known: false, fiveHour: null, weekly: null };
  const sample = config?.cachedUsageUtilization;
  const at = sample?.fetchedAtMs;
  if (!Number.isSafeInteger(at) || at > now || now - at >= 24 * HOUR ||
      typeof sample.accountUuid !== 'string' || !sample.accountUuid ||
      sample.accountUuid !== config.oauthAccount?.accountUuid) return unknown;

  function period(data, duration) {
    const used = data?.utilization_precise ?? data?.utilization;
    const reset = typeof data?.resets_at === 'string' ? Date.parse(data.resets_at) : NaN;
    if (!Number.isFinite(used) || used < 0 || used > 100 || data.locked_reason ||
        !Number.isFinite(reset) || reset <= now || reset > at + duration + 5 * 60_000) return null;
    return { remainingPct: Math.round(100 - used), resetAt: new Date(reset).toISOString() };
  }

  const fiveHour = period(sample.utilization?.five_hour, 5 * HOUR);
  const weekly = period(sample.utilization?.seven_day, 7 * 24 * HOUR);
  if (!fiveHour && !weekly) return unknown;
  return { known: true, fiveHour, weekly, measuredAt: new Date(at).toISOString(), stale: now - at >= 15 * 60_000 };
}

// Lecture seule, uniquement dans le profil du serveur. Aucun appel à Claude,
// aucun accès au trousseau ou au fichier de connexion, aucun journal.
export async function getClaudeQuota(directory = process.env.NODE_TEST_CONTEXT ? '' : process.env.CLAUDE_CONFIG_DIR || homedir()) {
  if (process.env.NEXUS_NO_QUOTA || !path.isAbsolute(directory)) return parseClaudeQuota(null);
  try {
    const file = path.join(directory, '.claude.json');
    const info = await lstat(file);
    if (info.isFile() && info.size <= 8 * 1024 * 1024) {
      return parseClaudeQuota(JSON.parse(await readFile(file, 'utf8')));
    }
  } catch { /* Claude absent, en cours d’écriture ou format inconnu. */ }
  return parseClaudeQuota(null);
}
