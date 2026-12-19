import { previewChanged, revealReports, readingNotes, notesEvent } from './notes/atelier.mjs';
/**
 * Panneau « Aperçu » (IA -> Humain) à droite de l'Atelier T3.
 *
 * - Dépliable / repliable via le bouton « Aperçu » de la barre T3 ou la touche F10.
 * - Redimensionnable à la souris (largeur retenue), mode Large, Plein écran et Nouvel onglet.
 * - Temps réel via SSE (/api/apercus/flux) : pastille discrète + toast cliquable par défaut,
 *   avec interrupteur « Auto » pour ouvrir automatiquement dès qu'une IA pousse un document.
 * - Bouton « Annoter » (capture la sélection, enregistre la note et/ou la copie formatée pour T3).
 * - Bouton discret « Enregistrer » (Télécharger, Garder dans le projet, Copier mis en forme, Imprimer/PDF).
 */
import { api, subscribeApercusStream } from '../api.mjs';
import { renderDocumentView } from '../apercu-render.mjs';
import { hydrateIcons } from '../icons.mjs';
import { escapeHtml } from '../markdown.mjs';
import { copyRich, copyRichMessage, printSections } from '../output-tools.mjs';
import { playTone } from '../sound.mjs';
import { surTheme } from '../theme.mjs';

const KEY_WIDTH = 'nexus.apercu.width';
const KEY_AUTO = 'nexus.apercu.auto';

const $ = (id) => document.getElementById(id);

const state = {
  wired: false,
  open: false,
  fullscreen: false,
  wide: false,
  autoOpen: false,
  scope: 'all', // 'project' | 'all'
  historyOpen: false,
  tocOpen: false,
  searchOpen: false,
  notesOpen: false,
  saveMenuOpen: false,
  searchQuery: '',
  searchHits: [],
  searchIndex: -1,
  noteQuote: '',
  projectId: '',
  items: [],
  activeId: '',
  activeDoc: null,
  unreadTotal: 0,
  controller: null,
  stopSse: null,
  ctx: null,
  getProjects: () => [],
};

function loadPref(key, fallback) {
  try { return localStorage.getItem(key) ?? fallback; } catch { return fallback; }
}
function savePref(key, val) {
  try { localStorage.setItem(key, String(val)); } catch { /* navigation privée */ }
}

function formatDateShort(iso) {
  if (!iso) return '';
  try {
    return new Date(iso).toLocaleString('fr-FR', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });
  } catch { return ''; }
}

function formatBadgeLabel(fmt) {
  if (fmt === 'markdown') return 'MD';
  if (fmt === 'html') return 'HTML';
  if (fmt === 'svg') return 'SVG';
  if (fmt === 'image') return 'IMG';
  if (fmt === 'code') return 'CODE';
  if (fmt === 'lot') return 'LOT';
  return 'TXT';
}

function visibleItems() {
  const q = ($('ap-hist-search')?.value || '').trim().toLowerCase();
  return state.items.filter((it) => {
    const filter=$('nc-filter')?.hidden?'all':$('nc-filter')?.value;
    if (filter==='none' ? !!it.projectId : state.scope === 'project' && state.projectId && it.projectId !== state.projectId) return false;
    if (filter==='pinned'&&!it.epingle || filter==='unread'&&it.lu) return false;
    if (q && !`${it.titre} ${it.auteur} ${it.resume} ${it.sourcePath}`.toLowerCase().includes(q)) return false;
    return true;
  });
}

function updateBadge() {
  const badge = $('t3-apercu-badge');
  const btn = $('t3-apercu-btn');
  if (!badge) return;
  const n = state.items.filter((x) => !x.lu).length;
  state.unreadTotal = n;
  badge.textContent = n > 9 ? '9+' : String(n);
  badge.hidden = n === 0;
  if (btn) {
    btn.classList.toggle('active', state.open);
    btn.title = n > 0
      ? `Panneau Aperçu (${n} nouveau${n > 1 ? 'x' : ''}) — F10`
      : 'Panneau Aperçu (rapports et visuels IA) — F10';
  }
}

function applyPanelWidth(pct) {
  const clamped = Math.max(26, Math.min(78, Number(pct) || 48));
  const panel = $('t3-apercu-panel');
  if (panel) panel.style.setProperty('--ap-width', `${clamped}%`);
  state.wide = clamped >= 62;
  $('ap-size-btn')?.classList.toggle('active', state.wide);
  savePref(KEY_WIDTH, Math.round(clamped));
}

