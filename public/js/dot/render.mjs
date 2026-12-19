import { escapeHtml as esc, renderMarkdown } from '../markdown.mjs';
export const modes = {
  hybrid: 'GPT + soutien local',
  eco: 'Économie',
  auto: 'Auto · local d’abord',
  local: 'Local uniquement',
  cpu: 'Processeur seul',
  cloud: 'Cloud',
  power: 'Performance',
  private: 'Confidentiel',
};
export const profiles = {
  home: 'Maison',
  auto: 'Adaptatif',
  work: 'Travail',
  gaming: 'Gaming',
  night: 'Nuit',
  focus: 'Productivité',
  private: 'Confidentiel',
};
export const efforts = {
  low: 'Rapide',
  medium: 'Équilibré',
  high: 'Profond',
  xhigh: 'Très profond',
  max: 'Maximum',
};
export const triggers = {
  now: 'Maintenant',
  once: 'Une fois',
  daily: 'Chaque jour',
  weekly: 'Chaque semaine',
  gpu: 'Dès que la carte est libre',
  quota: 'Quand le quota GPT le permet',
  gemini: 'Quand le quota Gemini le permet',
  finish: 'À la fin des fils en cours',
  return: 'À mon retour à la maison',
  studio: 'Après le calcul graphique en cours',
  waiting: 'Quand un accord est attendu',
  idle: 'Après une période sans activité',
  after: 'Après une autre mission',
};
export const kinds = {
  brief: 'Bilan sans IA',
  review: 'Revue de plusieurs projets',
  reminder: 'Rappel',
  ask: 'Question à Dot',
  codex: 'Avis de Codex',
  claude: 'Avis de Claude',
  agy: 'Avis de Gemini',
  panel: 'Gemini + Claude, synthèse GPT',
  action: 'Action autorisée du projet',
};
export const statuses = {
  done: 'Terminée',
  pending: 'Prévue',
  blocked: 'Bloquée',
  running: 'En cours',
  paused: 'En pause',
  interrupted: 'Interrompue',
  error: 'Échec',
};
export const days = ['Dimanche', 'Lundi', 'Mardi', 'Mercredi', 'Jeudi', 'Vendredi', 'Samedi'];
export const levels = {
  0: '0 · Observation',
  1: '1 · Assistant',
  2: '2 · Avis en lecture seule',
  3: '3 · Actions autorisées',
  4: '4 · Enchaînement de missions',
};
export const hands = {
  free: 'Conversation libre',
  wake: 'Mot d’appel',
  push: 'Maintenir pour parler',
  test: 'Essai de dictée',
};
const glyphs = {
  phone: 'M5 3h4l2 5-3 2c1 3 3 5 6 6l2-3 5 2v4c0 1-1 2-2 2C11 21 3 13 3 5c0-1 1-2 2-2Z',
  end: 'M2 14c3-8 17-8 20 0l-2 3-4-1v-3c-3-1-5-1-8 0v3l-4 1Z',
  mic: 'M9 5a3 3 0 0 1 6 0v6a3 3 0 0 1-6 0ZM5 10v1a7 7 0 0 0 14 0v-1M12 18v4M9 22h6',
  mute: 'M3 3l18 18M9 5v6a3 3 0 0 0 5 2M15 8V5a3 3 0 0 0-5-2M5 10v1a7 7 0 0 0 12 5M19 11v-1M12 18v4M9 22h6',
  send: 'M12 20V4m-7 7 7-7 7 7',
  close: 'M6 6l12 12M18 6 6 18',
  expand: 'M4 10V4h6M14 4h6v6M20 14v6h-6M10 20H4v-6',
  fold: 'M5 12h14',
  pause: 'M8 5v14M16 5v14',
  play: 'M6 4v16l13-8Z',
  stop: 'M5 5h14v14H5Z',
  gear: 'M10 2h4l1 3 3 1 2-1 2 4-2 2v2l2 2-2 4-2-1-3 1-1 3h-4l-1-3-3-1-2 1-2-4 2-2v-2L2 9l2-4 2 1 3-1ZM8.5 12a3.5 3.5 0 1 0 7 0 3.5 3.5 0 1 0-7 0',
  calendar:
    'M5 5h14a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V7a2 2 0 0 1 2-2M8 3v4m8-4v4M3 10h18M8 15h3m-3 3h7',
  book: 'M12 6Q7 3 2 5v14q5-2 10 1 5-3 10-1V5q-5-2-10 1v14',
  layers: 'M12 3 2 8l10 5 10-5-10-5ZM2 12l10 5 10-5M2 16l10 5 10-5',
  pulse: 'M2 12h5l3-8 4 16 3-8h5',
  chat: 'M21 11a9 9 0 0 1-12 9l-6 1 1-5a9 9 0 1 1 17-5ZM8 10h8m-8 4h5',
  clock: 'M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18ZM12 7v5l3 2',
  plus: 'M12 5v14M5 12h14',
  copy: 'M9 9h11v12H9zM5 15H3V3h11v2',
  rotate: 'M20 6v5h-5m5 0a8 8 0 1 0-2 7',
  lock: 'M5 10h14v11H5zM8 10V7a4 4 0 0 1 8 0v3m-4 4v3',
  window: 'M4 5h16v14H4ZM4 9h16M8 7h.1',
  menu: 'M5 6h14M5 12h14M5 18h14',
  check: 'M4 12l5 5L20 6',
  sparkle: 'M10 3l2.5 6 6 2.5-6 2.5-2.5 6-2.5-6-6-2.5 6-2.5ZM19 2v5m-2.5-2.5h5',
};
export const icon = (key) =>
  `<svg class="dn-icon" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="${glyphs[key] || ''}"/></svg>`;
