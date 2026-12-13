import { EFFORT_TIMEOUT_SEC } from '../public/js/models.mjs';

// Bornes communes du délai laissé à une IA pour un tour (missions, duels, relais, fils).
// 1 h au plus (06/12/2026) : un tour d'écriture de Gemini (agy) sur un gros lot peut dépasser 30 min, et un tour coupé gaspille du quota.
export const TIMEOUT_MIN_SEC = 15;
export const TIMEOUT_MAX_SEC = 3600;
export function clampTimeout(value, fallback) {
  const n = Math.round(Number(value) || fallback);
  return Math.max(TIMEOUT_MIN_SEC, Math.min(TIMEOUT_MAX_SEC, n));
}

/**
 * Délai d'une demande : celui qu'elle fixe, sinon celui choisi dans les préférences (0 = automatique),
 * sinon celui de l'effort. Plusieurs efforts (duel, relais) : le plus long.
 */
export function resolveTimeout(requested, efforts = [], settingsTimeoutSec = 0) {
  if (Number(requested) > 0) return clampTimeout(requested, 600);
  if (Number(settingsTimeoutSec) > 0) return clampTimeout(settingsTimeoutSec, 600);
  const list = (Array.isArray(efforts) ? efforts : [efforts]).map((e) => EFFORT_TIMEOUT_SEC[e] || 0);
  return clampTimeout(Math.max(0, ...list) || EFFORT_TIMEOUT_SEC.medium, 600);
}