function syncPanelVisibility() {
  const panel = $('t3-apercu-panel');
  const resizer = $('t3-apercu-resizer');
  if (!panel) return;
  panel.hidden = !state.open;
  previewChanged(state);
  if (resizer) resizer.hidden = !state.open || state.fullscreen;
  panel.classList.toggle('ap-fullscreen', state.open && state.fullscreen);
  $('ap-full-btn')?.classList.toggle('active', state.fullscreen);
  $('ap-auto-btn')?.setAttribute('aria-pressed', state.autoOpen ? 'true' : 'false');
  $('ap-auto-btn')?.classList.toggle('active', state.autoOpen);
  updateBadge();
}

function closeSaveMenu() {
  state.saveMenuOpen = false;
  const menu = $('ap-save-menu');
  if (menu) menu.hidden = true;
}

function renderHistoryList() {
  const box = $('ap-history');
  const listEl = $('ap-history-list');
  if (!box || !listEl) return;
  box.hidden = !state.historyOpen;
  $('ap-history-btn')?.classList.toggle('active', state.historyOpen);

  const scopeProjBtn = $('ap-scope-proj');
  const scopeAllBtn = $('ap-scope-all');
  if (scopeProjBtn && scopeAllBtn) {
    scopeProjBtn.disabled = !state.projectId;
    if (!state.projectId && state.scope === 'project') state.scope = 'all';
    scopeProjBtn.classList.toggle('active', state.scope === 'project');
    scopeAllBtn.classList.toggle('active', state.scope === 'all');
  }

  const list = visibleItems();
  if (!list.length) {
    listEl.innerHTML = `<div class="muted" style="font-size:0.78rem;padding:0.4rem">Aucun aperçu${state.scope === 'project' ? ' pour ce projet' : ''}.</div>`;
    return;
  }
  listEl.innerHTML = list.map((it) => `
    <div class="ap-hist-item ${it.id === state.activeId ? 'active' : ''}" data-ap-open="${escapeHtml(it.id)}" role="button" tabindex="0">
      <div class="ap-hist-main">
        <div class="ap-hist-title">
          ${!it.lu ? '<span class="ap-unread-dot" title="Non lu"></span>' : ''}
          ${it.epingle ? '<span title="Épinglé" style="color:var(--amber)">★</span>' : ''}
          <span>${escapeHtml(it.titre)}</span>
        </div>
        <div class="ap-hist-sub">${escapeHtml(it.auteur || 'IA')} · ${escapeHtml(formatDateShort(it.creeLe))}${it.notes?.length ? ` · ${it.notes.length} note${it.notes.length > 1 ? 's' : ''}` : ''}</div>
      </div>
      <span class="ap-fmt-pill ${escapeHtml(it.format)}">${formatBadgeLabel(it.format)}</span>
      <button type="button" class="ap-icon-btn ap-only-icon" data-ap-del="${escapeHtml(it.id)}" title="Supprimer cet aperçu"><span class="icon-slot" data-icon="trash"></span></button>
    </div>`).join('');
  hydrateIcons(listEl);

  listEl.querySelectorAll('[data-ap-open]').forEach((row) => {
    const openRow = (ev) => {
      if (ev.target.closest('[data-ap-del]')) return;
      selectApercu(row.getAttribute('data-ap-open'), { closeHistory: true });
    };
    row.addEventListener('click', openRow);
    row.addEventListener('keydown', (ev) => { if (ev.key === 'Enter' || ev.key === ' ') { ev.preventDefault(); openRow(ev); } });
  });
  listEl.querySelectorAll('[data-ap-del]').forEach((btn) => {
    btn.addEventListener('click', async (ev) => {
      ev.stopPropagation();
      const id = btn.getAttribute('data-ap-del');
      try {
        const item = state.items.find((x) => x.id === id);
        if (item?.lieAuCoffre && !window.confirm('Supprimer cet original et ses annotations ? La note restera dans le coffre, mais son lien vers cet aperçu ne fonctionnera plus.')) return;
        await api.deleteApercu(id);
        state.items = state.items.filter((x) => x.id !== id);
        if (state.activeId === id) {
          state.activeId = state.items[0]?.id || '';
          if (state.activeId) await selectApercu(state.activeId);
          else renderEmpty();
        }
        renderHistoryList();
        updateBadge();
        state.ctx?.notify?.('Aperçu supprimé.', 'info');
      } catch (err) {
        state.ctx?.notify?.(err.message, 'err');
      }
    });
  });
}

