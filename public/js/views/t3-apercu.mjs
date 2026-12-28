import { previewChanged, revealReports, readingNotes, notesEvent, preparerDecision } from './notes/atelier.mjs';
import { annotations } from './livrables-annotations.mjs';
import { cibleAtelier } from '../atelier-pont.mjs';
import { comparerLivrables, exporterLivrable } from '../livrables-rendu.mjs';
import {
  nomProjet, nomSource, cibleSource, correspond, dernierResultat, fichierLocal,
  ajouterVersion, confirmerCapture, ouvrirSource, classerLivrable,
} from './livrables-actions.mjs';
import { api, subscribeApercusStream } from '../api.mjs';
import { renderDocumentView } from '../apercu-render.mjs';
import { hydrateIcons } from '../icons.mjs';
import { escapeHtml } from '../markdown.mjs';
import { copyRich, copyRichMessage } from '../output-tools.mjs';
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
  scope: 'all',
  t3Project: '',
  target: null,
  standalone: false,
  versions: [],
  listTicket: 0,
  ticket: 0,
  versionsTicket: 0,
  contextTicket: 0,
  rendered: '',
  comparing: '',
  cancel: null,
  next: null,
  total: 0,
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


let notes, refreshTimer;
const notify = (msg, type = 'info') => state.ctx?.notify(msg, type);
const fail = err => notify(err.message || 'Action impossible.', 'err');
const on = (id, event, fn) => $(id)?.addEventListener(event, e => {
  Promise.resolve().then(() => fn(e)).catch(fail);
});
const usable = () => state.open && state.ctx?.activeView() === (state.standalone ? 'livrables' : 't3');
const pageSize = 40;

function projectName(id) { return nomProjet(state.ctx,id); }
function showNotesState() {
  // En page autonome, seule la note du projet propriétaire du livrable peut être créée.
  const owner = state.standalone ? state.activeDoc?.projectId || state.projectId : state.projectId;
  previewChanged({projectId:owner,activeDoc:state.activeDoc,open:usable()});
  $('nc-filter').hidden = false;
}

function updateBadge() {
  for (const [id,n] of [['t3-apercu-badge', state.unreadScoped ?? state.unreadTotal], ['lv-unread',state.unreadTotal]]) {
    const badge = $(id);
    if (!badge) continue;
    badge.textContent = n > 99 ? '99+' : String(n);
    badge.hidden = !n;
    badge.title = n + ' version(s) à lire';
  }
  $('t3-apercu-btn')?.classList.toggle('active', state.open && !state.standalone);
  $('t3-apercu-btn')?.setAttribute('aria-expanded',String(state.open && !state.standalone));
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
  showNotesState();
  if (resizer) resizer.hidden = state.standalone || !state.open || state.fullscreen;
  panel.classList.toggle('ap-fullscreen', !state.standalone && state.open && state.fullscreen);
  $('ap-full-btn')?.classList.toggle('active', state.fullscreen);
  $('ap-auto-btn')?.setAttribute('aria-pressed', state.autoOpen ? 'true' : 'false');
  $('ap-auto-btn')?.classList.toggle('active', state.autoOpen);
  updateBadge();
}

function closeSaveMenu() {
  state.saveMenuOpen = false;
  const menu = $('ap-save-menu');
  const trigger = $('ap-save-btn');
  if (menu) {
    const restore = menu.contains(document.activeElement);
    if (menu.matches(':popover-open')) menu.hidePopover();
    menu.hidden = true;
    if (restore) trigger?.focus({preventScroll:true});
  }
  trigger?.setAttribute('aria-expanded','false');
}

function positionSaveMenu() {
  if (!state.saveMenuOpen) return;
  const trigger = $('ap-save-btn').getBoundingClientRect();
  const menu = $('ap-save-menu');
  const bottom = innerHeight - trigger.bottom - 12;
  const above = trigger.top - 12;
  const up = bottom < menu.scrollHeight && above > bottom;
  menu.style.maxHeight = Math.max(100, Math.min(490, up ? above : bottom)) + 'px';
  const left = Math.max(8, Math.min(innerWidth - 8, trigger.right) - menu.offsetWidth);
  menu.style.left = left + 'px';
  menu.style.top = Math.max(8, Math.min(innerHeight - menu.offsetHeight - 8,
    up ? trigger.top - 5 - menu.offsetHeight : trigger.bottom + 5)) + 'px';
}


function scopeQuery() {
  const thread = state.scope === 'thread' ? state.target : null;
  const filter = $('nc-filter').value;
  return {
    projectId: state.scope === 'all' || filter === 'none' ? '' : state.projectId,
    threadId: thread?.threadId, environmentId: thread?.environmentId, kind: thread?.kind,
    filter, q: $('ap-hist-search').value.trim(), latest: true, compact:true,
  };
}

function inScope(doc) {
  if (!doc) return false;
  if (state.scope !== 'all' && (doc.projectId || '') !== state.projectId) return false;
  if (state.scope === 'thread' && (!state.target?.threadId || doc.origin?.threadId !== state.target.threadId
    || doc.origin?.kind !== state.target.kind || (doc.origin.environmentId || '') !== (state.target.environmentId || ''))) return false;
  return true;
}

