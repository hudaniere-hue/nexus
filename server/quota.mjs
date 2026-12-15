import { execFile } from 'node:child_process';

/**
 * Quota de Gemini par Antigravity (agy).
 *
 * - Jauge : `agy usage` répond en moins d'une seconde, sans lancer d'IA ni consommer de quota
 *   (vérifié le 09/12/2026, agy 1.5.27). Lignes séparées par des tabulations :
 *     Gemini Models <TAB> Five Hour Limit Remaining <TAB> 89% <TAB> 2026-12-10T00:45:55Z
 *   Le résultat est gardé 90 s. Format inconnu, agy absent ou en erreur : { known: false }, jamais d'erreur.
 * - Erreur 429 d'une demande : expliquée en français, avec l'heure locale de remise à zéro.
 */

const CACHE_MS = 90 * 1000;
const USAGE_TIMEOUT_MS = 8000;

let cache = null;
let pending = null;
let exhausted = null;

/**
 * Environnement des appels automatiques à agy (jauge, sonde de version) : vérification de mise à jour coupée.
 * Vu le 15/12/2026 (agy 1.5.x) : environ toutes les 16 min, un appel à agy lance `agy --bg-updater` (détaché),
 * qui lance `agy --version` dans une VRAIE console : une fenêtre Windows Terminal s'ouvre une demi-seconde et
 * vole le premier plan (le jeu en plein écran passe en arrière-plan). `AGY_CLI_DISABLE_AUTO_UPDATE=true` l'évite
 * (la valeur "1" ne suffit pas). Les fils lancés par l'utilisateur gardent la mise à jour automatique d'agy.
 */
export function agyQuietEnv(base = process.env) {
  return { ...base, AGY_CLI_DISABLE_AUTO_UPDATE: 'true' };
}

function defaultUsageRunner() {
  return new Promise((resolve) => {
    execFile('agy', ['usage'], { timeout: USAGE_TIMEOUT_MS, windowsHide: true, maxBuffer: 256 * 1024, env: agyQuietEnv() }, (err, stdout) => {
      resolve(err ? null : String(stdout || ''));
    });
  });
}
let usageRunner = defaultUsageRunner;

/** Tests seulement : remplace l'appel à `agy usage` (aucun programme lancé) et vide la mémoire. */
export function setUsageRunnerForTests(fn) {
  usageRunner = fn || defaultUsageRunner;
  cache = null;
  pending = null;
  exhausted = null;
}

function parseLimit(pctText, resetText) {
  const m = String(pctText || '').match(/^(\d{1,3}(?:[.,]\d+)?)\s*%$/);
  if (!m) return null;
  const pct = Number(m[1].replace(',', '.'));
  if (!Number.isFinite(pct) || pct < 0 || pct > 100) return null;
  const reset = new Date(String(resetText || '').trim());
  return { remainingPct: Math.round(pct), resetAt: Number.isFinite(reset.getTime()) ? reset.toISOString() : null };
}

/** Analyse la sortie de `agy usage`. Tolère l'inconnu : ce qui n'est pas reconnu est ignoré. */
export function parseAgyUsage(text) {
  const result = { known: false, fiveHour: null, weekly: null, other: { fiveHour: null, weekly: null } };
  for (const line of String(text || '').split(/\r?\n/)) {
    const cols = line.split('\t').map((c) => c.trim());
    if (cols.length < 3) continue;
    const limit = parseLimit(cols[2], cols[3]);
    if (!limit) continue;
    const key = /five\s*hour/i.test(cols[1]) ? 'fiveHour' : /week/i.test(cols[1]) ? 'weekly' : '';
    if (!key) continue;
    if (/gemini/i.test(cols[0])) result[key] = limit;
    else result.other[key] = limit;
  }
  result.known = Boolean(result.fiveHour || result.weekly);
  return result;
}

