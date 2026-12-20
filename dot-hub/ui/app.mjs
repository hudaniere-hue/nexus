import { h, icon, btn, opt, checkbox, proofs, date, hm, empty, bubble } from './components.mjs';
import { views, side, header, splash, compose, focus, sources, memory, settings } from './panels.mjs';
import * as forms from './forms.mjs';
import { ask } from './consent.mjs';
import { dictation, measureMic, stopMicTest, playSpeech, releaseAudio, speechChunks } from './voice.mjs';

const $ = (sel) => document.querySelector(sel);
const $$ = (sel) => Array.from(document.querySelectorAll(sel));
const modal = $('#modal');
const embedded = window.parent !== window;
let cockpitOrigin = '';
const token = location.hash.slice(1) || sessionStorage.getItem('dot-session');
if (location.hash) {
  history.replaceState(null, '', location.pathname);
  sessionStorage.setItem('dot-session', token);
}
let s,
  chat,
  view = 'chat',
  web = false,
  deep = false,
  busy = false,
  running = false,
  offline = false,
  working = false;
let draft = '',
  anchor = '',
  preview = null,
  cache = [],
  edit = null,
  memoryItem = null,
  memoryQuote = '',
  taskItem = null;
let toastTimer, busyTimer, updateTimer, codeTimer;
let speaking = false,
  recording = false,
  desktopAlert = null,
  checkingAlert = false,
  spoken = null;