function renderToc(headings) {
  const toc = $('ap-toc');
  const btn = $('ap-toc-btn');
  if (!toc || !btn) return;
  const hasToc = Array.isArray(headings) && headings.length >= 2;
  btn.hidden = !hasToc;
  if (!hasToc) {
    state.tocOpen = false;
    toc.hidden = true;
    return;
  }
  btn.classList.toggle('active', state.tocOpen);
  toc.hidden = !state.tocOpen;
  toc.innerHTML = `<div class="ap-toc-head">Sommaire</div>${headings.map((h) => `<button type="button" class="ap-toc-link lvl-${h.level}" data-toc-id="${escapeHtml(h.id)}">${escapeHtml(h.text)}</button>`).join('')}`;
  toc.querySelectorAll('[data-toc-id]').forEach((b) => {
    b.addEventListener('click', () => {
      const target = $('ap-stage')?.querySelector(`#${CSS.escape(b.getAttribute('data-toc-id'))}`);
      target?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    });
  });
}

function renderNotesDrawer() {
  const drawer = $('ap-notes-drawer');
  const btn = $('ap-notes-btn');
  const doc = state.activeDoc;
  if (!drawer) return;
  const count = doc?.notes?.length || 0;
  if (btn) {
    btn.classList.toggle('active', state.notesOpen);
    const label = btn.querySelector('[data-ap-notes-label]');
    if (label) label.textContent = count ? `Annoter (${count})` : 'Annoter';
  }
  drawer.hidden = !state.notesOpen || !doc;
  if (!state.notesOpen || !doc) return;

  const quoteBox = $('ap-note-quote');
  const quoteText = $('ap-note-quote-text');
  if (quoteBox && quoteText) {
    quoteBox.hidden = !state.noteQuote;
    quoteText.textContent = state.noteQuote;
  }

  const list = $('ap-notes-list');
  if (!list) return;
  if (!count) {
    list.innerHTML = '<div class="muted" style="font-size:0.76rem">Aucune note enregistrée. Sélectionne un passage dans un rapport pour le citer, puis copie vers T3 ou enregistre la note.</div>';
    return;
  }
  list.innerHTML = doc.notes.map((n) => `
    <div class="ap-note-item">
      <div class="ap-note-item-top">
        <span><strong>${escapeHtml(n.auteur || 'Toi')}</strong> · ${escapeHtml(formatDateShort(n.le))}</span>
        <span class="flex-gap">
          <button type="button" class="btn btn-ghost btn-sm" data-note-copy="${escapeHtml(n.id)}" title="Copier cette note pour T3">Copier</button>
          <button type="button" class="btn btn-ghost btn-sm" data-note-del="${escapeHtml(n.id)}" title="Supprimer cette note">×</button>
        </span>
      </div>
      ${n.extrait ? `<blockquote>${escapeHtml(n.extrait)}</blockquote>` : ''}
      <div style="white-space:pre-wrap">${escapeHtml(n.texte)}</div>
    </div>`).join('');

  list.querySelectorAll('[data-note-copy]').forEach((b) => {
    b.addEventListener('click', async () => {
      const note = doc.notes.find((x) => x.id === b.getAttribute('data-note-copy'));
      if (!note) return;
      await copyAnnotationForT3(doc.titre, note.extrait, note.texte);
    });
  });
  list.querySelectorAll('[data-note-del]').forEach((b) => {
    b.addEventListener('click', async () => {
      try {
        const updated = await api.deleteApercuNote(doc.id, b.getAttribute('data-note-del'));
        state.activeDoc = { ...state.activeDoc, ...updated };
        syncItemInList(updated);
        renderNotesDrawer();
        renderHistoryList();
      } catch (err) {
        state.ctx?.notify?.(err.message, 'err');
      }
    });
  });
}

async function copyAnnotationForT3(title, excerpt, text) {
  const parts = [`[Retour sur l’aperçu « ${title} »]`];
  if (excerpt) parts.push(`> ${excerpt.replace(/\n/g, '\n> ')}`);
  if (text) parts.push(text);
  try {
    await navigator.clipboard.writeText(parts.join('\n'));
    state.ctx?.notify?.('Annotation copiée : colle-la dans T3 (Ctrl+V).', 'ok');
  } catch {
    state.ctx?.notify?.('Le navigateur a refusé la copie dans le presse-papiers.', 'err');
  }
}