// Sur les portables, la liste et les annotations partagent le même espace
// latéral. La fermeture des annotations rétablit le choix de l'utilisateur.
function sharedSidebar() {
  return state.standalone && $('t3-apercu-panel').clientWidth < 1080;
}

function syncHistoryVisibility() {
  const visible = state.historyOpen && !(sharedSidebar() && !$('ap-notes-drawer').hidden);
  $('ap-history').hidden = !visible;
  $('ap-history-btn').classList.toggle('active',visible);
  $('ap-history-btn').setAttribute('aria-expanded',String(visible));
  $('t3-apercu-panel').classList.toggle('lv-list',visible);
}

function updateTools() {
  const sel = $('lv-project');
  const projects = state.ctx?.state?.projects || [];
  const text = '<option value="">Tous les projets</option>' + projects.map(p =>
    '<option value="' + escapeHtml(p.id) + '">' + escapeHtml(p.name) + '</option>').join('');
  if (sel.dataset.signature !== text) { sel.innerHTML = text; sel.dataset.signature = text; }
  sel.hidden = !state.standalone;
  sel.value = state.scope === 'all' ? '' : state.projectId;
  $('ap-scope-proj').disabled = !state.projectId;
  $('lv-scope-thread').hidden = !state.target?.threadId;
  $('lv-latest').hidden = !state.target?.threadId || readingNotes();
  for (const [name,id] of [['thread','lv-scope-thread'],['project','ap-scope-proj'],['all','ap-scope-all']]) {
    $(id).classList.toggle('active', state.scope === name);
    $(id).setAttribute('aria-pressed',String(state.scope === name));
  }
  syncHistoryVisibility();
  $('ap-tab-btn').disabled = !state.activeDoc;
}

function renderHistoryList() {
  updateTools();
  const box = $('ap-history-list');
  const previous = box.contains(document.activeElement) ? document.activeElement.dataset : null;
  $('lv-count').textContent = state.total + (state.total > 1 ? ' livrables' : ' livrable');
  $('lv-more').hidden = state.next == null;
  if (!state.items.length) {
    box.innerHTML = '<div class="lv-sub lv-no-results">Aucun document dans cette sélection.</div>';
    return;
  }
  box.innerHTML = state.items.map(it => {
    const selected = it.id === state.activeId || it.documentId === state.activeDoc?.documentId;
    const versions = it.versions > 1 ? ' · V' + it.revision : '';
    const status = it.valide ? 'Validée' : it.ouvertes ? it.ouvertes + ' à revoir' : '';
    return '<div class="ap-hist-item' + (selected ? ' active' : '') + '">' +
      '<button class="lv-item" data-ap-open="' + escapeHtml(it.id) + '" aria-current="' + selected + '">' +
        '<span class="lv-card-line"><span class="ap-fmt-pill ' + escapeHtml(it.format) + '">' + formatBadgeLabel(it.format) + versions + '</span>' +
        (status ? '<span class="lv-status">' + status + '</span>' : '') +
        (it.epingle ? '<span title="Épinglé" class="lv-star">★</span>' : '') +
        (!it.lu ? '<span class="ap-unread-dot" title="Non lu" aria-label="Non lu"></span>' : '') + '</span>' +
        '<span class="ap-hist-title">' + escapeHtml(it.titre) + '</span>' +
        '<span class="ap-hist-sub">' + escapeHtml(projectName(it.projectId)) + ' · ' + escapeHtml(it.auteur) + '</span>' +
        '<span class="lv-sub">' + escapeHtml(formatDateShort(it.creeLe)) + '</span>' +
      '</button><button type="button" class="ap-icon-btn ap-only-icon" data-ap-del="' + escapeHtml(it.id) +
      '" title="Supprimer cette version" aria-label="Supprimer ' + escapeHtml(it.titre) + '"' +
      (it.lieAuCoffre || it.valide ? ' disabled' : '') + '><span class="icon-slot" data-icon="trash"></span></button></div>';
  }).join('');
  hydrateIcons(box);
  if (previous && !$('ap-history').hidden) {
    const key = previous.apOpen ? 'apOpen' : 'apDel';
    const match = [...box.querySelectorAll('button')].find(btn => previous[key] && btn.dataset[key] === previous[key]);
    (match && !match.disabled ? match : $('ap-hist-search')).focus({preventScroll:true});
  }
}

async function refreshList({autoSelect=false, more=false, keep=false}={}) {
  const query = scopeQuery();
  const ticket = ++state.listTicket;
  let offset = more ? state.next : 0;
  if (offset == null) return;
  let fresh = more ? state.items.slice() : [];
  const size = keep ? state.items.length : 0;
  try {
    let result;
    do {
      result = await api.listApercus({ ...query, limit:pageSize, offset });
      if (ticket !== state.listTicket) return;
      fresh.push(...result.apercus);
      offset = result.suite;
    } while (offset != null && fresh.length < size && offset > 0);
    state.items = [...new Map(fresh.map(it => [it.id,it])).values()];
    state.total = result.resultats;
    state.next = result.suite;
    state.unreadTotal = result.nonLus;
    state.unreadScoped = result.nonLusSelection;
    updateBadge();
    renderHistoryList();
    if (autoSelect && usable() && !state.activeId && !readingNotes()) {
      // Jamais de repli sur le résultat d'un autre projet ou d'un autre fil.
      const doc = state.items.find(inScope);
      if (doc && state.scope !== 'all') await selectApercu(doc.id, {follow:false});
      else renderEmpty();
    }
  } catch (e) {
    if (ticket !== state.listTicket) return;
    $('lv-count').textContent = 'Liste indisponible';
    if (usable()) notify('Impossible de lire la liste des livrables. ' + e.message,'err');
  }
}

