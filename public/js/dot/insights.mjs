// Écrans PC seulement. Ne jamais rendre une phrase extraite de la mémoire comme du HTML ou du Markdown.
import { escapeHtml as esc } from '../markdown.mjs';
import { button, date, input, toggle, model, time } from './render.mjs';

export const categories = {
  note: 'Note',
  preference: 'Préférence',
  decision: 'Décision',
  experience: 'Méthode ou leçon',
  goal: 'Objectif',
};
const sections = { notes: 'Souvenirs', search: 'Recherche', digests: 'Résumés', habits: 'Habitudes' };
const dimensions = {
  length: 'Longueur',
  layout: 'Présentation',
  language: 'Langue',
  tone: 'Ton',
  example: 'Exemples',
  brief: 'Bilan quotidien',
};
const scope = (local) => (local ? 'Local uniquement' : 'Selon les droits de la discussion');
const small = (cmd, title) => button(cmd, title, '', 'dn-text');
const save = (label) => `<button class="dn-btn dn-primary" type="submit">${esc(label)}</button>`;

export function memoryNav(section) {
  return `<div class="dn-subnav">${Object.entries(sections)
    .map(([k, label]) =>
      button(
        'memory-' + k,
        label,
        '',
        section === k ? 'dn-selected' : 'dn-text',
        `aria-pressed="${section === k}"`,
      ),
    )
    .join('')}</div>`;
}
export function digestRows(page) {
  if (!page?.groups.length) return '<p>Aucun résumé trouvé pour cette discussion.</p>';
  return (
    page.groups
      .map(
        (g) => `<section class="dn-card" data-day="${esc(g.day)}" data-local="${g.private}">
    <div class="dn-row dn-wrap"><h3>${esc(new Date(g.day + 'T12:00:00').toLocaleDateString('fr-FR', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' }))}</h3>
    <small>${scope(g.private)} · ${g.count} échange${g.count === 1 ? '' : 's'}</small></div>
    ${g.lines
      .map(
        (l) => `<div class="dn-extract" data-id="${esc(l.id)}">
      <small>${esc(l.kind)} · ${time(l.at)}</small>
      <p>${esc(l.text)}</p>
      <div class="dn-row dn-pack">${small('digest-open', 'Lire l’échange')}${small('digest-keep', 'Retenir')}</div>
    </div>`,
      )
      .join('')}
    ${g.count > g.lines.length ? '<small>Extraits dédoublonnés, six par jour au maximum. Recherche un mot pour retrouver un autre échange.</small>' : ''}
    <div>${small('digest-remove', 'Supprimer le résumé de cette journée')}</div></section>`,
      )
      .join('') +
    (page.before
      ? button('digest-more', 'Jours précédents', '', '', `data-before="${esc(page.before)}"`)
      : '')
  );
}

export function digestsPage(d) {
  return `<p>Dot sélectionne les phrases importantes sur ce PC. La flèche sépare ta demande de sa réponse. Ces extraits peuvent manquer de contexte.</p>
    <form class="dn-card dn-form" data-form="summaries">
      ${toggle('summaries', 'Créer et utiliser les résumés de mes discussions', d.settings.summaries)}
      ${d.settings.memory ? '' : '<small>La mémoire générale est désactivée dans Réglages.</small>'}
      <div class="dn-row dn-wrap">${save('Enregistrer')}${small('digest-reset', 'Effacer les résumés de cette discussion')}</div>
    </form>
    ${
      d.settings.support && d.settings.summaries && d.settings.memory
        ? `<section class="dn-card dn-stack">
    <h3>Soutien local · ${esc(d.settings.local)}</h3>
    <small>Le modèle local synthétise jusqu’à 24 extraits par fiche. Les fiches ordinaires peuvent aider GPT selon les droits de la discussion. Vérifie les conclusions.</small>
    ${(d.prepared || []).map((n) => `<div><b>${scope(n.private)}</b><small> · ${date(n.at)} · ${n.count} extraits</small><p style="white-space:pre-line">${esc(n.text)}</p></div>`).join('')}
    <div class="dn-row dn-wrap">${
      d.preparing
        ? 'Préparation sur le PC…'
        : (d.digests?.groups || []).length
          ? [false, true]
              .filter((p) => d.digests.groups.some((g) => g.private === p))
              .map((p) =>
                small(
                  p ? 'prep-private' : 'prep',
                  p ? 'Préparer la fiche privée' : 'Préparer la fiche ordinaire',
                ),
              )
              .join('')
          : 'La première fiche sera disponible après un échange.'
    }
    ${d.prepared?.length ? small('prep-clear', 'Retirer les fiches') : ''}</div></section>`
        : ''
    }
    <form data-form="digest-search" class="dn-row dn-wrap dn-search">
      ${input('query', 'Rechercher un sujet ou une décision', '', 'type="search" maxlength="120" placeholder="Nom, choix, date…"')}
      ${save('Rechercher')}</form>
    <div data-digests class="dn-stack">${digestRows(d.digests)}</div>`;
}

