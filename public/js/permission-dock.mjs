import { api } from './api.mjs';
import { escapeHtml } from './markdown.mjs';

/**
 * Panneau des autorisations (piste 1) : affiché par-dessus toutes les pages quand Claude, lancé avec
 * « Demander mon accord », veut lancer une commande, télécharger ou modifier un fichier.
 * Il attend ton clic : Autoriser une fois / Refuser. Sans réponse en 10 min, c'est refusé.
 */

const POLL_MS = 2000;
let shownIds = '';
let baseTitle = '';
let busy = false;

function dock() {
  let el = document.getElementById('perm-dock');
  if (!el) {
    el = document.createElement('div');
    el.id = 'perm-dock';
    el.setAttribute('role', 'region');
    el.setAttribute('aria-label', 'Demandes d’autorisation');
    document.body.appendChild(el);
    el.addEventListener('click', onClick);
  }
  return el;
}

function minutesLeft(iso) {
  const ms = new Date(iso).getTime() - Date.now();
  return Math.max(0, Math.ceil(ms / 60000));
}

function cardHtml(r) {
  const hosts = r.hosts?.length
    ? `<div class="perm-hosts">Sites : ${r.hosts.map((h) => `<code class="${r.unknownHosts.includes(h) ? 'perm-unknown' : ''}">${escapeHtml(h)}</code>`).join(' ')}</div>`
    : '';
  const warn = r.unknownHosts?.length
    ? `<div class="perm-warn">Source non reconnue (${r.unknownHosts.map(escapeHtml).join(', ')}) : vérifie avant d’accepter.</div>`
    : '';
  return `
    <div class="perm-card" data-perm="${escapeHtml(r.id)}">
      <div class="perm-head"><strong>${escapeHtml(r.label || 'Claude')}</strong> veut : ${escapeHtml(r.action)}</div>
      ${r.description ? `<div class="perm-desc">${escapeHtml(r.description)}</div>` : ''}
      <pre class="perm-detail">${escapeHtml(r.detail || '(rien de précisé)')}</pre>
      ${hosts}${warn}
      <input class="perm-note" type="text" maxlength="300" placeholder="Raison du refus (facultatif, transmise à Claude)">
      <div class="perm-actions">
        <button class="btn btn-primary" data-perm-allow="${escapeHtml(r.id)}">Autoriser une fois</button>
        <button class="btn btn-danger" data-perm-deny="${escapeHtml(r.id)}">Refuser</button>
        <span class="muted perm-time">refusé d’office dans ${minutesLeft(r.expiresAt)} min</span>
      </div>
    </div>`;
}

async function onClick(e) {
  const allow = e.target.closest('[data-perm-allow]');
  const deny = e.target.closest('[data-perm-deny]');
  const btn = allow || deny;
  if (!btn || busy) return;
  const id = btn.getAttribute(allow ? 'data-perm-allow' : 'data-perm-deny');
  const card = btn.closest('.perm-card');
  const note = card?.querySelector('.perm-note')?.value || '';
  busy = true;
  card?.querySelectorAll('button').forEach((b) => { b.disabled = true; });
  try {
    await api.decidePermission(id, Boolean(allow), note);
    card?.remove();
  } catch (err) {
    card?.querySelectorAll('button').forEach((b) => { b.disabled = false; });
    const msg = document.createElement('div');
    msg.className = 'perm-warn';
    msg.textContent = err.message;
    card?.appendChild(msg);
  } finally {
    busy = false;
    shownIds = '';
    poll();
  }
}

async function poll() {
  let list = [];
  try {
    list = await api.listPermissions();
  } catch {
    return; // serveur injoignable : on réessaie au prochain tour
  }
  const el = dock();
  const ids = list.map((r) => r.id).join(',');
  if (!baseTitle) baseTitle = document.title.replace(/^\(\d+\) /, '');
  document.title = list.length ? `(${list.length}) ${baseTitle}` : baseTitle;
  if (!list.length) el.querySelectorAll('.perm-card').forEach((card) => card.remove());
  el.classList.toggle('open', list.length > 0);
  if (ids === shownIds) {
    // mêmes demandes : on met juste à jour le temps restant (sans effacer une raison en cours de saisie)
    el.querySelectorAll('.perm-card').forEach((card) => {
      const r = list.find((x) => x.id === card.getAttribute('data-perm'));
      const t = card.querySelector('.perm-time');
      if (r && t) t.textContent = `refusé d’office dans ${minutesLeft(r.expiresAt)} min`;
    });
    return;
  }
  const fresh = !shownIds.split(',').filter(Boolean).length || list.some((r) => !shownIds.includes(r.id));
  shownIds = ids;
  // On garde les cartes déjà affichées (raison en cours de saisie), on ajoute les nouvelles.
  const keep = new Set(list.map((r) => r.id));
  el.querySelectorAll('.perm-card').forEach((card) => {
    if (!keep.has(card.getAttribute('data-perm'))) card.remove();
  });
  for (const r of list) {
    if (!el.querySelector(`[data-perm="${CSS.escape(r.id)}"]`)) el.insertAdjacentHTML('beforeend', cardHtml(r));
  }
  el.classList.toggle('open', list.length > 0);
  if (fresh && list.length) {
    try {
      const ctx = new AudioContext();
      const o = ctx.createOscillator();
      const g = ctx.createGain();
      o.frequency.value = 880;
      g.gain.value = 0.05;
      o.connect(g).connect(ctx.destination);
      o.start();
      o.stop(ctx.currentTime + 0.15);
    } catch {
      // pas de son possible : tant pis
    }
  }
}

export function startPermissionDock() {
  dock();
  poll();
  setInterval(poll, POLL_MS);
}
