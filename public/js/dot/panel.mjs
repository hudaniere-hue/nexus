import { actions, defaults, describe, labels, keys, modifiers, validBindings } from './bindings.mjs';
import * as mobile from './ui.mjs';

const local =
  typeof window !== 'undefined' &&
  location.protocol === 'http:' &&
  ['localhost', '127.0.0.1'].includes(location.hostname);
// Seul un « désactivé » explicite retire Dot : un serveur lent ou en redémarrage ne doit pas le faire disparaître.
const status = local
  ? await fetch('/api/dot-pc/status', {
      method: 'POST',
      headers: { 'X-Dot-Panel': 'open', 'Content-Type': 'application/json' },
      cache: 'no-store',
      signal: AbortSignal.timeout(3500),
    })
      .then((r) => (r.ok ? r.json() : {}))
      .catch(() => ({}))
  : { enabled: false };
const pc = status.enabled !== false;
const slots = new Map();
let root,
  note,
  memoryButton,
  selected,
  full = false,
  drawer = false,
  closing = Promise.resolve();
let openThread,
  phoneVisible = false;
const voiceMessages = {
  local: 'Choisis This Computer et No Project pour appeler.',
  draft: 'Démarrage impossible. Vérifie le brouillon ou le bouton d’appel.',
  started: 'Appel en cours.',
  muted: 'Micro coupé.',
  unmuted: 'Micro réactivé.',
  ended: 'Appel terminé.',
  inactive: 'Aucun appel détecté.',
  active: 'Appel déjà en cours.',
  cancelled: 'Commande annulée.',
  absent: 'Hub introuvable. Vérifie le volet Dot.',
  unknown: 'Commande vocale indisponible.',
  unconfirmed: 'Action non confirmée. Vérifie l’appel dans Dot.',
  focus: 'Vérifie l’état de l’appel dans Dot.',
  offline: 'Raccourcis indisponibles.',
  preparing: 'Préparation de la voix… Raccrocher annule le démarrage.',
  styleFailed: 'Préparation interrompue. Vérifie le fil et le brouillon avant de réessayer.',
  styleWait: 'Réponse au message de style non confirmée. Vérifie le fil avant de lancer la voix.',
  styleBlocked: 'Préparation déjà tentée. Vérifie le fil avant de réessayer.',
  t3Sent: 'Message accepté par T3.',
  t3Failed: 'Validation non confirmée. Vérifie le fil dans T3 avant de réessayer.',
  t3Wrong: 'Envoi annulé. Vérifie la conversation Dot et les raccourcis.',
  t3Early: 'Attends la relecture du brouillon puis valide.',
};
function shortcutSummary(slot, status) {
  const list = slot.bindings || defaults;
  const names = labels(list, slot.mac);
  const missing = names.slice(0, 3).filter((_, i) => !status.includes(String(i + 1)));
  return missing.length ? 'Raccourcis indisponibles · ' + missing.join(', ') : describe(list, slot.mac);
}
function chooseShortcuts() {
  const slot = slots.get('hub');
  const dialog = document.createElement('dialog');
  dialog.style.cssText =
    'max-width:min(440px,93vw);padding:22px;border-radius:18px;border:1px solid #8796a450;background:var(--panel,Canvas);color:var(--ink,CanvasText);box-shadow:0 12px 50px #0004';
  dialog.setAttribute('aria-label', 'Raccourcis de Dot');
  dialog.innerHTML =
    '<form><h3>Raccourcis de Dot</h3><p style="font-size:0.88rem;margin:10px 0">Ils fonctionnent aussi en arrière-plan quand le Hub est ouvert. Souris 4 et 5 sont les boutons latéraux. Le jeu peut aussi recevoir ces clics. Choisis des boutons libres.</p><div data-rows></div><p data-result role="status" style="font-size:0.9rem;margin:12px 0"></p><footer style="display:flex;flex-wrap:wrap;gap:8px"><button type="button" class="dn-btn" data-defaults>Par défaut</button><button type="button" class="dn-btn" data-cancel>Annuler</button><button type="submit" class="dn-btn dn-selected">Enregistrer</button></footer></form>';
  const form = dialog.querySelector('form');
  const result = form.querySelector('[data-result]');
  const save = form.querySelector('[type=submit]');
  const rows = actions.map((action, i) => {
    const row = document.createElement('div');
    row.style.cssText = 'display:grid;grid-template-columns:1fr 1fr;gap:6px;margin-top:12px;font-size:0.9rem';
    const label = document.createElement('strong');
    label.textContent = action;
    label.style.gridColumn = '1/-1';
    row.append(label);
    const fields = [modifiers(slot?.mac), keys].map((entries, index) => {
      const select = document.createElement('select');
      select.style.cssText =
        'padding:8px;min-width:0;width:100%;border-radius:8px;border:1px solid #8796a470;background:Canvas;color:CanvasText';
      select.setAttribute('aria-label', action + (index ? ' · touche' : ' · combinaison'));
      if (i === 3 && !index) select.add(new Option('Désactivé', ''));
      for (const [code, name] of Object.entries(entries)) {
        if (index && code === '13' && i !== 3) continue;
        select.add(new Option(name, code));
      }
      row.append(select);
      return select;
    });
    form.querySelector('[data-rows]').append(row);
    if (i === 3) {
      const help = document.createElement('span');
      help.style.cssText = 'grid-column:1/-1;font-size:0.85rem';
      const available = slot?.validation && slot?.reply;
      fields[0].disabled = !available;
      fields[0].onchange = () => {
        fields[1].disabled = !available || !fields[0].value;
      };
      help.textContent = !slot?.validation
        ? 'Recharge l’extension Dot 1.3.0 puis NEXUS hors appel.'
        : !slot?.reply
          ? 'Active d’abord le droit de réponse T3 dans le setup Dot.'
          : 'Après relecture, un appui envoie le brouillon T3 en attente (2 min). Choisis une combinaison réservée à cette action. Aucun accord de permission.';
      row.append(help);
    }
    return fields;
  });
  const apply = (list) =>
    rows.forEach(([m, k], i) => {
      [m.value, k.value] = (list[i] ?? '.13').split('.');
      if (i === 3) m.onchange();
    });
  apply(slot?.bindings || defaults);
  const ready = !!slot?.bindings && slot.voice?.readyState === 1;
  if (!ready) {
    save.disabled = true;
    result.textContent =
      'Ouvre Antigravity et vérifie que l’extension Dot est connectée. Recharge NEXUS hors appel si nécessaire.';
  }
  form.querySelector('[data-defaults]').onclick = () => apply(defaults);
  form.querySelector('[data-cancel]').onclick = () => dialog.close();
  form.onsubmit = async (e) => {
    e.preventDefault();
    const list = rows.filter(([m]) => m.value).map(([m, k]) => m.value + '.' + k.value);
    if (!validBindings(list)) {
      result.textContent = 'Choisis des raccourcis différents. Alt + F4 et Alt + Entrée sont réservés.';
      return;
    }
    if (!ready || save.disabled || slots.get('hub') !== slot) return;
    save.disabled = true;
    result.textContent = 'Vérification des touches…';
    try {
      const response = await fetch(slot.keysUrl, {
        method: 'POST',
        mode: 'cors',
        credentials: 'omit',
        redirect: 'error',
        headers: { 'Content-Type': 'text/plain' },
        body: JSON.stringify(list),
        signal: AbortSignal.timeout(12000),
      });
      const data = await response.json();
      if (response.ok && data.ok) {
        dialog.close();
        return;
      }
      if (data.conflict) {
        const unavailable = labels(list, slot.mac).filter((_, i) => !data.conflict.includes(String(i + 1)));
        result.textContent =
          'Déjà pris ou indisponible · ' + unavailable.join(', ') + '. Réglages précédents conservés.';
      } else throw Error();
    } catch {
      result.textContent = 'Enregistrement non confirmé. Vérifie les touches affichées dans Dot.';
    } finally {
      save.disabled = false;
    }
  };
  dialog.onclose = () => dialog.remove();
  root.append(dialog);
  dialog.showModal();
}