export function habitsPage(d) {
  const habits = d.habits || [];
  const enabled = d.settings.memory && d.settings.learning;
  return `<p>Dot peut adapter ses réponses à tes demandes répétées. Chaque discussion garde ses propres habitudes.</p>
    <form class="dn-card dn-form" data-form="habits">
      ${toggle('learning', 'Apprendre mes habitudes de présentation et de bilan', d.settings.learning)}
      <small>Dot observe uniquement tes nouvelles demandes sur ce PC. Trois demandes concordantes et une majorité sur les six dernières en 60 jours suffisent. Dot propose les bilans sans les activer.</small>
      <small>Seuls les libellés de style peuvent accompagner les réponses cloud autorisées. Les habitudes privées restent sur le PC. Désactiver met en pause la détection et son utilisation.</small>
      ${d.settings.memory ? '' : '<small>La mémoire générale est désactivée dans Réglages.</small>'}
      <div class="dn-row dn-wrap">${save('Enregistrer')}${small('habit-reset', 'Réinitialiser cette discussion')}</div>
    </form>
    <h3>${enabled ? 'Habitudes détectées' : 'Apprentissage en pause'}</h3><div class="dn-stack">
    ${
      habits
        .map(
          (h) => `<section class="dn-card" data-id="${esc(h.id)}">
      <div class="dn-row dn-wrap"><b>${esc(dimensions[h.key])}</b><small>${scope(h.private)}</small></div>
      ${
        h.muted
          ? '<p>Détection bloquée pour ce type de demande.</p>'
          : `<p>${esc(h.text)}</p>
      <small>${h.hits} demande${h.hits === 1 ? '' : 's'} concordante${h.hits === 1 ? '' : 's'} · dernière le ${date(h.at)}</small>`
      }
      <div class="dn-row dn-wrap">${h.muted ? '' : h.clock ? small('habit-plan', 'Préparer le planning') : small('habit-keep', 'En faire un souvenir')}
      ${small('habit-forget', h.muted ? 'Réautoriser' : 'Oublier')}${h.muted ? '' : small('habit-mute', 'Ne plus apprendre ce type')}</div>
    </section>`,
        )
        .join('') || '<p>Aucune habitude confirmée pour le moment.</p>'
    }
    </div>`;
}

export const tiers = {
  normal: 'Normal',
  economy: 'Économie',
  limited: 'Missions essentielles',
  priority: 'Prioritaires uniquement',
  stop: 'Automatismes suspendus',
  reserve: 'Réserve atteinte',
  unknown: 'Non mesuré',
};
const num = (v) => Number(v || 0).toLocaleString('fr-FR');
const gauge = (name, q, b) => `<div class="dn-card dn-gauge">
 <div class="dn-row dn-wrap"><h3>${esc(name)}</h3><span class="dn-pill">${esc(tiers[b?.tier] || tiers.unknown)}</span></div>
 ${
   ['fiveHour', 'weekly']
     .filter((k) => Number.isFinite(q?.[k]?.remainingPct))
     .map((k) => {
       const w = q[k];
       return `<div class="dn-stat"><span>${k === 'weekly' ? 'Semaine' : '5 heures'}</span><b>${num(w.remainingPct)} % restants</b></div>
   <meter min="0" max="100" value="${Number(w.remainingPct)}" aria-label="Quota ${esc(name)} restant"></meter>
   ${w.resetAt ? `<small>Renouvellement le ${date(w.resetAt)}</small>` : ''}`;
     })
     .join('') || '<small>Quota indisponible ou non consulté.</small>'
 }
 </div>`;