function scheduleList() {
  clearTimeout(refreshTimer);
  refreshTimer = setTimeout(() => refreshList({keep:true}),100);
}

function changeScope(scope) {
  state.scope = scope;
  state.items = [];
  state.next = null;
  state.total = 0;
  if ($('nc-filter').value === 'none' && scope !== 'all') $('nc-filter').value = 'all';
  if (!inScope(state.activeDoc)) renderEmpty();
  renderHistoryList();
  refreshList();
}
function renderToc(headings) {
  const toc = $('ap-toc');
  const btn = $('ap-toc-btn');
  if (!toc || !btn) return;
  const hasToc = Array.isArray(headings) && headings.length >= 2;
  btn.hidden = !hasToc;
  btn.setAttribute('aria-expanded',String(hasToc && state.tocOpen));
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
      if (!target) return;
      if (getComputedStyle(toc).position === 'absolute') {
        state.tocOpen = false;
        renderToc(headings);
      }
      target.tabIndex = -1;
      target.focus({preventScroll:true});
      target.scrollIntoView({ behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth', block: 'start' });
    });
  });
}



function updateDocBar() {
  const d = state.activeDoc;
  $('ap-docbar').hidden = !d;
  $('lv-versions').hidden = !d || d.format === 'lot';
  showNotesState();
  notes.show();
  updateTools();
  if (!d) return;
  $('ap-doc-fmt').textContent = formatBadgeLabel(d.format);
  $('ap-doc-fmt').className = 'ap-fmt-pill ' + d.format;
  $('ap-doc-title').textContent = d.titre;
  $('ap-doc-title').title = d.resume || d.sourcePath || d.titre;
  const subtitle = [projectName(d.projectId), d.auteur, formatDateShort(d.creeLe)].filter(Boolean).join(' · ');
  $('ap-doc-sub').textContent = subtitle;
  $('ap-doc-sub').title = subtitle;
  const o = d.origin;
  const origin = $('lv-source');
  origin.hidden = !o || o.kind === 'manual';
  origin.textContent = '↗ ' + (o?.repriseDe ? 'D’après ' : 'Source · ') + nomSource(o) +
    (o?.kind === 'file' ? ' · ' + (d.sourcePath || '').split(/[\\/]/).at(-1) : '');
  origin.title = ['Revenir à la source',o?.threadId,o?.runId,o?.attachmentId,d.sourcePath].filter(Boolean).join(' · ');
  $('lv-classer').hidden = !!d.projectId || !!d.lotId || d.format === 'lot' || !!d.lieAuCoffre;
  $('ap-pin-btn').disabled = !!d.lieAuCoffre;
  $('ap-pin-btn').title = d.lieAuCoffre ? 'Original conservé pour une note du coffre' : d.epingle ? 'Désépingler' : 'Épingler pour conserver';
  $('ap-pin-btn').querySelector('span:last-child').textContent = $('ap-pin-btn').title;
  $('ap-pin-btn').setAttribute('aria-pressed',String(d.epingle));
  $('ap-pin-btn').classList.toggle('active',d.epingle);
  $('ap-search-btn').hidden = !!state.comparing || !['markdown','text','code'].includes(d.format);
  $('ap-notes-btn').disabled = !!state.comparing;
  $('ap-save-copy-rich').hidden = d.format !== 'markdown';
  $('lv-export').hidden = d.format === 'lot';
  $('lv-decision').hidden = d.format === 'lot';
  const p = state.getProjects().find(p => p.id === (d.projectId || state.projectId));
  $('ap-save-project').disabled = !p;
  $('ap-save-project').querySelector('span:last-child').textContent = p ? 'Garder dans « ' + p.name + ' »' : 'Choisis un projet pour enregistrer';
  updateVersions();
}

function updateVersions() {
  const d = state.activeDoc;
  if (!d) return;
  const list = state.versions.length ? state.versions : [d];
  const options = items => items.map(v => '<option value="' + escapeHtml(v.id) + '">V' + Number(v.revision)
    + (v.valide ? ' ✓' : '') + ' · ' + escapeHtml(formatDateShort(v.creeLe)) + '</option>').join('');
  const vs = $('lv-vs');
  const another = list.filter(v => v.id !== d.id);
  $('lv-version').innerHTML = options(list);
  $('lv-version').value = d.id;
  $('lv-version').disabled = !another.length;
  vs.innerHTML = options(another);
  vs.hidden = !state.comparing;
  vs.value = state.comparing || another[0]?.id || '';
  $('lv-compare').hidden = !another.length;
  $('lv-compare').classList.toggle('active', !!state.comparing);
  $('lv-compare').setAttribute('aria-pressed', String(!!state.comparing));
  $('lv-compare').textContent = state.comparing ? 'Quitter la comparaison' : 'Comparer';
  $('lv-approve').classList.toggle('active',d.valide);
  $('lv-approve').setAttribute('aria-pressed',String(d.valide));
  $('lv-approve').textContent = d.valide ? '✓ Validée' : 'Valider';
  $('lv-approve').title = d.valide ? 'Retirer la validation' : 'Choisir comme version de référence';
  $('lv-add').hidden = list[0].id !== d.id || !!state.comparing;
  const kept = list.find(v => v.valide);
  $('lv-kept').textContent = kept && kept.id !== d.id ? 'V' + kept.revision + ' validée' : '';
}