function keyStatus(slot, status) {
  if (slots.get('hub') !== slot) return;
  clearTimeout(slot.guard);
  if (/^keys-[1234]*$/.test(status)) {
    slot.shortcuts = shortcutSummary(slot, status);
  } else if (voiceMessages[status]) {
    slot.note = voiceMessages[status];
    if (status === 'offline') slot.shortcuts = '';
  }
  render();
}
const styleKey = 'dot.voice.sendStyle.v1';
function autoStyleEnabled() {
  try {
    return (localStorage.getItem(styleKey) ?? (status.autoStyle ? 'on' : 'off')) === 'on';
  } catch {
    return false;
  }
}
function configureStyle(slot) {
  const enabled = autoStyleEnabled();
  slot.control.postMessage({ action: enabled ? 'enable-style' : 'disable-style' });
  slot.note = enabled
    ? 'Nouveau fil vocal · tes six préférences seront envoyées une fois avant l’appel.'
    : 'Style vocal · envoi automatique désactivé.';
  render();
}
function connectVoice(slot) {
  if (slots.get('hub') !== slot) return;
  slot.voice?.close();
  slot.control?.close();
  clearTimeout(slot.guard);
  const channel = new MessageChannel();
  slot.validation = false;
  slot.control = channel.port1;
  slot.guard = setTimeout(() => {
    slot.shortcuts = 'Raccourcis en jeu · extension Dot non détectée dans ce navigateur.';
    render();
  }, 4000);
  slot.control.onmessage = ({ data }) => {
    if (slots.get('hub') !== slot || slot.control !== channel.port1) return;
    if (data?.action === 'can-validate') {
      slot.validation = true;
      return;
    }
    if (data?.action === 't3-view' && data.q && data.q === slot.check) {
      slot.check = null;
      void fetch(slot.keysUrl, {
        method: 'POST',
        credentials: 'omit',
        redirect: 'error',
        headers: { 'Content-Type': 'text/plain' },
        body: JSON.stringify({ q: data.q, id: data.id }),
        signal: AbortSignal.timeout(2500),
      }).catch(() => {});
      return;
    }
    if (data?.action === 'style' && Number.isSafeInteger(data.id)) {
      if (!slot.canStyle || !autoStyleEnabled()) return;
      void readBrief(slot).then(
        (text) => channel.port1.postMessage({ action: 'style', id: data.id, text }),
        () => channel.port1.postMessage({ action: 'style', id: data.id, text: '' }),
      );
      return;
    }
    if (data !== 'connected' && data !== 'connected-style') {
      keyStatus(slot, data);
      return;
    }
    slot.canStyle = data === 'connected-style';
    if (!slot.canStyle) {
      slot.note = 'Pour le style automatique, recharge l’extension Dot dans Edge puis NEXUS hors appel.';
      render();
    }
    if (slot.canStyle) configureStyle(slot);
    clearTimeout(slot.guard);
    const voice = (slot.voice = new EventSource(slot.keysUrl));
    voice.addEventListener('t3-check', (e) => {
      if (slots.get('hub') !== slot || slot.voice !== voice || slot.bindings?.length !== 4) return;
      slot.check = e.data;
      slot.control.postMessage({ action: 't3-check', q: e.data });
    });
    voice.addEventListener('bindings', (e) => {
      if (slots.get('hub') !== slot || slot.voice !== voice) return;
      const data = JSON.parse(e.data);
      if (validBindings(data.list)) {
        slot.bindings = data.list;
        slot.mac = data.mac === true;
        slot.reply = data.reply === true;
      }
    });
    voice.addEventListener('voice', (e) => {
      if (slots.get('hub') !== slot || slot.voice !== voice) return;
      const [stamp, action] = e.data.split(' ');
      if (['start', 'mute', 'end'].includes(action)) {
        const at = Number(stamp);
        if (Number.isSafeInteger(at) && Math.abs(Date.now() - at) < 1200) {
          slot.control.postMessage({ action, at });
          clearTimeout(slot.guard);
          slot.guard = setTimeout(() => keyStatus(slot, 'unconfirmed'), 6000);
        }
      } else if (action) keyStatus(slot, action);
    });
    voice.onerror = () => {
      if (slot.voice === voice) keyStatus(slot, 'offline');
    };
  };
  slot.frame.contentWindow.postMessage('dot-voice-connect', slot.origin, [channel.port2]);
}
function monitor(slot, key, keys) {
  const [port, token] = key.split('.');
  if (keys) {
    slot.styleUrl = 'http://127.0.0.1:' + port + '/voice-style/' + token;
    slot.keysUrl = 'http://127.0.0.1:' + port + '/voice/' + token;
  }
  const stream = (slot.stream = new EventSource('http://127.0.0.1:' + port + '/' + token));

  stream.onmessage = async ({ data: id }) => {
    if (!/^[a-zA-Z0-9][a-zA-Z0-9_.:-]{0,119}$/.test(id)) return;
    slot.last = id;
    try {
      const res = await fetch('/api/t3/fils?force=1', {
        cache: 'no-store',
        redirect: 'error',
        signal: AbortSignal.timeout(12000),
      });
      const f = (await res.json()).fils.find((f) => f.id === id);
      if (!f?.page || decodeURIComponent(new URL(f.page).pathname.split('/').pop()) !== id) throw Error();
      if (slots.get('hub') !== slot || slot.last !== id) return;
      reduce();
      openThread({ projectId: f.projetId, threadUrl: f.page });
    } catch {
      slot.note = 'Affichage automatique impossible. Ouvre le fil depuis l’Atelier T3.';
      render();
    }
  };
}
async function readBrief(slot) {
  const res = await fetch(slot.styleUrl, {
    cache: 'no-store',
    redirect: 'error',
    signal: AbortSignal.timeout(3000),
  });
  if (!res.ok) throw Error();
  const text = await res.text();
  if (slots.get('hub') !== slot || !text || text.length > 600) throw Error();
  return text;
}
// La page du téléphone, servie par NEXUS, sans sa partie mobile. Aucun second écran à maintenir.
function showFollows() {
  const dialog = document.createElement('dialog');
  dialog.style.cssText =
    'width:min(560px,94vw);height:min(760px,88vh);padding:0;border-radius:18px;border:1px solid #8796a450;overflow:hidden';
  dialog.setAttribute('aria-label', 'Bilan et suivis');
  const frame = document.createElement('iframe');
  frame.src = '/m/index.html?pc';
  frame.title = 'Bilan et suivis';
  frame.style.cssText = 'border:0;width:100%;height:calc(100% - 56px);display:block';
  const close = document.createElement('button');
  close.type = 'button';
  close.className = 'dn-btn';
  close.textContent = 'Fermer';
  close.style.cssText = 'display:block;margin:8px auto';
  close.onclick = () => dialog.close();
  dialog.onclick = (e) => {
    if (e.target === dialog) dialog.close();
  };
  dialog.onclose = () => dialog.remove();
  dialog.append(frame, close);
  document.body.append(dialog);
  dialog.showModal();
}
async function previewVoiceStyle() {
  const slot = slots.get('hub');
  if (!slot?.styleUrl || slot.preview) return;
  const dialog = (slot.preview = document.createElement('dialog'));
  dialog.style.cssText =
    'max-width:min(440px,93vw);padding:22px;border-radius:18px;border:1px solid #8796a450;background:var(--panel,Canvas);color:var(--ink,CanvasText)';
  dialog.setAttribute('aria-label', 'Préparer la voix');
  dialog.innerHTML = `<h3>Préparer la voix</h3>
    <p>Au premier appel dans un fil local vide sans projet, Dot peut envoyer tes six préférences à Google puis attendre la réponse. Le message reste visible et utilise ton quota. Chaque nouveau fil reprend les derniers réglages.</p>
    <label><input type="checkbox" data-auto-style disabled> Envoyer automatiquement avant l’appel dans ce navigateur</label>
    <blockquote style="margin:14px 0;user-select:text;line-height:1.5"></blockquote>
    <p role="status">Lecture des six préférences…</p>
    <button class="dn-btn" type="button" data-cancel>Fermer</button>
    <button class="dn-btn dn-selected" type="button" data-copy disabled>Copier le texte</button>`;
  const status = dialog.querySelector('[role=status]');
  const copy = dialog.querySelector('[data-copy]');
  const auto = dialog.querySelector('[data-auto-style]');
  auto.checked = autoStyleEnabled();
  auto.disabled = !slot.canStyle;
  auto.onchange = () => {
    try {
      localStorage.setItem(styleKey, auto.checked ? 'on' : 'off');
      configureStyle(slot);
    } catch {
      auto.checked = autoStyleEnabled();
      status.textContent = 'Réglage non enregistré. Vérifie le stockage local du navigateur.';
    }
  };
  dialog.querySelector('[data-cancel]').onclick = () => dialog.close();
  dialog.onclose = () => {
    slot.preview = null;
    dialog.remove();
  };
  document.body.append(dialog);
  dialog.showModal();
  try {
    const text = await readBrief(slot);
    dialog.querySelector('blockquote').textContent = text;
    status.textContent = slot.canStyle
      ? 'Dans un fil existant, tu peux copier ce rappel toi-même.'
      : 'Pour automatiser, recharge l’extension Dot 1.3.0 et NEXUS hors appel.';
    copy.disabled = false;
    copy.onclick = async () => {
      try {
        await navigator.clipboard.writeText(text);
        status.textContent = 'Texte copié. Aucun message envoyé.';
      } catch {
        status.textContent = 'Sélectionne le texte pour le copier manuellement.';
      }
    };
  } catch {
    status.textContent = 'Préférences indisponibles. Vérifie la fiche de dialogue de Dot.';
  }
}
function projectId() {
  return location.hash.match(/^#\/(?:projets|connaissances)\/([\w-]{1,80})(?:\/|$)/)?.[1] || '';
}
function syncProject() {
  const slot = slots.get('hub');
  if (slot?.lease) void leaseRequest(slot.lease, 'pulse');
}
function leaseRequest(key, op) {
  return fetch('/api/dot-pc/' + op, {
    method: 'POST',
    keepalive: true,
    signal: AbortSignal.timeout(10000),
    headers: {
      'Content-Type': 'application/json',
      'X-Dot-Panel': 'open',
      'X-Dot-Lease': key,
      ...(op === 'pulse' ? { 'X-Dot-Project': projectId() } : {}),
    },
  }).catch(() => {});
}

function release(key) {
  closing = Promise.all([closing, leaseRequest(key, 'close-hub')]);
}
function drop(mode) {
  const slot = slots.get(mode);
  slots.delete(mode);
  slot?.preview?.close();
  slot?.frame?.remove();
  if (slot?.lease) release(slot.lease);
  clearInterval(slot?.timer);
  clearTimeout(slot?.guard);
  slot?.stream?.close();
  slot?.voice?.close();
  slot?.control?.close();
}

// Ne jamais déplacer les cadres dans le DOM : le navigateur les rechargerait.
function render() {
  root.hidden = !full && !drawer;
  root.classList.toggle('dn-drawer', drawer);
  document.body.classList.toggle('in-dot', full);
  for (const toggle of document.querySelectorAll('[data-dot-toggle]'))
    toggle.setAttribute('aria-expanded', String(drawer));
  for (const btn of root.querySelectorAll('[data-mode]')) {
    const current = btn.dataset.mode === selected;
    btn.classList.toggle('dn-selected', current);
    btn.setAttribute('aria-pressed', String(current));
  }
  for (const [mode, slot] of slots) if (slot.frame) slot.frame.hidden = mode !== selected;
  note.textContent = [slots.get(selected)?.note || 'Choisis une activité.', slots.get(selected)?.shortcuts]
    .filter(Boolean)
    .join(' ');
  root.querySelector('[data-keys]').hidden = !slots.get('hub')?.keysUrl;
  root.querySelector('[data-style]').hidden = selected !== 'hub' || !slots.get('hub')?.styleUrl;
  root.querySelector('[data-close-hub]').hidden = selected !== 'hub' || !slots.get('hub')?.frame;
}
// Consommation : un onglet local, à côté du Hub qui reste ouvert et garde l'appel en cours.
async function openConso() {
  selected = 'conso';
  let slot = slots.get('conso');
  if (!slot) slots.set('conso', (slot = { note: 'Lecture des compteurs…' }));
  render();
  try {
    slot.view ??= (await import('./conso.mjs')).vueConso();
    if (!slot.frame) root.append((slot.frame = slot.view.section));
    render();
    slot.note = await slot.view.actualiser();
  } catch {
    slot.note = 'Compteurs indisponibles. Nouvel essai dans une minute.';
  }
  slot.timer ??= setInterval(() => {
    if (selected === 'conso' && !root.hidden && !document.hidden) void openConso();
  }, 60000);
  render();
}
async function open(mode) {
  if (mode === 'conso') return openConso();
  selected = mode;
  if (slots.has(mode)) {
    render();

    return;
  }
  const slot = { note: 'Ouverture de Dot…' };
  slots.set(mode, slot);
  render();
  try {
    await closing;
    if (slots.get(mode) !== slot) return;
    const request = () =>
      fetch('/api/dot-pc/' + mode, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Dot-Panel': 'open' },
        cache: 'no-store',
        signal: AbortSignal.timeout(mode === 'hub' ? 25000 : 13000),
      });
    let response = await request();
    if (mode === 'hub' && response.status === 409) {
      await new Promise((resolve) => setTimeout(resolve, 1800));
      if (slots.get(mode) !== slot) return;
      response = await request();
    }
    const data = await response.json();
    if (slots.get(mode) !== slot) {
      if (data.lease) release(data.lease);
      return;
    }
    if (!response.ok) throw Error(data.error);
    if (mode === 'hub') {
      const address = new URL(data.url);
      const key = address.searchParams.get('dot');
      const keys = address.searchParams.get('keys') === '1';
      address.searchParams.delete('keys');
      if (key && /^\d{1,5}\.[0-9a-f]{48}$/.test(key)) {
        address.searchParams.delete('dot');
        data.url = address.href;
      }
      if (!/^http:\/\/(?:localhost|127\.0\.0\.1):\d+\/#[^\s]{20,128}$/.test(data.url))
        throw Error('Adresse Antigravity invalide.');
      if (key) monitor(slot, key, keys);
      slot.timer = setInterval(async () => {
        const res = await leaseRequest(slot.lease, 'pulse');
        if (res?.ok && (await res.json()).closed && slots.get(mode) === slot) {
          drop(mode);
          render();
          if (selected === mode) note.textContent = 'Hub fermé. Clique sur Antigravity pour le rouvrir.';
        }
      }, 30000);
    } else if (!/^http:\/\/127\.0\.0\.1:\d+\/#[a-f0-9]{64}$/.test(data.url)) throw Error('Session invalide.');
    slot.lease = data.lease;
    slot.origin = new URL(data.url).origin;
    const frame = (slot.frame = document.createElement('iframe'));
    if (slot.keysUrl && !data.simulation) frame.addEventListener('load', () => connectVoice(slot));
    frame.title = mode === 'hub' ? 'Antigravity' : 'Dot';
    frame.referrerPolicy = 'no-referrer';
    frame.allow = "microphone 'src'; clipboard-write 'src'";
    frame.style.cssText = 'border:0;width:100%;flex:1;min-height:0';
    if (mode === 'hub') frame.allow = "microphone 'src'; autoplay 'src'; clipboard-write 'src'";
    frame.src = data.url;
    slot.note =
      (data.simulation ? 'Simulation · ' : '') +
      (mode === 'hub'
        ? 'Pour appeler, choisis This Computer → No Project, puis Start Voice mode.'
        : 'Sources et suivis locaux. La mémoire personnelle se trouve dans Obsidian.');
    root.append(frame);
    if (mode === 'hub') syncProject();
    render();
  } catch (e) {
    if (slots.get(mode) !== slot) return;
    drop(mode);
    render();
    if (selected === mode) note.textContent = e.message || 'Ouverture impossible. Réessaie.';
  }
}
function reduce() {
  drawer = false;
  render();
}
export function initDot(ctx) {
  // Encart présent seulement dans la version publique, tant que Dot n'y est pas activé.
  const notice = document.getElementById('dot-setup');
  if (notice && local && !pc && window === window.top) {
    const key = 'nexus.dot.setup.1.26';
    notice.hidden = false;
    try {
      notice.hidden = localStorage.getItem(key) === 'seen';
    } catch {}
    document.getElementById('dot-setup-hide').onclick = () => {
      notice.hidden = true;
      try {
        localStorage.setItem(key, 'seen');
      } catch {}
    };
  }
  if (!pc) {
    mobile.initDot(ctx);
    return;
  }
  if (root) return;
  openThread = ctx.openT3;
  root = document.getElementById('dot-workspace');
  if (window !== window.top) {
    root.textContent = 'Ouvre directement le cockpit local pour utiliser Dot.';
    return;
  }
  root.innerHTML = `<header class="dn-header dn-subnav" style="flex-wrap:wrap;gap:6px">
    <i class="dn-orb" aria-hidden="true"></i>
    <button class="dn-btn" type="button" data-mode="hub">Antigravity</button>
    <button class="dn-btn" type="button" data-mode="conso">Consommation</button>
    <button class="dn-btn" type="button" data-style hidden>Style vocal</button>
    <button class="dn-btn" type="button" data-keys>Raccourcis</button>
    <button class="dn-btn" type="button" data-follows>Bilan et suivis</button>
    <button class="dn-btn" type="button" data-memory title="Ouvrir la mémoire personnelle dans Obsidian">Mémoire ↗</button>
    ${status.guide ? '<a class="dn-btn" href="/setup-dot.html" target="_blank" rel="noopener">Guide</a>' : ''}
    <button class="dn-btn dn-drawer-only" type="button" data-reduce style="margin-left:auto">Réduire</button>
    <button class="dn-btn" type="button" data-close-hub hidden>Fermer Dot</button>
    <small role="status"></small>
  </header>`;
  root.querySelector('[data-keys]').onclick = chooseShortcuts;
  root.querySelector('[data-follows]').onclick = showFollows;
  root.querySelector('[data-style]').onclick = previewVoiceStyle;
  note = root.querySelector('small');
  memoryButton = root.querySelector('[data-memory]');
  memoryButton.onclick = async () => {
    try {
      const response = await fetch('/api/dot-pc/memory', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Dot-Panel': 'open' },
        cache: 'no-store',
      });
      const { url } = await response.json();
      if (!response.ok || !url?.startsWith('obsidian://open?')) throw Error();
      location.href = url;
    } catch {
      note.textContent = 'Ouvre « Dot personnel » dans ton coffre Obsidian.';
    }
  };
  root.querySelector('[data-reduce]').onclick = reduce;
  root.querySelector('[data-close-hub]').onclick = () => {
    if (
      !window.confirm(
        'Fermer Antigravity ? Un appel en cours sera interrompu et les brouillons non envoyés peuvent être perdus.',
      )
    )
      return;
    drop('hub');
    if (drawer) reduce();
    else render();
  };
  for (const button of root.querySelectorAll('[data-mode]'))
    button.onclick = () => void open(button.dataset.mode);
  for (const toggle of document.querySelectorAll('[data-dot-toggle]')) {
    toggle.title = 'Afficher ou réduire Dot sans quitter cette page';
    toggle.setAttribute('aria-label', toggle.title);
    toggle.onclick = () => {
      if (drawer) return reduce();
      drawer = !full;
      void open('hub');
    };
  }
  window.addEventListener('hashchange', syncProject);
  window.addEventListener('pagehide', () => drop('hub'));
  window.addEventListener('pageshow', (e) => {
    if (e.persisted && (full || drawer)) void open(selected);
  });
  render();
}
export function showDotView(visible) {
  if (!pc) {
    phoneVisible = visible;
    if (!visible || local) return mobile.showDotView(visible);
    // Dot activé sur l'ordinateur : sa page pour téléphone. Sinon, ou en cas de doute, l'assistant classique.
    void fetch('/api/veilleur/mobile/actif', { cache: 'no-store', signal: AbortSignal.timeout(4000) })
      .then(async (r) => r.ok && (await r.json()).actif)
      .catch(() => false)
      .then((active) => {
        if (!phoneVisible) return;
        if (active) location.replace('/m/index.html');
        else mobile.showDotView(true);
      });
    return;
  }
  if (!memoryButton || full === visible) return;
  full = visible;
  drawer = false;
  if (full) void open('hub');
  else render();
}
