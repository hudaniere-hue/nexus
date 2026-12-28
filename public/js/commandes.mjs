import { escapeHtml } from './markdown.mjs';

export const navAliases = {
  dashboard: ['cockpit'], t3: ['atelier', 't3', 'discussion'],
  images: ['images', 'image', 'studio', 'studio images', 'vidéos'],
  threads: ['échanges', 'fils', 'fil', 'conversations'],
  demande: ['demande', 'ponctuelle', 'demande ponctuelle'],
  obsidian: ['notes', 'coffre', 'mémoire'], queue: ['file', 'quota'],
  library: ['archives', 'historique'], projects: ['projet', 'fiches'],
  livrables: ['aperçu', 'livrable'], fleet: ['flotte', 'machines'],
};

const fold = (s) => String(s || '').normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().trim().replace(/\s+/g,' ');

export function filterCommands(items, query) {
  const q = fold(query);
  if (!q) return items;
  const pages = [], matches = [];
  for (const item of items) {
    const terms = (item.names || []).map(fold);
    if (terms.includes(q)) pages.push(item);
    else if ([fold(item.label), fold(item.badge), ...terms].some(s => s.includes(q))) matches.push(item);
  }
  return pages.concat(matches);
}

export function trapTab(event, root) {
  if (event.key !== 'Tab') return;
  const items = [...root.querySelectorAll('button,input,textarea,select,a[href],summary,[tabindex]')]
    .filter(el => el.tabIndex >= 0 && !el.matches(':disabled') && !el.closest('[inert]') && el.getClientRects().length);
  const index = items.indexOf(document.activeElement);
  if (index < 0 || (event.shiftKey ? index === 0 : index === items.length - 1)) {
    event.preventDefault();
    (event.shiftKey ? items.at(-1) : items[0])?.focus();
  }
}

export function dismiss(dialog) {
  if (dialog.open) dialog.close();
  dialog.classList.add('hidden');
}

export function displayDialog(dialog) {
  dialog.classList.remove('hidden');
  if (!dialog.open) dialog.showModal();
}

export function setupDialog(dialog) {
  dialog.addEventListener('click', event => { if (event.target === dialog) dismiss(dialog); });
  dialog.addEventListener('cancel', event => {
    event.preventDefault();
    dismiss(dialog);
  });
  dialog.addEventListener('keydown', event => {
    if (event.defaultPrevented || event.isComposing) return;
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      if (!event.repeat) dismiss(dialog);
    } else trapTab(event, dialog);
  });
}

/**
 * `chercher(q, signal)` : résultats du serveur (fils, livrables, demandes), ajoutés sous les commandes. Les commandes
 * répondent tout de suite ; une réponse en retard sur la frappe est ignorée.
 */