export const button = (cmd, label, key = '', cls = '', attrs = '') =>
  `<button type="button" class="dn-btn ${cls}" data-cmd="${esc(cmd)}" ${attrs}>${key ? icon(key) : ''}${esc(label)}</button>`;
export const mini = (cmd, label, key, cls = '') =>
  button(cmd, '', key, 'dn-mini ' + cls, `title="${esc(label)}" aria-label="${esc(label)}"`);
export const opts = (choices, value) =>
  Object.entries(choices)
    .map(
      ([v, label]) =>
        `<option value="${esc(v)}"${String(value) === v ? ' selected' : ''}>${esc(label)}</option>`,
    )
    .join('');
export const select = (key, label, choices, value, attr = '') =>
  `<label class="dn-field"><span>${esc(label)}</span><select name="${key}" ${attr}>${opts(choices, value)}</select></label>`;
export const input = (key, label, value, attr = '') =>
  `<label class="dn-field"><span>${esc(label)}</span><input name="${key}" value="${esc(value)}" ${attr}></label>`;
export const toggle = (key, label, on = false) =>
  `<label class="dn-check"><input type="checkbox" name="${key}" ${on ? 'checked' : ''}><span>${esc(label)}</span></label>`;
export const time = (t) =>
  t ? new Date(t).toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' }) : '';
export const date = (t) =>
  t
    ? new Date(t).toLocaleString('fr-FR', {
        day: 'numeric',
        month: 'short',
        hour: '2-digit',
        minute: '2-digit',
      })
    : '';
export const model = (m) =>
  m?.startsWith('gpt-') ? m.replace(/^gpt-/, 'GPT‑').replace(/-(\w)/, (_, x) => ' ' + x.toUpperCase()) : m;
const tabs = {
  chat: ['Discussion', 'chat'],
  board: ['Projets', 'layers'],
  tasks: ['Missions', 'calendar'],
  memory: ['Mémoire', 'book'],
  log: ['Activité', 'pulse'],
  settings: ['Réglages', 'gear'],
};
export function nav(active, remote) {
  return Object.entries(tabs)
    .filter(([id]) => !remote || !['tasks', 'memory'].includes(id))
    .map(
      ([id, [label, key]]) =>
        `<button type="button" class="dn-btn dn-tab" data-cmd="tab-${id}" title="${esc(label)}" aria-label="${esc(label)}" aria-pressed="${id === active}">${icon(key)}<span>${esc(label)}</span></button>`,
    )
    .join('');
}
export const orb = `<i class="dn-orb" aria-hidden="true"></i>`;
export function home(name, project, remote) {
  return `<div class="dn-welcome">
    <div class="dn-orbit">${orb}</div><h2>${esc(project ? 'On fait le point ?' : 'Bonjour, c’est ' + name + '.')}</h2>
    <p>${project ? esc(project) : 'Essaie « Qui attend ma réponse ? » ou « Je vais jouer ».'}</p>
    <div class="dn-ideas">${button('brief', 'Faire le point', 'pulse')}
    ${remote ? '' : button('note', 'Retenir une idée', 'book') + button('plan', 'Prévoir un rappel', 'clock')}</div>
    ${remote ? '' : button('help', 'Que puis-je demander ?', '', 'dn-text')}</div>`;
}
export function exchange(t, name, remote) {
  const running = t.status === 'running';
  return `<article class="dn-exchange" data-turn="${esc(t.id)}">
    <div class="dn-mine">${esc(t.text)}</div>
    <div class="dn-credit">${orb}<b>${esc(name)}</b> <span>${esc(model(t.model))} · ${time(t.at)}</span>
    ${t.private ? icon('lock') + ' Local' : ''}${t.voice ? icon('mic') : ''}</div>
    <div class="dn-answer markdown-body" data-answer>${t.reply ? renderMarkdown(t.reply) : running ? '<span class="dn-loading">Réflexion…</span>' : ''}</div>
    ${t.error ? `<div class="dn-warn">${esc(t.error)}</div>` : ''}
    ${
      running
        ? ''
        : `<div class="dn-row dn-under">
      ${t.reply ? mini('copy', 'Copier', 'copy') : ''}
      ${t.status === 'done' && !remote ? button('keep', 'Retenir', 'book', 'dn-text') + (!t.private ? button('preview', 'Aperçu', '', 'dn-text') : '') : ''}
      ${t.status !== 'done' ? button('retry', 'Reprendre le texte', 'rotate', 'dn-text') : ''}
      <small>${esc(t.reason)}${t.tokens ? ' · ' + Number(t.tokens).toLocaleString('fr-FR') + ' jetons' : ''}</small>
    </div>`
    }</article>`;
}