function decorate(value) {
  const until = exhausted && new Date(exhausted.resetAt).getTime() > Date.now() ? exhausted.resetAt : null;
  if (!until) exhausted = null;
  return { ...value, exhaustedUntil: until };
}

/**
 * Quota restant de Gemini (agy) sur ce PC. `force` relit tout de suite.
 * @returns {Promise<{ known: boolean, fiveHour: object|null, weekly: object|null, other: object, readAt: string, stale: boolean, exhaustedUntil: string|null }>}
 */
export async function getAgyQuota({ force = false } = {}) {
  if (process.env.NEXUS_NO_QUOTA && usageRunner === defaultUsageRunner) {
    return decorate({ known: false, fiveHour: null, weekly: null, other: { fiveHour: null, weekly: null }, readAt: new Date().toISOString(), stale: false });
  }
  if (!force && cache && Date.now() - cache.at < CACHE_MS) return decorate(cache.value);
  if (!pending) {
    pending = Promise.resolve()
      .then(() => usageRunner())
      .catch(() => null)
      .then((text) => {
        const value = { ...parseAgyUsage(text), readAt: new Date().toISOString(), stale: false };
        cache = { at: Date.now(), value };
        pending = null;
        return value;
      });
  }
  return decorate(await pending);
}

/** Une demande vient d'échouer sur le quota : la jauge en mémoire n'est plus bonne. */
export function noteQuotaExhausted(resetAt) {
  const t = new Date(resetAt || '').getTime();
  if (Number.isFinite(t) && t > Date.now()) exhausted = { resetAt: new Date(t).toISOString() };
  cache = null;
}

function pad(n) {
  return String(n).padStart(2, '0');
}

/** « 01 h 45 », ou « le 13/12 à 17 h 40 » si ce n'est pas aujourd'hui. */
export function formatLocalTime(date, now = new Date()) {
  const d = new Date(date);
  const hour = `${pad(d.getHours())} h ${pad(d.getMinutes())}`;
  const sameDay = d.getFullYear() === now.getFullYear() && d.getMonth() === now.getMonth() && d.getDate() === now.getDate();
  return sameDay ? hour : `le ${pad(d.getDate())}/${pad(d.getMonth() + 1)} à ${hour}`;
}

/**
 * Quota épuisé (vu 5 fois dans l'historique au 09/12/2026) :
 *   « error: Individual quota reached. […] Resets in 4h44m39s. »
 *   « AGY_ERROR: {"short_error":"RESOURCE_EXHAUSTED (code 429): … »
 * @returns {null | { message: string, resetAt: string|null }}
 */
export function explainQuotaError(stdout, stderr, now = Date.now()) {
  const text = String(stderr || '');
  if (!/RESOURCE_EXHAUSTED|quota reached|\(code 429\)|"error_code":\s*429/i.test(text)) return null;
  const m = text.match(/Resets in\s+(?:(\d+)h)?(?:(\d+)m)?(?:(\d+)s)?/i);
  const seconds = m ? (Number(m[1] || 0) * 3600 + Number(m[2] || 0) * 60 + Number(m[3] || 0)) : 0;
  const resetAt = seconds > 0 ? new Date(now + seconds * 1000).toISOString() : null;
  let message = '[NEXUS] Quota Gemini (Antigravity) épuisé.';
  if (resetAt) {
    const h = Math.floor(seconds / 3600);
    const min = Math.round((seconds % 3600) / 60);
    const wait = h > 0 ? `${h} h ${pad(min)}` : `${Math.max(1, min)} min`;
    message += ` Remise à zéro vers ${formatLocalTime(resetAt, new Date(now))} (dans ${wait}).`;
  }
  message += String(stdout || '').trim()
    ? ' La réponse ci-dessus s’est arrêtée en route : elle est incomplète.'
    : ' Rien n’a été répondu : relance après la remise à zéro, ou passe par Claude ou Gemini Drive.';
  return { message, resetAt };
}