async function versions(d) {
  const token = ++state.versionsTicket;
  let offset = 0;
  const list = [];
  do {
    const res = await api.listApercus({documentId:d.documentId, compact:true, limit:200, offset});
    if (token !== state.versionsTicket || d.id !== state.activeId) return;
    list.push(...res.apercus);
    offset = res.suite;
  } while (offset != null);
  state.versions = list;
  updateVersions();
}

function changed(item) {
  if (state.activeDoc?.id === item.id && (!state.activeDoc.majLe || item.majLe >= state.activeDoc.majLe)) {
    state.activeDoc = { ...state.activeDoc, ...item };
    updateDocBar();
  }
  if (item.documentId === state.activeDoc?.documentId) versions(state.activeDoc).catch(fail);
  scheduleList();
}

function resetViewer() {
  notes.clearZone();
  state.cancel?.abort();
  state.controller?.destroy?.();
  state.controller = null;
  state.rendered = '';
  state.comparing = '';
  state.searchOpen = false;
  $('ap-searchbar').hidden = true;
  $('ap-search-btn').classList.remove('active');
  $('ap-search-input').value = '';
  state.searchQuery = '';
  state.searchHits = [];
  renderToc([]);
  closeSaveMenu();
  state.cancel = new AbortController();
  return ++state.ticket;
}

function route(id, replace = false) {
  if (!state.standalone || !usable() || state.ctx.ui.lvId === id) return;
  state.ctx.ui.lvExpectedProject = '';
  state.ctx.ui.lvId = id;
  if (replace) history.replaceState(null,'','#/livrables' + (id ? '/' + encodeURIComponent(id) : ''));
  else state.ctx.syncHash();
}

function renderEmpty({error='', keepLink=false}={}) {
  notes.switchDraft('');
  resetViewer();
  state.activeId = '';
  state.activeDoc = null;
  state.versions = [];
  if (!keepLink) route('',true);
  updateDocBar();
  const target = state.target?.threadId;
  const name = state.scope === 'thread' ? 'ce fil' : state.scope === 'project' ? 'ce projet' : 'la bibliothèque';
  const stage = $('ap-stage');
  stage.innerHTML = '<div class="lv-empty"><div class="lv-welcome">' +
    '<span class="lv-mark icon-slot" data-icon="file"></span>' +
    '<h2>' + (error ? 'Document indisponible' : state.items.length ? 'Choisis un livrable' : 'Tes livrables') + '</h2>' +
    '<p>' + escapeHtml(error || (state.items.length
      ? 'Sélectionne un document dans la liste pour le relire, le comparer ou l’annoter.'
      : 'Aucun résultat dans ' + name + '. Importe un fichier ou ouvre une réponse depuis tes échanges.')) + '</p>' +
    '<div class="lv-actions">' +
    (target ? '<button class="btn btn-primary" id="lv-first">Dernière réponse du fil</button>' : '') +
    '<button class="btn ' + (target ? 'btn-ghost' : 'btn-primary') + '" id="ap-empty-upload">Importer un fichier</button>' +
    (!state.historyOpen ? '<button class="btn btn-ghost" id="lv-list-open">Voir la liste</button>' : '') +
    '</div><span class="lv-sub">Glisse ici un rapport, une page HTML, du code ou une image.</span></div></div>';
  hydrateIcons(stage);
  $('ap-empty-upload').onclick = () => $('ap-file-input').click();
  if ($('lv-first')) $('lv-first').onclick = () => $('lv-latest').click();
  if ($('lv-list-open')) $('lv-list-open').onclick = () => $('ap-history-btn').click();
}

const marking = new Set();
async function receipt() {
  const d = state.activeDoc;
  if (!d || d.lu || state.rendered !== d.id || marking.has(d.id) || !usable() || document.hidden
      || readingNotes() || !$('ap-stage').getClientRects().length || !$('ap-stage').clientHeight) return;
  marking.add(d.id);
  try {
    const result = await api.updateApercu(d.id,{lu:true});
    changed(result);
  } catch (e) { if (state.activeId === d.id) fail(e); }
  finally { marking.delete(d.id); }
}