const renderers = { focus, sources, memory, settings };
const current = () => chat?.id;
const entry = (id) => chat.messages.find((m) => m.id === id);
const signalById = (id) => s.observation.proposals.find((p) => p.id === id);
const grant = (k) => s.config.grants.find((g) => g.key === k);
const actionsOK = () => !s.config.paused;
const storageKey = 'dot-active';
function show(text) {
  if (modal.open && $('#modalError')) {
    $('#modalError').textContent = text;
    return;
  }
  clearTimeout(toastTimer);
  const el = $('#toast');
  el.hidden = false;
  el.textContent = text;
  toastTimer = setTimeout(() => {
    el.hidden = true;
  }, 5500);
}
function close() {
  stopMicTest();
  preview = null;
  spoken = null;
  clearTimeout(codeTimer);
  modal.close();
  modal.replaceChildren();
}
function dialog(title, content) {
  modal.innerHTML = forms.wrapper(title, content);
  if (!modal.open) modal.showModal();
  modal.scrollTop = 0;
  $('.dialog-content').scrollTop = 0;
  $('.dialog-content textarea, .dialog-content input:not([type="checkbox"])')?.focus();
}
async function api(action, body = {}) {
  const res = await fetch('/api/' + action, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-Dot-Session': token || '',
      ...(action === 'confirm' ? { 'X-Dot-Confirm': 'once' } : {}),
    },
    body: JSON.stringify(body),
    cache: 'no-store',
    redirect: 'error',
  });
  const data = await res.json();
  if (!res.ok) throw Error(data.error || 'Demande refusée.');
  return data;
}
function menu(on) {
  const open = on ?? !$('#layout').classList.contains('menu');
  $('#layout').classList.toggle('menu', open);
  $('#veil').hidden = !open;
}
function resize() {
  const t = $('#question');
  if (!t) return;
  t.style.height = 'auto';
  t.style.height = Math.min(170, Math.max(58, t.scrollHeight)) + 'px';
}
function activity(text) {
  const box = $('#activity');
  if (!box) return;
  box.innerHTML = text
    ? `<div class="working"><span class="pulse"></span>${h(text)}${btn('stop', 'Arrêter', 'stop', '', 'quiet small')}</div>`
    : '';
  const sub = $('#submit');
  if (sub) sub.disabled = !!text || s.config.paused;
}
function heading() {
  $('#rail').innerHTML = side(s, view, chat);
  $('#head').innerHTML = header(s, view, chat);
  const signal = s.observation.notice;
  const last = chat.messages.at(-1);
  $('#banner').innerHTML = s.config.paused
    ? '<div class="banner">Dot est en pause. Les lectures et les demandes sont suspendues.</div>'
    : view === 'chat' && chat.messages.length && signal && signal.id !== last.signal
      ? `<button class="banner" data-do="nav" data-id="focus">${icon('focus')} ${h(signal.project)} · ${h(signal.title)} ${icon('right', 15)}</button>`
      : '';
}
function draw({ bottom = false, preserve = false } = {}) {
  if (!s || !chat) return;
  const y = $('#scroll').scrollTop;
  const active = $('#question') === document.activeElement;
  heading();
  $('#workspace').classList.toggle('conversation', view === 'chat');
  $('#content').className = view === 'chat' ? (chat.messages.length ? 'messages' : 'landing') : 'page';
  $('#content').innerHTML =
    view === 'chat'
      ? chat.messages.length
        ? chat.messages.map((m) => bubble(m, s.models, s.demo)).join('')
        : splash(s, chat)
      : renderers[view](s);
  $('#compose').innerHTML = view === 'chat' ? compose(s, chat, web, deep) : '';
  if (view === 'chat') {
    $('#question').value = draft;
    resize();
    if (active) $('#question').focus({ preventScroll: true });
  }
  $('#scroll').scrollTop = bottom && chat.messages.length ? $('#scroll').scrollHeight : preserve ? y : 0;
}
async function load(id = current(), opt = {}) {
  s = await api('state');
  const chosen = s.chats.find((x) => x.id === id) || s.chats[0];
  const next = await api('chatRead', { chat: chosen.id });
  if (chat?.id !== next.id) {
    draft = '';
    anchor = '';
    web = false;
    deep = false;
  }
  chat = next;
  sessionStorage.setItem(storageKey, chat.id);
  if (!s.config.web || s.models[chat.model].family !== 'codex') web = false;
  draw(opt);
}
function clearAlert() {
  desktopAlert?.close();
  desktopAlert = null;
}
async function requestAlert() {
  if (!('Notification' in window) || typeof Notification.requestPermission !== 'function')
    throw Error('Ce navigateur ne permet pas les alertes de bureau.');
  const result =
    Notification.permission === 'default' ? await Notification.requestPermission() : Notification.permission;
  if (result !== 'granted')
    throw Error('Accès aux notifications refusé. Les suggestions restent disponibles dans Dot.');
}
async function checkAlert() {
  if (
    !document.hidden ||
    checkingAlert ||
    offline ||
    !s?.config.desktop ||
    window.Notification?.permission !== 'granted'
  )
    return;
  checkingAlert = true;
  try {
    const r = await api('attention');
    if (!r.active) {
      clearAlert();
      return;
    }
    if (!r.category || !document.hidden || offline) return;
    const body = {
      reminder: 'Un rappel est arrivé à échéance.',
      watch: 'Un suivi demandé a changé.',
      notice: 'Un point mérite ton attention.',
    }[r.category];
    if (!body) return;
    clearAlert();
    const item = (desktopAlert = new Notification('Dot', {
      body,
      silent: true,
      tag: 'dot-v6',
      requireInteraction: false,
    }));
    item.onclick = () => {
      window.focus();
      clearAlert();
      view = 'focus';
      load(current()).catch(() => {});
    };
    item.onclose = () => {
      if (desktopAlert === item) desktopAlert = null;
    };
  } finally {
    checkingAlert = false;
  }
}
async function poll() {
  if (offline || !s) return;
  if (document.hidden) return checkAlert();
  if (working || modal.open || busy || running || recording) return;
  const stamp = JSON.stringify([
    s.revision,
    s.observation.notice?.id,
    s.observation.proposals.length,
    s.activity,
  ]);
  const next = await api('state');
  if (busy || working || modal.open || recording) return;
  const nextStamp = JSON.stringify([
    next.revision,
    next.observation.notice?.id,
    next.observation.proposals.length,
    next.activity,
  ]);
  if (stamp !== nextStamp) {
    if (view === 'memory' && $('#filterMem')?.value && !next.config.paused) return;
    await load(current(), { preserve: true });
    if (next.activity) activity(next.activity);
  }
}
function go(next) {
  menu(false);
  if (!views[next]) return;
  if (recording || speaking) resetVoice();
  view = next;
  draw({ bottom: next === 'chat' });
}
function resetVoice() {
  releaseAudio();
  speaking = false;
  recording = false;
  spoken = null;
}
function writeDraft(text) {
  const target = $('#question');
  if (!target || !text) return;
  const full = (draft + ' ' + text).trim();
  anchor = '';
  draft = full.slice(0, 3400);
  target.value = draft;
  resize();
  target.focus();
  show(
    full.length > 3400
      ? 'La dictée a été raccourcie à 3 400 caractères. Relis le brouillon.'
      : 'Relis la dictée avant d’envoyer.',
  );
}
async function navigation(id) {
  resetVoice();
  menu(false);
  close();
  view = 'chat';
  await load(id, { bottom: true });
}
async function openScope(scope, model = 'local', effort = 'low') {
  const same = (loc) => scope.length === loc.scope.length && scope.every((k) => loc.scope.includes(k));
  const existing = s.chats.find((c) => same(c) && !c.count && c.model === model && c.effort === effort);
  const result = existing || (await api('chat', { scope, model, effort }));
  await navigation(existing?.id || result.chat);
}
async function mutate(op, data = {}, message = '') {
  await api(op, data);
  close();
  await load(current(), { preserve: true });
  if (message) show(message);
}
async function withBusy(text, fn) {
  if (busy) throw Error('Opération en cours.');
  busy = true;
  const location = $('#modalError');
  if (modal.open && location) location.textContent = text;
  else if (view === 'chat') activity(text);
  else show(text);
  busyTimer = setInterval(async () => {
    try {
      const state = await api('state');
      if (busy && state.activity && view === 'chat' && !modal.open) activity(state.activity);
    } catch {}
  }, 1700);
  try {
    return await fn();
  } finally {
    clearInterval(busyTimer);
    busy = false;
    activity('');
    if (location && location.textContent === text) location.textContent = '';
  }
}
async function submit({ question = draft, transfer = false, local = false, lean = false } = {}) {
  if (!question.trim()) {
    $('#question')?.focus();
    return;
  }
  if (recording) throw Error('Termine la dictée avant l’envoi.');
  const result = await withBusy('Recherche des éléments utiles', () =>
    api('send', {
      chat: chat.id,
      question,
      web: !transfer && !local && web,
      deep,
      transfer,
      local,
      memory: !lean,
      history: !lean,
      anchor: (!transfer && anchor) || undefined,
    }),
  );
  if (result.inboxKind) return presentInbox(result.inboxKind);
  if (result.preview) {
    preview = result.preview;
    dialog(transfer ? 'Bilan à transmettre' : 'Vérifie cet envoi', forms.previewForm(preview));
    return;
  }
  draft = '';
  anchor = '';
  web = false;
  deep = false;
  await navigation(result.chat);
}
async function presentInbox(kind = '') {
  const modes = await withBusy('Vérification des droits NEXUS', () => api('inboxModes'));
  const choices = ['agenda', 'courrier'].filter((k) => (!kind || k === kind) && modes[k]);
  dialog(
    'Lecture ponctuelle sur ce PC',
    choices.length
      ? '<p>Seuls les titres, les dates et les expéditeurs apparaîtront ici. Aucun contenu ne sera conservé par Dot V6, envoyé à un modèle ou inclus dans la veille.</p>' +
          '<p>Pour Outlook classique, vérifie le compte par défaut dans l’application déjà ouverte avant de continuer.</p>' +
          '<div class="stack">' +
          choices
            .map((k) =>
              btn(
                'readInbox',
                (k === 'agenda' ? 'Voir l’agenda' : 'Voir les en-têtes') +
                  ' · ' +
                  (modes[k] === 'outlook' ? 'Outlook classique' : 'Fichiers V5'),
                k === 'agenda' ? 'calendar' : 'inbox',
                k + '|' + modes[k],
                'secondary',
              ),
            )
            .join('') +
          '</div>'
      : '<p>Lecture indisponible. Dot V5 est en pause ou la source est fermée dans NEXUS. Aucun compte n’a été consulté.</p>',
  );
}
function showInbox(info) {
  const agenda = info.kind === 'agenda';
  const lines = info.rows
    .map(
      (r) =>
        '<section class="proof"><small>' +
        h(r.allDay ? new Date(r.at).toLocaleDateString('fr-FR') : date(r.at, true)) +
        (r.unread ? ' · Non lu' : '') +
        '</small><strong>' +
        h(r.title) +
        '</strong>' +
        (r.from ? '<p>' + h(r.from) + '</p>' : '') +
        '</section>',
    )
    .join('');
  dialog(
    agenda ? 'Agenda NEXUS' : 'Courrier NEXUS',
    '<div id="ephemeralInbox"><p>Cette vue se ferme au changement d’onglet ou au bout de deux minutes.</p>' +
      (lines || '<p>Aucun élément disponible.</p>') +
      (info.ignored
        ? '<small>' +
          Number(info.ignored) +
          (info.ignored === 1 ? ' élément écarté.' : ' éléments écartés.') +
          '</small>'
        : '') +
      '</div>',
  );
  clearTimeout(codeTimer);
  codeTimer = setTimeout(() => {
    if ($('#ephemeralInbox')) close();
  }, 120000);
}
async function listSources(id) {
  const result = await withBusy('Lecture des sources disponibles', () => api('catalog'));
  cache = result.list;
  if (id) return sourceDialog(id);
  dialog('Relier une source', forms.catalog(s, result.list, result.warning));
}
function sourceDialog(id) {
  edit = cache.find((g) => g.key === id);
  if (!edit) throw Error('Cette source est indisponible ou protégée.');
  dialog('Autorisation de lecture', forms.sourceForm(edit, grant(id)));
}
function memoryDialog(item, text, key, quote = '') {
  memoryItem = item;
  memoryQuote = quote;
  dialog(
    item ? 'Modifier un souvenir' : 'Mémoriser',
    forms.memoryForm(s, { item, text, key, quote, scope: chat.scope }),
  );
}
function waitForCode(handoff) {
  dialog(
    'Bilan prêt',
    `<p>Garde Dot ouvert. Dans Dot Live, ouvre « Utiliser un bilan préparé dans Dot », saisis ce code puis vérifie ton accord avant d’ouvrir le terminal.</p>
    <div class="code">${h(handoff.code.slice(0, 4))} ${h(handoff.code.slice(4))}</div>
    <p>Une lecture avant ${hm(handoff.expires)}. Le code expire dans trois minutes. Aucun appel vocal n’a été lancé.</p>
    <div class="actions">${btn('revokeCode', 'Annuler le partage', 'close', '', 'secondary')}${btn('close', 'Compris', 'check', '', 'primary')}</div>`,
  );
  clearTimeout(codeTimer);
  codeTimer = setTimeout(() => {
    if (modal.open && $('.code')) close();
  }, 180000);
}

