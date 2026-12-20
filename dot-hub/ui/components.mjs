const paths = {
  chat: 'M20 14a4 4 0 0 1-4 4H9l-5 3V7a4 4 0 0 1 4-4h8a4 4 0 0 1 4 4z M9 9h6 M9 13h4',
  focus: 'M4 13h4l3-9 4 16 2-7h4',
  sources: 'M12 3 2 8l10 5 10-5z M3 12l9 5 9-5 M3 16l9 5 9-5',
  memory: 'M5 5a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2v16l-7-4-7 4z M9 8h6 M9 11h4',
  settings: 'M3 7h3m4 0h11M3 17h11m4 0h3 M10 7a2 2 0 1 0-4 0 2 2 0 1 0 4 0 M18 17a2 2 0 1 0-4 0 2 2 0 1 0 4 0',
  calendar:
    'M5 5h14a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V7a2 2 0 0 1 2-2z M7 3v4m10-4v4M3 10h18m-13 5h3',
  add: 'M12 5v14M5 12h14',
  arrow: 'M12 19V5M5 12l7-7 7 7',
  right: 'M5 12h14m-6-6 6 6-6 6',
  copy: 'M9 8h10a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H9a2 2 0 0 1-2-2v-9a2 2 0 0 1 2-2z M16 5V3H4a1 1 0 0 0-1 1v12h1',
  close: 'M6 6l12 12M6 18 18 6',
  menu: 'M3 6h18M3 12h18M3 18h18',
  pause: 'M8 5v14M16 5v14',
  play: 'M7 4v16l13-8z',
  stop: 'M6 6h12v12H6z',
  check: 'M4 12l5 5L20 6',
  chevron: 'M6 9l6 6 6-6',
  refresh: 'M20 10a8 8 0 1 0-2 7M20 4v6h-6',
  web: 'M21 12a9 9 0 1 0-18 0 9 9 0 1 0 18 0M3 12h18M12 3c-6 6-6 12 0 18 6-6 6-12 0-18',
  mic: 'M9 5a3 3 0 1 1 6 0v7a3 3 0 0 1-6 0zM5 10v2a7 7 0 0 0 14 0v-2m-7 9v3',
  speaker: 'M4 9h4l5-4v14l-5-4H4z M16 9a5 5 0 0 1 0 6 M19 6a9 9 0 0 1 0 12',
  shield: 'M12 3 4 6v5c0 5 3 8 8 11 5-3 8-6 8-11V6z M8 12l3 3 5-6',
  alert: 'M12 3 2 20h20zM12 9v4m0 3v.2',
  link: 'M10 14l4-4 M8 11l-2 2a4 4 0 0 0 6 6l2-2 M16 13l2-2a4 4 0 0 0-6-6l-2 2',
  clock: 'M21 12a9 9 0 1 0-18 0 9 9 0 1 0 18 0 M12 7v5l3 2',
  trash: 'M3 6h18M9 6V3h6v3m4 0-1 14H6L5 6m5 4v6m4-6v6',
  edit: 'M5 15 16 4l4 4L9 19l-5 1z M13 7l4 4',
  external: 'M13 4h7v7m-1-6L9 15 M9 5H5v14h14v-5',
  book: 'M12 6Q6 3 3 5v14q4-2 9 1 5-3 9-1V5q-3-2-9 1v14',
  send: 'M4 5l17 7-17 7 4-7z M8 12h13',
  eye: 'M2 12Q12 -1 22 12 12 25 2 12 M15 12a3 3 0 1 0-6 0 3 3 0 1 0 6 0',
  info: 'M21 12a9 9 0 1 0-18 0 9 9 0 1 0 18 0M12 11v5m0-9v.4',
  spark: 'm10 3 2.5 6L19 12l-6.5 2.5L10 21l-2.5-6.5L2 12l5.5-3z M19 2v5m-2.5-2.5h5',
  inbox: 'M6 4h12l3 10v5H3v-5z M3 14h5l1 2h6l1-2h5',
  receipt: 'M5 3l2 1 3-1 2 1 2-1 3 1 2-1v18l-3-1-4 1-4-1-3 1z M9 8h6m-6 4h6m-6 4h4',
  folder: 'M3 5h7l3 3h8v11H3z',
  mute: 'M4 9h4l5-4v14l-5-4H4z M17 10l5 5m-5 0 5-5',
};
export const h = (text) =>
  String(text ?? '').replace(
    /[<>"'&]/g,
    (k) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[k],
  );
export const icon = (name, size = 18) =>
  `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="${paths[name] || paths.info}"/></svg>`;
export const btn = (act, text, ic = '', id = '', cls = '', label = '', extra = '') =>
  `<button type="button" class="${cls}" data-do="${act}" data-id="${h(id)}" ${label ? 'aria-label="' + h(label) + '" title="' + h(label) + '"' : ''} ${extra}>${ic ? icon(ic) : ''}${text ? h(text) : ''}</button>`;
export const opt = (key, label, value, disabled = false) =>
  `<option value="${h(key)}" ${value === key ? 'selected' : ''} ${disabled ? 'disabled' : ''}>${h(label)}</option>`;
export const pill = (text, cls = '') => `<span class="pill ${cls}">${h(text)}</span>`;
export const title = (name, desc, actions = '') =>
  `<div class="page-title"><div><h1>${h(name)}</h1><p>${h(desc)}</p></div>${actions}</div>`;
export const mini = (label, value) =>
  `<div class="mini"><strong>${h(value)}</strong><small>${h(label)}</small></div>`;
export const date = (at, full = false) =>
  at && Number.isFinite(Date.parse(at))
    ? new Date(at).toLocaleString('fr-FR', {
        day: 'numeric',
        month: 'short',
        ...(full ? { year: 'numeric' } : {}),
        hour: '2-digit',
        minute: '2-digit',
      })
    : 'Date inconnue';
export const hm = (t) => new Date(t).toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' });
export const number = (n) => (Number.isFinite(n) ? Number(n).toLocaleString('fr-FR') : '—');
export function warningLines(list) {
  return (
    list
      ?.filter(Boolean)
      .map((s) => `<div class="warning">${icon('info', 16)}<span>${h(s)}</span></div>`)
      .join('') || ''
  );
}
export const toggle = (key, name, hint, on, disabled = false) =>
  `<label class="row switch"><span><strong>${h(name)}</strong><small>${h(hint)}</small></span><input type="checkbox" role="switch" aria-label="${h(name)}" data-setting="${key}" ${on ? 'checked' : ''} ${disabled ? 'disabled' : ''}></label>`;
export const checkbox = (name, value, label, checked, desc = '', disabled = false) =>
  `<label class="check"><input type="checkbox" name="${name}" value="${h(value)}" ${checked ? 'checked' : ''} ${disabled ? 'disabled' : ''}><span>${h(label)}${desc ? '<small>' + h(desc) + '</small>' : ''}</span></label>`;
export const empty = (text, detail, action = '') =>
  `<div class="empty"><strong>${h(text)}</strong><p>${h(detail)}</p>${action}</div>`;
const kindNames = {
  service: 'Service actif',
  journal: 'Journal',
  state: 'État',
  next: 'Suite',
  document: 'Source indexée',
  note: 'Note partagée',
  commit: 'Git',
  session: 'Session',
  release: 'GitHub',
  issue: 'GitHub',
  event: 'Agenda',
  mail: 'Courrier',
};
export function link(url, label) {
  try {
    const u = new URL(url);
    if (u.protocol === 'https:' && !u.username && !u.password)
      return `<a href="${h(u.href)}" target="_blank" rel="noopener noreferrer" referrerpolicy="no-referrer">${h(label || u.hostname)} ${icon('external', 14)}</a>`;
  } catch {}
  return '';
}
export function proofs(refs, demo = false) {
  return (refs || [])
    .map(
      (x, i) => `<section class="proof">
    <div class="proofhead"><b>${i + 1}</b><span>${h(x.project)} · ${h(kindNames[x.kind] || x.kind)}</span>${x.localOnly ? pill('Sur ce PC') : ''}</div>
    <strong>${h(x.title)}</strong><p>${h(x.text || 'Le contenu de cette session n’est pas disponible.')}</p>
    <small>${h([x.origin, x.indexed ? 'Date d’indexation' : '', date(x.at, true)].filter(Boolean).join(' · '))}</small>
    ${
      x.url
        ? link(x.url, 'Ouvrir la source')
        : !demo && x.key.startsWith('p:') && (x.kind !== 'session' || x.locator)
          ? btn(
              'locate',
              x.kind === 'session' ? 'Retrouver le fil' : 'Retrouver le projet',
              'external',
              x.id,
              'quiet small',
              '',
              'data-version="' + h(x.version) + '"',
            )
          : ''
    }
  </section>`,
    )
    .join('');
}
export function bulletin(x, hero = false) {
  const severe = x.kind === 'watch' ? x.problem : x.kind !== 'due' && x.priority >= 85;
  return `<article class="signal ${hero ? 'spotlight' : ''} ${severe ? 'urgent' : ''}">
    <div class="overline"><span class="signal-icon">${icon(severe ? 'alert' : 'spark', 16)}</span>${h(x.project)}<i></i><time>${h(date(x.at))}</time></div>
    <h2>${h(x.title)}</h2><p>${h(x.reason)}</p><p class="next">${icon('right')}<span>${h(x.next)}</span></p>
    <div class="actions">
      ${x.refs?.length ? btn('evidence', 'Voir les preuves', 'book', x.id, 'secondary') : ''}
      ${x.scope.length && x.refs?.length ? btn('discuss', 'En discuter', 'chat', x.id, 'quiet') : ''}
      ${btn('later', 'Dans 1 h', 'clock', x.id, 'quiet')}
      ${btn('dismiss', x.task ? 'Terminé' : 'Écarter', 'check', x.id, 'quiet')}
    </div></article>`;
}
export function answerBody(m) {
  // Aucun HTML du modèle ne devient du contenu actif. Les liens externes
  // sont fournis séparément par le serveur.
  return h(m.text).replace(/\*\*([^*\n]{1,160})\*\*/g, '<strong>$1</strong>');
}
export function bubble(m, models, demo) {
  const tag = models[m.model]?.name || 'Dot';
  const actions = [
    m.web && m.steps?.length ? btn('briefWeb', 'En parler à Dot', 'send', m.id, 'quiet small') : '',
    m.refs?.length
      ? btn('evidence', m.refs.length + ' preuve' + (m.refs.length > 1 ? 's' : ''), 'book', m.id, 'quiet small')
      : '',
    btn('saveQuote', '', 'memory', m.id, 'iconbtn', 'Mémoriser un extrait'),
    btn('copy', '', 'copy', m.id, 'iconbtn', 'Copier la réponse'),
    demo ? '' : btn('speak', '', 'speaker', m.id, 'iconbtn', 'Lire sur le PC'),
    m.model !== 'local' ? btn('cost', '', 'receipt', m.id, 'iconbtn', 'Voir la consommation') : '',
  ].join('');
  return `<article class="exchange">
    <div class="question">${h(m.question)}</div>
    <div class="answer"><div class="byline"><img src="/icon.svg" width="23" height="23" alt=""><b>Dot</b><span>${h(tag)}</span>${m.web ? pill('Web') : ''}<time>${hm(m.at)}</time></div>
    <div class="body">${answerBody(m)}</div>
    ${warningLines(m.warnings)}
    ${m.steps?.length ? `<details><summary>${m.steps.length === 1 ? 'Une étape Web observée' : m.steps.length + ' étapes Web observées'}</summary>${m.steps.map((w) => '<p>' + h(w.query || w.action) + ' ' + link(w.url) + '</p>').join('')}</details>` : ''}
    ${m.links?.map((l) => `<div class="web-link">${link(l.url, l.title)}<small>${l.origin === 'opened' ? 'Ouverture observée' : 'Lien cité'}</small></div>`).join('') || ''}
    <div class="actions msgactions">${actions}<small>${m.model === 'local' ? 'Sans appel IA' : (m.usage?.total != null ? number(m.usage.total) + ' jetons' : 'Jetons inconnus') + ' · ' + ((m.elapsed || 0) / 1000).toFixed(1) + ' s'}</small></div>
    </div></article>`;
}