export function gauges(r) {
  return gauge('Codex', r?.quota, r?.budget) + gauge('Gemini', r?.gemini, r?.geminiBudget);
}
export function budgetForm(s, r) {
  const threshold = (k, title) =>
    input(k, title + ' (%)', s.bands[k], 'type="number" min="2" max="99" required');
  return `<div class="dn-pair" data-gauges>${gauges(r)}</div>
  <form class="dn-card dn-form" data-form="budget">
    <h3>Réserve personnelle</h3>
    ${input('reserve', 'Ne plus envoyer à GPT ou Gemini à ce niveau (%)', s.reserve, 'type="number" min="1" max="100" required')}
    <small>La plus basse des périodes connues fait foi. La réserve passe avant les priorités, même pour les demandes manuelles. Les envois déjà engagés et les autres applications peuvent l’entamer.</small>
    <h3>Appels IA programmés par jour</h3>
    ${input('dailyCloud', 'Plafond quotidien de Dot, appels distants manuels inclus (0 = sans plafond supplémentaire)', s.dailyCloud, 'type="number" min="0" max="1000" required')}
    <label class="dn-check"><input type="checkbox" name="scheduledCloud" ${s.scheduledCloud ? 'checked' : ''}><span>Autoriser GPT pour les questions programmées en mode hybride ou automatique</span></label>
    <div class="dn-pair">${input('maxAuto', 'Total par jour', s.maxAuto, 'type="number" min="0" max="100" required')}${input('maxAutoCloud', 'Dont cloud au maximum', s.maxAutoCloud, 'type="number" min="0" max="100" required')}</div>
    <small>Un avis croisé utilise 3 appels. Les rappels et bilans locaux sont gratuits en quota. Le plafond revient à zéro à minuit sur le PC.</small>
    <h3>Seuils de quota restant</h3>
    <div class="dn-pair">${threshold('economy', 'Économie à partir de')}${threshold('limited', 'Reporter les secondaires sous')}
    ${threshold('priority', 'Prioritaires seuls à partir de')}${threshold('stop', 'Suspendre les missions sous')}</div>
    <small>En mode GPT, le seuil d’économie évite la montée en gamme et le seuil des missions secondaires déclenche la priorité locale. Le mode Économie garde les réponses sur le PC. Les jauges ne prédisent pas le coût du prochain message.</small>
    <small>Les paliers sous ta réserve restent inactifs. Claude entre dans les plafonds quotidiens, sans jauge disponible.</small>
    <div class="dn-row dn-wrap">${save('Enregistrer')}${small('refresh', 'Actualiser')}${small('tab-log', 'Voir la consommation')}</div>
  </form>`;
}

const localRoute = (provider) => provider === 'local' || provider === 'cpu';
const duration = (ms) =>
  ms == null
    ? '—'
    : ms < 1000
      ? num(ms) + ' ms'
      : ms < 60000
        ? num(Math.round(ms / 1000)) + ' s'
        : num(Math.floor(ms / 60000)) + ' min ' + Math.floor((ms % 60000) / 1000) + ' s';
const stat = (label, value) => `<div class="dn-stat"><span>${esc(label)}</span><b>${esc(value)}</b></div>`;
const tagDate = (s) => {
  const [year, month, d] = s.split('-');
  return d + '/' + month;
};
export function totals(d, period) {
  const cutoff = new Date(d.today + 'T12:00:00Z');
  cutoff.setUTCDate(cutoff.getUTCDate() + 1 - period);
  const from = cutoff.toISOString().slice(0, 10);
  const result = {
    local: 0,
    localCompleted: 0,
    cloud: 0,
    auto: 0,
    missions: 0,
    failures: 0,
    models: new Map(),
    from,
  };
  for (const [key, value] of Object.entries(d.missions || {}))
    if (key >= from && key <= d.today) result.missions += value;
  for (const [key, day] of Object.entries(d.usage)) {
    if (key < from || key > d.today) continue;
    result.auto += day.auto;
    for (const [name, v] of Object.entries(day.models)) {
      const m = result.models.get(name) || {
        calls: 0,
        tokens: 0,
        timed: 0,
        provider: v.provider,
        failures: 0,
      };
      result[localRoute(v.provider) ? 'local' : 'cloud'] += v.calls;
      if (localRoute(v.provider)) result.localCompleted += v.completed || 0;
      result.failures += v.failures || 0;
      for (const field of ['calls', 'tokens', 'timed', 'failures']) m[field] += v[field] || 0;
      if (Number.isFinite(v.ms)) m.ms = (m.ms || 0) + v.ms;
      result.models.set(name, m);
    }
  }
  return result;
}
const sampleDate = (at) =>
  new Date(at).toLocaleString('fr-FR', {
    day: 'numeric',
    month: 'short',
    hour: '2-digit',
    minute: '2-digit',
  });