export function quota(r) {
  if (!r) return 'Lecture…';
  const lines = [
    ['5 h', r.quota?.fiveHour],
    ['Semaine', r.quota?.weekly],
  ].filter(([, v]) => v);
  return (
    lines
      .map(
        ([title, v]) =>
          `<div class="dn-stat" title="Retour prévu le ${date(v.resetAt)}"><span>${title}</span><b>${v.remainingPct} %</b></div><meter min="0" max="100" value="${v.remainingPct}"></meter>`,
      )
      .join('') || '<small>Quota non consulté ou indisponible</small>'
  );
}
export function side(d, r) {
  const route = r?.route;
  const waiting = d.tasks
    .filter((t) => ['pending', 'running'].includes(t.status))
    .sort((a, b) => a.next - b.next);
  return `<div class="dn-card dn-telemetry">
    <div class="dn-row"><h3>Ressources</h3>${mini('refresh', 'Actualiser les ressources', 'rotate')}</div>
    <div class="dn-stat"><span>Carte graphique</span><b>${r?.free != null ? r.free + ' Go libres' : '—'}</b></div>
    <p>${esc(r?.block || (r ? 'Disponible pour le local' : 'Vérification en cours…'))}</p>
    <hr><h4>Quota Codex restant</h4>${quota(r)}
    ${!d.remote ? `<small>Réserve de Dot · ${d.settings.reserve} %</small>${button('section-budget', 'Gérer les quotas', '', 'dn-text')}` : ''}
    <hr><div class="dn-stat"><span>Profil actif</span><b>${esc(profiles[route?.profile || d.rights.profile])}</b></div>
    ${d.remote ? '' : button('models', 'Choisir les modèles', '', 'dn-text')}</div>
    ${
      d.remote
        ? ''
        : `<div class="dn-card"><div class="dn-row"><h3>À venir</h3>${mini('plan', 'Planifier', 'plus')}</div>
    ${
      waiting.length
        ? waiting
            .slice(0, 3)
            .map(
              (t) =>
                `<button data-cmd="tab-tasks" class="dn-next"><small>${esc(t.clock || triggers[t.when])}</small><span>${esc(t.text.slice(0, 90))}</span></button>`,
            )
            .join('')
        : '<p>Aucune mission prévue.</p>' + button('plan', 'Ajouter une mission', '', 'dn-text')
    }</div>`
    }`;
}
export function taskRow(t) {
  const running = t.status === 'running';
  const retry = ['interrupted', 'error', 'blocked', 'paused'].includes(t.status) && !t.modify;
  const planned = t.status === 'pending' && ['daily', 'weekly', 'once'].includes(t.when);
  return `<div class="dn-card" data-id="${esc(t.id)}">
    <div class="dn-row"><b>${esc(kinds[t.kind])}</b><span class="dn-status">${esc(statuses[t.status])}</span></div>
    <p class="dn-body">${esc(t.text)}</p>
    <small>${esc(triggers[t.when])}${t.watchAgent ? ' · ' + esc(t.watchAgent) : ''}${t.delay ? ' · ' + t.delay + ' min' : ''}${t.priority && t.priority !== 'normal' ? ' · ' + (t.priority === 'priority' ? 'Prioritaire' : 'Secondaire') : ''}${planned || (t.note && t.status === 'pending') ? ' · ' + date(t.next) : ''}${t.runs ? ' · ' + t.runs + ' exécution(s)' : ''}</small>
    ${t.note ? `<p class="dn-warn">${esc(t.note)}</p>` : ''}
    <div class="dn-row dn-wrap">${t.turnId ? button('result', 'Voir la réponse', 'chat', 'dn-text') : ''}
    ${running ? button('task-stop', 'Arrêter', 'stop', 'dn-danger') : button('task-remove', 'Retirer', '', 'dn-text')}
    ${t.status === 'pending' ? button('task-pause', 'Suspendre', 'pause', 'dn-text') : retry ? button('task-resume', 'Reprendre', 'play', 'dn-text') : ''}</div>
  </div>`;
}
export function log(d, usage = '') {
  return `<div class="dn-page"><h2>Activité</h2>${usage}
    <h3>Journal des décisions</h3>
    <div class="dn-stack">${d.events.map((e) => `<div class="dn-event"><span>${date(e.at)}</span><div>${esc(e.text)}</div></div>`).join('') || '<p>Rien à signaler pour le moment.</p>'}</div>
  </div>`;
}