function updateDocBar() {
  const bar = $('ap-docbar');
  const doc = state.activeDoc;
  if (!bar) return;
  bar.hidden = !doc;
  previewChanged(state);
  if (!doc) return;
  $('ap-doc-fmt').textContent = formatBadgeLabel(doc.format);
  $('ap-doc-fmt').className = `ap-fmt-pill ${doc.format}`;
  $('ap-doc-title').textContent = doc.titre;
  $('ap-doc-title').title = doc.resume || doc.sourcePath || doc.titre;
  $('ap-doc-sub').textContent = `${doc.auteur || 'IA'} · ${formatDateShort(doc.creeLe)}`;
  if (state.ctx?.state?.obsidian?.linked?.length) {
    const owner=state.getProjects().find(p=>p.id===doc.projectId);
    $('ap-doc-sub').textContent+=' · '+(owner?.name||(doc.projectId?'Autre projet':'Sans projet'));
  }
  const pin = $('ap-pin-btn');
  if (pin) {
    pin.disabled = !!doc.lieAuCoffre;
    pin.title = doc.lieAuCoffre ? 'Original conservé pour une note du coffre' : 'Épingler (protégé contre la purge)';
  }
  $('ap-pin-btn')?.classList.toggle('active', Boolean(doc.epingle));
  $('ap-pin-btn')?.setAttribute('aria-pressed', doc.epingle ? 'true' : 'false');
  $('ap-search-btn').hidden = !['markdown', 'text', 'code'].includes(doc.format);
  const saveCopyRich = $('ap-save-copy-rich');
  if (saveCopyRich) saveCopyRich.hidden = doc.format !== 'markdown';
  const saveProjBtn = $('ap-save-project');
  if (saveProjBtn) {
    const pid = doc.projectId || state.projectId;
    const proj = state.getProjects().find((p) => p.id === pid);
    saveProjBtn.disabled = !proj;
    saveProjBtn.querySelector('span:last-child').textContent = proj
      ? `Garder dans « ${proj.name} »`
      : 'Garder dans un projet (aucun actif)';
  }
  renderNotesDrawer();
}

function renderEmpty() {
  state.controller?.destroy();
  state.controller = null;
  state.activeDoc = null;
  state.activeId = '';
  updateDocBar();
  renderToc([]);
  const stage = $('ap-stage');
  if (!stage) return;
  stage.innerHTML = `
    <div class="ap-empty">
      <div class="ap-empty-card">
        <h3>Panneau Aperçu prêt</h3>
        <p>Tes IA peuvent pousser ici leurs longs rapports Markdown (avec sommaire, Mermaid et Chart.js), leurs visuels HTML interactifs ou leurs schémas — sans jamais bloquer dans le chat.</p>
        <div class="ap-empty-cmd">node outils\\nexus.mjs presenter --titre "Mon rapport" --fichier rapport.md</div>
        <div class="flex-gap" style="justify-content:center">
          <button type="button" class="btn btn-primary btn-sm" id="ap-empty-upload"><span class="icon-slot" data-icon="upload"></span> Ouvrir un fichier local…</button>
        </div>
        <p class="muted" style="font-size:0.74rem">Tu peux aussi glisser-déposer un fichier (.md, .html, .svg, image) directement ici. Raccourci : <kbd>F10</kbd>.</p>
      </div>
    </div>`;
  hydrateIcons(stage);
  stage.querySelector('#ap-empty-upload')?.addEventListener('click', () => $('ap-file-input')?.click());
}

function syncItemInList(updated) {
  const idx = state.items.findIndex((x) => x.id === updated.id);
  if (idx >= 0) state.items[idx] = { ...state.items[idx], ...updated };
  else state.items.unshift(updated);
}

