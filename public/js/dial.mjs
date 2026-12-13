/** Jauge à graduations du quota de Gemini (accueil). Rien n'est inventé : sans quota lu, elle n'est pas affichée. */
import { escapeHtml } from './markdown.mjs';
import { formatClock } from './format.mjs';

const TRAITS = 44;
const point = (deg, r) => [110 + r * Math.cos((deg * Math.PI) / 180), 104 + r * Math.sin((deg * Math.PI) / 180)].map((n) => n.toFixed(1));

function trait(i, r1, r2, cls, largeur) {
  const deg = 185 + (i / TRAITS) * 170;
  const [x1, y1] = point(deg, r1);
  const [x2, y2] = point(deg, r2);
  return `<line class="${cls}" x1="${x1}" y1="${y1}" x2="${x2}" y2="${y2}" stroke-width="${largeur}" stroke-linecap="round"/>`;
}

/** Contenu de la carte « Quota Gemini », ou '' si le quota n'est pas connu. */
export function dialHtml(quota, periode = '5h') {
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
  let quand = '';
  if (reset) quand = p === '7j' ? new Date(reset).toLocaleDateString('fr-FR', { weekday: 'long', day: 'numeric', month: 'long' }) : formatClock(reset);
  return `
    <div class="card-header" style="margin-bottom:0.4rem"><h2 class="card-title">Quota Gemini</h2>
      <div class="theme-switch" role="group" aria-label="Période du quota">${bouton('5h', '5 h', quota.fiveHour)}${bouton('7j', '7 j', quota.weekly)}</div></div>
    <div class="dial ${pct < 15 ? 'low' : ''}">
      <svg viewBox="0 0 220 132" role="img" aria-label="Il reste ${pct} % du quota Gemini">
        ${traits}${trait(actif, 62, 92, 'dial-needle', 2.4)}<circle class="dial-needle" cx="${cx}" cy="${cy}" r="4" stroke-width="2"/>
        <text x="20" y="124">0 %</text><text x="178" y="124">100 %</text>
      </svg>
      <div class="dial-read"><div class="dial-val">${pct} %</div><div class="dial-lbl">restant, ${p === '7j' ? 'sur la semaine' : 'sur 5 heures'}</div></div>
    </div>
    <p class="dial-foot">Remise à zéro : <strong>${quand ? escapeHtml(quand) : 'inconnue'}</strong></p>`;
}