export function boardView(result, compact = false) {
  const { cards = [], problem = '', counts = {}, at } = result.report || {};
  const date = (value) =>
    value && !isNaN(Date.parse(value))
      ? new Date(value).toLocaleString('fr-FR', {
          day: '2-digit',
          month: '2-digit',
          hour: '2-digit',
          minute: '2-digit',
        })
      : '';
  const ask = cards.filter((row) => ['approval', 'input', 'waiting', 'error'].includes(row.status));
  const others = cards.filter((row) => !ask.includes(row));
  const list = (items, label) =>
    items.length
      ? `<section class="dn-project-list"><h4>${label}</h4>
    ${items
      .map(
        (row) => `<article class="dn-project-row" data-state="${esc(row.status)}">
      <div class="dn-row dn-wrap"><strong>${esc(row.name)}</strong><span class="dn-status">${esc(row.label)}</span></div>
      ${row.title ? '<p>' + esc(row.title) + '</p>' : ''}
      ${row.note ? '<p class="dn-fact"><small>' + esc(row.origin) + '</small>' + esc(row.note) + '</p>' : ''}
      <small>${esc([row.agent, row.family ? row.family[0].toUpperCase() + row.family.slice(1) : '', row.source, date(row.at), row.question].filter(Boolean).join(' · '))}</small>
      ${row.canOpen ? '<div>' + button('open-board-source', 'Ouvrir le fil ' + row.source, 'expand', 'dn-text', 'data-key="' + esc(row.key) + '"') + '</div>' : ''}
    </article>`,
      )
      .join('')}</section>`
      : '';
  if (compact)
    return `<section class="dn-card dn-recap" aria-live="polite"><div class="dn-row"><strong>Point sur tes projets</strong>${mini('clear-report', 'Fermer le bilan', 'close')}</div><p>${esc(result.reply)}</p>
    ${cards.length ? '<details><summary>Sources · ' + cards.length + '</summary>' + list(cards, 'Détail des sessions') + '</details>' : ''}
    <div class="dn-row dn-wrap dn-pack">${cards.length ? button('deeper', 'Précise', '', 'dn-text') + (counts.items > 1 ? button('next-report', 'Suivant', '', 'dn-text') : '') + button('advice-board', 'Ton avis ?', '', 'dn-text') : ''}${button('tab-board', 'Projets', 'layers', 'dn-text')}</div></section>`;
  return `<div class="dn-board dn-stack">
    <div class="dn-row dn-wrap"><div><h3>Mes projets</h3><small>Point du ${esc(date(at))} · Lecture seule</small></div>${button('refresh-board', 'Actualiser', 'rotate', 'dn-text')}</div>
    <div class="dn-row dn-wrap dn-pack">${button('refresh-board', 'Tous · ' + (counts.items || 0), '', 'dn-text')}${button('waiting-board', 'À traiter · ' + (counts.waiting || 0), '', 'dn-text')}${button('changes', 'Quoi de neuf ?', 'pulse', 'dn-text')}${button('since-work', 'Depuis mon départ', 'clock', 'dn-text')}</div>
    ${problem ? '<small>' + esc(problem) + '</small>' : ''}
    ${cards.some((r) => r.limited) ? '<p>Pour afficher les derniers résultats, choisis un projet puis ouvre Réglages → Autorisations → Lire localement les dernières réponses.</p>' : ''}
    ${list(ask, 'À traiter')}${list(others, 'Activité des sessions')}
    ${cards.length ? '' : '<p class="dn-card">' + esc(result.reply) + '</p>'}
    ${counts.items > cards.length ? '<small>Affichage limité aux ' + cards.length + ' premiers éléments. Sélectionne un projet pour préciser.</small>' : ''}
    <small>La date indique la dernière activité connue. Une fin de tour ne confirme pas la réussite de la mission.</small>
  </div>`;
}
