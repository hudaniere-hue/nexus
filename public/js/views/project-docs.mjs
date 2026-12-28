/**
 * Explorateur maison des documents d'un projet (vue Projets).
 *
 * Deux onglets dans la même carte Soft UI :
 * - « Documents associés » : aperçus rattachés au projet + fichiers gardés dans data/projets/<id>/documents/.
 * - « Explorateur du dossier » : navigation en lecture seule dans le dossier du projet (secrets & images privées exclus).
 * Tout fichier visualisable s'affiche directement à droite (Markdown/Mermaid/Chart.js, HTML isolé, SVG/image, code),
 * et peut être envoyé en un clic dans le lecteur de Livrables ou ouvert dans un nouvel onglet.
 */
import { api } from '../api.mjs';
import { renderDocumentView } from '../apercu-render.mjs';
import { hydrateIcons } from '../icons.mjs';
import { escapeHtml } from '../markdown.mjs';
import { surTheme } from '../theme.mjs';

let activeViewerController = null;
let themeUnsub = null;
let receiptObserver = null;

function formatSize(bytes) {
  if (!bytes) return '0 o';
  if (bytes < 1024) return `${bytes} o`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} Ko`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} Mo`;
}

function fmtBadge(fmt) {
  if (fmt === 'markdown') return 'MD';
  if (fmt === 'html') return 'HTML';
  if (fmt === 'svg') return 'SVG';
  if (fmt === 'image') return 'IMG';
  if (fmt === 'code') return 'CODE';
  if (fmt === 'text') return 'TXT';
  return '—';
}

export function docsState(ui, projectId) {
  ui.projectDocs ||= {};
  ui.projectDocs[projectId] ||= {
    tab: 'associes', // 'associes' | 'dossier'
    loading: false,
    loaded: false,
    error: '',
    apercus: [],
    enregistres: [],
    dir: '',
    parent: null,
    entrees: [],
    tronque: false,
    filter: '',
    selected: null, // { kind: 'apercu'|'saved'|'file', key, titre, format, rawUrl, downloadUrl, tabUrl, doc }
    loadingDoc: false,
    docError: '',
  };
  return ui.projectDocs[projectId];
}

export async function loadProjectDocs(ui, project, { dir = undefined } = {}) {
  const st = docsState(ui, project.id);
  st.loading = true;
  st.error = '';
  const targetDir = dir !== undefined ? dir : st.dir;
  try {
    const [docs, tree] = await Promise.all([
      api.listProjectDocuments(project.id),
      api.listProjectFiles(project.id, targetDir),
    ]);
    st.apercus = docs.apercus || [];
    st.enregistres = docs.enregistres || [];
    st.dir = tree.dossier || '';
    st.parent = tree.parent;
    st.entrees = tree.entrees || [];
    st.tronque = Boolean(tree.tronque);
    st.loaded = true;
  } catch (err) {
    st.error = err.message;
  } finally {
    st.loading = false;
  }
}