async function selectApercu(id, { closeHistory = false } = {}) {
  if (!id) { renderEmpty(); return; }
  if (closeHistory) state.historyOpen = false;
  closeSaveMenu();
  if(state.activeId && state.activeId!==id){
    const area=$('ap-note-input');
    state.annotationDrafts ||= new Map();
    if(area.value||state.noteQuote)state.annotationDrafts.set(state.activeId,{text:area.value,quote:state.noteQuote});
    else state.annotationDrafts.delete(state.activeId);
    const draft=state.annotationDrafts.get(id);
    area.value=draft?.text||'';state.noteQuote=draft?.quote||'';
    state.notesOpen=Boolean(draft);
  }
  state.activeId = id;
  state.activeDoc = null;
  updateDocBar();
  const stage = $('ap-stage');
  if (stage) stage.innerHTML = '<div class="loading-state">Chargement de l’aperçu…</div>';
  try {
    const doc = await api.getApercu(id, true);
    if (state.activeId !== id) return;
    state.activeDoc = doc;
    syncItemInList(doc);
    state.controller?.destroy();
    state.controller = await renderDocumentView(stage, doc, {
      rawUrl: `/api/apercus/${encodeURIComponent(doc.id)}/rendu`,
      onCopied: () => state.ctx?.notify?.('Code copié.', 'ok'),
      notify: (m, t) => state.ctx?.notify?.(m, t),
    });
    // Sommaire ouvert par défaut sur les rapports longs (>= 4 titres) si l'écran est assez large
    state.tocOpen = state.controller.headings.length >= 4 && ($('t3-apercu-panel')?.clientWidth || 0) >= 680;
    renderToc(state.controller.headings);
    updateDocBar();
    renderHistoryList();
    updateBadge();
    if (state.searchOpen && state.searchQuery) runSearch(state.searchQuery);
  } catch (err) {
    if (stage) stage.innerHTML = `<div class="ap-empty"><div class="ap-empty-card"><h3>Impossible d’ouvrir cet aperçu</h3><p>${escapeHtml(err.message)}</p></div></div>`;
  }
}

function runSearch(query) {
  state.searchQuery = query;
  const hits = state.controller?.search(query) || [];
  state.searchHits = hits;
  state.searchIndex = hits.length ? 0 : -1;
  updateSearchCount();
  if (hits.length) focusSearchHit(0);
}

function focusSearchHit(idx) {
  const hits = state.searchHits;
  if (!hits.length) return;
  hits.forEach((m) => m.classList.remove('current'));
  state.searchIndex = ((idx % hits.length) + hits.length) % hits.length;
  const cur = hits[state.searchIndex];
  cur.classList.add('current');
  cur.scrollIntoView({ behavior: 'smooth', block: 'center' });
  updateSearchCount();
}

function updateSearchCount() {
  const el = $('ap-search-count');
  if (!el) return;
  if (!state.searchQuery.trim()) { el.textContent = ''; return; }
  el.textContent = state.searchHits.length ? `${state.searchIndex + 1} / ${state.searchHits.length}` : '0 / 0';
}

async function importLocalFile(file) {
  if (!file) return;
  const ext = (file.name.match(/\.[^.]+$/)?.[0] || '').toLowerCase();
  const isImg = ['.png', '.jpg', '.jpeg', '.webp', '.gif'].includes(ext);
  try {
    let payload;
    if (isImg) {
      const b64 = await new Promise((resolve, reject) => {
        const r = new FileReader();
        r.onload = () => resolve(String(r.result || '').split(',')[1] || '');
        r.onerror = () => reject(new Error('Lecture du fichier impossible.'));
        r.readAsDataURL(file);
      });
      payload = { titre: file.name.replace(/\.[^.]+$/, ''), format: 'image', contenuB64: b64, sourcePath: file.name };
    } else {
      const text = await file.text();
      payload = { titre: file.name.replace(/\.[^.]+$/, ''), format: '', contenu: text, sourcePath: file.name };
    }
    const created = await api.createApercu({ ...payload, projectId: state.projectId, auteur: 'Toi' });
    syncItemInList(created);
    await ouvrirApercuPanel({ id: created.id });
    state.ctx?.notify?.(`« ${created.titre} » ouvert dans Aperçu.`, 'ok');
  } catch (err) {
    state.ctx?.notify?.(err.message, 'err');
  }
}

async function refreshList({ autoSelect = false } = {}) {
  try {
    const res = await api.listApercus({ limit: 100 });
    state.items = res.apercus || [];
    updateBadge();
    renderHistoryList();
    if (autoSelect && !state.activeId && state.items.length) {
      const preferred = state.projectId ? state.items.find((x) => x.projectId === state.projectId) : null;
      await selectApercu((preferred || state.items[0]).id);
    } else if (!state.items.length && state.open) {
      renderEmpty();
    }
  } catch {
    // serveur momentanément indisponible
  }
}

