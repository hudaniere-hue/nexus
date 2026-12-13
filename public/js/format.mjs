/**
 * Mises en forme communes à toutes les pages : durées, heures, libellés de statut en français.
 */

function pad(n) {
  return String(n).padStart(2, '0');
}

/** « 12 s », « 4 min 32 », « 1 h 05 » (au lieu de millisecondes). */
export function formatDuration(ms) {
  const total = Math.round((Number(ms) || 0) / 1000);
  if (total <= 0) return (Number(ms) || 0) > 0 ? 'moins d’1 s' : '0 s';
  if (total < 60) return `${total} s`;
  const min = Math.floor(total / 60);
  if (min < 60) return `${min} min ${pad(total % 60)}`;
  return `${Math.floor(min / 60)} h ${pad(min % 60)}`;
}

/** « 01 h 45 », ou « le 13/12 à 17 h 40 » si ce n'est pas aujourd'hui. */
export function formatClock(iso, now = new Date()) {
  const d = new Date(iso);
  if (!Number.isFinite(d.getTime())) return '';
  const hour = `${pad(d.getHours())} h ${pad(d.getMinutes())}`;
  const sameDay = d.getFullYear() === now.getFullYear() && d.getMonth() === now.getMonth() && d.getDate() === now.getDate();
  return sameDay ? hour : `le ${pad(d.getDate())}/${pad(d.getMonth() + 1)} à ${hour}`;
}

/** Durée habituelle d'une réponse : « 2 à 6 min » (une fois sur deux, puis neuf fois sur dix), « environ 30 s ». */
export function formatTypical(medianSec, p90Sec) {
  const unit = (s) => (s < 90 ? `${Math.max(5, Math.round(s / 5) * 5)} s` : `${Math.round(s / 60)} min`);
  const a = unit(Number(medianSec) || 0);
  const b = unit(Number(p90Sec) || 0);
  if (a === b) return `environ ${a}`;
  return a.endsWith('min') && b.endsWith('min') ? `${a.replace(' min', '')} à ${b}` : `${a} à ${b}`;
}

/** « il y a 12 min », « il y a 3 h », « il y a 2 j ». */
export function formatAgo(iso, now = Date.now()) {
  const min = Math.round((now - new Date(iso).getTime()) / 60000);
  if (!Number.isFinite(min)) return '';
  if (min < 1) return 'à l’instant';
  if (min < 60) return `il y a ${min} min`;
  const h = Math.round(min / 60);
  return h < 48 ? `il y a ${h} h` : `il y a ${Math.round(h / 24)} j`;
}

/** Durée par défaut d'un délai, en clair : « 10 min ». */
export function formatTimeoutChoice(sec) {
  return sec % 60 === 0 ? `${sec / 60} min` : `${sec} s`;
}

/**
 * Libellé et couleur d'un statut de demande (ou d'une de ses réponses). Le serveur garde des statuts
 * simples (success, error…) ; la nuance est dans `reason` (quota, restart, partial, timeout).
 * @returns {[string, string]} [libellé, classe du badge]
 */
export function statusInfo(item) {
  const status = typeof item === 'string' ? item : item?.status;
  const reason = typeof item === 'string' ? '' : item?.reason;
  if (status === 'success') return ['Réussie', 'badge-ok'];
  if (status === 'dry-run') return ['Simulation', 'badge-cyan'];
  if (status === 'running') return ['En cours…', 'badge-amber'];
  if (status === 'queued' || status === 'pending') return ['En attente', 'badge-muted'];
  if (status === 'cancelled') return ['Arrêtée', 'badge-muted'];
  if (status === 'skipped') return ['Non lancée', 'badge-muted'];
  if (status === 'partial') return ['Une réussie sur deux', 'badge-amber'];
  if (reason === 'quota') return ['Quota épuisé', 'badge-amber'];
  if (reason === 'partial') return ['Réponse partielle', 'badge-amber'];
  if (reason === 'timeout') return ['Délai dépassé', 'badge-amber'];
  if (reason === 'restart') return ['Interrompue', 'badge-muted'];
  return ['Échec', 'badge-danger'];
}

export function statusBadgeHtml(item) {
  const [label, cls] = statusInfo(item);
  return `<span class="badge ${cls}">${label}</span>`;
}