export function docsHtml(project, ui) {
  const st = docsState(ui, project.id);
  const assocCount = st.apercus.length + st.enregistres.length;
  const q = (st.filter || '').trim().toLowerCase();

  const breadcrumbHtml = () => {
    const parts = st.dir ? st.dir.split('/') : [];
    const crumbs = [`<button type="button" class="pdoc-crumb" data-pdoc-dir="">Racine</button>`];
    let acc = '';
    for (const part of parts) {
      acc = acc ? `${acc}/${part}` : part;
      crumbs.push(`<span class="muted">/</span><button type="button" class="pdoc-crumb" data-pdoc-dir="${escapeHtml(acc)}">${escapeHtml(part)}</button>`);
    }
    return crumbs.join('');
  };

  const leftListHtml = () => {
    if (st.loading && !st.loaded) return '<div class="muted" style="font-size:0.82rem;padding:0.5rem">Chargement des documents…</div>';
    if (st.error) return `<div class="muted" style="font-size:0.82rem;padding:0.5rem">${escapeHtml(st.error)}</div>`;

    if (st.tab === 'associes') {
      const rows = [];
      const aps = st.apercus.filter((a) => !q || `${a.titre} ${a.auteur} ${a.sourcePath}`.toLowerCase().includes(q));
      const sav = st.enregistres.filter((d) => !q || d.nom.toLowerCase().includes(q));
      if (aps.length) {
        rows.push('<div class="muted" style="font-size:0.72rem;font-weight:700;padding:0.2rem 0.25rem;text-transform:uppercase;letter-spacing:0.04em">Livrables du projet</div>');
        for (const a of aps) {
          const active = st.selected?.kind === 'apercu' && st.selected.key === a.id;
          rows.push(`
            <button type="button" class="pdoc-row ${active ? 'active' : ''}" data-pdoc-apercu="${escapeHtml(a.id)}">
              <div class="pdoc-row-main">
                <span class="ap-fmt-pill ${escapeHtml(a.format)}">${fmtBadge(a.format)}</span>
                <span class="pdoc-row-name">${a.epingle ? '★ ' : ''}${escapeHtml(a.titre)}</span>
              </div>
              <span class="pdoc-row-sub">${escapeHtml(a.auteur || 'IA')}${a.notes?.length ? ` · ${a.notes.length} note` : ''}</span>
            </button>`);
        }
      }
      if (sav.length) {
        rows.push('<div class="muted" style="font-size:0.72rem;font-weight:700;padding:0.35rem 0.25rem 0.2rem;text-transform:uppercase;letter-spacing:0.04em">Enregistrés dans NEXUS</div>');
        for (const d of sav) {
          const active = st.selected?.kind === 'saved' && st.selected.key === d.nom;
          rows.push(`
            <button type="button" class="pdoc-row ${active ? 'active' : ''}" data-pdoc-saved="${escapeHtml(d.nom)}" ${d.visualisable ? '' : 'disabled'}>
              <div class="pdoc-row-main">
                <span class="ap-fmt-pill ${escapeHtml(d.format)}">${fmtBadge(d.format)}</span>
                <span class="pdoc-row-name">${escapeHtml(d.nom)}</span>
              </div>
              <span class="pdoc-row-sub">${formatSize(d.taille)}</span>
            </button>`);
        }
      }
      if (!rows.length) {
        return '<div class="empty-state" style="padding:1rem">Aucun document associé pour l’instant. Conserve une réponse dans Livrables ou explore le dossier du projet dans l’onglet d’à côté.</div>';
      }
      return rows.join('');
    }

    // Onglet Explorateur du dossier
    const items = st.entrees.filter((e) => !q || e.nom.toLowerCase().includes(q));
    const rows = [];
    if (st.parent !== null) {
      rows.push(`
        <button type="button" class="pdoc-row" data-pdoc-dir="${escapeHtml(st.parent)}">
          <div class="pdoc-row-main"><span class="icon-slot" data-icon="folder"></span><span class="pdoc-row-name">.. (dossier parent)</span></div>
        </button>`);
    }
    for (const e of items) {
      if (e.type === 'dossier') {
        rows.push(`
          <button type="button" class="pdoc-row" data-pdoc-dir="${escapeHtml(e.chemin)}">
            <div class="pdoc-row-main"><span class="icon-slot" data-icon="folder"></span><span class="pdoc-row-name">${escapeHtml(e.nom)}</span></div>
            <span class="pdoc-row-sub">dossier</span>
          </button>`);
      } else {
        const active = st.selected?.kind === 'file' && st.selected.key === e.chemin;
        rows.push(`
          <button type="button" class="pdoc-row ${active ? 'active' : ''}" data-pdoc-file="${escapeHtml(e.chemin)}" ${e.visualisable ? '' : 'disabled title="Format non visualisable directement"'}>
            <div class="pdoc-row-main">
              <span class="ap-fmt-pill ${escapeHtml(e.format)}">${fmtBadge(e.format)}</span>
              <span class="pdoc-row-name">${escapeHtml(e.nom)}</span>
            </div>
            <span class="pdoc-row-sub">${formatSize(e.taille)}</span>
          </button>`);
      }
    }
    if (!rows.length) return '<div class="empty-state" style="padding:1rem">Dossier vide (ou aucun fichier correspondant au filtre).</div>';
    return rows.join('');
  };

  const sel = st.selected;
  return `
    <section class="card" id="proj-docs" style="display:grid;gap:0.85rem">
      <div class="card-header" style="margin-bottom:0">
        <h2 class="card-title"><span class="icon-slot" data-icon="eye"></span> Documents &amp; Explorateur — ${escapeHtml(project.name)}</h2>
        <div class="flex-gap">
          <div class="segmented" role="group" aria-label="Source des documents">
            <button type="button" class="${st.tab === 'associes' ? 'active' : ''}" data-pdoc-tab="associes">Associés (${assocCount})</button>
            <button type="button" class="${st.tab === 'dossier' ? 'active' : ''}" data-pdoc-tab="dossier">Explorateur du dossier</button>
          </div>
          <button type="button" class="btn btn-ghost btn-sm" id="pdoc-refresh" title="Actualiser la liste"><span class="icon-slot" data-icon="refresh"></span></button>
        </div>
      </div>

      <div class="pdoc-shell">
        <div class="pdoc-left">
          ${st.tab === 'dossier' ? `<div class="pdoc-breadcrumb">${breadcrumbHtml()}</div>` : ''}
          <input type="search" id="pdoc-filter" value="${escapeHtml(st.filter)}" placeholder="${st.tab === 'dossier' ? 'Filtrer les fichiers de ce dossier…' : 'Filtrer les documents associés…'}" style="padding:0.35rem 0.7rem;border-radius:999px;font-size:0.8rem">
          <div class="pdoc-list" id="pdoc-list">${leftListHtml()}</div>
        </div>

        <div class="pdoc-viewer">
          <div class="pdoc-viewer-bar">
            <div class="ap-doc-meta">
              ${sel ? `<span class="ap-fmt-pill ${escapeHtml(sel.format)}">${fmtBadge(sel.format)}</span><span class="ap-doc-title">${escapeHtml(sel.titre)}</span>` : '<span class="muted" style="font-size:0.8rem">Choisis un document à gauche pour le lire ici</span>'}
            </div>
            ${sel ? `
              <div class="flex-gap">
                <button type="button" class="btn btn-primary btn-sm" id="pdoc-open-livrable" title="Comparer, annoter ou exporter dans Livrables"><span class="icon-slot" data-icon="eye"></span> Dans Livrables</button>
                <button type="button" class="btn btn-ghost btn-sm" id="pdoc-open-tab" title="Ouvrir dans un nouvel onglet"><span class="icon-slot" data-icon="external"></span></button>
                <button type="button" class="btn btn-ghost btn-sm" id="pdoc-download" title="Télécharger ce fichier"><span class="icon-slot" data-icon="save"></span></button>
              </div>` : ''}
          </div>
          <div class="pdoc-viewer-body" id="pdoc-viewer-body">
            ${st.loadingDoc
              ? '<div class="loading-state">Lecture du document…</div>'
              : st.docError
                ? `<div class="empty-state">${escapeHtml(st.docError)}</div>`
                : !sel
                  ? '<div class="empty-state">Sélectionne un rapport Markdown, un visuel HTML, un SVG, une image ou un fichier texte/code du projet.</div>'
                  : '<div class="loading-state">Rendu…</div>'}
          </div>
        </div>
      </div>
    </section>`;
}