function chart(rows, name) {
  if (!rows.length) return '';
  const xStart = Date.parse(rows[0].at),
    xEnd = Date.parse(rows.at(-1).at);
  const labels = { fiveHour: '5 h', weekly: 'Semaine' };
  const lines = Object.keys(labels).filter((k) => rows.some((p) => p[k]));
  if (!lines.length) return '';
  const points = (key) =>
    rows
      .filter((p) => p[key])
      .map((p) => ({
        x: xEnd === xStart ? 240 : Math.round(((Date.parse(p.at) - xStart) / (xEnd - xStart)) * 480),
        y: 100 - p[key].remainingPct,
        title: labels[key] + ' · ' + sampleDate(p.at) + ' · ' + p[key].remainingPct + ' %',
      }));
  const legend = lines
    .map((k) => {
      const v = rows.findLast((p) => p[k])[k];
      return `<span class="dn-series dn-${k}">${labels[k]} · ${num(v.remainingPct)} %</span>`;
    })
    .join('');
  return `<div class="dn-plot"><div class="dn-row dn-wrap"><h4>${name}</h4>
    <div class="dn-row dn-wrap dn-pack">${legend}</div></div>
    ${
      rows.length < 2
        ? `<small>Première mesure le ${esc(sampleDate(rows[0].at))}. La courbe apparaîtra à la prochaine mesure horaire.</small>`
        : `<div class="dn-screen"><div><small>100 %</small><small>50 %</small><small>0 %</small></div>
      <svg viewBox="-4 -4 488 108" preserveAspectRatio="none" role="img" aria-label="Quota ${name} restant en pourcentage">
      <path d="M0 0H480 M0 50H480 M0 100H480" stroke="var(--line)" fill="none" vector-effect="non-scaling-stroke" />
      ${lines
        .map((k) => {
          const pts = points(k);
          return `<g class="dn-${k}"><polyline points="${pts.map((p) => p.x + ',' + p.y).join(' ')}" fill="none" stroke="currentColor" stroke-width="2.5" vector-effect="non-scaling-stroke" />
        ${pts.map((p) => `<circle cx="${p.x}" cy="${p.y}" r="${pts.length > 24 ? 1.4 : 3}" fill="currentColor"><title>${esc(p.title)}</title></circle>`).join('')}</g>`;
        })
        .join('')}</svg></div>
      <div class="dn-stat"><small>${esc(sampleDate(rows[0].at))}</small><small>${esc(sampleDate(rows.at(-1).at))}</small></div>
      <details><summary>Mesures horaires</summary><div class="dn-raw">${rows
        .slice()
        .reverse()
        .map((p) =>
          stat(
            sampleDate(p.at),
            lines
              .filter((k) => p[k])
              .map((k) => labels[k] + ' · ' + p[k].remainingPct + ' %')
              .join(' / '),
          ),
        )
        .join('')}</div></details>`
    }
    </div>`;
}
export function measures(samples) {
  if (!samples) return '<small>Lecture des mesures…</small>';
  return (
    chart(
      samples.filter((p) => p.provider === 'codex'),
      'Codex',
    ) +
      chart(
        samples.filter((p) => p.provider === 'agy'),
        'Gemini',
      ) || '<small>Aucune mesure disponible sur la période.</small>'
  );
}

