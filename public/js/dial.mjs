/** Jauges partagées entre le bandeau, l'Atelier T3 et l'accueil. */
import { escapeHtml } from './markdown.mjs';
import { formatClock } from './format.mjs';

export const QUOTA_LOW_PCT = 15;

export function gaugeHtml(label, limit, provider = 'Gemini') {
  if (!limit) return '';
  const pct = Math.max(0, Math.min(100, Number(limit.remainingPct) || 0));
  const cls = pct < QUOTA_LOW_PCT ? 'low' : pct < 40 ? 'mid' : 'ok';
  const reset = limit.resetAt ? ` — remise à zéro vers ${formatClock(limit.resetAt)}` : '';
  return `<span class="gauge ${cls}" title="Quota ${provider}, ${label} : il reste ${pct} %${reset}"><span class="gauge-label">${label}</span><span class="gauge-bar"><span style="width:${pct}%"></span></span><span class="gauge-pct">${pct} %</span></span>`;
}

export function quotaStamp(q) {
  if (!q?.measuredAt) return '';
  const time = formatClock(q.measuredAt);
  return `Relevé ${time.startsWith('le ') ? '' : 'à '}${time}${q.stale ? ' · à actualiser dans Claude Code' : ''}`;
}

export function t3QuotasHtml(agy, codex, claude) {
  function group(name, quota) {
    const gauges = quota?.known
      ? gaugeHtml('5 h', quota.fiveHour, name) + gaugeHtml('7 j', quota.weekly, name)
      : '';
    const status = quota?.exhaustedUntil
      ? `<span class="strip-danger" title="Remise à zéro vers ${formatClock(quota.exhaustedUntil)}">Épuisé</span>`
      : gauges || '<span title="Quota indisponible" aria-label="Quota indisponible">—</span>';
    return `<span class="t3-quota"><strong title="${quotaStamp(quota)}">${name}${quota?.stale ? ' ≈' : ''}</strong>${status}</span>`;
  }
  return group('Gemini', agy) + group('Codex', codex) + (claude ? group('Claude', claude) : '');
}

const TRAITS = 44;
const point = (deg, r) => [110 + r * Math.cos((deg * Math.PI) / 180), 104 + r * Math.sin((deg * Math.PI) / 180)].map((n) => n.toFixed(1));

function trait(i, r1, r2, cls, largeur) {
  const deg = 185 + (i / TRAITS) * 170;
  const [x1, y1] = point(deg, r1);
  const [x2, y2] = point(deg, r2);
  return `<line class="${cls}" x1="${x1}" y1="${y1}" x2="${x2}" y2="${y2}" stroke-width="${largeur}" stroke-linecap="round"/>`;
}

export function dialHtml(quota, periode = '5h', provider = 'Gemini') {
  if (!quota?.known) return '';
  const p = (periode === '7j' && quota.weekly) || !quota.fiveHour ? '7j' : '5h';
  const limite = p === '7j' ? quota.weekly : quota.fiveHour;
  if (!limite) return '';
  const epuise = p === '5h' && quota.exhaustedUntil;
  const pct = epuise ? 0 : Math.max(0, Math.min(100, Number(limite.remainingPct) || 0));
  const actif = Math.round((pct / 100) * TRAITS);
  let traits = '';
  for (let i = 0; i <= TRAITS; i++) traits += trait(i, i % 11 ? 68 : 64, 86, i <= actif && pct > 0 ? 'dial-on' : 'dial-off', i % 11 ? 1.5 : 2.2);
  const [cx, cy] = point(185 + (actif / TRAITS) * 170, 94);
  const bouton = (v, texte, l) => (l ? `<button type="button" data-dial="${v}" aria-pressed="${v === p}">${texte}</button>` : '');
  const reset = epuise || limite.resetAt;
  const quand = reset ? formatClock(reset) : '';
  const name = escapeHtml(provider);
  return `
    <div class="card-header" style="margin-bottom:0.4rem"><h2 class="card-title">Quota ${name}</h2>
      <div class="theme-switch" role="group" aria-label="Période du quota ${name}">${bouton('5h', '5 h', quota.fiveHour)}${bouton('7j', '7 j', quota.weekly)}</div></div>
    <div class="dial ${pct < QUOTA_LOW_PCT ? 'low' : ''}">
      <svg viewBox="0 0 220 132" role="img" aria-label="Il reste ${pct} % du quota ${name}">
        ${traits}${trait(actif, 62, 92, 'dial-needle', 2.4)}<circle class="dial-needle" cx="${cx}" cy="${cy}" r="4" stroke-width="2"/>
        <text x="20" y="124">0 %</text><text x="178" y="124">100 %</text>
      </svg>
      <div class="dial-read"><div class="dial-val">${pct} %</div><div class="dial-lbl">restant, ${p === '7j' ? 'sur la semaine' : 'sur 5 heures'}</div></div>
    </div>
    <p class="dial-foot">Remise à zéro : <strong>${quand ? escapeHtml(quand) : 'inconnue'}</strong>${quota.measuredAt ? `<br>${quotaStamp(quota)}` : ''}</p>`;
}
