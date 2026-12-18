// Calculs purs. Aucun appel de modèle pour estimer la difficulté ou le quota.
import { remaining } from './codex.mjs';

export const BANDS = { economy: 50, limited: 25, priority: 10, stop: 5 };
export const PRIORITIES = ['secondary', 'normal', 'priority'];
const windows = ['fiveHour', 'weekly'];
const dates = (q, now, test) =>
  windows
    .map((k) => q?.[k])
    .filter((w) => w && test(w))
    .map((w) => Date.parse(w.resetAt))
    .filter((n) => n > +now);
export const midnight = (now) => new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1).getTime();

export function allowance(s, q, request = {}, now = new Date(), name = 'Codex') {
  const b = s.bands || BANDS;
  const left = remaining(q);
  const automatic = !!request.auto;
  const priority = request.priority || 'normal';
  const floor = Math.max(
    s.reserve,
    !automatic
      ? 0
      : priority === 'priority'
        ? b.stop - 1
        : priority === 'secondary'
          ? b.limited - 1
          : b.priority,
  );
  const tier =
    left === null
      ? 'unknown'
      : left <= s.reserve
        ? 'reserve'
        : left < b.stop
          ? 'stop'
          : left <= b.priority
            ? 'priority'
            : left < b.limited
              ? 'limited'
              : left <= b.economy
                ? 'economy'
                : 'normal';
  let reason = '';
  if (left === null) reason = 'Quota ' + name + ' inconnu ou indisponible';
  else if (left <= s.reserve) reason = 'Réserve ' + name + ' atteinte';
  else if (left <= floor)
    reason =
      'Quota ' +
      name +
      ' · ' +
      (tier === 'stop'
        ? 'missions programmées suspendues'
        : tier === 'priority'
          ? 'missions prioritaires uniquement'
          : 'missions secondaires reportées');
  const waits = dates(q, now, (w) => w.remainingPct <= floor);
  if (Date.parse(q?.exhaustedUntil) > +now) waits.push(Date.parse(q.exhaustedUntil));
  // Chaque période limitante doit être renouvelée. L'heure ne vaut jamais permission de consommer.
  return { left, tier, floor, reason, reset: waits.length ? Math.max(...waits) : null };
}

export function classify(text = '') {
  const body = String(text).normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().replace(/’/g, "'");
  const rules = [
    [
      3,
      /\b(?:audite?|diagnostic approfondi|plan (?:d[' ](?:implementation|action)|de (?:migration|deploiement|refonte))|revue de code|analyse (?:approfondie|detaillee|critique)|contre[- ]expertise)\b/,
    ],
    [
      2,
      /\b(?:architecture|raisonnement|algorithme|optimis\w+|concurrence|parallelisme|strategie|diagnosti\w+|arbitrage|demontre\w*|refactor\w*)\b/,
    ],
    [
      1,
      /\b(?:analys\w+|compar\w+|decompos\w+|identifi\w+|propos\w+|concois|concev\w+|evalue\w+|verifi\w+|explique\w+)\b/,
    ],
    [1, /\b(?:risques?|compromis|contraintes?|performances?|avantages?|inconvenients?|alternatives?)\b/],
    [
      1,
      /\b(?:detaille\w*|approfondi\w*|etape par etape|en profondeur|justifi\w*|cas limites?|scenarios?|tests?)\b/,
    ],
    [1, /\b(?:puis|ensuite|enfin|en tenant compte|avec un plan|sans casser)\b/],
    [1, /(?:\x60{3}|(?:^|\n)\s*(?:\d+[.)]|[-*])\s.+\n\s*(?:\d+[.)]|[-*])\s)/],
  ];
  // Une simple correction de forme ou traduction ne déclenche pas une montée en gamme par sa longueur.
  if (
    /^(?:peux.tu |tu peux )?(?:tradui\w+|reformul\w+|corrige (?:les fautes|l'orthographe)|resume (?:ce|cet|le) (?:texte|document|passage))\b/.test(
      body.trim(),
    )
  )
    return 'simple';
  const score = rules.reduce((n, [v, re]) => n + (re.test(body) ? v : 0), body.length > 2000 ? 1 : 0);
  return score >= 6 ? 'expert' : score >= 3 ? 'complex' : 'simple';
}

export function quotaSample(quota, now) {
  const pct = remaining(quota);
  if (pct === null) return null;
  const result = { at: now.toISOString() };
  for (const key of windows)
    if (Number.isFinite(quota[key]?.remainingPct)) {
      const { remainingPct, resetAt } = quota[key];
      result[key] = {
        remainingPct,
        resetAt: Number.isFinite(Date.parse(resetAt)) ? new Date(resetAt).toISOString() : null,
      };
    }
  return result;
}