export function usagePage(d, period, samples) {
  const t = totals(d, period),
    count = t.local + t.cloud,
    ratio = count ? Math.round((t.local * 100) / count) : 0;
  const u = d.usage[d.today];
  const row = ([key, v]) => `<div class="dn-cost">
     <b>${esc(model(key))}<small>${localRoute(v.provider) ? 'Sur le PC' : 'Cloud'}</small></b>
     <span>${num(v.calls)} appel${v.calls === 1 ? '' : 's'}${v.failures ? `<small>dont ${num(v.failures)} en échec ou interrompu(s)</small>` : ''}</span>
     <span>${duration(v.ms)}</span><span>${v.timed ? num(v.tokens) + ' jetons' : 'Jetons non relevés'}${v.timed && v.timed < v.calls ? '<small>Relevé partiel</small>' : ''}</span></div>`;
  return `<div class="dn-row dn-wrap">
    <h3>Utilisation de Dot</h3>
    <div class="dn-subnav">${[7, 30].map((n) => button('period-' + n, n + ' jours', '', period === n ? 'dn-selected' : 'dn-text', `aria-pressed="${period === n}"`)).join('')}</div></div>
    <div class="dn-card">
      <div class="dn-stat"><b>${count ? ratio + ' % des appels sur le PC' : 'Aucun appel enregistré'}</b><span>${tagDate(t.from)} – ${tagDate(d.today)}</span></div>
      ${count ? `<div class="dn-split" aria-hidden="true"><i style="width:${ratio}%"></i></div>` : ''}
      <div class="dn-stat"><span>Local · ${num(t.local)}</span><span>Cloud · ${num(t.cloud)}</span></div>
      ${stat('Réponses locales terminées', num(t.localCompleted))}
      ${stat('Missions programmées lancées', num(t.missions))}${stat('Appels IA programmés', num(t.auto))}
      <hr>
      <h4>Aujourd’hui</h4>
      ${stat('Appels programmés', num(u?.auto) + ' / ' + num(d.settings.maxAuto))}
      ${stat('Dont cloud', num(u?.autoCloud) + ' / ' + num(d.settings.maxAutoCloud))}
      <div>${small('section-budget', 'Gérer mes quotas')}</div>
    </div>
    ${
      t.models.size
        ? `<div class="dn-card"><h4>Par modèle</h4>${[...t.models.entries()]
            .sort((a, b) => b[1].calls - a[1].calls)
            .map(row)
            .join('')}
    <small>Le temps inclut la préparation du moteur. Les tentatives interrompues comptent dans les appels.</small></div>`
        : ''
    }
    <div class="dn-card"><h4>Quota restant sur tes comptes</h4><div class="dn-stack" data-samples>${measures(samples)}</div>
      <small>Dernière mesure disponible par heure. Les autres applications peuvent consommer le même quota. Les jetons ne donnent pas un pourcentage d’économie.</small></div>`;
}

export function searchPage(d) {
  return `<form class="dn-card dn-form" data-form="semantic">
 <h3>Retrouver une idée</h3>
 <p>${d.semantic ? 'La recherche compare le sens des phrases sur le processeur du PC. Elle peut proposer des rapprochements imprécis.' : 'Le modèle de recherche est absent. La recherche par mots reste disponible.'}</p>
 ${input('query', 'Objet de la recherche', '', 'type="search" required maxlength="240" placeholder="Où devait-on dîner ?"')}
 ${d.settings.summaries ? toggle('include', 'Inclure les 500 derniers extraits de cette discussion', true) : ''}
 <small>Les souvenirs globaux et ceux du projet en cours sont inclus. Les éléments expirés sont exclus. Aucun envoi vers un modèle distant.</small>
 ${d.settings.memory ? save('Rechercher') : '<p>La mémoire est désactivée.</p>'}
 </form><div class="dn-stack" data-hits aria-live="polite"></div>`;
}
export function searchResults({ results, semantic, checked }) {
  return (
    `<small>${esc(semantic ? 'Recherche par sens et par mots' : 'Recherche par mots')} · ${checked} élément${checked > 1 ? 's' : ''} examiné${checked > 1 ? 's' : ''}</small>` +
    (results.length
      ? results
          .map(
            (
              r,
            ) => `<article class="dn-card" data-id="${esc(r.id)}" data-day="${esc(date(r.at))}" data-local="${r.private}">
 <small>${esc(r.type === 'memory' ? categories[r.kind] : r.kind)} · ${esc(date(r.at))}${r.private ? ' · Local' : ''}${r.exact ? ' · Expression exacte' : ''}</small>
 <p>${esc(r.text)}</p><div>${r.type === 'memory' ? small('mem-edit', 'Ouvrir le souvenir') : small('digest-open', 'Lire l’échange')}</div></article>`,
          )
          .join('')
      : '<p>Rien de suffisamment proche. Essaie une autre formulation.</p>')
  );
}
