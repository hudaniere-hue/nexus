import { clearLatency } from './latency.mjs';
import { escapeHtml as esc, bindMarkdownCopyButtons } from '../markdown.mjs';
import { ouvrirApercuPanel } from '../views/t3-apercu.mjs';
import { showAlert } from '../turn-watch.mjs';
import { voiceCall, addressed } from './voice.mjs';
import { registered, registerMobile } from './mobile.mjs';
import { commandIntent, proposalTitle } from './commands.mjs';
import {
  builder,
  readPlan,
  readReport,
  revision,
  review,
  report,
  plansCard,
  currentPlan,
  spokenPlan,
  voiceAllowed,
} from './missions.mjs';
import { digestRows, gauges, usagePage, measures, searchResults } from './insights.mjs';
import {
  icon,
  button,
  mini,
  orb,
  opts,
  modes,
  profiles,
  hands,
  model,
  nav,
  boardView,
  home,
  exchange,
  side,
  log,
} from './render.mjs';
import {
  taskForm,
  taskList,
  changeTask,
  memoryPage,
  settingsPage,
  profileForm,
  brainForm,
  period,
} from './forms.mjs';

let controller;
export function showDotView(full) {
  controller?.show(full);
}
export function initDot(ctx) {
  if (controller) return;
  const root = document.getElementById('dot-workspace');
  if (root) controller = mount(root, ctx);
}

async function request(path, body, signal) {
  const res = await fetch(
    '/api/dot/' + path,
    body
      ? {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            ...(path === 'astra' ? { 'X-Dot-Consent': 'interactive' } : {}),
          },
          body: JSON.stringify(body),
          signal,
        }
      : { signal },
  );
  const data = await res.json().catch(() => ({ error: 'Réponse illisible de NEXUS.' }));
  if (!res.ok || data.error) throw new Error(data.error || 'NEXUS ne répond plus.');
  return data;
}

