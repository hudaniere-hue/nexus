import { api } from '../api.mjs';
import { hydrateIcons } from '../icons.mjs';
import { escapeHtml } from '../markdown.mjs';
import { bindTagFilter, distinctLabels, nodeName, projectNodeId, tagFilterHtml } from '../tag-filter.mjs';
import { bindFiche, ficheHtml, loadFiche } from './project-fiche.mjs';
import { actionsHtml, actionsState, bindActions, loadActions } from './project-actions.mjs';
import { boardHtml, boardState, bindBoard, loadBoard } from './project-board.mjs';
import { bindProjectDocs, docsHtml, docsState, loadProjectDocs } from './project-docs.mjs';

function formatBytes(bytes) {
  if (!bytes) return '0 o';
  if (bytes < 1024) return `${bytes} o`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} Ko`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} Mo`;
}

// Une destination demandée explicitement prime sur le filtre précédent.
export function projectsForSelection(projects, ui) {
  const selected = projects.find((p) => p.id === ui.selectedProjectId);
  if (ui.projectTagFilter && (selected ? selected.tag?.trim() !== ui.projectTagFilter :
      !projects.some((p) => p.tag?.trim() === ui.projectTagFilter))) ui.projectTagFilter = '';
  const shown = ui.projectTagFilter ? projects.filter((p) => p.tag?.trim() === ui.projectTagFilter) : projects;
  if (!ui.selectedProjectId) ui.selectedProjectId = shown[0]?.id || null;
  return shown;
}

const sections = {
  etat: '#pf-etat', journal: '#pf-journal-text', consignes: '#pf-rules', modeles: '#pf-templates-field',
  documents: '#proj-docs', actions: '#proj-actions', atelier: '#proj-t3-card', radar: '#proj-radar',
  pistes: '#proj-board', projets: '#proj-liste',
};

function focusSection(container, ctx, project) {
  const {ui} = ctx;
  const section = ui.livrableSection;
  if (!section || !project) return;
  const selector = sections[section];
  const el = selector && container.querySelector(selector);
  if (!el) {
    if (selector && !ui.projectFiches?.[project.id] && ['etat','journal','consignes','modeles'].includes(section)) return;
    ui.livrableSection = '';
    ctx.notify('Cette rubrique n’est pas disponible pour ce projet.', 'err');
    return;
  }
  requestAnimationFrame(() => {
    if (!el.isConnected || ui.livrableSection !== section || ui.selectedProjectId !== project.id || ctx.activeView() !== 'projects') return;
    ui.livrableSection = '';
    for (let parent = el; parent && parent !== container; parent = parent.parentElement) {
      if (parent.matches('details')) parent.open = true;
    }
    if (!el.matches('textarea,button,input,select')) el.tabIndex = -1;
    el.focus({preventScroll:true});
    el.scrollIntoView({block: el.matches('textarea') ? 'center' : 'start'});
  });
}