async function previewSelection(body) {
  const result = await api('briefSelection', { chat: chat.id, ...body });
  preview = result.preview;
  dialog('Bilan à transmettre', forms.previewForm(preview));
}
const googleLabels = {
  gmail: 'Gmail · expéditeur, objet, date et état de lecture de huit messages de la boîte de réception',
  calendar: 'Google Agenda · 30 événements maximum sur les sept prochains jours, calendrier principal',
  tasks: 'Google Tasks · 30 tâches ouvertes maximum dans la liste par défaut',
  drive: 'Google Drive · nom et date de modification des 20 fichiers récents, sans leur contenu',
};
async function act(type, id, el) {
  if (type === 'close') {
    if (preview) await api('discard', { token: preview.token });
    close();
    return;
  }
  if (type === 'menu') {
    menu();
    return;
  }
  if (type === 'nav') {
    close();
    go(id);
    return;
  }
  if (type === 'pause') {
    clearAlert();
    resetVoice();
    draft = '';
    anchor = '';
    web = false;
    deep = false;
    await mutate('pause', { value: !s.config.paused });
    return;
  }
  if (type === 'stop') {
    resetVoice();
    await api('stop');
    if ($('#googleWait')) close();
    activity('');
    return;
  }
  if (type === 'googleStatus') {
    const status = await withBusy('Vérification locale des connecteurs', () => api('googleStatus'));
    dialog(
      'Accès Google',
      `<div class="dialog-body">
      <h3>Profil Antigravity habituel</h3>
      <p>${h(status.plugins === null ? 'Catalogue indisponible.' : status.plugins.length ? 'Plugins reconnus et activés · ' + status.plugins.join(', ') : 'Aucun plugin Workspace reconnu.')}</p>
      <p>La présence d’un plugin ne confirme pas l’accès au compte. Vérifie les accès dans la conversation Antigravity choisie.</p>
      <h3>Lecteurs de Dot</h3>
      <p>${status.configured ? 'Fichier client OAuth présent. Droits à vérifier à la lecture.' : 'Client OAuth de bureau absent. Place son fichier dans .local/dot-hub/google-client.json sous les données NEXUS. Voir Configurer Dot, étape 7.'}</p>
      <p>${h(status.active.length ? 'Sessions locales non expirées · ' + status.active.join(', ') : 'Aucune session Google ouverte dans Dot.')}</p>
      <small>Aucun message, événement ou fichier Google consulté par ce diagnostic.</small></div>`,
    );
    return;
  }
  if (type === 'google') {
    dialog(
      'Lecture Google',
      `<div class="dialog-body"><h3>${h(googleLabels[id])}</h3>
      <p>Google demandera ton accord dans le navigateur à la première lecture. Vérifie le compte et les droits. L’accès en lecture au service est plus large que cet échantillon.</p>
      <p>Session en mémoire, une heure maximum. Sans import, sans veille ni envoi automatique au modèle. Pour changer de compte, déconnecte les services dans Sources.</p>
      <small>Prérequis sur ce PC · client OAuth de bureau dans data/.local/dot-hub/google-client.json.</small>
      <div class="actions">${btn('googleRead', 'Lire avec Google', 'check', id, 'primary')}${btn('close', 'Annuler', '', '', 'secondary')}</div></div>`,
    );
    return;
  }
  if (type === 'googleDisconnect') {
    await api('googleDisconnect');
    close();
    show('Accès Google oubliés sur ce PC. Codes de partage annulés.');
    return;
  }
  if (type === 'googleRead') {
    dialog(
      'Connexion à Google',
      `<div id="googleWait" class="dialog-body"><p>Vérifie la demande dans le navigateur. Tu peux interrompre cette lecture.</p>${btn('stop', 'Annuler', 'close', '', 'secondary')}</div>`,
    );
    const request = $('#googleWait');
    const info = await withBusy('Lecture en cours…', () => api('googleRead', { key: id, explicit: true }));
    if (!modal.open || !request.isConnected) return;
    const rows = info.rows.map((row, i) => checkbox('line', String(i), row, false, '')).join('');
    dialog(
      info.name,
      `<div id="ephemeralInbox">${
        rows
          ? forms.form(
              'googleSelection',
              `<p>Relevé partiel · ${h(date(info.at, true))}. Choisis jusqu’à huit lignes pour préparer un bilan vocal. Aucun envoi à cette étape.</p>
      <input type="hidden" name="snapshot" value="${h(info.id)}">${rows}`,
              'Relire ma sélection',
            )
          : '<p>Aucun élément dans ce relevé.</p>'
      }</div>`,
    );
    return;
  }
  if (type === 'briefWeb') return previewSelection({ source: 'web', id });
  if (type === 'revokeCode') {
    await mutate('revokeCode', {}, 'Partage annulé.');
    return;
  }
  if (type === 'shutdown') {
    if (await ask('Fermer la V6 et suspendre sa veille ? Les discussions temporaires seront perdues.')) {
      clearAlert();
      resetVoice();
      offline = true;
      clearInterval(updateTimer);
      await api('shutdown', { confirm: true });
      sessionStorage.removeItem('dot-session');
      document.body.innerHTML = '<div class="empty end">Dot V6 est fermé. Tu peux fermer cet onglet.</div>';
    }
    return;
  }
  if (busy && type !== 'revoke') throw Error('Attends la fin de la demande ou arrête-la.');
  if (type === 'openChat') return navigation(id);
  if (type === 'deleteChat') {
    if (await ask('Supprimer définitivement cette discussion de Dot ?'))
      await mutate('deleteChat', { chat: id, confirm: true });
    return;
  }
  if (type === 'forget') {
    if (await ask('Oublier ce souvenir ? Les conversations déjà enregistrées sont distinctes.'))
      await mutate('forgetMemory', { id });
    return;
  }
  if (type === 'revoke') {
    if (
      await ask(
        'Retirer cet accès et effacer ses données importées, les souvenirs, suivis et discussions qui lui sont associés ?',
      )
    )
      await mutate('revoke', { key: id, confirm: true }, 'Accès retiré et données associées supprimées.');
    return;
  }
  if (type === 'evidence') {
    const item = entry(id) || signalById(id);
    dialog('Preuves consultées', proofs(item?.refs, s.demo));
    return;
  }
  if (type === 'cost') {
    dialog('Ce que le modèle a utilisé', forms.costView(entry(id)));
    return;
  }
  if (type === 'copy') {
    await navigator.clipboard.writeText(entry(id).text);
    show('Réponse copiée.');
    return;
  }
  if (!actionsOK()) throw Error('Reprends Dot pour continuer.');
  switch (type) {
    case 'new':
      dialog('Nouvelle discussion', forms.scopes(s.config, []));
      break;
    case 'scope':
      dialog('Sources de la discussion', forms.scopes(s.config, chat.scope));
      break;
    case 'selectAll':
    case 'selectNone':
      $$('input[name=source]').forEach((x) => (x.checked = type === 'selectAll'));
      break;
    case 'useSource':
      await openScope([id]);
      break;
    case 'locate': {
      const data = await withBusy('Vérification du lien local', () =>
        api('locate', { ref: id, version: el.dataset.version }),
      );
      if (
        !/^http:\/\/(?:(?:127\.0\.0\.1|localhost):4771\/[\w-]+\/[\w-]+|127\.0\.0\.1:4242\/#\/(?:fils|projets|connaissances)\/[\w-]+)$/.test(
          data.url,
        )
      )
        throw Error('Adresse locale inconnue.');
      const link = document.createElement('a');
      link.textContent = data.label + ' ↗';
      link.target = '_blank';
      link.href = data.url;
      link.rel = 'noopener noreferrer';
      el.replaceWith(link);
      link.focus();
      return;
    }
    case 'inboxes':
      return presentInbox();
    case 'readInbox': {
      const [kind, mode] = id.split('|');
      const info = await withBusy('Consultation locale en cours', () =>
        api('inbox', { kind, mode, explicit: true }),
      );
      if (!document.hidden && modal.open) showInbox(info);
      break;
    }
    case 'addSource':
      return listSources();
    case 'editSource':
      return listSources(id);
    case 'chooseSource':
      return sourceDialog(id);
    case 'scan':
    case 'demoStep': {
      const data = await withBusy('Lecture des dernières preuves', () => api(type));
      await load(current(), { preserve: true });
      const notice = s.observation.proposals[0];
      if (type === 'demoStep' && chat.messages.length) go('focus');
      show(
        data.count +
          (data.count > 1 ? ' éléments consultés. ' : ' élément consulté. ') +
          (data.warnings.length
            ? 'Détails dans À suivre.'
            : notice
              ? notice.title + '.'
              : 'Aucun signal urgent.'),
      );
      break;
    }
    case 'local':
      return submit({ local: true });
    case 'sample':
      anchor = '';
      draft = id;
      $('#question').value = id;
      resize();
      $('#question').focus();
      break;
    case 'details':
      deep = !deep;
      draw({ preserve: true });
      show(deep ? 'Contexte approfondi activé pour la prochaine demande.' : 'Contexte court.');
      break;
    case 'web':
      if (s.demo) throw Error('La démo reste hors ligne.');
      if (!s.config.online || !s.config.web) {
        dialog(
          'Recherche Web désactivée',
          '<p>Active les modèles en ligne et le Web dans Réglages, puis sélectionne Luna, Sol ou Astra.</p>' +
            btn('nav', 'Voir mes réglages', 'settings', 'settings', 'primary'),
        );
        return;
      }
      if (s.models[chat.model].family !== 'codex') {
        if (
          !(await ask(
            'Ouvrir une discussion Web séparée avec Luna sur ton abonnement Codex ? Seul ton brouillon sera repris. Tu pourras le relire avant tout envoi.',
          ))
        )
          return;
        const text = draft;
        await openScope([], 'luna', 'low');
        draft = text;
        web = false;
      }
      anchor = '';
      web = !web;
      draw({ preserve: true });
      $('#question').focus();
      break;
    case 'lean': {
      if (!preview || preview.web || preview.type !== 'turn') return;
      await api('discard', { token: preview.token });
      close();
      return submit({ lean: true });
    }
    case 'copyBrief': {
      if (s.demo || preview?.type !== 'transfer') return;
      await navigator.clipboard.writeText(preview.text);
      if (embedded && cockpitOrigin) {
        const token = preview.token;
        close();
        void api('discard', { token }).catch(() => {});
        parent.postMessage({ type: 'dot-copied' }, cockpitOrigin);
        return;
      }
      show('Bilan copié. Colle-le dans la conversation Antigravity de ton choix.');
      return;
    }
    case 'approve': {
      const pending = preview;
      if (!pending) return;
      const token = pending.token;
      close();
      const result = await withBusy('Vérification du modèle et du quota', () =>
        api('confirm', { token, explicit: true }),
      );
      if (result.handoff) return waitForCode(result.handoff);
      draft = '';
      anchor = '';
      web = false;
      deep = false;
      await navigation(result.chat);
      break;
    }
    case 'later':
    case 'dismiss':
      await mutate('hide', { id, minutes: type === 'later' ? 60 : 0 });
      break;
    case 'discuss': {
      const x = signalById(id);
      await openScope(x.scope);
      anchor = x.id;
      draft = 'Que me conseilles-tu pour « ' + x.title + ' » et pourquoi ?';
      $('#question').value = draft;
      resize();
      $('#question').focus();
      break;
    }
    case 'watch':
      dialog('Configurer la veille', forms.watchForm(s));
      break;
    case 'addTask':
    case 'deferTask':
      taskItem = s.tasks.find((t) => t.id === id);
      dialog(taskItem ? 'Reporter' : 'Nouveau rappel', forms.reminderForm(taskItem));
      break;
    case 'removeTask':
      if (await ask('Supprimer ce suivi ?')) await mutate(type, { id });
      break;
    case 'remember':
      return memoryDialog(null, '', chat.scope.length === 1 ? chat.scope[0] : '');
    case 'saveQuote':
      return memoryDialog(null, entry(id).text.slice(0, 550), '', id);
    case 'editMemory':
      return memoryDialog(s.memories.find((m) => m.id === id));
    case 'import': {
      const agenda = id === 'agenda';
      edit = grant(id);
      dialog(
        'Importer sur le PC',
        forms.form(
          'importForm',
          `<p>${agenda ? 'Les événements des 35 prochains jours sont lus.' : 'Seuls la date, l’expéditeur et l’objet sont lus. Aucune pièce jointe ni aucun lien ne sont ouverts.'}</p><label class="field">Choisir les fichiers<input type="file" name="files" required multiple accept="${agenda ? '.ics' : '.eml'}"></label><p>Le nouvel import remplace le précédent et efface les discussions et souvenirs liés. Les fichiers d’origine restent intacts.</p>`,
          'Remplacer l’import',
        ),
      );
      break;
    }
    case 'quota': {
      const q = await withBusy('Lecture du forfait…', () => api('quota', { provider: id }));
      dialog('Quota ' + (id === 'codex' ? 'Codex' : 'Gemini'), forms.usageView(q));
      break;
    }
    case 'handoff': {
      if (!chat.scope.length) throw Error('Ouvre d’abord une discussion liée à un projet partageable.');
      return submit({
        question: 'Fais un bilan oral court. Cite les preuves et demande confirmation avant toute action.',
        transfer: true,
      });
    }
    case 'bridgeHelp':
      if (embedded) {
        dialog(
          'Utiliser Antigravity',
          '<p>Choisis un projet partageable, un résultat Web ou une sélection Google. Relis le bilan et clique sur « Copier et revenir à Dot ». Colle le texte dans la conversation avec Ctrl + V et vérifie-le avant envoi. Le presse-papiers relève de Windows.</p>',
        );
        break;
      }
      dialog(
        'Utiliser Antigravity à l’oral',
        '<p>Prépare un bilan depuis une discussion partageable, un résultat Web ou une sélection Google. Vérifie le texte et crée le code. Garde Dot ouvert et saisis le code dans Dot Live. Aucun plugin supplémentaire nécessaire.</p><p>Le texte est remis au client Antigravity à l’ouverture du terminal. Le micro nécessite un accord séparé. Le code est utilisable une fois pendant trois minutes.</p>' +
          btn('revokeCode', 'Annuler tout code actif', 'close', '', 'secondary'),
      );
      break;
    case 'testMic': {
      if (s.demo) throw Error('Le test du micro est réservé au mode PC.');
      dialog(
        'Signal du micro',
        '<p id="micMessage" role="status">Autorise le micro du navigateur, puis parle normalement.</p><progress id="micLevel" max="100" value="0" aria-label="Niveau du micro"></progress><p>Mesure locale de 3 secondes. Aucun son conservé ni envoyé.</p>' +
          btn('close', 'Arrêter le test', 'close', '', 'secondary'),
      );
      const label = $('#micMessage'),
        bar = $('#micLevel');
      const stop = bar.parentElement.querySelector('[data-do="close"]');
      let last;
      try {
        label.textContent = await measureMic((level, left) => {
          bar.value = level;
          if (last !== left) label.textContent = 'Parle normalement · ' + left + ' s';
          last = left;
        });
      } catch (e) {
        label.textContent = e.message;
      }
      bar.hidden = true;
      if (stop) stop.textContent = 'Fermer';
      return;
    }
    case 'vocabulary':
      return dialog('Vocabulaire de dictée', forms.vocabularyForm(s));
    case 'testWords': {
      const data = new FormData($('#vocabularyForm'));
      const sample = String(data.get('sample') || '').trim();
      if (!sample) throw Error('Écris une phrase à essayer sans microphone.');
      const result = await api('vocabulary', { text: data.get('terms'), sample });
      const box = $('#dictationPreview');
      box.hidden = false;
      box.textContent = result.suggestion || 'Aucune variante dans cette phrase.';
      break;
    }
    case 'dictated': {
      const copy = spoken;
      if (!copy) return;
      close();
      writeDraft(id === 'corrected' ? copy.suggestion : copy.text);
      break;
    }
    case 'mic':
      if (recording) {
        await dictation.finish();
        return;
      }
      if (speaking) resetVoice();
      if (!(await api('voiceStatus')).ready)
        throw Error('Voix NEXUS en pause ou indisponible. Le micro reste fermé.');
      recording = true;
      el.classList.add('recording');
      el.setAttribute('aria-label', 'Terminer la dictée');
      activity('Dictée sur le PC · rappuie sur le micro pour terminer');
      try {
        const pcm = await dictation.capture();
        if (pcm && recording) {
          const result = await withBusy('Transcription sur le PC', () =>
            api('voice', { explicit: true, op: 'listen', pcm }),
          );
          if (!recording || document.hidden) break;
          if (result.suggestion) {
            spoken = result;
            dialog('Relis la dictée', forms.correctionForm(result));
          } else if (result.text) writeDraft(result.text);
          else show('Aucune parole reconnue.');
        }
      } finally {
        recording = false;
        activity('');
        el.classList.remove('recording');
        el.setAttribute('aria-label', 'Dicter sur le PC');
      }
      break;
    case 'speak':
      if (speaking) {
        resetVoice();
        show('Lecture arrêtée.');
        return;
      }
      if (recording) throw Error('Termine la dictée avant la lecture.');
      {
        const session = (speaking = {});
        const { parts, truncated } = speechChunks(entry(id).text);
        try {
          for (const [index, text] of parts.entries()) {
            if (speaking !== session) break;
            const data = await withBusy('Préparation de la voix', () =>
              api('voice', { explicit: true, op: 'speak', text }),
            );
            if (speaking !== session) break;
            activity('Lecture sur ce PC · ' + (index + 1) + ' / ' + parts.length);
            await playSpeech(data.wav);
          }
          if (truncated && speaking === session)
            show('Fin de l’extrait. La réponse complète reste dans la discussion.');
        } finally {
          if (speaking === session) speaking = false;
          activity('');
        }
      }
      break;
  }
}
async function submitted(form) {
  const f = new FormData(form);
  if (form.id === 'googleSelection')
    return previewSelection({ source: 'google', id: f.get('snapshot'), indexes: f.getAll('line').map(Number) });
  if (form.id === 'messageForm') return submit();
  if (form.id === 'vocabularyForm') {
    return mutate('vocabulary', { text: f.get('terms'), confirm: true }, 'Vocabulaire enregistré sur ce PC.');
  }
  if (form.id === 'scopeForm') {
    const next = f.getAll('source');
    const oldDraft = draft;
    const existing = chat.scope.length === next.length && chat.scope.every((k) => next.includes(k));
    if (existing && !chat.messages.length) {
      close();
      go('chat');
      return;
    }
    await openScope(next, chat.model, chat.effort);
    if (oldDraft) {
      draft = oldDraft;
      $('#question').value = draft;
      resize();
    }
  } else if (form.id === 'sourceForm') {
    const b = {
      key: edit.key,
      binding: edit.binding,
      repo: f.get('repo'),
      share: f.has('share'),
      sessions: f.has('sessions'),
      docs: f.has('docs'),
      git: f.has('git'),
    };
    const old = grant(edit.key);
    if (
      old &&
      (['sessions', 'docs', 'git', 'share'].some((k) => old[k] && !b[k]) || (old.repo && old.repo !== b.repo))
    ) {
      if (
        !(await ask(
          'Ce changement supprime les données, suivis et discussions liés à cette source. Continuer ?',
        ))
      )
        return;
      b.confirm = true;
    }
    await mutate('grant', b, 'Accès enregistré.');
    if (view !== 'chat') go('sources');
    else if (!chat.scope.includes(b.key))
      dialog('Sources de la discussion', forms.scopes(s.config, [...chat.scope, b.key]));
  } else if (form.id === 'taskForm') {
    const due = new Date(f.get('due')).toISOString();
    await mutate(
      taskItem ? 'deferTask' : 'addTask',
      { title: f.get('title'), due, id: taskItem?.id },
      'Rappel enregistré sur ce PC.',
    );
  } else if (form.id === 'memoryForm') {
    await mutate(
      'remember',
      {
        text: f.get('text'),
        key: memoryItem?.key || f.get('key'),
        share: f.has('share'),
        id: memoryItem?.id,
        quote: memoryQuote,
        chat: chat.id,
      },
      'Souvenir enregistré sur le PC.',
    );
  } else if (form.id === 'watchForm') {
    await mutate(
      'watchMode',
      {
        mode: f.get('mode'),
        key: f.get('source'),
        budget: Number(f.get('limit')),
        confirm: f.has('approve'),
      },
      'Veille enregistrée.',
    );
  } else if (form.id === 'importForm') {
    const files = f.getAll('files');
    if (files.length > 24 || files.some((file) => file.size > 50000000))
      throw Error('Choisis au plus 24 fichiers de 50 Mo maximum.');
    const contents = [];
    for (const file of files) {
      if (edit.key === 'courrier') contents.push((await file.slice(0, 65536).text()).split(/\r?\n\r?\n/, 1)[0]);
      else {
        if (file.size > 800000) throw Error('Un calendrier dépasse 800 Ko.');
        contents.push(await file.text());
      }
    }
    const result = await api('import', { key: edit.key, files: contents, confirm: true });
    close();
    await load();
    show(
      result.count +
        (result.count > 1 ? ' éléments importés.' : ' élément importé.') +
        (result.ignored ? ' Éléments écartés · ' + result.ignored : ''),
    );
  }
}
function guarded(fn) {
  return async (...args) => {
    try {
      await fn(...args);
    } catch (e) {
      show(
        e.message === 'Failed to fetch'
          ? 'Dot ne répond pas. Rouvre le lanceur si nécessaire.'
          : e.message || 'Demande impossible.',
      );
    }
  };
}
document.addEventListener(
  'click',
  guarded(async (e) => {
    const el = e.target.closest('button[data-do]');
    if (!el || el.disabled) return;
    if (working && !['stop', 'pause', 'revoke', 'mic', 'speak', 'menu'].includes(el.dataset.do)) return;
    const interrupt = ['testMic', 'mic', 'speak', 'pause', 'stop', 'menu'].includes(el.dataset.do);
    if (!interrupt) working = true;
    try {
      await act(el.dataset.do, el.dataset.id, el);
    } finally {
      if (!interrupt) working = false;
    }
  }),
);
document.addEventListener(
  'submit',
  guarded(async (e) => {
    e.preventDefault();
    if (working || busy) return;
    working = true;
    try {
      await submitted(e.target);
    } finally {
      working = false;
    }
  }),
);
document.addEventListener('input', (e) => {
  if (e.target.id === 'question') {
    draft = e.target.value;
    anchor = '';
    resize();
  }
  if (e.target.id === 'filterMem')
    $$('[data-memory]').forEach((x) => {
      x.hidden = !x.textContent.toLowerCase().includes(e.target.value.toLowerCase());
    });
});
document.addEventListener(
  'change',
  guarded(async (e) => {
    const el = e.target;
    if (el.id === 'watch-mode') {
      $('#analysisOptions').hidden = ['local', 'off'].includes(el.value);
      return;
    }
    if (el.id === 'model' || el.id === 'effort') {
      if (busy) {
        draw({ preserve: true });
        return;
      }
      anchor = '';
      const model = $('#model').value;
      const effort = s.models[model].efforts.includes($('#effort')?.value) ? $('#effort').value : 'low';
      await mutate('select', { chat: chat.id, model, effort });
    }
    if (el.dataset.setting) {
      if (
        el.dataset.setting === 'keep' &&
        !el.checked &&
        !(await ask(
          'Supprimer maintenant toutes les discussions enregistrées et repasser en mode temporaire ?',
        ))
      ) {
        el.checked = true;
        return;
      }
      try {
        if (el.dataset.setting === 'desktop' && el.checked) await requestAlert();
        await mutate('settings', { key: el.dataset.setting, value: el.checked });
        if (!s.config.desktop || s.config.silence) clearAlert();
      } catch (err) {
        el.checked = !el.checked;
        throw err;
      }
    }
  }),
);
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && !modal.open) menu(false);
  if (e.key === 'Enter' && e.target.id === 'question' && !e.shiftKey && !e.isComposing) {
    e.preventDefault();
    if (!busy && !recording) $('#messageForm').requestSubmit();
  }
});
modal.addEventListener('cancel', (e) => {
  e.preventDefault();
  if ($('#googleWait')) void api('stop').catch(() => {});
  if (preview) api('discard', { token: preview.token }).catch(() => {});
  close();
});
window.addEventListener('pagehide', () => {
  clearAlert();
  resetVoice();
});
document.addEventListener('visibilitychange', () => {
  if (document.hidden && recording) {
    resetVoice();
    activity('');
  }
  if (document.hidden && $('#ephemeralInbox')) close();
  if (document.hidden) checkAlert().catch(() => {});
  else {
    clearAlert();
    poll().catch(() => {});
  }
});
try {
  await load(sessionStorage.getItem(storageKey), { bottom: true });
  if (embedded) {
    window.addEventListener(
      'message',
      guarded(async ({ source, origin, data }) => {
        if (source !== parent || !/^http:\/\/(?:127\.0\.0\.1|localhost):\d+$/.test(origin)) return;
        if (data?.type === 'dot-panel') cockpitOrigin = origin;
      }),
    );
    // Signal de disponibilité uniquement. Aucun identifiant ou extrait dans ce message.
    parent.postMessage({ type: 'dot-ready' }, '*');
  }
  updateTimer = setInterval(() => poll().catch(() => {}), 4500);
} catch (e) {
  $('#content').innerHTML = empty('Ouvre Dot depuis son lanceur', e.message || 'Session expirée.');
}