async function mountSelectedViewer(container, st, ctx) {
  const host = container.querySelector('#pdoc-viewer-body');
  if (!host || !st.selected?.doc || st.loadingDoc || st.docError) return;
  activeViewerController?.destroy();
  themeUnsub?.();
  receiptObserver?.disconnect();
  const sel = st.selected;
  const controller = await renderDocumentView(host, sel.doc, {
    rawUrl: st.selected.rawUrl,
    onCopied: () => ctx.notify('Code copié.', 'ok'),
  });
  if (!host.isConnected || st.selected !== sel) { controller.destroy(); return; }
  activeViewerController = controller;
  themeUnsub = surTheme(() => activeViewerController?.syncTheme?.());
  if (sel.kind === 'apercu' && !sel.doc.lu && typeof IntersectionObserver === 'function') {
    receiptObserver = new IntersectionObserver(([entry], observer) => {
      if (!entry.isIntersecting || !host.isConnected || st.selected !== sel || document.hidden) return;
      observer.disconnect();
      api.updateApercu(sel.key,{lu:true}).then(() => { sel.doc.lu = true; }).catch(() => {});
    });
    receiptObserver.observe(host);
  }
}

export function bindProjectDocs(container, ctx, project, rerender) {
  const st = docsState(ctx.ui, project.id);
  const section = container.querySelector('#proj-docs');
  if (!section) return;

  hydrateIcons(section);
  mountSelectedViewer(section, st, ctx);

  section.querySelectorAll('[data-pdoc-tab]').forEach((btn) => {
    btn.addEventListener('click', () => {
      st.tab = btn.getAttribute('data-pdoc-tab');
      st.filter = '';
      rerender();
    });
  });

  section.querySelector('#pdoc-refresh')?.addEventListener('click', async () => {
    await loadProjectDocs(ctx.ui, project);
    rerender();
  });

  const filterInput = section.querySelector('#pdoc-filter');
  filterInput?.addEventListener('input', (e) => {
    const pos = e.target.selectionStart;
    st.filter = e.target.value;
    rerender();
    const again = container.querySelector('#pdoc-filter');
    if (again) { again.focus(); again.setSelectionRange(pos, pos); }
  });

  section.querySelectorAll('[data-pdoc-dir]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const nextDir = btn.getAttribute('data-pdoc-dir') || '';
      st.filter = '';
      await loadProjectDocs(ctx.ui, project, { dir: nextDir });
      rerender();
    });
  });

  const openDocument = async (loader) => {
    const request = st.request = (st.request || 0) + 1;
    st.loadingDoc = true;
    st.docError = '';
    rerender();
    try {
      const next = await loader();
      if (request === st.request) st.selected = next;
    } catch (err) {
      if (request === st.request) st.docError = err.message;
    } finally {
      if (request === st.request) {
        st.loadingDoc = false;
        if (ctx.activeView() === 'projects' && ctx.ui.selectedProjectId === project.id) rerender();
      }
    }
  };

  section.querySelectorAll('[data-pdoc-apercu]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const id = btn.getAttribute('data-pdoc-apercu');
      openDocument(async () => {
        const doc = await api.getApercu(id);
        const rawUrl = `/api/apercus/${encodeURIComponent(id)}/rendu`;
        return { kind: 'apercu', key: id, titre: doc.titre, format: doc.format, rawUrl, downloadUrl: `${rawUrl}?telecharger=1`, tabUrl: `/apercu.html?id=${encodeURIComponent(id)}`, doc };
      });
    });
  });

  section.querySelectorAll('[data-pdoc-saved]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const name = btn.getAttribute('data-pdoc-saved');
      openDocument(async () => {
        const doc = await api.readProjectSavedDoc(project.id, name);
        const base = `/api/projects/${encodeURIComponent(project.id)}/documents/${encodeURIComponent(name)}`;
        return { kind: 'saved', key: name, titre: doc.nom, format: doc.format, rawUrl: `${base}?brut=1`, downloadUrl: `${base}?telecharger=1`, tabUrl: `/apercu.html?projet=${encodeURIComponent(project.id)}&doc=${encodeURIComponent(name)}`, doc };
      });
    });
  });

  section.querySelectorAll('[data-pdoc-file]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const rel = btn.getAttribute('data-pdoc-file');
      openDocument(async () => {
        const doc = await api.readProjectFile(project.id, rel);
        const base = `/api/projects/${encodeURIComponent(project.id)}/fichier?chemin=${encodeURIComponent(rel)}`;
        return { kind: 'file', key: rel, titre: doc.nom, format: doc.format, rawUrl: `${base}&brut=1`, downloadUrl: `${base}&telecharger=1`, tabUrl: `/apercu.html?projet=${encodeURIComponent(project.id)}&chemin=${encodeURIComponent(rel)}`, doc };
      });
    });
  });

  section.querySelector('#pdoc-open-tab')?.addEventListener('click', () => {
    if (st.selected?.tabUrl) window.open(st.selected.tabUrl, '_blank', 'noopener');
  });

  section.querySelector('#pdoc-download')?.addEventListener('click', () => {
    if (st.selected?.downloadUrl) location.assign(st.selected.downloadUrl);
  });

  section.querySelector('#pdoc-open-livrable')?.addEventListener('click', async (e) => {
    const sel = st.selected;
    if (!sel || st.loadingDoc) return;
    const button = e.currentTarget;
    button.disabled = true;
    try {
      const item = sel.kind === 'apercu' ? { id:sel.key }
        : sel.kind === 'file' ? await api.pushProjectFileToApercu(project.id, sel.key, sel.titre)
        : await api.openSavedLivrable(project.id, sel.key);
      if (sel.kind !== 'apercu') st.loaded = false;
      if (st.selected === sel && !st.loadingDoc && ctx.ui.selectedProjectId === project.id && ctx.activeView() === 'projects') {
        await ctx.openLivrable({ id:item.id, projectId:project.id });
      }
    } catch (err) {
      ctx.notify(err.message, 'err');
    } finally {
      button.disabled = false;
    }
  });
}
