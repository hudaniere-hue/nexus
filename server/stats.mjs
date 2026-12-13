import { getRuns, listArchiveMonths, readArchive } from './store.mjs';

/**
 * Durées habituelles d'une réponse, par IA et par effort (vague 3 de l'audit, fiche A4) : calculées sur
 * tes propres demandes réussies, dans runs.json et dans les archives. Sert à afficher « 2 à 6 min » sous
 * chaque niveau d'effort, et « en général 13 à 22 min » sur l'accueil.
 */

const EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max'];
const EFFORT_IN_LABEL = /\((low|medium|high|xhigh|max)\)\s*$/;
/** En dessous de ce nombre de mesures, la durée est annoncée « peu de mesures ». */
export const FEW_MEASURES = 5;

/** Effort d'une réponse enregistrée : noté depuis la vague 3 ; avant, il se lit dans le libellé « … (medium) ». */
export function entryEffort(entry) {
  if (EFFORTS.includes(entry?.effort)) return entry.effort;
  return (String(entry?.label || '').match(EFFORT_IN_LABEL) || [])[1] || '';
}

function quantile(sorted, q) {
  if (!sorted.length) return 0;
  return sorted[Math.min(sorted.length - 1, Math.max(0, Math.ceil(q * sorted.length) - 1))];
}

function median(sorted) {
  if (!sorted.length) return 0;
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

/** Fonction pure : statistiques par couple (IA, effort) d'une liste de demandes. */
export function computeDurationStats(runs) {
  const byKey = new Map();
  for (const run of runs || []) {
    if (!run || run.dryRun || run.kind === 'thread-messages') continue;
    for (const entry of run.entries || []) {
      const sec = Math.round((Number(entry.durationMs) || 0) / 1000);
      const effort = entryEffort(entry);
      if (entry.status !== 'success' || sec <= 0 || !entry.agent || !effort) continue;
      const key = `${entry.agent}|${effort}`;
      if (!byKey.has(key)) byKey.set(key, []);
      byKey.get(key).push(sec);
    }
  }
  const items = [];
  for (const [key, list] of byKey) {
    const [agent, effort] = key.split('|');
    const sorted = list.sort((x, y) => x - y);
    items.push({ agent, effort, count: sorted.length, medianSec: Math.round(median(sorted)), p90Sec: quantile(sorted, 0.9), few: sorted.length < FEW_MEASURES });
  }
  return items.sort((x, y) => x.agent.localeCompare(y.agent) || EFFORTS.indexOf(x.effort) - EFFORTS.indexOf(y.effort));
}

let cache = null;
const CACHE_MS = 60 * 1000;

/** Statistiques sur l'historique entier (gardées une minute). */
export async function durationStats({ force = false } = {}) {
  if (!force && cache && Date.now() - cache.at < CACHE_MS) return cache.value;
  const runs = [...await getRuns()];
  const seen = new Set(runs.map((r) => r.id));
  for (const month of await listArchiveMonths('runs').catch(() => [])) {
    for (const r of await readArchive('runs', month).catch(() => [])) {
      if (!seen.has(r.id)) { seen.add(r.id); runs.push(r); }
    }
  }
  const value = { items: computeDurationStats(runs), computedAt: new Date().toISOString() };
  cache = { at: Date.now(), value };
  return value;
}

/** Tests seulement : oublie les statistiques gardées en mémoire. */
export function resetStatsCacheForTests() {
  cache = null;
}

/** [médiane, 9 fois sur 10] en secondes pour ce couple, ou null s'il n'y a aucune mesure. */
export function typicalFor(stats, agent, effort) {
  const it = (stats?.items || []).find((x) => x.agent === agent && x.effort === effort);
  return it ? { medianSec: it.medianSec, p90Sec: it.p90Sec, count: it.count, few: it.few } : null;
}