function mount(root, { notify: appNotice, navigate, openT3, openThread }) {
  const $ = (selector) => root.querySelector(selector);
  const post = request;
  const client = crypto.randomUUID();
  let pendingVoiceConsent = '';
  function consentAstra(proposal, text, voiceId) {
    const dialog = $('.dn-dialog');
    if (dialog.open || !active() || (voiceId && voice.state().awaiting !== voiceId))
      return Promise.resolve('cancel');
    pendingVoiceConsent = voiceId;
    modal(
      'Demander un avis à Astra',
      `<div class="dn-stack"><p>Seule la question ci-dessous sera envoyée à GPT-6.3 Astra. Aucun historique, fichier ou journal ne sera joint.</p><p>Un appel sur ton quota ChatGPT · ${esc(effortsLabel(proposal.effort))} · profil ${esc(profiles[proposal.profile] || 'actuel')}.</p><p>Quota restant avant envoi · ${esc(String(proposal.left))} % · réserve ${esc(String(proposal.reserve))} %.</p><blockquote class="dn-review">${esc(text)}</blockquote><small>Accord valable une seule fois, pendant deux minutes.</small><div class="dn-row dn-wrap"><button type="button" class="dn-btn" autofocus data-decision="cancel">Annuler</button><button type="button" class="dn-btn dn-primary" data-decision="astra">Autoriser Astra</button></div></div>`,
    );
    return new Promise((resolve) => {
      let decision = 'cancel';
      const finish = () => {
        pendingVoiceConsent = '';
        clearTimeout(timer);
        dialog.removeEventListener('click', choose);
        resolve(decision);
      };
      const choose = (e) => {
        if (!e.isTrusted) return;
        const b = e.target.closest('[data-decision]');
        if (!b) return;
        decision = b.dataset.decision;
        dialog.close();
      };
      const timer = setTimeout(() => dialog.close(), (proposal.expiresIn - 10) * 1000);
      dialog.addEventListener('close', finish, { once: true });
      dialog.addEventListener('click', choose);
    });
  }
  let lastReport = null,
    boardRequest = 0,
    reportTicket = 0;
  let pendingPlan = null;
  async function loadBoard(waiting = false) {
    const stamp = ++boardRequest;
    const target = $('[data-board]');
    if (!target) return;
    target.setAttribute('aria-busy', 'true');
    try {
      const answer = await request(url('board') + (waiting ? '&waiting=1' : ''));
      if (stamp === boardRequest && target.isConnected && tab === 'board')
        target.innerHTML = boardView(answer);
    } catch (e) {
      if (stamp === boardRequest) target.textContent = e.message;
    } finally {
      if (stamp === boardRequest) target.removeAttribute('aria-busy');
    }
  }
  let flashTimer;
  const notify = (text, type = 'info') => {
    const box = $('.dn-flash');
    if (!box || root.hidden) return appNotice(text, type);
    box.textContent = text;
    box.hidden = false;
    box.dataset.type = type;
    clearTimeout(flashTimer);
    flashTimer = setTimeout(
      () => {
        box.hidden = true;
      },
      type === 'err' ? 5500 : 2400,
    );
  };
  const error = (text) => notify(text || 'Impossible de joindre Dot.', 'err');
  let full = false,
    panel = false,
    tab = 'chat',
    section = 'general',
    memorySection = 'notes',
    periodDays = 7,
    sampleRows = null,
    project = '',
    data,
    resources,
    stream,
    revRequest = 0;
  let initialized = false,
    busy = false,
    info = {},
    override = {},
    previous = [],
    lastEvent = '',
    lastPoll = 0,
    seenTab = '',
    track,
    refreshTimer,
    retryTimer;
  let initial = true,
    projectRequest = 0,
    resourceRequest = 0,
    folded = false,
    proposal = null,
    saving = false,
    changing = false;
  const drafts = new Map();
  const marker = 'nexus.dot.derniere-alerte';
  try {
    lastEvent = localStorage.getItem(marker) || '';
  } catch {}
  const badge = document.getElementById('dot-badge');
  const floating = document.createElement('div');
  floating.id = 'dn-float';
  floating.hidden = true;
  document.body.append(floating);
  let popout;
  const canFloat = !!window.documentPictureInPicture?.requestWindow;
  const active = () => full || panel;
  const viewport = window.visualViewport;
  const syncViewport = () => {
    const height = viewport?.height;
    const small = !!height && viewport.scale <= 1.05 && active() && window.innerWidth <= 820;
    document.body.classList.toggle(
      'dn-keyboard',
      small && height < 500 && root.contains(document.activeElement),
    );
    if (small) document.body.style.setProperty('--dn-screen', Math.round(height) + 'px');
    else document.body.style.removeProperty('--dn-screen');
  };
  viewport?.addEventListener('resize', syncViewport);
  root.addEventListener('focusin', syncViewport);
  root.addEventListener('focusout', () => requestAnimationFrame(syncViewport));
  const url = (kind) => kind + '?project=' + encodeURIComponent(project);
  const safe =
    (fn) =>
    (...args) =>
      Promise.resolve()
        .then(() => fn(...args))
        .catch((e) => error(e.message));
  const voice = voiceCall({
    post,
    name: () => data?.settings.name || 'Dot',
    changed: syncVoice,
    level: (v) => root.style.setProperty('--dn-level', String(v)),
    error,
    interrupt: (id) => post('stop', { id }).catch(() => {}),
    send: (text, id) => send(text, true, id),
  });
  function shell() {
    root.innerHTML = `<div class="dn-flash" role="status" hidden></div><header class="dn-header">
      <div class="dn-row dn-brand">${orb}<div><h2 data-name>Dot</h2><small data-route>Connexion…</small></div></div>
      <div class="dn-row dn-tools"><select data-project aria-label="Projet de la discussion"></select>
      ${mini('pause', 'Mettre Dot en pause', 'pause')}${mini('expand', 'Ouvrir en grand', 'expand', 'dn-drawer-only')}${mini('close', 'Fermer le panneau', 'close', 'dn-drawer-only')}</div>
    </header>
    <div class="dn-top"><nav aria-label="Espace de Dot"></nav><div class="dn-row" data-quick></div></div>
    <div class="dn-call" hidden></div>
    <div class="dn-layout">
      <div class="dn-center">
        <div class="dn-scroll" tabindex="0"><div class="dn-inner"></div></div>
        <div class="dn-bottom">
          <div class="dn-proposal" role="status" hidden></div>
          <div class="dn-hint" hidden></div>
          <form class="dn-composer" data-form="chat">
            <textarea name="text" rows="1" maxlength="6000" aria-label="Message pour Dot" placeholder="Écris à Dot…"></textarea>
            <div class="dn-row dn-compose-tools">
              <div class="dn-row dn-pack">
                <select data-mode aria-label="Mode de Dot" title="Mode permanent">${opts(modes, 'auto')}</select>
                ${mini('turn', 'Changer de modèle ou d’effort pour cette réponse', 'sparkle')}
                ${mini('thread', 'Joindre une référence NEXUS ou un échange T3', 'plus')}
              </div>
              <div class="dn-row dn-pack">${button('call', 'Appeler', 'phone', 'dn-phone')}
                <button class="dn-btn dn-primary dn-send" aria-label="Envoyer" title="Envoyer" type="submit">${icon('send')}</button>
                ${mini('stop', 'Arrêter la réponse', 'stop', 'dn-danger dn-stop')}</div>
            </div>
          </form>
          <div class="dn-caption"></div>
        </div>
      </div>
      <aside class="dn-side"></aside>
    </div>
    <dialog class="dn-dialog"><div class="dn-row"><h3></h3>${mini('dismiss', 'Fermer', 'close')}</div><div data-dialog></div></dialog>`;
    const dialog = $('.dn-dialog');
    dialog.addEventListener('close', () => {
      if (!dialog.open) {
        pendingPlan = null;
        dialog.querySelector('[data-dialog]').replaceChildren();
      }
    });
    initialized = true;
    syncVoice(voice.state());
  }

  function show(view) {
    if (view) panel = false;
    full = view;
    document.body.classList.toggle('in-dot', full);
    layout();
  }
  function layout() {
    syncViewport();
    root.hidden = !active();
    root.classList.toggle('dn-drawer', panel);
    for (const b of document.querySelectorAll('[data-dot-toggle]'))
      b.setAttribute('aria-expanded', String(panel));
    if (active()) {
      if (!initialized) shell();
      if (data) paint();
      reload()
        .then(() => {
          loadResources();
          loadInfo();
        })
        .catch(unavailable);
      connect();
    } else if (initialized) {
      $('.dn-dialog')?.close();
      if (!voice.state().live && !voice.state().opening) {
        stream?.close();
        stream = null;
      }
    }
    syncVoice(voice.state());
  }
  function unavailable(e) {
    if (data && !(e.message || '').includes('distant')) {
      error(e.message);
      return;
    }
    root.innerHTML = `<div class="dn-page"><h2>Mon assistant</h2><p>${esc(e.message)}</p>
      ${button('reconnect', 'Réessayer', 'rotate')} ${panel ? button('close', 'Fermer', 'close') : ''}</div>`;
    data = null;
    initialized = false;
    stream?.close();
    stream = null;
    if (voice.state().live) voice.hangup();
  }
  function connect() {
    if (stream) return;
    stream = new EventSource('/api/dot/' + url('stream'));
    stream.addEventListener('update', () => {
      clearTimeout(refreshTimer);
      refreshTimer = setTimeout(() => reload().catch(unavailable), 55);
    });
    stream.addEventListener('fault', (e) => error(JSON.parse(e.data)));
    stream.addEventListener('chunk', (e) => {
      const v = JSON.parse(e.data);
      const turn = data?.current;
      if (v.projectId !== project || v.id !== turn?.id) return;
      if (v.end <= turn.reply.length) return;
      if (v.end !== turn.reply.length + v.part.length) {
        scheduleReload();
        return;
      }
      turn.reply += v.part;
      voice.progress(turn);
      if (!active() || tab !== 'chat') return;
      const answer = $('[data-turn="' + turn.id + '"] [data-answer]');
      if (answer) {
        const stick = atEnd();
        answer.textContent = turn.reply;
        if (stick) down();
      }
    });
    stream.onerror = () => {
      if (stream?.readyState === EventSource.CLOSED) {
        stream = null;
        if (voice.state().live) voice.hangup();
        clearTimeout(retryTimer);
        retryTimer = setTimeout(() => {
          if (active()) layout();
        }, 15000);
      }
    };
  }
  function scheduleReload() {
    clearTimeout(refreshTimer);
    refreshTimer = setTimeout(() => reload().catch(unavailable), 90);
  }
  let pendingAnnouncement, announcementTimer;
  function offerAnnouncement() {
    clearTimeout(announcementTimer);
    if (!pendingAnnouncement) return;
    const call = voice.state();
    const s = data?.settings;
    const last = pendingAnnouncement;
    if (
      !call.live ||
      !s?.spokenEvents ||
      s.quietUntil > Date.now() ||
      s.paused ||
      !s.enabled ||
      ['gaming', 'night'].includes(data.rights.profile) ||
      resources?.game ||
      Date.now() - Date.parse(last.at) > 120000
    ) {
      pendingAnnouncement = null;
      return;
    }
    if (!call.canAnnounce) {
      announcementTimer = setTimeout(offerAnnouncement, 1500);
      return;
    }
    pendingAnnouncement = null;
    voice.speak(last.text);
  }
  function alertUser(last, name, quiet, spoken = false) {
    if (!last || last.id === lastEvent) return;
    let already = false;
    try {
      already = localStorage.getItem(marker) === last.id;
      localStorage.setItem(marker, last.id);
    } catch {}
    lastEvent = last.id;
    const here = active() && tab === 'chat' && !document.hidden && project === last.projectId;
    if (!here) {
      badge.hidden = false;
      badge.textContent = String(last.count || 1);
    }
    if (quiet || already || Date.now() - Date.parse(last.at) > 5 * 60000) return;
    if (!here) {
      if (document.hidden && !(registered() && data?.mobile?.pushEnabled))
        showAlert(name, last.text, () => navigate('dot'));
      else notify(last.text, 'info');
    }
    if (spoken && voice.state().live && !last.private) {
      pendingAnnouncement = last;
      clearTimeout(announcementTimer);
      announcementTimer = setTimeout(offerAnnouncement, 800);
    }
  }
  async function pollNotices() {
    if (active() || voice.state().live) return;
    const s = await request('status?known=' + encodeURIComponent(lastEvent)).catch(() => null);
    if (s?.notice && !active()) alertUser(s.notice, s.name, s.quiet);
  }
  async function reload() {
    const n = ++revRequest;
    const d = await request(url('state') + '&known=' + encodeURIComponent(lastEvent));
    if (n !== revRequest) return;
    const last = d.notice;
    const changedSettings =
      data &&
      (JSON.stringify(data.settings) !== JSON.stringify(d.settings) ||
        data.rights.profile !== d.rights.profile);
    data = d;
    if (tab === 'tasks' && project && !data.remote && $('[data-plans]'))
      $('[data-plans]').outerHTML = plansCard(d);
    const showing = $('[data-dialog] .dn-plan[data-id]:not(form)');
    const viewed = showing && d.plans?.find((p) => p.id === showing.dataset.id);
    if (
      viewed &&
      showing.dataset.stage !==
        viewed.status + viewed.index + (viewed.interimAt || '') + (viewed.interimApercu || '')
    ) {
      showing.outerHTML = report(viewed);
      $('[data-dialog] .dn-plan').dataset.stage =
        viewed.status + viewed.index + (viewed.interimAt || '') + (viewed.interimApercu || '');
    }
    if (!initialized && active()) shell();
    if (changedSettings || d.settings.paused || !d.settings.enabled) {
      lastReport = null;
      reportTicket++;
      if (tab === 'board') renderTab();
    }
    if (d.settings.paused || !d.settings.enabled) {
      if (voice.state().live || voice.state().opening) voice.hangup();
    }
    const call = voice.state();
    if (call.awaiting) {
      const t = d.current?.id === call.awaiting ? d.current : d.history.find((t) => t.id === call.awaiting);
      if (t) voice.received(t);
    }
    if (last && last.id !== lastEvent && !d.settings.paused && d.settings.enabled) {
      const quiet =
        d.settings.quietUntil > Date.now() ||
        ['gaming', 'night'].includes(d.rights.profile) ||
        resources?.game;
      if (initial || quiet) alertUser(last, d.settings.name, true);
      else {
        const known = lastEvent;
        request('status?known=' + encodeURIComponent(known))
          .then((s) => {
            if (s.notice && known === lastEvent && data?.settings.enabled && !data.settings.paused)
              alertUser(
                s.notice,
                s.name,
                s.quiet || data.settings.quietUntil > Date.now(),
                data.settings.spokenEvents,
              );
          })
          .catch(() => {});
      }
    }
    initial = false;
    if (active()) {
      paint();
      if (changedSettings) loadResources();
    }
  }
  async function loadInfo() {
    const n = ++projectRequest;
    if (!project || data?.remote) {
      info = {};
      return;
    }
    try {
      const value = await request(url('project'));
      if (n !== projectRequest) return;
      info = value;
      if (
        (tab === 'tasks' || (tab === 'settings' && section === 'rights')) &&
        !$('.dn-inner').contains(document.activeElement) &&
        !$('.dn-inner [data-edited]')
      )
        renderTab();
    } catch {
      info = {};
    }
  }
  async function loadResources(refresh = false) {
    if (!data || !active() || data.settings.paused || !data.settings.enabled) return;
    const n = ++resourceRequest;
    lastPoll = Date.now();
    try {
      const value = await request(url('resources') + (refresh ? '&refresh=1' : ''));
      if (n !== resourceRequest || !data || !initialized) return;
      resources = value;
      syncTop();
      if ($('[data-gauges]')) $('[data-gauges]').innerHTML = gauges(resources);
      if (refresh && tab === 'settings' && section === 'models') renderTab();
    } catch (e) {
      if (refresh) error(e.message);
    }
  }
  function paint() {
    if (!initialized || !data) return;
    syncTop();
    if (tab === 'chat' || tab === 'log' || seenTab !== tab) renderTab();
    else if (tab === 'tasks' && $('[data-task-list]')) $('[data-task-list]').innerHTML = taskList(data);
  }
  function syncTop() {
    const s = data.settings;
    const r = resources?.route,
      working = data.current;
    const disabled = s.paused || !s.enabled;
    root.dataset.color = s.color;
    root.classList.toggle('dn-busy', !!data.busy);
    $('[data-name]').textContent = s.name;
    $('[data-route]').textContent = !s.enabled
      ? 'Désactivé'
      : s.paused
        ? 'En pause'
        : working
          ? model(working.model) + ' · en cours'
          : r?.model
            ? model(r.model) +
              ' · ' +
              (r.provider === 'local' ? 'sur le PC' : r.provider === 'cpu' ? 'CPU' : 'ChatGPT')
            : r?.reason || 'Vérification…';
    if (data.remote || voice.state().live)
      $('[data-route]').textContent =
        (profiles[data.rights.profile] || 'Dot') + ' · ' + $('[data-route]').textContent;
    $('[data-project]').innerHTML = opts(
      Object.fromEntries([['', 'Discussion générale'], ...data.projects.map((p) => [p.id, p.name])]),
      project,
    );
    $('[data-project]').disabled = voice.state().live || voice.state().opening || busy || saving;
    $('.dn-top nav').innerHTML = nav(tab, data.remote);
    $('[data-quick]').innerHTML = data.remote
      ? ''
      : (['hybrid', 'auto', 'eco'].includes(s.mode) && !data.rights.localOnly
          ? button(
              'economy',
              s.mode === 'eco' ? 'Retour GPT' : 'Économie',
              '',
              s.mode === 'eco' ? 'dn-selected' : 'dn-text',
            )
          : '') + button('profile', profiles[data.rights.profile], 'clock', 'dn-text');
    const pause = $('[data-cmd="pause"]');
    pause.hidden = data.remote;
    pause.innerHTML = icon(disabled ? 'play' : 'pause');
    pause.title = disabled ? 'Réactiver Dot' : 'Pause et arrêt de toutes les missions de Dot';
    pause.setAttribute('aria-label', pause.title);
    $('select[data-mode]').value = s.mode;
    $('select[data-mode]').disabled = data.remote;
    $('[data-cmd="turn"]').hidden = data.remote;
    $('[data-cmd="thread"]').hidden = !project || data.remote;
    const text = $('.dn-composer textarea');
    text.placeholder = disabled ? 'Réactive ton assistant pour discuter.' : 'Écris à ' + s.name + '…';
    text.disabled = disabled;
    const sendButton = $('.dn-send');
    sendButton.hidden = !!data.busy;
    sendButton.disabled = disabled || busy;
    $('.dn-stop').hidden = !data.busy || !data.current;
    const phone = $('[data-cmd="call"]');
    phone.disabled = disabled || !data.voice;
    phone.title = !data.voice ? 'Moteur vocal non installé' : 'Appel vocal · traitement audio local';
    phone.hidden = voice.state().live || voice.state().opening;
    const hint = $('.dn-hint');
    const overrides = [
      override.mode === 'astra' ? 'Astra · sur accord' : modes[override.mode],
      effortsLabel(override.effort),
      override.threadId ? 'Extrait T3 joint' : '',
      override.referenceId ? 'Référence NEXUS · Local' : '',
    ].filter(Boolean);
    hint.hidden = !overrides.length;
    hint.innerHTML =
      esc(overrides.join(' · ')) + ' ' + mini('reset-turn', 'Enlever les options temporaires', 'close');
    const note = project && !data.rights.share ? 'Contexte du projet réservé au PC. ' : '';
    const nextLocal =
      data.rights.localOnly ||
      !!override.referenceId ||
      ['local', 'private', 'cpu'].includes(override.mode) ||
      (override.threadId && !data.rights.share);
    const nextCloud = ['cloud', 'power'].includes(override.mode);
    $('.dn-caption').textContent = disabled
      ? 'Réactive Dot avec le bouton ▶ en haut.'
      : data.busy && !data.current
        ? 'Dot travaille dans une autre discussion.'
        : note +
          (nextLocal
            ? 'Le prochain échange reste sur ce PC.'
            : nextCloud
              ? 'Prochaine question envoyée à ChatGPT.'
              : r && !r.provider
                ? r.reason
                : r?.provider === 'codex'
                  ? 'Texte envoyé à ChatGPT · ' + r.reason
                  : s.mode === 'eco'
                    ? 'Économie · réponse sur le PC. Les échanges ordinaires restent disponibles au retour de GPT.'
                    : s.mode === 'hybrid'
                      ? r?.private
                        ? 'Projet sans partage · réponse sur le PC.'
                        : 'Relais local · ' + (r?.reason || 'vérification en cours')
                      : s.mode === 'auto'
                        ? 'Auto · passage à GPT possible selon la carte et la question. Choisis Local pour rester sur ce PC.'
                        : 'Le son est traité sur le PC NEXUS.');
    $('.dn-side').innerHTML = side(data, resources);
    paintProposal();
  }
  function effortsLabel(v) {
    return (
      { low: 'Rapide', medium: 'Équilibré', high: 'Profond', xhigh: 'Très profond', max: 'Maximum' }[v] || ''
    );
  }
  function atEnd() {
    const pane = $('.dn-scroll');
    return !pane || pane.scrollHeight - pane.scrollTop - pane.clientHeight < 110;
  }
  function down() {
    const pane = $('.dn-scroll');
    if (pane) pane.scrollTop = pane.scrollHeight;
  }
  async function loadSamples() {
    if (data.remote || tab !== 'log') return;
    const days = periodDays;
    const { samples } = await request('samples?days=' + days).catch(() => ({ samples: [] }));
    if (tab !== 'log' || days !== periodDays || data?.remote) return;
    sampleRows = samples;
    if ($('[data-samples]')) $('[data-samples]').innerHTML = measures(samples);
  }
  function renderTab(seed) {
    const main = $('.dn-inner'),
      pane = $('.dn-scroll');
    if (!data || !main) return;
    const stick = atEnd() || seenTab !== tab || !main.firstChild;
    const pos = pane.scrollTop;
    $('.dn-bottom').hidden = tab !== 'chat';
    $('.dn-layout').classList.toggle('dn-no-side', tab !== 'chat');
    const name = data.settings.name;
    if (tab === 'chat') {
      if (!data.notice?.projectId || data.notice.projectId === project) badge.hidden = true;
      const list = [...previous, ...data.history].map((t) => (t.id === data.current?.id ? data.current : t));
      if (data.current?.projectId === project && !list.some((t) => t.id === data.current.id))
        list.push(data.current);
      const projectName = data.projects.find((p) => p.id === project)?.name;
      main.innerHTML = list.length
        ? `<div class="dn-transcript">${data.earlier && !folded ? button('earlier', 'Messages précédents', '', 'dn-text') : ''}${list.map((t) => exchange(t, name, data.remote)).join('')}</div>`
        : home(name, projectName, data.remote);
      if (lastReport && lastReport.project === project)
        main.insertAdjacentHTML('beforeend', boardView(lastReport, true));
      bindMarkdownCopyButtons(main);
      if (stick) down();
      else pane.scrollTop = pos;
    } else {
      if (tab === 'board') {
        main.innerHTML = '<div data-board aria-live="polite">Lecture de l’activité…</div>';
        loadBoard();
      }
      if (tab === 'settings')
        main.innerHTML = settingsPage(data, resources, section, project, info, voice.state());
      if (tab === 'tasks') {
        main.innerHTML = taskForm(data, project, info, seed);
        changeTask($('[data-form="task"]'), data, info);
      }
      if (tab === 'memory') main.innerHTML = memoryPage(data, project, seed, memorySection);
      if (tab === 'log') {
        main.innerHTML = log(data, data.remote ? '' : usagePage(data, periodDays, sampleRows));
        if (!sampleRows) loadSamples();
      }
      if ($('[data-form="voice"]')) audioDevices();
      if (seenTab !== tab || seed) pane.scrollTop = 0;
    }
    seenTab = tab;
  }
  async function audioDevices() {
    const forms = $('[data-form="voice"]')?.elements;
    if (!forms) return;
    const list = (await navigator.mediaDevices?.enumerateDevices().catch(() => [])) || [];
    for (const [k, v] of [
      ['mic', 'audioinput'],
      ['output', 'audiooutput'],
    ]) {
      const pref = voice.state().prefs[k];
      const choices = Object.fromEntries([
        ['', 'Par défaut'],
        ...list
          .filter((i) => i.kind === v && i.deviceId && i.deviceId !== 'default')
          .map((i, n) => [i.deviceId, i.label || 'Appareil ' + (n + 1)]),
      ]);
      forms[k].innerHTML = opts(choices, pref);
      if (k === 'output') forms[k].disabled = !window.AudioContext?.prototype?.setSinkId;
    }
  }
  function setTab(key, seed) {
    tab = key;
    if (tab === 'log') sampleRows = null;
    if (key === 'memory' && seed) memorySection = 'notes';
    $('.dn-dialog')?.close();
    if (!data) return;
    syncTop();
    renderTab(seed);
    $('.dn-scroll').scrollTop = key === 'chat' ? $('.dn-scroll').scrollHeight : 0;
  }
  function modal(title, html) {
    const dialog = $('.dn-dialog');
    dialog.querySelector('h3').textContent = title;
    $('[data-dialog]').innerHTML = html;
    dialog.showModal();
  }
  // La capture reste dans l’onglet initial. Cette fenêtre ne contient ni historique ni extrait de projet.
  async function popCall() {
    if (!voice.state().live || !canFloat) return;
    if (popout && !popout.closed) {
      popout.close();
      return;
    }
    const pip = await window.documentPictureInPicture.requestWindow({ width: 378, height: 148 });
    if (!voice.state().live) {
      pip.close();
      return;
    }
    popout = pip;
    const doc = pip.document;
    doc.title = data.settings.name + ' · Appel NEXUS';
    doc.documentElement.lang = 'fr';
    for (const link of document.querySelectorAll('link[rel="stylesheet"]')) {
      if (new URL(link.href).origin !== location.origin) continue;
      const style = doc.createElement('link');
      style.rel = 'stylesheet';
      style.href = link.href;
      doc.head.append(style);
    }
    doc.body.id = 'dn-call-window';
    doc.body.innerHTML = `<div class="dn-row">${orb}<b></b><span data-elapsed></span></div>
      <div class="dn-row dn-pack"><span class="dn-light"></span><span class="dn-phase" aria-live="polite"></span></div>
      <div class="dn-row dn-pack">${button('push', 'Parler', 'mic', 'dn-push')}
      ${mini('cut', 'Interrompre Dot', 'stop')}<span data-buttons class="dn-row dn-pack"></span></div>`;
    doc.body.addEventListener(
      'click',
      safe((e) => {
        const b = e.target.closest('[data-cmd]');
        if (b) return command(b.dataset.cmd, b);
      }),
    );
    bindPush(doc.body);
    voice.bindKeys(pip);
    pip.addEventListener('blur', () => voice.hold(false));
    pip.addEventListener(
      'pagehide',
      () => {
        if (popout === pip) {
          popout = null;
          voice.hold(false);
          syncVoice(voice.state());
        }
      },
      { once: true },
    );
    syncVoice(voice.state());
  }
  function syncVoice(v) {
    if (pendingVoiceConsent && v.awaiting !== pendingVoiceConsent) $('.dn-dialog')?.close();
    if (!v.live) {
      pendingAnnouncement = null;
      clearTimeout(announcementTimer);
    }
    if (document.body.classList.contains('dn-oncall') !== v.live) {
      document.body.classList.toggle('dn-oncall', v.live);
      window.dispatchEvent(new Event('nexus-dot-appel'));
    }
    if (!v.live && popout) {
      popout.close();
      popout = null;
    }
    if (!initialized) {
      floating.hidden = true;
      return;
    }
    const bar = $('.dn-call');
    const open = v.live || v.opening;
    floating.hidden = !open || active() || !!popout;
    bar.hidden = !open;
    root.classList.toggle('dn-online', open);
    $('[data-cmd="call"]').hidden = open;
    const projectSelect = $('[data-project]');
    projectSelect.disabled = open || busy || saving;
    if (!open) {
      if (!active()) {
        stream?.close();
        stream = null;
      }
      clearInterval(track);
      bar.innerHTML = '';
      floating.innerHTML = '';
      return;
    }
    const common = `<span class="dn-light ${v.muted ? 'is-muted' : ''}"></span><span class="dn-phase" aria-live="polite"></span><span data-elapsed></span>`;
    const actions =
      mini(
        'mute',
        v.muted ? 'Réactiver le micro' : 'Couper le micro',
        v.muted ? 'mute' : 'mic',
        v.muted ? 'dn-danger' : '',
      ) + mini('end', 'Raccrocher', 'end', 'dn-hang');
    if (bar.dataset.listenMode !== v.prefs.mode || !bar.firstChild) {
      bar.dataset.listenMode = v.prefs.mode;
      bar.innerHTML = `${v.prefs.mode === 'test' ? '<output class="dn-dictation" aria-live="polite"></output>' : `<div class="dn-shortcuts">${button('brief', 'Point', '', 'dn-text')}${button('waiting-quick', 'Qui attend ?', '', 'dn-text')}${button('deeper', 'Précise', '', 'dn-text')}</div>`}
        <div class="dn-row dn-pack">${common}</div><div class="dn-row dn-pack">
        <select data-listen aria-label="Mode d’écoute">${opts(hands, v.prefs.mode)}</select>
        ${v.prefs.mode === 'push' ? button('push', 'Parler', 'mic', 'dn-push') : ''}
        ${canFloat ? mini('pop', 'Garder une petite fenêtre d’appel au premier plan', 'expand') : ''}
        ${mini('cut', 'Interrompre Dot', 'stop')}<span data-buttons class="dn-row dn-pack"></span></div>`;
    }
    const dictation = bar.querySelector('.dn-dictation');
    if (dictation) dictation.textContent = v.heard || 'Dis une phrase pour voir la transcription.';
    bar.querySelector('[data-buttons]').innerHTML = actions;
    bar.querySelector('.dn-light').classList.toggle('is-muted', v.muted);
    bar.querySelector('.dn-phase').textContent = v.phase;
    if ($('.dn-push')) $('.dn-push').classList.toggle('dn-selected', v.holding);
    floating.innerHTML = mini('open', 'Afficher l’appel', 'expand') + common + actions;
    floating.querySelector('.dn-phase').textContent = v.phase;
    const pop = $('[data-cmd="pop"]');
    if (pop) {
      pop.hidden = !v.live;
      pop.setAttribute('aria-pressed', String(!!popout));
    }
    if (popout && !popout.closed) {
      const doc = popout.document;
      doc.documentElement.dataset.theme = document.documentElement.dataset.theme;
      doc.querySelector('b').textContent = data?.settings.name || 'Dot';
      doc.querySelector('.dn-phase').textContent = v.phase;
      doc.querySelector('.dn-light').classList.toggle('is-muted', v.muted);
      doc.querySelector('[data-buttons]').innerHTML = actions;
      const push = doc.querySelector('.dn-push');
      push.hidden = v.prefs.mode !== 'push';
      push.classList.toggle('dn-selected', v.holding);
    }
    const elapsed = () => {
      const s = Math.floor((Date.now() - (v.live ? v.begin : Date.now())) / 1000);
      const text = Math.floor(s / 60) + ':' + String(s % 60).padStart(2, '0');
      for (const n of document.querySelectorAll('[data-elapsed]')) n.textContent = text;
      if (popout && !popout.closed) popout.document.querySelector('[data-elapsed]').textContent = text;
    };
    clearInterval(track);
    elapsed();
    track = setInterval(() => {
      if (voice.state().live) elapsed();
      else clearInterval(track);
    }, 1000);
  }
  async function patch(patch) {
    if (changing) throw new Error('Un réglage est en cours d’enregistrement.');
    changing = true;
    try {
      await post('settings', { patch });
      resources = null;
      resourceRequest++;
      await reload();
      loadResources();
      notify('Réglages enregistrés.', 'ok');
    } finally {
      changing = false;
      if (data && initialized) syncTop();
    }
  }
  function paintProposal() {
    const box = $('.dn-proposal');
    box.hidden = !proposal;
    if (!proposal) {
      box.innerHTML = '';
      return;
    }
    box.innerHTML = `<div><b>${esc(proposalTitle(proposal))}</b>
      <p>${esc(proposal.text || 'Précise le texte et la date.')}</p></div>
      <div class="dn-row dn-wrap dn-pack">
      ${proposal.review ? '' : button('confirm-proposal', 'Confirmer', 'check', 'dn-primary')}
      ${button('edit-proposal', proposal.review ? 'Compléter' : 'Modifier', '', 'dn-text')}
      ${button('cancel-proposal', 'Annuler', '', 'dn-text')}</div>`;
  }
  async function confirmProposal(action) {
    const p = proposal;
    if (!p || p.review || (Date.now() - p.created > 120000 && action))
      return 'Aucune proposition récente à confirmer. Vérifie la discussion.';
    if (action && action !== (p.type === 'memory' ? 'souvenir' : 'rappel'))
      return 'Le type de demande ne correspond pas.';
    if (saving) return 'Enregistrement en cours.';
    saving = true;
    try {
      const memory = p.type === 'memory';
      const result = await post(memory ? 'memory' : 'task', { ...p, projectId: project });
      if (proposal === p) proposal = null;
      await reload();
      const feedback = memory
        ? 'Souvenir enregistré sur ce PC.'
        : result.duplicate
          ? 'Ce rappel existe déjà.'
          : 'Rappel enregistré.';
      notify(feedback, 'ok');
      return feedback;
    } finally {
      saving = false;
      if (initialized && data) syncTop();
    }
  }
  async function openBuilder(seed = {}) {
    const target = project;
    if (!target || data.remote || data.rights.level < 2 || data.rights.confidential)
      throw new Error('Choisis un projet non confidentiel avec le niveau Avis ou supérieur.');
    let options = {};
    if (data.settings.projects?.[project]?.t3 && data.rights.level === 4 && data.rights.share) {
      options = await request(url('coordination')).catch((e) => ({ note: e.message }));
    } else if (seed.reuse)
      options.note =
        'Pour reprendre un fil, autorise T3 au niveau Enchaînement dans les réglages de ce projet.';
    if (project !== target) return;
    pendingPlan = null;
    modal('Répartir une mission', builder(data, project, options, seed));
  }
  async function designPlan(input, form, op = 'design') {
    const btn = form?.querySelector('[type=submit]');
    if (btn) {
      btn.disabled = true;
      btn.textContent = 'Préparation du plan…';
    }
    try {
      const p = await post('coordinate', { ...input, op });
      if (project !== p.projectId || (form && !form.isConnected)) return 'Brouillon abandonné.';
      pendingPlan = p;
      modal('Vérifier le plan', review(data, p));
      return spokenPlan(p);
    } finally {
      if (btn) {
        btn.disabled = false;
        btn.textContent = op === 'design' ? 'Préparer le plan' : 'Relire le plan corrigé';
      }
    }
  }
  async function acceptPlan(id, t3Confirmed, voice) {
    if (
      !pendingPlan ||
      pendingPlan.id !== id ||
      pendingPlan.projectId !== project ||
      $('[data-form="accept-plan"]')?.dataset.id !== id
    )
      return 'Aucun plan à confirmer.';
    if (voice && !voiceAllowed(pendingPlan)) return 'Pour cette mission, valide sur le PC.';
    await post('coordinate', { op: 'approve', id, projectId: project, confirm: true, t3Confirmed, voice });
    pendingPlan = null;
    setTab('tasks');
    await reload();
    return 'Mission validée. Tu peux demander où en sont les agents.';
  }
  async function coordinateIntent(intent) {
    if (!project) return 'Choisis le projet à coordonner avant de commencer l’appel.';
    if (intent.action === 'cancel') {
      if (!pendingPlan) return 'Aucun plan à abandonner.';
      await planCommand('plan-cancel');
      return 'Plan abandonné.';
    }
    if (intent.action === 'confirm') return acceptPlan(pendingPlan?.id, false, true);
    if (['read', 'show'].includes(intent.action)) {
      const expected = project;
      await reload();
      if (project !== expected || data.remote || data.rights.confidential || data.rights.level < 2)
        return 'Vérifie les autorisations de ce projet sur le PC.';
      const p = currentPlan(data) || data.plans?.[0];
      if (!p) return 'Pas de coordination pour ce projet.';
      modal('Suivi de la mission', report(p));
      return intent.action === 'read' && voice.state().live ? readReport(p) : 'Le suivi est à l’écran.';
    }
    if (intent.action === 'state' || intent.action === 'stop') {
      await reload();
      const live = currentPlan(data),
        p = live || data.plans?.[0];
      if (intent.action === 'state') {
        if (!p) return 'Pas de coordination pour ce projet.';
        return (
          (p.interim && !p.report ? 'Un point d’étape est disponible. ' : '') +
          p.note +
          ' ' +
          p.index +
          ' étape' +
          (p.index > 1 ? 's' : '') +
          ' sur ' +
          p.steps.length +
          '.'
        );
      }
      if (!live) return 'Aucune coordination en cours.';
      await post('coordinate', { op: 'stop', projectId: project, id: live.id });
      return 'Suivi arrêté. Un fil déjà lancé continue dans T3.';
    }
    if (data.rights.level < 2 || data.rights.confidential)
      return 'Ce projet doit autoriser les avis avant toute coordination.';
    if (intent.reuse || intent.publish || intent.interactive || intent.review || intent.work) {
      await openBuilder(intent);
      return 'Objectif préparé. Vérifie les participants, les fils et les horaires à l’écran.';
    }
    return designPlan({
      projectId: project,
      text: intent.text,
      agents: intent.agents,
      planner: 'standard',
      reportAt: intent.reportAt,
      writer: intent.agents.length > 1 ? 'local' : 'plain',
    });
  }
  async function planCommand(cmd, el) {
    if (cmd === 'plan-rights') {
      section = 'rights';
      return setTab('settings');
    }
    if (cmd === 'plan-new') return openBuilder();
    if (cmd === 'plan-revise') {
      if (
        !pendingPlan ||
        pendingPlan.id !== el.closest('[data-id]')?.dataset.id ||
        pendingPlan.projectId !== project
      )
        throw new Error('Brouillon indisponible.');
      return modal('Ajuster les consignes', revision(pendingPlan));
    }
    if (cmd === 'plan-cancel') {
      const id = pendingPlan?.id;
      pendingPlan = null;
      $('.dn-dialog').close();
      if (id) await post('coordinate', { op: 'discard', id, projectId: project });
      return;
    }
    const p = data.plans.find((p) => p.id === el.closest('[data-id]')?.dataset.id);
    if (!p) throw new Error('Mission indisponible.');
    if (cmd === 'plan-see') return modal('Suivi de la mission', report(p));
    if (cmd === 'plan-display' || cmd === 'plan-interim') {
      $('.dn-dialog').close();
      return ouvrirApercuPanel({ id: cmd === 'plan-interim' ? p.interimApercu : p.apercu });
    }
    if (['plan-stop', 'plan-delete'].includes(cmd)) {
      if (
        cmd === 'plan-delete' &&
        !window.confirm(
          'Oublier la mission et son bilan dans Dot ? Les documents et les fils sont conservés.',
        )
      )
        return;
      await post('coordinate', {
        op: cmd === 'plan-delete' ? 'erase' : 'stop',
        id: p.id,
        projectId: project,
      });
      $('.dn-dialog').close();
      await reload();
    }
  }
  async function showSource(kind) {
    if (data.remote) return 'Consultation réservée au PC NEXUS.';
    const calendar = kind === 'agenda';
    if (data.settings[kind] === 'off') {
      section = 'links';
      setTab('settings');
      return 'Choisis d’abord une source sur ce PC.';
    }
    const response = await post('inbox', { kind });
    const rows = response.items.map((r) => {
      const date = new Date(r.at).toLocaleString('fr-FR', {
        dateStyle: 'medium',
        ...(r.allDay ? {} : { timeStyle: 'short' }),
      });
      return `<article class="dn-step"><small>${esc(date)}${r.allDay ? ' · Journée entière' : ''}${r.unread ? ' · Non lu' : ''}</small><strong>${esc(r.title)}</strong>${r.from ? '<small>' + esc(r.from) + '</small>' : ''}</article>`;
    });
    modal(
      calendar ? 'Mes huit prochains jours' : 'Derniers messages',
      `<div class="dn-plan dn-form"><small>Affichage local · 50 éléments maximum</small>${rows.join('') || '<p>Aucun élément disponible.</p>'}${response.ignored ? '<small>Certains fichiers ou événements sont incomplets ou non pris en charge.</small>' : ''}</div>`,
    );
    return rows.length + ' élément' + (rows.length === 1 ? ' affiché' : 's affichés') + ' sur ce PC.';
  }
  async function act(intent) {
    if (intent.type === 'call') {
      if (!voice.state().live) return 'Aucun appel en cours.';
      if (intent.action === 'end') voice.hangup();
      else if (!voice.state().muted) voice.mute();
      return '';
    }
    if (intent.type === 'cancel') {
      proposal = null;
      paintProposal();
      return 'Proposition annulée.';
    }
    if (intent.type === 'confirm') return confirmProposal(intent.action);
    if (data.remote) return 'Cette demande se prépare depuis le PC NEXUS.';
    if (intent.type === 'source') return showSource(intent.kind);
    if (intent.type === 'coord') return coordinateIntent(intent);
    if (intent.type === 'semantic') {
      memorySection = 'search';
      setTab('memory');
      const form = $('[data-form="semantic"]');
      form.elements.query.value = intent.text;
      const number = await semanticSearch(form);
      return number ? 'Résultats affichés sur ce PC.' : 'Aucun souvenir assez proche.';
    }
    if (intent.type === 'engine') {
      if (data.rights.localOnly)
        return 'Le mode local ou confidentiel est prioritaire. Change le mode sur le PC.';
      override = {};
      await patch({ mode: intent.mode });
      return intent.mode === 'eco'
        ? 'Mode économie. Les réponses se font sur le PC.'
        : 'Retour au mode GPT avec soutien local.';
    }
    if (intent.kind === 'review' && project)
      return 'Ouvre la discussion générale pour choisir plusieurs projets.';
    if (intent.type === 'memories') {
      setTab('memory', {});
      return 'Tes souvenirs sont affichés sur ce PC.';
    }
    if (intent.type === 'forget') {
      proposal = null;
      const clean = (s) =>
        s
          .toLowerCase()
          .normalize('NFD')
          .replace(/\p{M}/gu, '')
          .replace(/[^\p{L}\d]+/gu, ' ')
          .trim();
      const terms = clean(intent.text)
        .split(' ')
        .filter(
          (x) => x.length > 2 && !['que', 'sur', 'les', 'une', 'des', 'mon', 'mes', 'son', 'ses'].includes(x),
        );
      const rows = data.memory.filter((m) => terms.every((x) => clean(m.text).includes(x)));
      const html = rows
        .map(
          (m) => `<div class="dn-card" data-id="${esc(m.id)}">
        <small>${m.projectId ? 'Ce projet' : 'Global'} · ${m.private ? 'Local' : 'Partage autorisé'}</small>
        <p class="dn-body">${esc(m.text)}</p>${button('mem-delete', 'Oublier ce souvenir', '', 'dn-text dn-danger')}</div>`,
        )
        .join('');
      modal(
        'Oublier un souvenir',
        `<p>Confirme sur le PC le souvenir à retirer. Les messages et résumés ont leur propre suppression.</p>
        <div class="dn-stack">${html || '<p>Aucun souvenir correspondant.</p>'}${button('memory-notes', 'Tous les souvenirs', '', 'dn-text')}</div>`,
      );
      return rows.length ? 'Choisis le souvenir à oublier sur ton écran.' : 'Aucun souvenir correspondant.';
    }
    if (intent.type === 'quiet') {
      const hour = intent.action === 'hour';
      await patch({ quietUntil: hour ? Date.now() + 3600000 : 0 });
      if (hour) pendingAnnouncement = null;
      return hour
        ? 'Annonces suspendues pendant une heure. Les missions continuent.'
        : 'Fin de la pause des annonces.';
    }
    proposal = { ...intent, created: Date.now() };
    if (tab !== 'chat') setTab('chat');
    paintProposal();
    const title = proposalTitle(proposal);
    if (intent.review) return title + '. Tu peux compléter la demande à l’écran.';
    return (
      title +
      '. ' +
      proposal.text.slice(0, 200) +
      '. Dis « confirme le ' +
      (intent.type === 'memory' ? 'souvenir' : 'rappel') +
      ' » ou « annule la proposition ».'
    );
  }
  async function send(text, spoken = false, id = crypto.randomUUID(), boardOnly = false) {
    if (!data || !initialized || changing) throw new Error('Attends la fin du chargement des réglages.');
    if (busy) throw new Error('Un message est déjà en préparation.');
    busy = true;
    syncTop();
    const area = $('.dn-composer textarea');
    try {
      const raw = addressed(text, data.settings.name) || text;
      const astra = raw.match(
        /^(?:(?:peux.tu |tu peux )?(?:demande(?: un avis)? [àa] |consulte |appelle |utilise |\/avis )astra(?: de| sur)?[\s,:]+|astra[,:] +)([^]+)$/iu,
      );
      const intent = astra ? null : commandIntent(raw);
      let feedback;
      if (
        intent &&
        (intent.type !== 'quick' || (data.remote && !['brief', 'quota'].includes(intent.action)))
      ) {
        feedback = await act(intent);
        if (!spoken && !proposal && feedback && intent.type !== 'confirm') notify(feedback, 'info');
      } else {
        const body = {
          text: astra ? astra[1].trim() : text,
          client,
          id,
          projectId: project,
          voice: spoken,
          callId: spoken ? voice.state().callId : undefined,
          fastVoice: spoken && voice.state().prefs.fast === true,
          ...(intent || boardOnly ? {} : override),
          boardOnly,
          quick: intent?.action,
          private:
            !data.remote &&
            (data.rights.localOnly || !!override.referenceId || (!!override.threadId && !data.rights.share)),
        };
        if (astra || body.mode === 'astra') {
          if (
            body.referenceId ||
            body.threadId ||
            body.private ||
            (astra && body.mode && body.mode !== 'astra')
          )
            throw new Error('Choix incompatible avec Astra. Vérifie le mode et les pièces jointes.');
          delete body.mode;
          body.astra = 'ask';
        }
        let result = await post(body.astra ? 'astra' : 'message', body);
        if (result.proposal) {
          const decision = await consentAstra(result.proposal, body.text, spoken ? id : '');
          body.authorization = {
            ticket: result.proposal.ticket,
            decision: spoken && voice.state().awaiting !== id ? 'cancel' : decision,
          };
          result = await post('astra', body);
        }
        if (result?.handled) {
          feedback = result.reply;
          if (result.report && body.projectId === project) {
            const ticket = ++reportTicket;
            lastReport = { ...result, project };
            if (tab !== 'chat') setTab('chat');
            else renderTab();
            down();
            if (voice.state().live && !spoken) voice.speak(feedback);
            setTimeout(() => {
              if (ticket === reportTicket) {
                lastReport = null;
                if (tab === 'chat' && active()) renderTab();
              }
            }, 300000);
          }
          if (!spoken && !result.report) notify(feedback, 'info');
        }
        if (!result.report) lastReport = null;
        if (!intent && !boardOnly) override = {};
      }
      if (!spoken) {
        if (area.value.trim() === text) area.value = '';
        area.style.height = '';
        drafts.delete(project);
      }
      scheduleReload();
      down();
      if (feedback !== undefined) return { handled: true, feedback };
    } finally {
      busy = false;
      if (data && initialized) syncTop();
    }
  }
  async function make(body) {
    const origin = project;
    const result = await post('task', { ...body, projectId: origin });
    await reload();
    if (origin !== project) return;
    notify(
      result.duplicate ? 'Cette mission existe déjà.' : 'Mission enregistrée.',
      result.duplicate ? 'info' : 'ok',
    );
    const accepted = data.tasks.find((t) => t.id === result.id);
    setTab(body.when === 'now' && (result.turnId || accepted?.turnId) ? 'chat' : 'tasks');
  }
  async function searchDigests(before = '') {
    const form = $('[data-form="digest-search"]');
    const target = $('[data-digests]');
    const search = before ? form.dataset.lastQuery || '' : form.elements.query.value.trim();
    const mark = crypto.randomUUID();
    form.dataset.request = mark;
    const result = await request(
      url('digests') + '&before=' + encodeURIComponent(before) + '&q=' + encodeURIComponent(search),
    );
    if (!target.isConnected || form.dataset.request !== mark) return;
    form.dataset.lastQuery = search;
    if (!before) target.innerHTML = digestRows(result);
    else {
      target.querySelector('[data-cmd="digest-more"]')?.remove();
      target.insertAdjacentHTML('beforeend', digestRows(result));
    }
  }
  async function controlMemory(op, values = {}) {
    await post('memory-control', { projectId: project, op, ...values });
    await reload();
    if (tab === 'memory') renderTab();
  }
  async function semanticSearch(form) {
    const hits = $('[data-hits]');
    hits.textContent = 'Recherche sur ce PC…';
    try {
      const response = await post('search', {
        projectId: project,
        query: form.elements.query.value,
        include: !!form.elements.include?.checked,
      });
      if (hits.isConnected) hits.innerHTML = searchResults(response);
      return response.results.length;
    } catch (e) {
      if (hits.isConnected) hits.textContent = e.message;
      throw e;
    }
  }
  async function submit(form) {
    const f = form.elements,
      val = (k) => f[k].value,
      on = (k) => !!f[k]?.checked,
      num = (k) => Number(val(k));
    switch (form.dataset.form) {
      case 'chat': {
        const text = val('text').trim();
        if (!text) return;
        return send(text);
      }
      case 'build-plan':
        return designPlan(readPlan(form, data, project), form);
      case 'revise-plan':
        return designPlan(
          { id: form.dataset.id, projectId: project, instructions: new FormData(form).getAll('instruction') },
          form,
          'revise',
        );
      case 'accept-plan':
        return acceptPlan(form.dataset.id, on('confirmT3'), false);
      case 'quick': {
        const hours = num('duration');
        $('.dn-dialog').close();
        const profile = val('profile');
        if (!hours || data.settings.profile === 'private')
          return patch({ profile, overrideProfile: '', overrideUntil: 0 });
        return patch({
          overrideProfile: profile,
          overrideUntil: hours === 999 ? Number.MAX_SAFE_INTEGER : Date.now() + hours * 3600000,
        });
      }
      case 'turn':
        override = { ...override, mode: val('mode'), effort: val('effort') };
        $('.dn-dialog').close();
        syncTop();
        return;
      case 'attach': {
        const key = val('attachment');
        override.threadId = key.startsWith('t:') ? key.slice(2) : '';
        override.referenceId = key.startsWith('r:') ? key.slice(2) : '';
        $('.dn-dialog').close();
        syncTop();
        return;
      }
      case 'general':
        return patch({
          name: val('name'),
          style: val('style').trim(),
          color: val('color'),
          memory: on('memory'),
          monitor: on('monitor'),
          waitMinutes: num('waitMinutes'),
          watchResources: on('watchResources'),
          enabled: on('enabled'),
          spokenEvents: on('spokenEvents'),
        });
      case 'voice':
        if (!data.remote && (val('dictionary') || '').trim() !== (data.settings.dictionary || ''))
          await patch({ dictionary: val('dictionary').trim() });
        voice.configure({
          fast: on('fast'),
          dictation: val('dictation'),
          longPause: on('longPause'),
          mode: val('mode'),
          voice: val('voice'),
          rate: num('rate'),
          volume: num('volume') / 100,
          mic: val('mic'),
          output: val('output'),
        });
        notify('Préférences audio enregistrées sur cet appareil.', 'ok');
        return;
      case 'models':
        return patch({
          support: on('support'),
          local: val('local'),
          cpuBackup: on('cpuBackup'),
          cloud: val('cloud'),
          power: val('power'),
          effort: val('effort'),
          smart: on('smart'),
          expert: false,
        });
      case 'budget':
        return patch({
          reserve: num('reserve'),
          maxAuto: num('maxAuto'),
          maxAutoCloud: num('maxAutoCloud'),
          scheduledCloud: on('scheduledCloud'),
          dailyCloud: num('dailyCloud'),
          bands: {
            economy: num('economy'),
            limited: num('limited'),
            priority: num('priority'),
            stop: num('stop'),
          },
        });
      case 'habits':
      case 'summaries': {
        const k = form.dataset.form === 'habits' ? 'learning' : 'summaries';
        await patch({ [k]: on(k) });
        renderTab();
        return;
      }
      case 'digest-search':
        return searchDigests();
      case 'semantic':
        return semanticSearch(form);
      case 'profiles': {
        const schedule = [...form.querySelectorAll('.dn-period')].map((el) => {
          const get = (k) => el.querySelector('[name="' + k + '"]');
          return {
            profile: get('dayProfile').value,
            start: get('from').value,
            end: get('to').value,
            days: [0, 1, 2, 3, 4, 5, 6].filter((i) => get('day-' + i).checked),
          };
        });
        return patch({
          schedule,
          overrideProfile: '',
          overrideUntil: 0,
          profile: val('profile'),
          cooldown: num('cooldown'),
        });
      }
      case 'rights': {
        const changes = {
          autonomy: num('autonomy'),
          remote: on('remote'),
          mobileProfiles: on('mobileProfiles'),
          mobileAstra: on('mobileAstra'),
          mobileReports: on('mobileReports'),
          sessionNotes: on('sessionNotes'),
        };
        if (project)
          changes.project = {
            id: project,
            private: on('private'),
            share: on('share'),
            t3: on('t3'),
            readSessions: on('readSessions'),
            mobileSummary: on('mobileSummary'),
            level: num('level'),
            actions: (info.actions || []).filter((a) => on('action-' + a.id)).map((a) => a.id),
          };
        await patch(changes);
        renderTab();
        return;
      }
      case 'links':
        await patch({ agenda: val('agenda'), courrier: val('courrier') });
        renderTab();
        return;
      case 'mobile':
        await patch({
          pushEnabled: on('pushEnabled'),
          pushContact: on('pushEnabled') ? val('pushContact') : '',
        });
        renderTab();
        return;
      case 'memory': {
        await post('memory', {
          category: val('category'),
          habitId: form.dataset.habit,
          id: form.dataset.id,
          turnId: form.dataset.turn,
          projectId: val('projectId'),
          text: val('text'),
          private: on('private'),
          pin: on('pin'),
          expires: val('expires') ? new Date(val('expires')).toISOString() : '',
        });
        await reload();
        renderTab();
        notify('Souvenir enregistré.', 'ok');
        return;
      }
      case 'task': {
        const action = info.actions?.find((a) => a.id === val('actionId'));
        const body = {
          kind: val('kind'),
          priority: form.querySelector('[data-priority]').hidden ? 'normal' : val('priority'),
          targets: [...form.querySelectorAll('[name="targets"]:checked')].map((i) => i.value),
          delay: num('delay'),
          watchAgent: val('when') === 'finish' ? val('watchAgent') : '',
          when: val('when'),
          clock: val('clock'),
          weekday: num('weekday'),
          days: num('days'),
          after: val('after'),
          useResult:
            val('when') === 'after' && !form.querySelector('[data-transfer]').hidden && on('useResult'),
          text: val('text'),
          private: !f.private.disabled && on('private'),
          actionId: action?.id,
          hash: action?.hash,
          confirm: on('confirm'),
        };
        if (body.when === 'once') body.at = new Date(val('at')).toISOString();
        if (
          body.kind === 'action' &&
          action?.effect === 'modifie' &&
          !confirm('Lancer maintenant cette modification ?\n' + action.command)
        )
          return;
        return make(body);
      }
    }
  }
  async function command(cmd, el) {
    if (!cmd) return;
    if (cmd.startsWith('push-')) {
      await registerMobile(cmd.slice(5), data, post);
      await reload();
      renderTab();
      return;
    }
    if (['read-agenda', 'read-courrier'].includes(cmd)) return showSource(cmd.slice(5));
    if (cmd.startsWith('plan-') && !data.remote) return planCommand(cmd, el);
    if (cmd === 'dismiss') return $('.dn-dialog').close();
    if (cmd === 'end') return voice.hangup();
    if (cmd === 'mute') return voice.mute();
    if (cmd === 'cut') return voice.cut(true);
    if (cmd === 'pop') return popCall();
    if (cmd === 'open') {
      panel = true;
      layout();
      return;
    }
    if (cmd === 'reconnect') return layout();
    if (cmd === 'close') {
      panel = false;
      layout();
      return;
    }
    if (cmd === 'expand') {
      navigate('dot');
      return;
    }
    if (!data) return;
    const id = el.closest('[data-id]')?.dataset.id;
    const turnId = el.closest('[data-turn]')?.dataset.turn;
    const t = [...data.history, ...previous].find((t) => t.id === turnId);
    if (cmd.startsWith('memory-')) {
      memorySection = cmd.slice(7);
      return setTab('memory');
    }
    if (cmd.startsWith('habit-')) {
      const habit = data.habits.find((h) => h.id === id);
      if (cmd === 'habit-reset') {
        if (
          confirm('Supprimer les habitudes, les observations en cours et les blocages de cette discussion ?')
        )
          await controlMemory('reset-habits');
        return;
      }
      if (!habit) return;
      if (cmd === 'habit-keep')
        return setTab('memory', {
          category: 'preference',
          text: habit.text,
          private: true,
          projectId: project,
          protected: habit.private,
          habitId: id,
        });
      if (cmd === 'habit-plan')
        return setTab('tasks', {
          kind: 'brief',
          when: 'daily',
          clock: habit.clock,
          text: 'Bilan quotidien',
          private: true,
        });
      if (cmd === 'habit-mute' || cmd === 'habit-forget') return controlMemory(cmd.slice(6), { id });
    }
    if (cmd === 'prep-clear') {
      await controlMemory('remove-prepared');
      return;
    }
    if (cmd === 'prep' || cmd === 'prep-private') {
      el.disabled = true;
      el.textContent = 'Préparation sur le PC…';
      try {
        await post('prepare', { projectId: project, private: cmd === 'prep-private' });
        await reload();
        if (tab === 'memory') renderTab();
      } finally {
        if (el.isConnected) {
          el.disabled = false;
          el.textContent = 'Préparer maintenant';
        }
      }
      return;
    }
    if (cmd.startsWith('digest-')) {
      if (cmd === 'digest-more') return searchDigests(el.dataset.before);
      if (cmd === 'digest-reset') {
        if (
          confirm(
            'Supprimer les résumés de cette discussion ? Les messages et souvenirs restent enregistrés.',
          )
        )
          await controlMemory('remove-summaries');
        return;
      }
      const group = el.closest('[data-day]');
      if (!group) return;
      const priv = group.dataset.local === 'true';
      if (cmd === 'digest-remove') {
        if (
          confirm(
            'Supprimer tout ce résumé du jour, même les extraits masqués par la recherche ? Les messages et souvenirs restent enregistrés.',
          )
        )
          await controlMemory('remove-day', { day: group.dataset.day, private: priv });
        return;
      }
      if (cmd === 'digest-keep')
        return setTab('memory', {
          category: 'note',
          text: el.closest('.dn-extract').querySelector('p').textContent,
          private: true,
          protected: priv,
          turnId: id,
        });
      if (cmd === 'digest-open') {
        const src = await request(url('source') + '&id=' + encodeURIComponent(id));
        if (el.isConnected)
          modal(
            'Échange du ' + group.dataset.day,
            `<div class="dn-excerpt"><h4>Toi</h4><p>${esc(src.text)}</p><h4>${esc(data.settings.name)}</h4><p>${esc(src.reply)}</p></div>`,
          );
        return;
      }
    }
    if (cmd.startsWith('tab-')) return setTab(cmd.slice(4));
    if (cmd === 'period-7' || cmd === 'period-30') {
      periodDays = Number(cmd.slice(7));
      sampleRows = null;
      return renderTab();
    }
    if (cmd.startsWith('section-') || ['rights', 'models'].includes(cmd)) {
      section = cmd.replace('section-', '');
      return setTab('settings');
    }
    if (cmd.startsWith('task-')) {
      if (
        cmd === 'task-remove' &&
        !confirm('Retirer cette mission du planning ? Ses résultats restent dans la discussion.')
      )
        return;
      await post('tasks', { id, op: cmd.slice(5) });
      await reload();
      return;
    }
    switch (cmd) {
      case 'confirm-proposal':
        return confirmProposal();
      case 'cancel-proposal':
        proposal = null;
        paintProposal();
        return;
      case 'edit-proposal': {
        if (!proposal) return;
        const p = proposal;
        proposal = null;
        return setTab(p.type === 'memory' ? 'memory' : 'tasks', p);
      }
      case 'help':
        return send('/aide');
      case 'pause':
        return patch(
          !data.settings.enabled ? { enabled: true, paused: false } : { paused: !data.settings.paused },
        );
      case 'quiet':
        await patch({ quietUntil: data.settings.quietUntil > Date.now() ? 0 : Date.now() + 3600000 });
        renderTab();
        return;
      case 'economy':
        return act({ type: 'engine', mode: data.settings.mode === 'eco' ? 'hybrid' : 'eco' });
      case 'profile':
        return modal('Choisir un profil', profileForm(data));
      case 'turn':
        return modal('Prochain message', brainForm(data));
      case 'thread': {
        const selected = project;
        const [{ references }] = await Promise.all([request(url('references')), loadInfo()]);
        if (selected !== project || !active()) return;
        if (!info.threads?.length && !references.length)
          throw new Error('Aucun échange ou document de référence pour ce projet.');
        const options = (prefix, items) =>
          opts(
            Object.fromEntries((items || []).map((t) => [prefix + t.id, t.title || t.label])),
            override.threadId ? 't:' + override.threadId : 'r:' + override.referenceId,
          );
        return modal(
          'Joindre un extrait',
          `<form class="dn-form" data-form="attach">
          <label class="dn-field"><span>Pour la prochaine question</span>
          <select name="attachment" required><option value="">Choisir…</option>
          ${references.length ? `<optgroup label="NEXUS · toujours local">${options('r:', references)}</optgroup>` : ''}
          ${info.threads?.length ? `<optgroup label="Fils T3">${options('t:', info.threads)}</optgroup>` : ''}</select></label>
          <small>Une référence NEXUS limite la question et sa réponse au PC. Dot lit jusqu’à 4 000 caractères, moins en mode CPU.</small>
          <small>Pour T3, les quatre derniers messages peuvent être joints. ${data.rights.share ? 'Partage cloud autorisé pour ce projet.' : 'Traitement local uniquement.'}</small><button type="submit" class="dn-btn dn-primary">Joindre</button></form>`,
        );
      }
      case 'reset-turn':
        override = {};
        syncTop();
        return;
      case 'stop':
        return post('stop', { id: data.current?.id });
      case 'refresh':
      case 'refresh-models':
        return loadResources(true);
      case 'earlier': {
        const proj = project;
        const older = await request(
          url('state') + '&before=' + encodeURIComponent((previous[0] || data.history[0]).id),
        );
        if (proj !== project) return;
        previous = [...older.history, ...previous];
        folded = !older.earlier;
        const pane = $('.dn-scroll'),
          h = pane.scrollHeight,
          top = pane.scrollTop;
        renderTab();
        pane.scrollTop = top + pane.scrollHeight - h;
        return;
      }
      case 'call':
        return voice.call();
      case 'note':
        return setTab('memory', {});
      case 'plan':
        return setTab('tasks', { kind: 'reminder', when: 'once', text: '', private: true });
      case 'clear-report':
        lastReport = null;
        return renderTab();
      case 'open-board-source': {
        if (data.remote) return;
        const view = project;
        const source = await request(url('board-source') + '&key=' + encodeURIComponent(el.dataset.key));
        if (view !== project || data.remote || data.settings.paused || !data.settings.enabled) return;
        if (source.threadUrl) return openT3({ projectId: source.projectId, threadUrl: source.threadUrl });
        if (source.threadId) return openThread(source.threadId);
        return;
      }
      case 'refresh-board':
        return loadBoard();
      case 'since-work':
        return send('Quoi de neuf depuis mon départ ?', false, undefined, true);
      case 'advice-board':
        return send('Que me conseilles-tu ?', false, undefined, true);
      case 'waiting-board':
        return loadBoard(true);
      case 'changes':
        return send('Quoi de neuf ?', false, undefined, true);
      case 'deeper':
        return send('Précise', false, undefined, true);
      case 'next-report':
        return send('Le suivant', false, undefined, true);
      case 'waiting-quick':
        return send('Qui attend ma réponse ?', false, undefined, true);
      case 'brief':
        return send('Fais le point', false, undefined, true);
      case 'result': {
        const key = data.tasks.find((t) => t.id === id)?.turnId;
        setTab('chat');
        for (
          let i = 0;
          i < 30 && !root.querySelector('[data-turn="' + key + '"]') && data.earlier && !folded;
          i++
        )
          await command('earlier', el);
        const row = root.querySelector('[data-turn="' + key + '"]');
        if (!row) throw new Error('Résultat indisponible dans cette conversation.');
        row.scrollIntoView({ block: 'center' });
        return;
      }
      case 'copy':
        await navigator.clipboard.writeText(t.reply);
        notify('Réponse copiée.', 'ok');
        return;
      case 'retry':
        $('.dn-composer textarea').value = t.text;
        $('.dn-composer textarea').focus();
        return;
      case 'keep':
        return setTab('memory', {
          turnId: t.id,
          text: t.reply.slice(0, 1200),
          private: true,
          protected: t.private,
        });
      case 'mem-edit':
        return setTab(
          'memory',
          data.memory.find((m) => m.id === id),
        );
      case 'mem-delete':
        if (confirm('Oublier ce souvenir ?')) {
          await post('forget', { id });
          $('.dn-dialog').close();
          $('[data-dialog]').replaceChildren();
          await reload();
          renderTab();
          notify('Souvenir oublié.', 'ok');
        }
        return;
      case 'preview': {
        const p = await post('preview', { id: t.id });
        panel = false;
        navigate('t3');
        await ouvrirApercuPanel({ id: p.id });
        return;
      }
      case 'clear-latency':
        clearLatency();
        renderTab();
        return;
      case 'test-voice': {
        const f = $('[data-form="voice"]').elements;
        const result = await post('voice', {
          op: 'speak',
          voice: f.voice.value,
          text: 'Bonjour, je suis ' + data.settings.name + '. On fait le point sur ta journée ?',
          rate: Number(f.rate.value),
        });
        const a = new Audio('data:audio/wav;base64,' + result.wav);
        a.volume = Number(f.volume.value) / 100;
        if (a.setSinkId && f.output.value) await a.setSinkId(f.output.value);
        return a.play();
      }
      case 'export': {
        const contents = await request('memory');
        const a = document.createElement('a');
        a.download = 'souvenirs-dot.json';
        a.href = URL.createObjectURL(
          new Blob([JSON.stringify(contents, null, 2)], { type: 'application/json' }),
        );
        a.click();
        setTimeout(() => URL.revokeObjectURL(a.href), 1000);
        return;
      }
      case 'add-period':
        $('[data-periods]').insertAdjacentHTML('beforeend', period());
        return;
      case 'remove-period':
        el.closest('.dn-period').remove();
        return;
      case 'erase':
        if (
          confirm(
            'Supprimer les messages, résumés et habitudes de cette discussion ? Les missions et souvenirs restent enregistrés.',
          )
        ) {
          await post('erase', { projectId: project, confirm: true });
          previous = [];
          folded = false;
          await reload();
          setTab('chat');
        }
        return;
    }
  }
  for (const el of [root, floating])
    el.addEventListener(
      'click',
      safe((e) => {
        const b = e.target.closest('[data-cmd]');
        if (b) return command(b.dataset.cmd, b);
      }),
    );
  root.addEventListener('submit', (e) => {
    e.preventDefault();
    const form = e.target;
    if (form.dataset.sending) return;
    form.dataset.sending = '1';
    submit(form)
      .catch((e) => {
        const box = form.querySelector('[data-plan-error]');
        if (box) box.textContent = e.message;
        else error(e.message);
      })
      .finally(() => delete form.dataset.sending);
  });
  root.addEventListener('keydown', (e) => {
    if (
      e.target.matches('.dn-composer textarea') &&
      e.key === 'Enter' &&
      !e.shiftKey &&
      !e.isComposing &&
      !data?.busy
    ) {
      e.preventDefault();
      e.target.form.requestSubmit();
    }
    if (e.key === 'Escape' && panel && !$('.dn-dialog')?.open) {
      panel = false;
      layout();
    }
  });
  root.addEventListener('input', (e) => {
    if (e.target.form) e.target.form.dataset.edited = '1';
    if (e.target.matches('.dn-composer textarea')) {
      const el = e.target;
      el.style.height = 'auto';
      el.style.height = Math.min(175, el.scrollHeight) + 'px';
    }
  });
  root.addEventListener(
    'change',
    safe(async (e) => {
      const el = e.target;
      if (el.matches('select[data-mode]')) {
        override = {};
        await patch({ mode: el.value });
      }
      if (el.matches('[data-listen]')) {
        const mode = $('[data-form="voice"] select[name="mode"]');
        if (mode) mode.value = el.value;
        voice.configure({ mode: el.value });
      }
      if (el.matches('[data-project]')) {
        $('.dn-dialog').close();
        $('[data-dialog]').replaceChildren();
        const area = $('.dn-composer textarea');
        drafts.set(project, area.value);
        project = el.value;
        proposal = null;
        stream?.close();
        stream = null;
        connect();
        area.value = drafts.get(project) || '';
        area.style.height = '';
        lastReport = null;
        boardRequest++;
        reportTicket++;
        previous = [];
        folded = false;
        info = {};
        resources = null;
        override = {};
        initial = true;
        seenTab = '';
        $('.dn-inner').innerHTML = '';
        resourceRequest++;
        projectRequest++;
        await reload();
        loadResources();
        loadInfo();
      }
      if (el.closest('[data-form="task"]')) {
        const f = el.form.elements;
        if (el === f.kind && ['', 'Bilan de mes travaux', 'Revue de mes projets'].includes(f.text.value))
          f.text.value =
            el.value === 'review'
              ? 'Revue de mes projets'
              : el.value === 'brief'
                ? 'Bilan de mes travaux'
                : '';
        if (el !== f.confirm) f.confirm.checked = false;
        changeTask(el.form, data, info);
      }
    }),
  );
  function bindPush(target) {
    target.addEventListener('pointerdown', (e) => {
      const b = e.target.closest('[data-cmd="push"]');
      if (b) {
        e.preventDefault();
        b.setPointerCapture(e.pointerId);
        voice.hold(true);
      }
    });
    for (const type of ['pointerup', 'pointercancel', 'lostpointercapture'])
      target.addEventListener(type, () => voice.hold(false));
  }
  bindPush(root);
  pollNotices();
  setInterval(pollNotices, 20000);
  for (const b of document.querySelectorAll('[data-dot-toggle]'))
    b.addEventListener('click', () => {
      if (full) return;
      panel = !panel;
      layout();
      if (panel) $('.dn-composer textarea')?.focus();
    });
  setInterval(() => {
    if (active() && !document.hidden && Date.now() - lastPoll >= 30000) loadResources();
    if (active() && data?.busy && !stream?.readyState) scheduleReload();
  }, 3000);
  return { show };
}