async function selectApercu(id, {follow=true,decision=false,closeHistory=false,focusReader=false,expectedProject=''}={}) {
  if (!id) { renderEmpty(); return; }
  notes.switchDraft(id);
  const ticket = resetViewer();
  if ((closeHistory || $('t3-apercu-panel').clientWidth < 830) && !state.standalone) state.historyOpen = false;
  if (state.standalone && $('t3-apercu-panel').clientWidth < 840) state.historyOpen = false;
  state.activeId = id;
  state.activeDoc = null;
  state.versions = [];
  updateDocBar();
  const stage = $('ap-stage');
  stage.innerHTML = '<div class="loading-state">Ouverture du livrable…</div>';
  try {
    const d = await api.getApercu(id);
    if (state.ticket !== ticket || !usable()) return;
    if (expectedProject && d.projectId !== expectedProject) throw Error('Le livrable n’appartient plus au projet de ce lien.');
    if (!follow && !inScope(d)) { renderEmpty(); return; }
    state.activeDoc = d;
    if (state.standalone && follow) {
      const currentScope = state.scope;
      state.target = cibleSource(d);
      state.projectId = d.projectId;
      if (currentScope === 'thread' && !state.target) state.scope = d.projectId ? 'project' : 'all';
    }
    state.versions = [d];
    route(id);
    updateDocBar();
    renderHistoryList();
    if (focusReader && (document.activeElement === document.body || $('ap-history-list').contains(document.activeElement))) {
      $('ap-doc-title').focus({ preventScroll:true });
    }
    versions(d).catch(fail);
    const host = document.createElement('div');
    host.className = 'lv-render';
    stage.replaceChildren(host);
    const ctrl = await renderDocumentView(host,d,{
      rawUrl:'/api/apercus/' + encodeURIComponent(d.id) + '/rendu',
      onCopied:()=>notify('Code copié.','ok'), notify, signal:state.cancel.signal,
    });
    if (state.ticket !== ticket) { ctrl?.destroy?.(); return; }
    state.controller = ctrl;
    state.tocOpen = !state.notesOpen && ctrl.headings?.length >= 4 && host.clientWidth >= 740;
    renderToc(ctrl.headings);
    state.rendered = id;
    requestAnimationFrame(receipt);
    if (decision && usable()) preparerDecision(state.activeDoc);
  } catch (e) {
    if (ticket !== state.ticket) return;
    renderEmpty({error:e.message,keepLink:true});
  }
}