export function bindPalette(getItems, refreshNotes, chercher = null) {
  const modal = document.getElementById('palette-modal');
  const input = document.getElementById('palette-input');
  const list = document.getElementById('palette-list');
  const status = document.getElementById('palette-status');
  let selected = '', items = [], session = 0;
  let trouves = { q:'', items:[], etat:'' }, minuterie = null, requete = null;
  const arreter = () => { clearTimeout(minuterie); requete?.abort(); requete = null; };
  modal.addEventListener('close', arreter);
  setupDialog(modal);
  setupDialog(document.getElementById('generic-modal'));

  // Le catalogue peut contenir plusieurs milliers de notes. Le défilement et
  // les flèches alimentent la même liste, sans modifier la recherche en cours.
  const batch = 32;
  let shown = 0;
  const append = (end) => {
    const until = Math.min(end,items.length);
    if (until <= shown) return;
    const markup = items.slice(shown,until).map((item,offset) => {
      const i = shown + offset;
      return `<button type="button" class="palette-item" role="option" tabindex="-1"
        aria-setsize="${items.length}" aria-posinset="${i+1}" aria-selected="false"
        id="option-pal-${i}" data-pal-idx="${i}">
        <span>${escapeHtml(item.label)}${item.detail ? `<small class="palette-detail">${escapeHtml(item.detail)}</small>` : ''}</span>
        <span class="badge badge-muted">${escapeHtml(item.badge)}</span>
      </button>`;
    }).join('');
    list.insertAdjacentHTML('beforeend',markup);
    shown = until;
  };
  const highlight = (index, reveal = true) => {
    const previous = list.querySelector('.active');
    previous?.classList.remove('active');
    previous?.setAttribute('aria-selected','false');
    selected = items[index]?.id || '';
    if (!selected) {
      input.removeAttribute('aria-activedescendant');
      return;
    }
    if (index >= shown) append(index + batch);
    const row = list.children[index];
    row.classList.add('active');
    row.setAttribute('aria-selected','true');
    input.setAttribute('aria-activedescendant',row.id);
    if (reveal) row.scrollIntoView({block:'nearest'});
  };
  list.addEventListener('scroll', () => {
    if (modal.open && shown < items.length && list.scrollTop + list.clientHeight >= list.scrollHeight - 80)
      append(shown + batch);
  }, {passive:true});
  const render = (keep = false) => {
    const scroll = keep ? list.scrollTop : 0;
    const count = keep ? shown : batch;
    const active = keep && list.querySelector('.active');
    const reveal = !active || (active.getBoundingClientRect().top >= list.getBoundingClientRect().top &&
      active.getBoundingClientRect().bottom <= list.getBoundingClientRect().bottom);
    items = filterCommands(getItems(), input.value);
    if (input.value.trim() && trouves.q === fold(input.value)) items = items.concat(trouves.items);
    const enCours = trouves.etat === 'cours' && trouves.q === fold(input.value);
    const index = keep ? items.findIndex(it => it.id === selected) : 0;
    list.innerHTML = items.length ? '' : '<div class="empty-state">' + (enCours ? 'Recherche dans tes fils, livrables et demandes…' : 'Aucun résultat.') + '</div>';
    shown = 0;
    append(Math.max(batch,count,index+1));
    list.scrollTop = scroll;
    highlight(index,reveal);
    const missing = keep && index === -1 && items.length;
    status.classList.toggle('ux-sr', !missing);
    status.textContent = missing ? 'Liste mise à jour. Choisis une commande avec les flèches.'
      : (items.length ? items.length + ' résultat' + (items.length === 1 ? '' : 's') + '.' + (trouves.etat && trouves.etat !== 'cours' && trouves.q === fold(input.value) ? ' ' + trouves.etat : '') : enCours ? 'Recherche…' : 'Aucun résultat.');
  };
  const lancer = () => {
    arreter();
    const q = fold(input.value);
    if (!chercher || q.replace(/\s/g,'').length < 2) { trouves = { q:'', items:[], etat:'' }; return; }
    if (trouves.q === q && trouves.etat !== 'cours') return;
    trouves = { q, items:[], etat:'cours' };
    const texte = input.value.trim();
    minuterie = setTimeout(async () => {
      const appel = requete = new AbortController();
      let suite;
      try { suite = { q, etat:'', ...await chercher(texte, appel.signal) }; }
      catch { suite = { q, items:[], etat:'Fils, livrables et demandes indisponibles.' }; }
      if (appel.signal.aborted || !modal.open || fold(input.value) !== q) return;
      trouves = suite;
      // Garder le choix en cours ; sans aucun résultat jusque-là, prendre le premier.
      render(Boolean(selected));
    }, 180);
  };
  const open = () => {
    if (modal.open) return;
    const pass = ++session;
    trouves = { q:'', items:[], etat:'' };
    input.value = '';
    displayDialog(modal);
    render();
    input.focus();
    refreshNotes().then(() => {
      if (modal.open && pass === session) render(true);
    }).catch(() => {});
  };
  const use = (item) => {
    if (!item || !modal.open) return;
    dismiss(modal);
    item.action();
  };
  list.addEventListener('click', event => {
    const row = event.target.closest('[data-pal-idx]');
    if (row && list.contains(row)) use(items[Number(row.dataset.palIdx)]);
  });
  document.getElementById('open-palette-btn').addEventListener('click', open);
  document.getElementById('palette-close').addEventListener('click', () => dismiss(modal));
  input.addEventListener('input', () => { lancer(); render(); });
  input.addEventListener('keydown', event => {
    if (event.isComposing || !['ArrowDown', 'ArrowUp', 'Enter'].includes(event.key)) return;
    event.preventDefault();
    if (!items.length) return;
    const index = items.findIndex(it => it.id === selected);
    if (event.key === 'Enter') {
      if (!event.repeat && index >= 0) use(items[index]);
      return;
    }
    const down = event.key === 'ArrowDown';
    highlight(index < 0 ? (down ? 0 : items.length - 1) : (index + (down ? 1 : -1) + items.length) % items.length);
    status.classList.add('ux-sr');
  });
  return () => modal.open ? dismiss(modal) : open();
}