function summary(project, ui, remote) {
  const state = ui.projectFiches?.[project.id]?.server?.state;
  const next = !state?.etatVide && state?.etat?.split(/^#{1,3}\s+.*prochaine.*$/im)[1]?.split(/^#{1,3}\s/m)[0]?.trim();
  const links = [['etat', state?.etatVide ? 'Écrire l’état' : 'État'], ['journal','Journal']];
  if (!remote) {
    links.push(['actions','Actions'], ['documents','Documents']);
    if (ui.projectBoards?.[project.id]?.data?.available) links.push(['pistes', 'Pistes']);
    links.push(['atelier','Atelier T3'], ['radar','Radar et snapshots']);
  }
  links.push(['consignes','Contexte IA'], ['modeles','Demandes prêtes']);
  return `<section class="card ux-project-index" data-project-current="${escapeHtml(project.id)}">
    <div class="ux-project-heading"><h2 class="card-title" id="proj-current-title" tabindex="-1">${escapeHtml(project.name)}</h2><span class="muted ux-state-flag">${state ? (state.etatVide ? 'État à rédiger' : 'État enregistré') : ''}</span><div class="flex-gap" id="proj-memory"></div></div>
    ${next ? `<p><strong>Prochaine étape</strong> ${escapeHtml(next.length > 240 ? next.slice(0,240)+'…' : next)}</p>` : ''}
    <nav aria-label="Rubriques du projet">${links.map(([key,label]) => `<button class="btn btn-ghost btn-sm" type="button" data-proj-section="${key}">${label}</button>`).join('')}</nav>
  </section>`;
}

// Les chargements sont indépendants. Une réponse arrivée tardivement ne doit
// ni fermer une rubrique, ni déplacer le curseur pendant la saisie.
function keepPosition(container, id) {
  const item = container.querySelector('[data-project-current]');
  if (!item || item.dataset.projectCurrent !== id) return () => {};
  const open = new Set([...container.querySelectorAll('details[id][open]')].map(e => e.id));
  const field = document.activeElement;
  const here = container.contains(field);
  const attr = here && ['data-tag-value','data-open-project','data-edit-proj','data-del-proj','data-proj-copy','data-proj-section']
    .find(name => field.hasAttribute(name));
  const selector = !here ? '' : field.id ? '#' + CSS.escape(field.id)
    : attr ? `[${attr}="${CSS.escape(field.getAttribute(attr))}"]`
    : field.matches('summary') && field.parentElement.id ? '#' + CSS.escape(field.parentElement.id) + ' > summary' : '';
  const pos = selector && [field.selectionStart, field.selectionEnd, field.selectionDirection, field.scrollTop];
  const label = container.querySelector('#snap-label-input')?.value;
  return () => {
    for (const el of container.querySelectorAll('details[id]')) if (open.has(el.id)) el.open = true;
    const input = container.querySelector('#snap-label-input');
    if (input && label) input.value = label;
    const next = selector && container.querySelector(selector);
    if (!next) return;
    if (field.hasAttribute('tabindex')) next.tabIndex = field.tabIndex;
    next.focus({preventScroll:true});
    if (pos[0] != null) next.setSelectionRange(pos[0], pos[1], pos[2]);
    next.scrollTop = pos[3];
  };
}

export function renderProjects(container, ctx) {
  const { state, ui, notify, refreshState, openNewProjectModal, openEditProjectModal, openSnapshotRestoreModal } = ctx;
  const { nodes } = state;
  if (ctx.activeView() !== 'projects') return;
  const previous = ui.selectedProjectId;
  const projects = projectsForSelection(state.projects, ui);
  if (!previous && ui.selectedProjectId) ctx.syncHash({replace:true});
  const tagLabels = distinctLabels(state.projects, 'tag');
  const restore = keepPosition(container, ui.selectedProjectId);
  const expanded = container.querySelector('#proj-directory')?.open ??
    (matchMedia('(min-width:1081px)').matches && state.projects.length <= 6);
  const activeProject = projects.find((p) => p.id === ui.selectedProjectId) || null;
  // Projet d'un autre PC : pas de scan ni de snapshot (ils lisent le disque de ce PC).
  const activeRemote = activeProject && projectNodeId(activeProject) !== 'local';
  const scan = activeProject ? ui.projectScans[activeProject.id] : null;
  const snaps = activeProject ? (ui.projectSnapshots[activeProject.id] || null) : null;

  const redraw = () => {
    if (activeProject && ctx.activeView() === 'projects' && ui.selectedProjectId === activeProject.id
      && container.querySelector('[data-project-current]')?.dataset.projectCurrent === activeProject.id) renderProjects(container, ctx);
  };

  container.innerHTML = `
    <section class="card" id="proj-liste">
      <div class="card-header">
        <h2 class="card-title"><span class="icon-slot" data-icon="folder"></span> Projets</h2>
        ${state.projects.length ? `<select id="proj-quick" aria-label="Ouvrir une fiche projet">
          ${!activeProject ? '<option value="" selected disabled>Choisir un projet</option>' : ''}
          ${state.projects.map(p => `<option value="${escapeHtml(p.id)}" ${p.id === activeProject?.id ? 'selected' : ''}>${escapeHtml(p.name)}</option>`).join('')}
        </select>` : ''}
        <button class="btn btn-primary btn-sm" type="button" id="btn-add-project">
          <span class="icon-slot" data-icon="plus"></span> Ajouter un dossier
        </button>
      </div>
      ${ui.selectedProjectId && !activeProject ? '<p role="status">Projet introuvable. Choisis une autre fiche dans la liste.</p>' : ''}
      <details id="proj-directory" ${expanded || !activeProject ? 'open' : ''}>
        <summary id="proj-browse">Parcourir et gérer les projets (${projects.length}${ui.projectTagFilter ? ' · ' + escapeHtml(ui.projectTagFilter) : ''})</summary>
      ${tagFilterHtml('proj-tag-filter', tagLabels, ui.projectTagFilter)}
      ${projects.length === 0 ? `
        <div class="empty-state">Aucun projet enregistré. Ajoute un dossier local pour inspecter son activité et créer des snapshots.</div>
      ` : `
        <div class="grid-3">
          ${projects.map((p) => `
            <div class="mission-card ${p.id === activeProject?.id ? 'selected' : ''}" data-select-proj="${escapeHtml(p.id)}" style="cursor:pointer">
              <h3><button type="button" class="ux-project-open" data-open-project="${escapeHtml(p.id)}" ${p.id === activeProject?.id ? 'aria-current="true"' : ''}>${escapeHtml(p.name)}</button></h3>
              <div class="mission-card-top">
                <span class="flex-gap">
                  <span class="badge badge-cyan">${escapeHtml(p.tag || 'Projet')}</span>
                  ${projectNodeId(p) !== 'local' ? `<span class="badge badge-violet" title="Dossier sur un autre PC">sur ${escapeHtml(nodeName(nodes, projectNodeId(p)))}</span>` : ''}
                </span>
                <span class="flex-gap">
                  <button class="btn btn-ghost btn-sm" type="button" data-edit-proj="${escapeHtml(p.id)}" title="Modifier (nom, étiquette, machine, chemin)">Modifier</button>
                  <button class="btn btn-ghost btn-sm" type="button" data-del-proj="${escapeHtml(p.id)}" title="Retirer de la liste">Retirer</button>
                </span>
              </div>
              <details class="ux-project-path" id="proj-path-${escapeHtml(p.id)}"><summary>Chemin et description</summary>
                <span class="mono">${escapeHtml(p.path)}</span>
                <button type="button" class="btn btn-ghost btn-sm" data-proj-copy="${escapeHtml(p.id)}">Copier le chemin</button>
                ${p.description ? `<p>${escapeHtml(p.description)}</p>` : ''}
              </details>
            </div>
          `).join('')}
        </div>
      `}
      </details>
    </section>

    ${activeProject ? summary(activeProject, ui, activeRemote) + ficheHtml(activeProject, ui.projectFiches?.[activeProject.id]) : ''}

    ${activeProject && !activeRemote ? `
      <section class="card" id="proj-t3-card" style="display:grid;gap:0.75rem">
        <div class="card-header" style="margin-bottom:0">
          <h2 class="card-title"><span class="icon-slot" data-icon="terminal"></span> Atelier (T3) — ${escapeHtml(activeProject.name)}</h2>
          <div class="flex-gap">
            <button class="btn btn-ghost btn-sm" type="button" id="btn-proj-t3-new"><span class="icon-slot" data-icon="plus"></span> Nouveau fil avec contexte</button>
            <button class="btn btn-primary btn-sm" type="button" id="btn-proj-t3-open"><span class="icon-slot" data-icon="terminal"></span> Ouvrir dans l’Atelier</button>
          </div>
        </div>
        ${!ui.projectT3?.[activeProject.id] || ui.projectT3[activeProject.id].loading
          ? '<div class="muted" style="font-size:0.82rem">Lecture des fils T3 du projet…</div>'
          : ui.projectT3[activeProject.id].error
            ? `<div class="muted" style="font-size:0.82rem">Atelier T3 hors ligne (${escapeHtml(ui.projectT3[activeProject.id].error)})</div>`
            : ui.projectT3[activeProject.id].fils.length === 0
              ? '<div class="empty-state" style="padding:1rem">Aucun fil T3 sur ce projet pour l’instant. Lance-en un avec le contexte NEXUS.</div>'
              : `<div class="list-stack">${ui.projectT3[activeProject.id].fils.slice(0, 6).map((f) => `
                  <button class="list-row" type="button" data-proj-t3-url="${escapeHtml(f.page)}" style="text-align:left;cursor:pointer">
                    <div class="list-row-main">
                      <span class="list-row-title">${escapeHtml(f.titre)}</span>
                      <span class="list-row-sub">${escapeHtml([f.modele || f.provider || 'T3', f.statut].filter(Boolean).join(' · '))}</span>
                    </div>
                    ${f.attend ? '<span class="badge badge-amber">t’attend</span>' : f.enCours ? '<span class="badge badge-cyan">en cours</span>' : (f.statut === 'failed' || f.statut === 'error') ? '<span class="badge badge-danger">échec</span>' : '<span class="badge badge-muted">ouvrir</span>'}
                  </button>`).join('')}</div>`}
      </section>
    ` : ''}

    ${activeProject && !activeRemote ? docsHtml(activeProject, ui) : ''}

    ${activeProject && !activeRemote ? boardHtml(activeProject, ui) : ''}

    ${activeProject && !activeRemote ? actionsHtml(activeProject, ui) : ''}

    ${activeRemote ? `
      <section class="card">
        <div class="empty-state">« ${escapeHtml(activeProject.name)} » est un dossier de <strong>${escapeHtml(nodeName(nodes, projectNodeId(activeProject)))}</strong> : le radar et les snapshots ne marchent que pour les dossiers de ce PC. Choisis-le dans Missions : NEXUS bascule tout seul sur la bonne machine.</div>
      </section>
    ` : activeProject ? `
      <section class="split-main" id="proj-radar">
        <!-- Radar activité & Git -->
        <div class="card" style="display:grid;gap:0.9rem">
          <div class="card-header" style="margin-bottom:0">
            <h2 class="card-title"><span class="icon-slot" data-icon="radar"></span> Radar d’Activité — ${escapeHtml(activeProject.name)}</h2>
            <button class="btn btn-primary btn-sm" type="button" id="btn-scan-project">
              <span class="icon-slot" data-icon="refresh"></span> ${scan ? 'Rescanner' : 'Scanner maintenant'}
            </button>
          </div>
          ${!scan ? `
            <div class="empty-state">Clique sur <strong>Scanner maintenant</strong> pour voir les fichiers modifiés récemment et l’état Git (secrets exclus automatiquement).</div>
          ` : `
            <div class="grid-3">
              <div class="kpi-card">
                <div class="kpi-label">Fichiers scannés</div>
                <div class="kpi-value">${scan.scannedFiles}</div>
                <div class="kpi-foot">${scan.truncated ? 'Limité à 4000 entrées' : 'Scan complet'}</div>
              </div>
              <div class="kpi-card">
                <div class="kpi-label">Volume analysé</div>
                <div class="kpi-value">${formatBytes(scan.totalBytes)}</div>
                <div class="kpi-foot">${scan.scannedDirs} dossiers</div>
              </div>
              <div class="kpi-card">
                <div class="kpi-label">Statut Git</div>
                <div class="kpi-value" style="font-size:1.05rem">${scan.git.isRepo ? escapeHtml(scan.git.branch) : 'Hors Git'}</div>
                <div class="kpi-foot">${scan.git.isRepo ? `${scan.git.dirtyCount} modif(s) en cours` : 'Aucun dépôt .git'}</div>
              </div>
            </div>

            <div class="flex-gap">
              ${scan.topExtensions.map((e) => `<span class="badge badge-muted">${escapeHtml(e.ext)} (${e.count})</span>`).join('')}
            </div>

            <div>
              <h3 style="margin:0 0 0.5rem;font-size:0.9rem">Fichiers modifiés récemment</h3>
              <div class="list-stack" style="max-height:280px;overflow-y:auto">
                ${scan.recentFiles.map((f) => `
                  <div class="list-row">
                    <div class="list-row-main">
                      <div class="list-row-title mono" style="font-size:0.78rem">${escapeHtml(f.relPath)}</div>
                      <div class="list-row-sub">${new Date(f.modifiedAt).toLocaleString('fr-FR')} · ${formatBytes(f.sizeBytes)}</div>
                    </div>
                    ${f.badge ? `<span class="badge ${f.badge === '< 24h' ? 'badge-ok' : 'badge-cyan'}">${escapeHtml(f.badge)}</span>` : ''}
                  </div>
                `).join('')}
              </div>
            </div>

            ${scan.git.recentCommits.length ? `
              <div>
                <h3 style="margin:0 0 0.5rem;font-size:0.9rem">Derniers commits Git</h3>
                <div class="list-stack">
                  ${scan.git.recentCommits.map((c) => `
                    <div class="list-row">
                      <span class="badge badge-violet">${escapeHtml(c.hash)}</span>
                      <div class="list-row-main" style="flex:1;margin-left:0.4rem">
                        <div class="list-row-title" style="font-size:0.82rem">${escapeHtml(c.subject)}</div>
                        <div class="list-row-sub">${escapeHtml(c.date)}</div>
                      </div>
                    </div>
                  `).join('')}
                </div>
              </div>
            ` : ''}
          `}
        </div>

        <!-- Snapshots sécurisés -->
        <div class="card" style="display:grid;gap:0.9rem">
          <div class="card-header" style="margin-bottom:0">
            <h2 class="card-title"><span class="icon-slot" data-icon="camera"></span> Snapshots de Sécurité</h2>
            <button class="btn btn-ghost btn-sm" type="button" id="btn-refresh-snaps">Actualiser</button>
          </div>
          <p class="muted" style="margin:0;font-size:0.8rem">
            Crée un point de sauvegarde léger avant de laisser une IA modifier le projet. Il ne contient ni les fichiers sensibles (<code>.env</code>, clés), ni les images, PDF, sons, vidéos et archives, ni les fichiers de plus de 2 Mo. Ce n’est pas une sauvegarde complète du projet.
          </p>
          <div class="flex-gap">
            <input type="text" id="snap-label-input" placeholder="Libellé (ex: avant refacto Claude)" style="flex:1">
            <button class="btn btn-primary" type="button" id="btn-create-snap">Créer Snapshot</button>
          </div>

          <div class="list-stack">
            ${snaps === null ? `
              <div class="empty-state">Clique sur Actualiser pour charger les snapshots existants.</div>
            ` : snaps.length === 0 ? `
              <div class="empty-state">Aucun snapshot pour ce projet pour l’instant.</div>
            ` : snaps.map((s) => `
              <div class="list-row">
                <div class="list-row-main">
                  <div class="list-row-title">${escapeHtml(s.label)} ${s.autoBackup ? '<span class="badge badge-muted">auto</span>' : ''}</div>
                  <div class="list-row-sub">${new Date(s.createdAt).toLocaleString('fr-FR')} · ${s.fileCount} fichiers · ${formatBytes(s.totalBytes)}${s.incomplet ? ` · <span class="strip-warn">incomplet : ${escapeHtml(s.incomplet)}</span>` : ''}</div>
                </div>
                <button class="btn btn-ghost btn-sm" type="button" data-restore-snap="${escapeHtml(s.id)}">Aperçu &amp; Restaurer</button>
              </div>
            `).join('')}
          </div>
        </div>
      </section>
    ` : ''}
  `;

  hydrateIcons(container);

  // Fils T3 du projet local : chargés à l'ouverture du projet.
  if (activeProject && !activeRemote) {
    ui.projectT3 ||= {};
    if (ui.projectT3[activeProject.id] === undefined) {
      const wanted = activeProject.id;
      const query = ui.projectT3[wanted] = { loading: true, fils: [] };
      api.t3Fils(wanted)
        .then((fils) => {
          if (ui.projectT3[wanted] !== query) return;
          ui.projectT3[wanted] = { fils: Array.isArray(fils) ? fils : [], error: '' };
          redraw();
        })
        .catch((err) => {
          if (ui.projectT3[wanted] !== query) return;
          ui.projectT3[wanted] = { fils: [], error: err.message };
          redraw();
        });
    }
    container.querySelector('#btn-proj-t3-open')?.addEventListener('click', () => ctx.openT3({ projectId: activeProject.id }));
    container.querySelector('#btn-proj-t3-new')?.addEventListener('click', () => ctx.openT3({ projectId: activeProject.id, compose: true }));
    container.querySelectorAll('[data-proj-t3-url]').forEach((btn) => {
      btn.addEventListener('click', () => ctx.openT3({ projectId: activeProject.id, threadUrl: btn.getAttribute('data-proj-t3-url') }));
    });
  }

  // Fiche du projet : chargée une fois par projet, puis gardée (avec ce qui est en cours de saisie).
  if (activeProject) {
    if (!ui.projectFiches?.[activeProject.id]) {
      ui.fichesLoading ||= new Set();
      if (!ui.fichesLoading.has(activeProject.id)) {
        ui.fichesLoading.add(activeProject.id);
        loadFiche(ui, activeProject).finally(() => {
          ui.fichesLoading.delete(activeProject.id);
          redraw();
        });
      }
    } else {
      bindFiche(container, ctx, activeProject, redraw);
    }
  }

  // Explorateur maison des documents du projet : chargé à l'ouverture du projet.
  if (activeProject && !activeRemote) {
    const pd = docsState(ui, activeProject.id);
    if (!pd.loaded && !pd.error && !pd.loading) {
      loadProjectDocs(ui, activeProject).then(redraw);
    } else {
      bindProjectDocs(container, ctx, activeProject, redraw);
    }
  }

  // Pistes de recherche (version 1.10.0, B2) : lues une fois à l'ouverture du projet.
  if (activeProject && !activeRemote) {
    const pb = boardState(ui, activeProject.id);
    if (!pb.data && !pb.error && !pb.loading) {
      loadBoard(ui, activeProject).then(redraw);
    } else {
      bindBoard(container, ctx, activeProject, redraw);
    }
  }

  // Actions du projet (version 1.8.0, B1) : relues à chaque ouverture du projet, puis suivies pendant une action.
  if (activeProject && !activeRemote) {
    const pa = actionsState(ui, activeProject.id);
    if (!pa.data && !pa.error && !pa.loading) {
      loadActions(ui, activeProject).then(redraw);
    } else {
      bindActions(container, ctx, activeProject, redraw);
    }
  }

  restore();
  focusSection(container, ctx, activeProject);
  for (const b of container.querySelectorAll('[data-proj-section]')) {
    b.addEventListener('click', () => {
      ui.livrableSection = b.dataset.projSection;
      focusSection(container, ctx, activeProject);
    });
  }
  for (const b of container.querySelectorAll('[data-proj-copy]')) {
    b.addEventListener('click', async () => {
      try {
        await navigator.clipboard.writeText(projects.find(p => p.id === b.dataset.projCopy).path);
        notify('Chemin copié.', 'ok');
      } catch {
        notify('Copie indisponible. Sélectionne le chemin pour le copier.', 'err');
      }
    });
  }

  container.querySelector('#btn-add-project')?.addEventListener('click', () => openNewProjectModal());

  const selectProject = (id) => {
    // Les actions et les fils ont pu changer depuis la précédente visite.
    if (ui.projectActions?.[id] && !ui.projectActions[id].data?.enCours) delete ui.projectActions[id];
    if (ui.projectT3?.[id]) delete ui.projectT3[id];
    if (matchMedia('(max-width:1080px)').matches) container.querySelector('#proj-directory').open = false;
    ctx.openProject(id);
    const heading = container.querySelector('#proj-current-title');
    if (heading) {
      heading.focus({preventScroll:true});
      heading.closest('section').scrollIntoView({block:'start'});
    }
  };
  container.querySelector('#proj-quick')?.addEventListener('change', event => selectProject(event.target.value));
  container.querySelectorAll('[data-select-proj]').forEach((card) => {
    card.addEventListener('click', (ev) => {
      if (ev.target.closest('[data-del-proj], [data-edit-proj], .ux-project-path')) return;
      selectProject(card.dataset.selectProj);
    });
  });

  bindTagFilter(container, 'proj-tag-filter', (value) => {
    ui.projectTagFilter = value;
    const visible = value ? state.projects.filter(p => p.tag?.trim() === value) : state.projects;
    if (!visible.some(p => p.id === ui.selectedProjectId)) ui.selectedProjectId = visible[0]?.id || null;
    ui.livrableSection = '';
    ctx.syncHash();
    renderProjects(container, ctx);
    container.querySelector('#proj-tag-filter .active-cyan')?.focus({preventScroll:true});
  });
  container.querySelectorAll('[data-edit-proj]').forEach((btn) => {
    btn.addEventListener('click', (ev) => {
      ev.stopPropagation();
      const proj = state.projects.find((p) => p.id === btn.getAttribute('data-edit-proj'));
      if (proj) openEditProjectModal(proj);
    });
  });

  container.querySelectorAll('[data-del-proj]').forEach((btn) => {
    btn.addEventListener('click', async (ev) => {
      ev.stopPropagation();
      const id = btn.getAttribute('data-del-proj');
      const project = state.projects.find(p => p.id === id);
      if (!project || !confirm(`Retirer « ${project.name} » de NEXUS ? Les fichiers resteront sur le disque. La liaison avec les notes sera retirée.`)) return;
      try {
        await api.deleteProject(id);
        if (ui.selectedProjectId === id) ui.selectedProjectId = null;
        notify('Projet retiré de la surveillance. Fichiers sur disque intacts.', 'info');
        await refreshState();
      } catch (err) { notify(err.message, 'err'); }
    });
  });

  ui.snapshotsLoading ||= new Map();
  const loadSnaps = async () => {
    if (!activeProject || activeRemote) return;
    const id = activeProject.id;
    const request = api.listSnapshots(id);
    ui.snapshotsLoading.set(id, request);
    try {
      const result = await request;
      if (ui.snapshotsLoading.get(id) !== request) return;
      ui.projectSnapshots[id] = result;
      redraw();
    } finally {
      if (ui.snapshotsLoading.get(id) === request) ui.snapshotsLoading.delete(id);
    }
  };

  if (activeProject && !activeRemote && ui.projectSnapshots[activeProject.id] === undefined && !ui.snapshotsLoading.has(activeProject.id)) {
    loadSnaps().catch(() => {});
  }

  container.querySelector('#btn-scan-project')?.addEventListener('click', async () => {
    if (!activeProject) return;
    const btn = container.querySelector('#btn-scan-project');
    btn.disabled = true;
    btn.textContent = 'Scan en cours…';
    try {
      ui.projectScans[activeProject.id] = await api.scanProject(activeProject.id);
      notify(`Scan terminé : ${ui.projectScans[activeProject.id].scannedFiles} fichiers.`, 'ok');
      redraw();
    } catch (err) {
      notify(err.message, 'err');
      btn.disabled = false;
    }
  });

  container.querySelector('#btn-refresh-snaps')?.addEventListener('click', () => loadSnaps().catch(err => notify(err.message, 'err')));

  container.querySelector('#btn-create-snap')?.addEventListener('click', async () => {
    if (!activeProject) return;
    const input = container.querySelector('#snap-label-input');
    const label = input.value.trim() || 'Sauvegarde manuelle';
    try {
      const snap = await api.createSnapshot(activeProject.id, label);
      notify(`Snapshot créé (${snap.fileCount} fichiers).${snap.incomplet ? ` Attention, il est incomplet : ${snap.incomplet}.` : ''}`, snap.incomplet ? 'err' : 'ok');
      await loadSnaps();
    } catch (err) {
      notify(err.message, 'err');
    }
  });

  container.querySelectorAll('[data-restore-snap]').forEach((btn) => {
    btn.addEventListener('click', () => {
      openSnapshotRestoreModal(activeProject, btn.getAttribute('data-restore-snap'));
    });
  });
}