async function compare(id) {
  const d = state.activeDoc;
  if (!d) return;
  if (!id) return selectApercu(d.id);
  if (!state.versions.some(v => v.id === id && v.documentId === d.documentId) || id === d.id) return;
  const ticket = resetViewer();
  state.comparing = id;
  updateDocBar();
  const stage = $('ap-stage');
  stage.innerHTML = '<div class="loading-state">Comparaison des versions…</div>';
  try {
    const other = await api.getApercu(id);
    if (ticket !== state.ticket) return;
    if (other.documentId !== d.documentId || other.projectId !== d.projectId) throw Error('Versions incompatibles.');
    const [before,after] = [d,other].sort((a,b)=>a.revision-b.revision);
    const host = document.createElement('div');
    host.className = 'lv-render';
    stage.replaceChildren(host);
    const ctrl = await comparerLivrables(host,before,after,{notify,signal:state.cancel.signal});
    if (ticket !== state.ticket) {ctrl?.destroy?.();return;}
    state.controller = ctrl;
  } catch(e) {
    if (ticket === state.ticket) { fail(e); await selectApercu(d.id); }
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



function handleSseEvent(ev) {
  if (ev?.type === 'memoire-notes') return notesEvent(ev);
  if (ev?.type === 'deleted') {
    if (ev.id === state.activeId) renderEmpty();
    if (state.versions.some(v => v.id === ev.id) && state.activeDoc) versions(state.activeDoc).catch(fail);
    scheduleList();
    return;
  }
  if (!ev?.apercu) return;
  changed(ev.apercu);
  if (ev.type !== 'created' || ev.apercu.auteur === 'Toi') return;
  const item = ev.apercu;
  const busy = document.hidden || !state.ctx || state.standalone || state.ctx.activeView() !== 't3'
    || readingNotes() || notes.busy() || state.comparing || document.querySelector('dialog[open],.modal-backdrop:not(.hidden)');
  const same = state.projectId && item.projectId === state.projectId && inScope(item)
    && (!state.target?.threadId || correspond(state.target, item.origin ? { ...item.origin, projectId:item.projectId } : null));
  if (state.autoOpen && !busy && same) {
    ouvrirApercuPanel({id:item.id}).catch(fail);
  } else if (item.origin?.kind === 'manual' && !document.hidden) {
    playTone('done', Boolean(state.ctx?.state?.settings?.soundEnabled));
    showClickableToast('Livrable reçu · ' + projectName(item.projectId) + ' · ' + item.titre,
      () => state.ctx.openLivrable({id:item.id}));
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


async function saveNew(data, existing = false) {
  const view = state.ctx.activeView(), token = state.contextTicket;
  const result = existing ? data : await api.createApercu(data);
  if (!usable() || view !== state.ctx.activeView() || token !== state.contextTicket) {
    notify('Livrable conservé dans « ' + projectName(result.projectId) + ' ».');
    return;
  }
  if (state.scope === 'thread' && !inScope(result)) {
    state.scope = result.projectId ? 'project' : 'all';
    if (result.projectId) state.projectId = result.projectId;
  }
  if (result.existant) notify('Cette version est déjà disponible.');
  await selectApercu(result.id,{closeHistory:true});
  await refreshList();
}

async function importLocalFile(file) {
  const projectId = state.standalone && state.scope === 'all' ? '' : state.projectId;
  const token = state.contextTicket;
  const data = await fichierLocal(file);
  if (token !== state.contextTicket || !usable() || projectId !== (state.standalone && state.scope === 'all' ? '' : state.projectId)) throw Error('Sélection modifiée. Recommence l’import dans le projet voulu.');
  const origin = state.target?.threadId && state.scope === 'thread' ? state.target : {kind:'manual'};
  await saveNew({...data,projectId,origin,epingle:true});
}

function wireOnce() {
  if (state.wired) return;
  state.wired = true;
  notes = annotations(state,changed,open => {
    if (open && state.tocOpen) {
      state.tocOpen = false;
      renderToc(state.controller?.headings);
    }
    syncHistoryVisibility();
  });
  state.autoOpen = loadPref(KEY_AUTO, '0') === '1';
  applyPanelWidth(Number(loadPref(KEY_WIDTH,'48')) || 48);
  wireResizer();
  $('t3-apercu-btn').onclick = toggleApercuPanel;
  $('ap-close-btn').onclick = fermerApercuPanel;
  $('ap-history-btn').onclick = () => {
    const open = $('ap-history').hidden;
    if (open && sharedSidebar() && state.notesOpen) notes.toggle(false, false);
    state.historyOpen = open;
    renderHistoryList();
    if (state.historyOpen) refreshList({keep:true});
  };
  $('lv-detach').onclick = () => state.ctx.openLivrable({id:state.activeId,target:state.target || {projectId:state.projectId}});
  $('ap-scope-proj').onclick = () => changeScope('project');
  $('ap-scope-all').onclick = () => changeScope('all');
  $('lv-scope-thread').onclick = () => changeScope('thread');
  $('lv-more').onclick = () => refreshList({more:true});
  $('lv-project').onchange = e => {
    state.contextTicket++;
    state.projectId = e.target.value;
    state.target = null;
    changeScope(state.projectId ? 'project' : 'all');
  };
  $('nc-filter').onchange = e => {
    if (e.target.value === 'none') changeScope('all');
    else refreshList();
  };
  let debounce;
  $('ap-hist-search').oninput = () => {
    clearTimeout(debounce);
    debounce = setTimeout(()=>refreshList(),150);
  };
  on('ap-history-list','click', async e => {
    const row = e.target.closest('[data-ap-open]');
    if (row) return selectApercu(row.dataset.apOpen,{closeHistory:true,focusReader:true});
    const btn = e.target.closest('[data-ap-del]');
    if (!btn) return;
    const item = state.items.find(it => it.id === btn.dataset.apDel);
    if (!item || !confirm('Supprimer définitivement « ' + item.titre + ' » · V' + item.revision + ' et ses annotations ?')) return;
    await api.deleteApercu(item.id, item.majLe);
    if (state.activeId === item.id) renderEmpty();
    await refreshList({keep:true});
  });
  on('lv-latest','click', async () => {
    const target = state.target;
    if (!target?.threadId || !usable()) return;
    $('lv-latest').disabled = true;
    try {
      const result = await dernierResultat(target);
      if (target !== state.target || !usable()) throw Error('Le fil affiché a changé.');
      await saveNew(result);
    } finally { $('lv-latest').disabled = false; }
  });
  on('lv-version','change',e=>selectApercu(e.target.value));
  on('lv-vs','change', e => compare(e.target.value));
  on('lv-compare','click', () => compare(state.comparing ? '' : state.activeDoc.parentId || $('lv-vs').value));
  on('lv-add','click', () => {
    const d = state.activeDoc;
    if (!d) return;
    ajouterVersion(d,state.ctx,(data,existing) => {
      if (state.activeId !== d.id || !usable()) throw Error('Le document actif a changé.');
      return saveNew(data,existing);
    });
  });
  on('lv-source','click', () => {
    const id = state.activeId;
    return ouvrirSource(state.activeDoc,state.ctx, () => usable() && id === state.activeId);
  });
  on('lv-classer','click', () => {
    const doc = state.activeDoc;
    if (!doc || doc.projectId) return;
    classerLivrable(doc,state.ctx,item => {
      if (state.standalone && state.activeId === item.id) {
        state.projectId = item.projectId;
        state.target = cibleSource(item);
        if ($('nc-filter').value === 'none') $('nc-filter').value = 'all';
      }
      changed(item);
    });
  });
  on('lv-approve','click',async () => {
    const d = state.activeDoc;
    if (!d) return;
    const autre = state.versions.find(v => v.valide && v.id !== d.id);
    if (autre && !confirm('Choisir V' + d.revision + ' comme référence à la place de V' + autre.revision + ' ?')) return;
    changed(await api.updateApercu(d.id,{valide:!d.valide,version:d.majLe,referenceId:d.valide ? d.id : autre?.id || ''}));
  });
  on('lv-export','click', async () => {
    closeSaveMenu();
    if (state.activeDoc) await exporterLivrable(state.activeDoc,{notify,signal:state.cancel.signal});
  });
  on('lv-decision','click', () => { closeSaveMenu(); if (state.activeDoc) preparerDecision(state.activeDoc); });
  on('lv-link','click', async () => {
    closeSaveMenu();
    if (!state.activeDoc) return;
    await navigator.clipboard.writeText(location.origin + '/#/livrables/' + encodeURIComponent(state.activeId));
    notify('Lien local vers la version copié.','ok');
  });
  $('ap-auto-btn')?.addEventListener('click', () => {
    state.autoOpen = !state.autoOpen;
    savePref(KEY_AUTO, state.autoOpen ? '1' : '0');
    syncPanelVisibility();
    state.ctx?.notify?.(state.autoOpen
      ? 'Les résultats de ce fil s’ouvriront dans l’Atelier.'
      : 'Une pastille signalera les nouveaux livrables.', 'info');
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
    if (f) importLocalFile(f).catch(fail);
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
      if (file) {revealReports();importLocalFile(file).catch(fail);}
    });
  }


  on('ap-pin-btn','click',async () => {
    closeSaveMenu();
    const d = state.activeDoc;
    if (d) changed(await api.updateApercu(d.id,{epingle:!d.epingle,version:d.majLe}));
  });
  // Sommaire
  $('ap-toc-btn')?.addEventListener('click', () => {
    state.tocOpen = !state.tocOpen;
    renderToc(state.controller?.headings || []);
    if (state.tocOpen) $('ap-toc').querySelector('button')?.focus({preventScroll:true});
  });
  $('ap-toc').addEventListener('keydown', e => {
    if (e.key !== 'Escape') return;
    e.preventDefault();
    e.stopPropagation();
    state.tocOpen = false;
    renderToc(state.controller?.headings);
    $('ap-toc-btn').focus({preventScroll:true});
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
    if (e.key === 'Escape') { e.preventDefault(); $('ap-search-btn')?.click(); $('ap-search-btn')?.focus(); }
  });
  $('ap-search-prev')?.addEventListener('click', () => focusSearchHit(state.searchIndex - 1));
  $('ap-search-next')?.addEventListener('click', () => focusSearchHit(state.searchIndex + 1));
  $('ap-search-close')?.addEventListener('click', () => { if (state.searchOpen) $('ap-search-btn')?.click(); });

  // Le menu reste accessible dans un volet étroit ou un tiroir ouvert.
  const menu = $('ap-save-menu');
  const trigger = $('ap-save-btn');
  const enabled = () => [...menu.querySelectorAll('button:not(:disabled):not([hidden])')].filter(b => b.getClientRects().length);
  trigger.addEventListener('click', (ev) => {
    ev.stopPropagation();
    if (state.saveMenuOpen) return closeSaveMenu();
    state.saveMenuOpen = true;
    trigger.setAttribute('aria-expanded','true');
    menu.hidden = false;
    menu.showPopover();
    menu.scrollTop = 0;
    positionSaveMenu();
    enabled()[0]?.focus({preventScroll:true});
  });
  menu.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      closeSaveMenu();
      return;
    }
    const items = enabled();
    const index = items.indexOf(document.activeElement);
    if (event.key === 'Tab') {
      if (event.shiftKey && index === 0 || !event.shiftKey && index === items.length - 1) {
        event.preventDefault();
        closeSaveMenu();
      }
      return;
    }
    if (!['ArrowDown','ArrowUp','Home','End'].includes(event.key)) return;
    event.preventDefault();
    let next = event.key === 'Home' ? 0 : event.key === 'End' ? items.length - 1 : index + (event.key === 'ArrowDown' ? 1 : -1);
    items[(next + items.length) % items.length]?.focus();
  });
  // L'archivage ouvre son propre dialogue. Restituer d'abord le focus au déclencheur.
  $('nc-archive').addEventListener('click', closeSaveMenu, true);
  window.addEventListener('resize', positionSaveMenu);
  document.addEventListener('click', (ev) => {
    if (state.saveMenuOpen && !ev.target.closest('.ap-save-wrap')) closeSaveMenu();
  });
  document.addEventListener('focusin', (ev) => {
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
      changed(res.apercu);
      if (state.ctx.ui.projectDocs?.[pid]) state.ctx.ui.projectDocs[pid].loaded = false;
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


  $('ap-save-print').onclick = () => {
    closeSaveMenu();
    if (state.activeDoc) window.open('/apercu.html?id=' + encodeURIComponent(state.activeId) + '&print=1','_blank','noopener');
  };
  surTheme(() => state.controller?.syncTheme?.());
  state.stopSse = subscribeApercusStream(handleSseEvent, () => {
    refreshList({keep:true});
    if (state.activeDoc) {
      const id = state.activeId;
      api.getApercu(id).then(changed).catch(e => {
        if (state.activeId === id && e.status === 404) renderEmpty({error:e.message,keepLink:true});
      });
    }
  });
  document.addEventListener('visibilitychange',receipt);
  window.addEventListener('nexus:lecteur-visible',() => {
    if (!usable()) return;
    updateTools();
    requestAnimationFrame(receipt);
  });
  window.addEventListener('focus',receipt);
  window.addEventListener('nexus:cible-atelier',e => {
    if (state.standalone || state.ctx?.activeView() !== 't3') return;
    const t = e.detail;
    setTarget(t?.projectId && t?.threadId ? {...t,kind:'t3'} : null,state.t3Project);
  });
  window.addEventListener('nexus:conserver',e => {
    if (state.ctx?.activeView() !== 't3') return;
    confirmerCapture(e.detail,state.ctx,async data => {
      if (!state.open) {
        state.open = true;
        syncPanelVisibility();
      }
      revealReports();
      await saveNew(data);
    });
  });
  window.addEventListener('nexus:projet',e => {
    if (state.ctx.activeView() !== 't3' || !correspond(cibleAtelier(),e.detail)) return;
    state.ctx.ui.selectedProjectId = e.detail.projectId;
    state.ctx.ui.livrableSection = e.detail.section;
    state.ctx.navigate('projects');
  });
  if (typeof ResizeObserver === 'function') {
    new ResizeObserver(receipt).observe($('ap-stage'));
    let previousWidth = 0;
    new ResizeObserver(() => {
      const width = $('t3-apercu-panel').clientWidth;
      if (!width || !state.standalone) return;
      if (width < 840 && previousWidth >= 840 && state.activeDoc) state.historyOpen = false;
      previousWidth = width;
      syncHistoryVisibility();
    }).observe($('t3-apercu-panel'));
  }
  refreshList();
}


function setTarget(target, fallback = '') {
  const pid = target?.projectId || fallback || '';
  if (state.projectId === pid && (target?.threadId || '') === (state.target?.threadId || '')
      && (target?.environmentId || '') === (state.target?.environmentId || '') && target?.kind === state.target?.kind) {
    if (target?.projetT3 && target.projetT3 !== state.target?.projetT3) state.target = target;
    return;
  }
  state.contextTicket++;
  state.projectId = pid;
  state.target = target;
  state.scope = target?.threadId ? 'thread' : pid ? 'project' : 'all';
  state.items = [];
  state.next = null;
  state.total = 0;
  $('ap-hist-search').value = '';
  $('nc-filter').value = 'all';
  // Changer de fil annule aussi les chargements arrivant en retard.
  if (!inScope(state.activeDoc) || !pid) renderEmpty();
  renderHistoryList();
  refreshList({autoSelect:usable() && !!pid && !readingNotes()});
}

export function initApercu({ ctx, getProjects }) {
  if (ctx) state.ctx = ctx;
  if (getProjects) state.getProjects = getProjects;
  wireOnce();
  syncPanelVisibility();
}

export function setApercuProject(projectId) {
  state.t3Project = projectId || '';
  if (state.wired && !state.standalone) {
    const t = cibleAtelier();
    setTarget(t?.projectId === projectId && t?.threadId ? {...t,kind:'t3'} : null,state.t3Project);
  }
}

// Une seule instance DOM du lecteur dans la page autonome et dans le panneau F10.
// Le déplacement ne touche ni au terminal ni à l'iframe de l'Atelier.
export function mountLivrables(ctx) {
  const workspace = $('lv-workspace');
  const panel = $('t3-apercu-panel');
  const standalone = ctx.activeView() === 'livrables';
  workspace.hidden = !standalone;
  if (!standalone) {
    if (state.standalone) {
      state.standalone = false;
      state.open = false;
      state.historyOpen = false;
      state.contextTicket++;
      document.querySelector('.t3-stage').append(panel);
      renderEmpty();
      const t = cibleAtelier();
      setTarget(t?.threadId ? {...t,kind:'t3'} : null, state.t3Project);
      syncPanelVisibility();
    } else if (ctx.activeView() === 't3' && state.open) {
      if (state.activeId && !state.activeDoc) selectApercu(state.activeId);
      else requestAnimationFrame(receipt);
    }
    return;
  }
  const id = ctx.ui.lvId || '';
  const decision = ctx.ui.lvDecision;
  ctx.ui.lvDecision = false;
  const first = !state.standalone || ctx.ui.lvNewContext;
  ctx.ui.lvNewContext = false;
  const expectedProject = ctx.ui.lvExpectedProject || '';
  if (first) {
    state.contextTicket++;
    workspace.append(panel);
    state.standalone = true;
    state.open = true;
    state.fullscreen = false;
    state.historyOpen = true;
    state.target = ctx.ui.lvTarget;
    state.projectId = state.target?.projectId || '';
    state.scope = state.target?.threadId ? 'thread' : state.projectId ? 'project' : 'all';
    $('ap-hist-search').value = '';
    $('nc-filter').value = 'all';
    state.items = [];
    state.next = null;
    state.total = 0;
    revealReports();
  }
  syncPanelVisibility();
  if (id) {
    if (first || state.activeId !== id || !state.activeDoc) selectApercu(id,{decision,expectedProject});
    else if (decision) preparerDecision(state.activeDoc);
  } else {
    renderEmpty({keepLink:true});
  }
  refreshList({autoSelect:!id && !!state.target});
}

export async function ouvrirApercuPanel({ id = '' } = {}) {
  wireOnce();
  if (state.ctx?.activeView() !== 't3') return state.ctx?.openLivrable({id});
  state.open = true;
  syncPanelVisibility();
  if (id) {
    revealReports();
    await selectApercu(id,{ closeHistory:true });
    return;
  }
  if (readingNotes()) return;
  const t = cibleAtelier();
  if (t?.threadId) setTarget({...t,kind:'t3'},state.t3Project);
  if (!state.projectId) state.historyOpen = true;
  if (state.activeId && !state.activeDoc) await selectApercu(state.activeId);
  else await refreshList({autoSelect:true});
  requestAnimationFrame(receipt);
}

export function fermerApercuPanel() {
  if (state.standalone) {
    const back = state.ctx.ui.lvRetour;
    state.ctx.ui.lvRetour = '';
    return state.ctx.navigate(back && back !== 'livrables' ? back : 'dashboard');
  }
  state.open = false;
  state.contextTicket++;
  state.fullscreen = false;
  notes.clearZone();
  closeSaveMenu();
  syncPanelVisibility();
}

export function toggleApercuPanel() {
  if (state.open) fermerApercuPanel();
  else ouvrirApercuPanel().catch(fail);
}
