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

export function renderProjects(container, ctx) {
  const { state, ui, notify, refreshState, openNewProjectModal, openEditProjectModal, openSnapshotRestoreModal } = ctx;
  const { nodes } = state;
  const tagLabels = distinctLabels(state.projects, 'tag');
  if (ui.projectTagFilter && !tagLabels.includes(ui.projectTagFilter)) ui.projectTagFilter = '';
  const projects = ui.projectTagFilter ? state.projects.filter((p) => (p.tag || '') === ui.projectTagFilter) : state.projects;

  if (!ui.selectedProjectId || !projects.some((p) => p.id === ui.selectedProjectId)) {
    ui.selectedProjectId = projects[0]?.id || null;
  }
  const activeProject = projects.find((p) => p.id === ui.selectedProjectId) || null;
  // Projet d'un autre PC : pas de scan ni de snapshot (ils lisent le disque de ce PC).
  const activeRemote = activeProject && projectNodeId(activeProject) !== 'local';
  const scan = activeProject ? ui.projectScans[activeProject.id] : null;
  const snaps = activeProject ? (ui.projectSnapshots[activeProject.id] || null) : null;

  container.innerHTML = `
    <section class="card">
      <div class="card-header">
        <h2 class="card-title"><span class="icon-slot" data-icon="folder"></span> Projets Surveillés</h2>
        <button class="btn btn-primary btn-sm" type="button" id="btn-add-project">
          <span class="icon-slot" data-icon="plus"></span> Ajouter un dossier
        </button>
      </div>
      ${tagFilterHtml('proj-tag-filter', tagLabels, ui.projectTagFilter)}
      ${projects.length === 0 ? `
        <div class="empty-state">Aucun projet enregistré. Ajoute un dossier local pour inspecter son activité et créer des snapshots.</div>
      ` : `
        <div class="grid-3">
          ${projects.map((p) => `
            <div class="mission-card ${p.id === activeProject?.id ? 'selected' : ''}" data-select-proj="${escapeHtml(p.id)}" style="cursor:pointer">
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
              <h3>${escapeHtml(p.name)}</h3>
              <div class="mono muted" style="font-size:0.74rem;word-break:break-all">${escapeHtml(p.path)}</div>
              <p>${escapeHtml(p.description || '')}</p>
            </div>
          `).join('')}
        </div>
      `}
    </section>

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

    ${activeProject ? ficheHtml(activeProject, ui.projectFiches?.[activeProject.id]) : ''}

    ${activeProject && !activeRemote ? docsHtml(activeProject, ui) : ''}

    ${activeProject && !activeRemote ? boardHtml(activeProject, ui) : ''}

    ${activeProject && !activeRemote ? actionsHtml(activeProject, ui) : ''}

    ${activeRemote ? `
      <section class="card">
        <div class="empty-state">« ${escapeHtml(activeProject.name)} » est un dossier de <strong>${escapeHtml(nodeName(nodes, projectNodeId(activeProject)))}</strong> : le radar et les snapshots ne marchent que pour les dossiers de ce PC. Choisis-le dans Missions : NEXUS bascule tout seul sur la bonne machine.</div>
      </section>
    ` : activeProject ? `
      <section class="split-main">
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
            Crée un point de sauvegarde léger avant de laisser une IA modifier le projet. Les fichiers sensibles (<code>.env</code>, clés) et gros binaires (&gt; 2 Mo) sont automatiquement ignorés.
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
                  <div class="list-row-sub">${new Date(s.createdAt).toLocaleString('fr-FR')} · ${s.fileCount} fichiers · ${formatBytes(s.totalBytes)}</div>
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
      ui.projectT3[wanted] = { loading: true, fils: [] };
      api.t3Fils(wanted)
        .then((fils) => {
          ui.projectT3[wanted] = { fils: Array.isArray(fils) ? fils : [], error: '' };
          if (ui.selectedProjectId === wanted && container.querySelector('#proj-t3-card')) renderProjects(container, ctx);
        })
        .catch((err) => {
          ui.projectT3[wanted] = { fils: [], error: err.message };
          if (ui.selectedProjectId === wanted && container.querySelector('#proj-t3-card')) renderProjects(container, ctx);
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
      const wanted = activeProject.id;
      loadFiche(ui, activeProject).then(() => { if (ui.selectedProjectId === wanted && container.querySelector('#btn-add-project')) renderProjects(container, ctx); });
    } else {
      bindFiche(container, ctx, activeProject, () => renderProjects(container, ctx));
    }
  }

  // Explorateur maison des documents du projet : chargé à l'ouverture du projet.
  if (activeProject && !activeRemote) {
    const pd = docsState(ui, activeProject.id);
    if (!pd.loaded && !pd.error && !pd.loading) {
      const wanted = activeProject.id;
      loadProjectDocs(ui, activeProject).then(() => { if (ui.selectedProjectId === wanted && container.querySelector('#proj-docs')) renderProjects(container, ctx); });
    } else {
      bindProjectDocs(container, ctx, activeProject, () => renderProjects(container, ctx));
    }
  }

  // Pistes de recherche (version 1.10.0, B2) : lues une fois à l'ouverture du projet.
  if (activeProject && !activeRemote) {
    const pb = boardState(ui, activeProject.id);
    if (!pb.data && !pb.error && !pb.loading) {
      const wanted = activeProject.id;
      loadBoard(ui, activeProject).then(() => { if (ui.selectedProjectId === wanted && pb.data?.available) renderProjects(container, ctx); });
    } else {
      bindBoard(container, ctx, activeProject, () => renderProjects(container, ctx));
    }
  }

  // Actions du projet (version 1.8.0, B1) : relues à chaque ouverture du projet, puis suivies pendant une action.
  if (activeProject && !activeRemote) {
    const pa = actionsState(ui, activeProject.id);
    if (!pa.data && !pa.error && !pa.loading) {
      const wanted = activeProject.id;
      loadActions(ui, activeProject).then(() => { if (ui.selectedProjectId === wanted && container.querySelector('#proj-actions')) renderProjects(container, ctx); });
    } else {
      bindActions(container, ctx, activeProject, () => renderProjects(container, ctx));
    }
  }

  container.querySelector('#btn-add-project')?.addEventListener('click', () => openNewProjectModal());

  container.querySelectorAll('[data-select-proj]').forEach((card) => {
    card.addEventListener('click', async (ev) => {
      if (ev.target.closest('[data-del-proj]') || ev.target.closest('[data-edit-proj]')) return;
      ui.selectedProjectId = card.getAttribute('data-select-proj');
      // Le fichier d'actions et les fils T3 ont pu changer : relus à chaque choix du projet.
      if (ui.projectActions?.[ui.selectedProjectId] && !ui.projectActions[ui.selectedProjectId].data?.enCours) delete ui.projectActions[ui.selectedProjectId];
      if (ui.projectT3?.[ui.selectedProjectId]) delete ui.projectT3[ui.selectedProjectId];
      renderProjects(container, ctx);
      if (!ui.projectSnapshots[ui.selectedProjectId]) {
        try {
          ui.projectSnapshots[ui.selectedProjectId] = await api.listSnapshots(ui.selectedProjectId);
          renderProjects(container, ctx);
        } catch {
          // ignorer
        }
      }
    });
  });

  bindTagFilter(container, 'proj-tag-filter', (value) => { ui.projectTagFilter = value; renderProjects(container, ctx); });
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
      await api.deleteProject(id);
      notify('Projet retiré de la surveillance (fichiers sur disque intacts).', 'info');
      await refreshState();
    });
  });

  const loadSnaps = async () => {
    if (!activeProject) return;
    ui.projectSnapshots[activeProject.id] = await api.listSnapshots(activeProject.id);
    renderProjects(container, ctx);
  };

  if (activeProject && !activeRemote && ui.projectSnapshots[activeProject.id] === undefined) {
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
      renderProjects(container, ctx);
    } catch (err) {
      notify(err.message, 'err');
      btn.disabled = false;
    }
  });

  container.querySelector('#btn-refresh-snaps')?.addEventListener('click', loadSnaps);

  container.querySelector('#btn-create-snap')?.addEventListener('click', async () => {
    if (!activeProject) return;
    const input = container.querySelector('#snap-label-input');
    const label = input.value.trim() || 'Sauvegarde manuelle';
    try {
      const snap = await api.createSnapshot(activeProject.id, label);
      notify(`Snapshot créé (${snap.fileCount} fichiers).`, 'ok');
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