function handleSseEvent(ev) {
  if (!ev || !ev.type) return;
  if (ev.type==='memoire-notes') { notesEvent(ev); return; }
  if (ev.type === 'created' && ev.apercu) {
    syncItemInList(ev.apercu);
    updateBadge();
    renderHistoryList();
    const isFromOther = ev.apercu.auteur !== 'Toi';
    const busy = readingNotes() || Boolean($('ap-note-input')?.value.trim()) ||
      Boolean(document.querySelector('dialog[open]')) || (state.ctx?.state?.obsidian?.linked?.length && ev.apercu.projectId!==state.projectId);
    if (state.autoOpen && !busy) {
      ouvrirApercuPanel({ id: ev.apercu.id });
    } else if (!busy && state.open && !state.activeId) {
      selectApercu(ev.apercu.id);
    } else if (isFromOther) {
      playTone('done', Boolean(state.ctx?.state?.settings?.soundEnabled));
      showClickableToast(`Nouvel aperçu : « ${ev.apercu.titre} » — cliquer pour ouvrir`, () => {
        state.ctx?.openT3?.({ apercuId: ev.apercu.id });
      });
    }
    return;
  }
  if ((ev.type === 'updated' || ev.type === 'note') && ev.apercu) {
    syncItemInList(ev.apercu);
    if (state.activeId === ev.apercu.id && state.activeDoc) {
      state.activeDoc = { ...state.activeDoc, ...ev.apercu };
      updateDocBar();
    }
    updateBadge();
    renderHistoryList();
    return;
  }
  if (ev.type === 'deleted' && ev.id) {
    state.items = state.items.filter((x) => x.id !== ev.id);
    if (state.activeId === ev.id) {
      state.activeId = '';
      if (state.items.length && state.open) selectApercu(state.items[0].id);
      else renderEmpty();
    }
    updateBadge();
    renderHistoryList();
  }
}

function showClickableToast(message, onClick) {
  const stack = $('toast-stack');
  if (!stack) return;
  const el = document.createElement('button');
  el.type = 'button';
  el.className = 'toast ok';
  el.style.cssText = 'cursor:pointer;text-align:left;border:0;font:inherit';
  el.textContent = message;
  el.addEventListener('click', () => { el.remove(); onClick?.(); });
  stack.appendChild(el);
  setTimeout(() => el.remove(), 6500);
}

function wireResizer() {
  const resizer = $('t3-apercu-resizer');
  const stage = document.querySelector('.t3-stage');
  if (!resizer || !stage) return;

  resizer.addEventListener('dblclick', () => applyPanelWidth(48));

  resizer.addEventListener('pointerdown', (ev) => {
    if (ev.button !== 0 || state.fullscreen) return;
    ev.preventDefault();
    resizer.setPointerCapture(ev.pointerId);
    stage.classList.add('ap-resizing');

    const onMove = (e) => {
      const rect = stage.getBoundingClientRect();
      if (!rect.width) return;
      const pct = ((rect.right - e.clientX) / rect.width) * 100;
      applyPanelWidth(pct);
    };
    const onUp = () => {
      stage.classList.remove('ap-resizing');
      resizer.removeEventListener('pointermove', onMove);
      resizer.removeEventListener('pointerup', onUp);
      resizer.removeEventListener('pointercancel', onUp);
    };
    resizer.addEventListener('pointermove', onMove);
    resizer.addEventListener('pointerup', onUp);
    resizer.addEventListener('pointercancel', onUp);
  });
}

function wireOnce() {
  if (state.wired) return;
  state.wired = true;

  state.autoOpen = loadPref(KEY_AUTO, '0') === '1';
  applyPanelWidth(Number(loadPref(KEY_WIDTH, '48')) || 48);
  wireResizer();

  $('t3-apercu-btn')?.addEventListener('click', () => toggleApercuPanel());
  $('ap-close-btn')?.addEventListener('click', () => fermerApercuPanel());

  $('ap-history-btn')?.addEventListener('click', () => {
    state.historyOpen = !state.historyOpen;
    renderHistoryList();
  });
  $('nc-filter')?.addEventListener('change',()=>renderHistoryList());
  $('ap-hist-search')?.addEventListener('input', () => renderHistoryList());
  $('ap-scope-proj')?.addEventListener('click', () => { state.scope = 'project'; renderHistoryList(); });
  $('ap-scope-all')?.addEventListener('click', () => { state.scope = 'all'; renderHistoryList(); });

  $('ap-auto-btn')?.addEventListener('click', () => {
    state.autoOpen = !state.autoOpen;
    savePref(KEY_AUTO, state.autoOpen ? '1' : '0');
    syncPanelVisibility();
    state.ctx?.notify?.(state.autoOpen
      ? 'Ouverture automatique activée : Aperçu s’ouvrira dès qu’une IA pousse un document.'
      : 'Ouverture automatique désactivée : une pastille te préviendra.', 'info');
  });

  $('ap-size-btn')?.addEventListener('click', () => {
    state.fullscreen = false;
    applyPanelWidth(state.wide ? 48 : 68);
    syncPanelVisibility();
  });

  $('ap-full-btn')?.addEventListener('click', () => {
    state.fullscreen = !state.fullscreen;
    syncPanelVisibility();
  });

  $('ap-tab-btn')?.addEventListener('click', () => {
    if (!state.activeDoc) return;
    window.open(`/apercu.html?id=${encodeURIComponent(state.activeDoc.id)}`, '_blank', 'noopener');
  });

  $('ap-upload-btn')?.addEventListener('click', () => $('ap-file-input')?.click());
  $('ap-file-input')?.addEventListener('change', (ev) => {
    const f = ev.target.files?.[0];
    ev.target.value = '';
    if (f) importLocalFile(f);
  });

  // Glisser-déposer sur le panneau
  const panel = $('t3-apercu-panel');
  if (panel) {
    let dragDepth = 0;
    panel.addEventListener('dragenter', (e) => {
      if (!e.dataTransfer?.types?.includes('Files')) return;
      e.preventDefault();
      dragDepth += 1;
      panel.classList.add('ap-dragover');
    });
    panel.addEventListener('dragover', (e) => {
      if (e.dataTransfer?.types?.includes('Files')) e.preventDefault();
    });
    panel.addEventListener('dragleave', () => {
      dragDepth = Math.max(0, dragDepth - 1);
      if (dragDepth === 0) panel.classList.remove('ap-dragover');
    });
    panel.addEventListener('drop', (e) => {
      e.preventDefault();
      dragDepth = 0;
      panel.classList.remove('ap-dragover');
      const file = e.dataTransfer?.files?.[0];
      if (file) {revealReports();importLocalFile(file);}
    });
  }

  // Épingler
  $('ap-pin-btn')?.addEventListener('click', async () => {
    if (!state.activeDoc) return;
    try {
      const updated = await api.updateApercu(state.activeDoc.id, { epingle: !state.activeDoc.epingle });
      state.activeDoc = { ...state.activeDoc, ...updated };
      syncItemInList(updated);
      updateDocBar();
      renderHistoryList();
      state.ctx?.notify?.(updated.epingle ? 'Aperçu épinglé (protégé contre la purge).' : 'Aperçu désépinglé.', 'info');
    } catch (err) {
      state.ctx?.notify?.(err.message, 'err');
    }
  });

  // Sommaire
  $('ap-toc-btn')?.addEventListener('click', () => {
    state.tocOpen = !state.tocOpen;
    renderToc(state.controller?.headings || []);
  });

  // Recherche interne
  $('ap-search-btn')?.addEventListener('click', () => {
    state.searchOpen = !state.searchOpen;
    $('ap-searchbar').hidden = !state.searchOpen;
    $('ap-search-btn').classList.toggle('active', state.searchOpen);
    if (state.searchOpen) {
      $('ap-search-input')?.focus();
      $('ap-search-input')?.select();
    } else {
      runSearch('');
    }
  });
  $('ap-search-input')?.addEventListener('input', (e) => runSearch(e.target.value));
  $('ap-search-input')?.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') { e.preventDefault(); focusSearchHit(state.searchIndex + (e.shiftKey ? -1 : 1)); }
    if (e.key === 'Escape') { e.preventDefault(); $('ap-search-btn')?.click(); }
  });
  $('ap-search-prev')?.addEventListener('click', () => focusSearchHit(state.searchIndex - 1));
  $('ap-search-next')?.addEventListener('click', () => focusSearchHit(state.searchIndex + 1));
  $('ap-search-close')?.addEventListener('click', () => { if (state.searchOpen) $('ap-search-btn')?.click(); });

  // Annoter
  $('ap-notes-btn')?.addEventListener('click', () => {
    if (!state.activeDoc) return;
    if (!state.notesOpen) {
      const sel = state.controller?.getSelectionText() || '';
      if (sel) state.noteQuote = sel;
    }
    state.notesOpen = !state.notesOpen;
    renderNotesDrawer();
    if (state.notesOpen) setTimeout(() => $('ap-note-input')?.focus(), 30);
  });
  $('ap-notes-close')?.addEventListener('click', () => { state.notesOpen = false; renderNotesDrawer(); });
  $('ap-note-quote-clear')?.addEventListener('click', () => { state.noteQuote = ''; renderNotesDrawer(); });

  $('ap-note-save')?.addEventListener('click', async () => {
    const doc = state.activeDoc;
    const input = $('ap-note-input');
    if (!doc || !input) return;
    const texte = input.value.trim();
    if (!texte) { input.focus(); return; }
    try {
      const res = await api.addApercuNote(doc.id, { texte, extrait: state.noteQuote, auteur: 'Toi' });
      state.activeDoc = { ...state.activeDoc, ...res.apercu };
      syncItemInList(res.apercu);
      input.value = '';
      state.noteQuote = '';
      renderNotesDrawer();
      renderHistoryList();
      state.ctx?.notify?.('Note enregistrée sur cet aperçu.', 'ok');
    } catch (err) {
      state.ctx?.notify?.(err.message, 'err');
    }
  });

  $('ap-note-copy')?.addEventListener('click', async () => {
    const doc = state.activeDoc;
    const input = $('ap-note-input');
    if (!doc || !input) return;
    const texte = input.value.trim();
    if (!texte && !state.noteQuote) { input.focus(); return; }
    await copyAnnotationForT3(doc.titre, state.noteQuote, texte);
  });

  // Menu discret « Enregistrer »
  $('ap-save-btn')?.addEventListener('click', (ev) => {
    ev.stopPropagation();
    state.saveMenuOpen = !state.saveMenuOpen;
    $('ap-save-menu').hidden = !state.saveMenuOpen;
  });
  document.addEventListener('click', (ev) => {
    if (state.saveMenuOpen && !ev.target.closest('.ap-save-wrap')) closeSaveMenu();
  });

  $('ap-save-download')?.addEventListener('click', () => {
    closeSaveMenu();
    if (!state.activeDoc) return;
    window.location.assign(`/api/apercus/${encodeURIComponent(state.activeDoc.id)}/rendu?telecharger=1`);
  });

  $('ap-save-project')?.addEventListener('click', async () => {
    closeSaveMenu();
    const doc = state.activeDoc;
    const pid = doc?.projectId || state.projectId;
    if (!doc || !pid) return;
    try {
      const res = await api.saveApercuToProject(doc.id, pid);
      state.activeDoc = { ...state.activeDoc, ...res.apercu };
      syncItemInList(res.apercu);
      updateDocBar();
      renderHistoryList();
      state.ctx?.notify?.(`Enregistré dans le projet (${res.fichier.nom}). Retrouve-le dans Projets → Documents.`, 'ok');
    } catch (err) {
      state.ctx?.notify?.(err.message, 'err');
    }
  });

  $('ap-save-copy-rich')?.addEventListener('click', async () => {
    closeSaveMenu();
    const doc = state.activeDoc;
    if (!doc || doc.format !== 'markdown') return;
    const result = await copyRich([{ heading: doc.titre, markdown: doc.contenu || '' }]);
    const [msg, kind] = copyRichMessage(result);
    state.ctx?.notify?.(msg, kind);
  });

  $('ap-save-print')?.addEventListener('click', () => {
    closeSaveMenu();
    const doc = state.activeDoc;
    if (!doc) return;
    if (doc.format === 'markdown') {
      printSections(doc.titre, [{ markdown: doc.contenu || '' }]);
    } else if (doc.format === 'html') {
      window.open(`/apercu.html?id=${encodeURIComponent(doc.id)}&print=1`, '_blank', 'noopener');
    } else {
      window.print();
    }
  });

  // Synchronisation thème clair/sombre (Mermaid, Chart.js, iframe HTML)
  surTheme(() => { state.controller?.syncTheme?.(); });

  // Flux temps réel SSE (actif tant que la page NEXUS est ouverte)
  state.stopSse = subscribeApercusStream(handleSseEvent);
  refreshList();
}

export function initApercu({ ctx, getProjects }) {
  if (ctx) state.ctx = ctx;
  if (getProjects) state.getProjects = getProjects;
  wireOnce();
  syncPanelVisibility();
}

export function setApercuProject(projectId) {
  state.projectId = projectId || '';
  if (state.wired) {
    updateDocBar();
    renderHistoryList();
  }
}

export async function ouvrirApercuPanel({ id = '' } = {}) {
  wireOnce();
  state.open = true;
  syncPanelVisibility();
  if (id) {
    revealReports();
    await selectApercu(id, { closeHistory: true });
    return;
  }
  if (readingNotes()) return;
  await refreshList({ autoSelect: true });
  if (state.activeId && !state.activeDoc) await selectApercu(state.activeId);
  else if (!state.items.length) renderEmpty();
}

export function fermerApercuPanel() {
  state.open = false;
  state.fullscreen = false;
  closeSaveMenu();
  syncPanelVisibility();
}

export function toggleApercuPanel() {
  if (state.open) fermerApercuPanel();
  else ouvrirApercuPanel();
}
