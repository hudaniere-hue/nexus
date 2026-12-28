import { bindPalette, dismiss, displayDialog, navAliases, trapTab } from './commandes.mjs';
import { api } from './api.mjs';
import { setAgyModels, setLocalModels } from './models.mjs';
import { hydrateIcons } from './icons.mjs';
import { demarrerTheme } from './theme.mjs';
import { demarrerMiseAJour } from './mise-a-jour.mjs';
import { declarerPertes, declarerTextes, fichiersDesFormulaires, garderLesTextes, textesDesFormulaires } from './texte-en-attente.mjs';
import { demarrerGarde, garder, inventaire, retrouverTous } from './brouillons-gardes.mjs';
import { garderLesDemandes } from './brouillons.mjs';
import { garderLesFiches } from './views/project-fiche.mjs';
import { escapeHtml } from './markdown.mjs';
import { renderArena } from './views/arena.mjs';
import { renderDashboard } from './views/dashboard.mjs';
import { presetDemande, renderDemande } from './views/demande.mjs';
import { renderFleet } from './views/fleet.mjs';
import { renderImages } from './views/images.mjs';
import { renderQueue } from './views/queue.mjs';
import { renderLots } from './views/lots.mjs';
import { renderLibrary } from './views/library.mjs';
import { renderMissions } from './views/missions.mjs';
import { renderProjects } from './views/projects.mjs';
import { renderThreads } from './views/threads.mjs';
import { startPermissionDock } from './permission-dock.mjs';
import { formatClock } from './format.mjs';
import { gaugeHtml, QUOTA_LOW_PCT, quotaStamp, t3QuotasHtml } from './dial.mjs';
import { playTone } from './sound.mjs';
import { alertsOn, setAlerts, showAlert, startTurnWatch } from './turn-watch.mjs';

import { notesConfiguration, attachNotes, manageNotes, noteCreated, renderNotes, notesPalette, refreshNotesPalette } from './views/notes/atelier.mjs';
import { afficherPillsNav, montrerT3, ouvrirDansT3, preparerPassage } from './views/t3.mjs';
import { initApercu, mountLivrables, toggleApercuPanel } from './views/t3-apercu.mjs';
import { publication } from './views/livrables-actions.mjs';
import { initDot, showDotView } from './dot/panel.mjs';

const VIEW_META = {
  livrables: { title: 'Livrables', subtitle: 'Consulte tes résultats, compare les versions et prépare tes corrections' },
  obsidian: { title: 'Obsidian', subtitle: 'Notes, liens et mémoire des projets' },
  dot: { title: 'Mon assistant', subtitle: 'Conversation, mémoire et missions' },
  dashboard: { title: 'Accueil', subtitle: 'Ce qui t’attend, tes fils T3 et l’état de chaque projet' },
  t3: { title: 'Atelier (T3)', subtitle: 'Ton poste de travail quotidien dans T3 Code, relié à NEXUS' },
  projects: { title: 'Projets', subtitle: 'État, journal et contexte donné aux IA ; activité récente, Git et snapshots' },
  lots: { title: 'Lots', subtitle: 'Les lots préparés pour l’appli Gemini : lequel envoyer, lequel attend sa réponse, lequel est intégré' },
  queue: { title: 'File et quota', subtitle: 'Ce qui tourne, ce qui attend, ce qu’il reste' },
  images: { title: 'Studio', subtitle: 'Création d’images sur ce PC · Reformulation du texte selon l’IA choisie' },
  fleet: { title: 'Machines', subtitle: 'Ce PC et tes autres PC, joints par SSH' },
  library: { title: 'Historique', subtitle: 'Toutes les demandes passées, les skills d’Antigravity et les préférences' },
  threads: { title: 'Échanges IA', subtitle: 'Fils utilisés par tes IA entre elles (et par nexus.mjs)' },
  demande: { title: 'Nouvelle demande', subtitle: 'Lancement ponctuel hors Atelier (Gemini, Ollama, autre PC)' },
  missions: { title: 'Missions', subtitle: 'Avancé : demandes toutes prêtes, à lancer en un clic' },
  arena: { title: 'Duel & Relais', subtitle: 'Avancé : compare deux IA côte à côte, ou fais relire l’une par l’autre' },
};

/** Adresse de chaque écran (après le #) : recharger la page ou revenir en arrière garde l'écran. */
const ROUTES = { livrables: 'livrables', obsidian: 'connaissances', dashboard: 'cockpit', dot: 'dot', demande: 'demande', missions: 'missions', arena: 'duel', threads: 'fils', t3: 'discussion', projects: 'projets', images: 'images', lots: 'lots', queue: 'file', fleet: 'flotte', library: 'bibliotheque' };

const appState = {
  data: null,
  quota: null,
  codexQuota: null,
  claudeQuota: null,
  health: null,
  activeView: 'dashboard',
  ui: {
    selectedMissionId: null,
    missionDrafts: {},
    missionPromptOverride: null,
    missionAgent: null,
    missionNodeId: 'local',
    missionMode: null,
    missionEffort: null,
    missionModel: undefined,
    missionProjectId: undefined,
    missionCustomCwd: undefined,
    lastMissionRun: null,

    arenaKind: 'duel',
    arenaAgentA: 'agy',
    arenaNodeAId: 'local',
    arenaAgentB: 'claude',
    arenaNodeBId: 'local',
    arenaCwd: '',
    arenaPrompt: '',
    arenaReviewInst: '',
    lastArenaRun: null,

    selectedProjectId: null,
    projectScans: {},
    projectSnapshots: {},
    selectedHistoryRunId: null,
    focusMode: false,
    railExpanded: false,
  },
};

function syncSidebarMode() {
  const shell = document.querySelector('.app-shell');
  const inT3 = appState.activeView === 't3';
  const focus = inT3 && Boolean(appState.ui.focusMode);
  const compact = matchMedia('(max-width:820px)').matches;
  const rail = inT3 && !compact && !focus && !appState.ui.railExpanded;
  const sidebar = document.getElementById('sidebar');
  const menu = document.getElementById(inT3 ? 't3-mobile-menu' : 'toggle-sidebar-btn');
  const expanded = compact && sidebar.classList.contains('open') && !focus;
  if (!expanded) sidebar.classList.remove('open');
  const hidden = focus || (compact && !expanded);
  const hadFocus = sidebar.contains(document.activeElement);
  sidebar.inert = hidden;
  menu?.setAttribute('aria-expanded', String(expanded));
  if (hidden && hadFocus) (compact ? menu : document.getElementById('t3-focus-btn'))?.focus({preventScroll:true});
  document.getElementById('t3-focus-btn')?.setAttribute('aria-pressed', String(focus));
  document.getElementById('t3-rail-btn')?.setAttribute('aria-expanded', String(!rail && !focus));
  shell?.classList.toggle('focus-mode', focus);
  shell?.classList.toggle('rail-mode', rail);
  document.getElementById('t3-focus-btn')?.classList.toggle('active', focus);
  document.getElementById('t3-rail-btn')?.classList.toggle('active', !rail && !focus);
}

function toggleSidebar(open) {
  const sidebar = document.getElementById('sidebar');
  const next = open ?? !sidebar.classList.contains('open');
  if (next) appState.ui.focusMode = false;
  sidebar.classList.toggle('open', next);
  syncSidebarMode();
  if (next) sidebar.querySelector('.nav-item.active, #close-sidebar')?.focus({preventScroll:true});
  else document.getElementById(appState.activeView === 't3' ? 't3-mobile-menu' : 'toggle-sidebar-btn')?.focus({preventScroll:true});
}

function setFocusMode(on) {
  appState.ui.focusMode = Boolean(on);
  syncSidebarMode();
}

function toggleFocusMode() {
  setFocusMode(!appState.ui.focusMode);
}

function toggleRailMode() {
  if (appState.ui.focusMode) {
    appState.ui.focusMode = false;
    appState.ui.railExpanded = true;
  } else {
    appState.ui.railExpanded = !appState.ui.railExpanded;
  }
  syncSidebarMode();
}

function updateT3Health(t3State) {
  const dot = document.getElementById('dot-t3');
  const tag = document.getElementById('status-t3');
  if (!dot || !tag || !t3State) return;
  if (!t3State.configure) {
    dot.className = 'dot dot-muted';
    tag.textContent = 'Off';
  } else if (t3State.disponible) {
    dot.className = 'dot dot-ok';
    tag.textContent = 'Prêt';
  } else {
    const starting = t3State.garde?.etat === 'demarrage';
    const busy = t3State.garde?.etat === 'muet';
    dot.className = `dot ${starting || busy ? 'dot-warn' : 'dot-err'}`;
    tag.textContent = starting ? 'Démarre' : busy ? 'Occupé' : t3State.garde?.etat === 'pause' ? 'En pause' : 'Arrêté';
  }
}

function notify(message, type = 'info') {
  const stack = document.getElementById('toast-stack');
  const el = document.createElement('div');
  el.className = `toast ${type}`;
  el.textContent = message;
  stack.appendChild(el);
  setTimeout(() => {
    el.remove();
  }, 4200);
}

function updateSidebarHealth() {
  const data = appState.data;
  if (!data) return;
  const { env, nodes, settings } = data;
  const dotAgy = document.getElementById('dot-agy');
  const dotClaude = document.getElementById('dot-claude');
  const dotCodex = document.getElementById('dot-codex');
  const dotSsh = document.getElementById('dot-ssh');

  dotAgy.className = `dot ${env.tools.agy.available ? 'dot-ok' : 'dot-err'}`;
  document.getElementById('status-agy').textContent = env.tools.agy.available ? 'Prêt' : 'Absent';

  dotClaude.className = `dot ${env.tools.claude.available ? 'dot-ok' : 'dot-err'}`;
  document.getElementById('status-claude').textContent = env.tools.claude.available ? 'Prêt' : 'Absent';

  dotCodex.className = env.tools.codex?.available ? 'dot dot-ok' : 'dot dot-muted';
  document.getElementById('status-codex').textContent = env.tools.codex?.available ? 'Installé' : 'Absent';

  const sshCount = nodes.filter((n) => n.type === 'ssh').length;
  dotSsh.className = `dot ${sshCount > 0 ? 'dot-ok' : 'dot-warn'}`;
  document.getElementById('status-ssh').textContent = sshCount > 0 ? `${sshCount} PC` : '0 PC';

  document.getElementById('machine-meta').textContent = `${env.host} · ${env.cores}T · ${env.totalMemGB} Go RAM`;
  document.getElementById('sidebar-health').title = 'Cliquer pour revérifier les outils installés';
  document.getElementById('sound-toggle-label').textContent = settings.soundEnabled ? 'Sons ON' : 'Sons OFF';
  if (env.essai) {
    for (const id of ['agy','claude','codex','ssh']) {
      document.getElementById('status-' + id).textContent = 'Démo';
      document.getElementById('dot-' + id).className = 'dot dot-muted';
    }
    document.getElementById('sidebar-health').title = 'Démo locale, les outils de la machine ne sont pas interrogés';
  }
}

function openGenericModal(htmlContent, bindFn) {
  const backdrop = document.getElementById('generic-modal');
  const card = document.getElementById('generic-modal-card');
  card.innerHTML = htmlContent;
  backdrop.setAttribute('aria-label', card.querySelector('h2,h3')?.textContent.trim() || 'Dialogue NEXUS');
  hydrateIcons(card);
  displayDialog(backdrop);
  const close = () => dismiss(backdrop);
  card.querySelectorAll('[data-close-modal]').forEach((b) => b.addEventListener('click', close));
  bindFn?.(card, close);
}

function openNewMissionModal() {
  openGenericModal(`
    <div class="card-header">
      <h2 class="card-title">Créer un modèle de mission</h2>
      <button class="btn btn-ghost btn-sm" type="button" data-close-modal>Fermer</button>
    </div>
    <div style="display:grid;gap:0.8rem">
      <div class="form-row">
        <div class="field"><label>Titre</label><input type="text" id="nm-title" placeholder="Ex: Résumé quotidien d’un dossier"></div>
        <div class="field"><label>Catégorie</label><input type="text" id="nm-cat" value="Personnalisée"></div>
      </div>
      <div class="form-row">
        <div class="field">
          <label>IA recommandée</label>
          <select id="nm-agent"><option value="agy">Antigravity (agy)</option><option value="claude">Claude Code</option></select>
        </div>
        <div class="field">
          <label>Mode</label>
          <select id="nm-mode"><option value="plan">plan</option><option value="accept-edits">accept-edits</option><option value="auto">auto (Claude seulement ; Gemini → accept-edits)</option></select>
        </div>
      </div>
      <div class="field"><label>Description courte</label><input type="text" id="nm-desc" placeholder="À quoi sert cette mission ?"></div>
      <div class="field"><label>Template du prompt</label><textarea id="nm-prompt" placeholder="Écris ton instruction réutilisable..."></textarea></div>
      <div class="flex-between">
        <span></span>
        <button class="btn btn-primary" type="button" id="nm-save">Enregistrer la mission</button>
      </div>
    </div>
  `, (card, close) => {
    card.querySelector('#nm-save').addEventListener('click', async () => {
      const title = card.querySelector('#nm-title').value.trim();
      const promptTemplate = card.querySelector('#nm-prompt').value.trim();
      if (!title || !promptTemplate) return notify('Titre et prompt requis.', 'err');
      const created = await api.createMission({
        title,
        category: card.querySelector('#nm-cat').value.trim(),
        recommendedAgent: card.querySelector('#nm-agent').value,
        recommendedMode: card.querySelector('#nm-mode').value,
        description: card.querySelector('#nm-desc').value.trim(),
        promptTemplate,
        variables: [],
      });
      appState.ui.selectedMissionId = created.id;
      appState.ui.missionPromptOverride = null;
      close();
      notify('Mission créée !', 'ok');
      await refreshState();
    });
  });
}

/** Fenêtre projet : ajout (project absent) ou modification. Le chemin est celui de la machine choisie. */
function openProjectModal(project = null) {
  const nodes = appState.data?.nodes || [];
  const nodeId = project?.nodeId || 'local';
  const mac = appState.data?.env?.platform?.startsWith('Darwin') && ['localhost', '127.0.0.1'].includes(location.hostname);
  const esc = (s) => String(s ?? '').replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;');
  openGenericModal(`
    <div class="card-header">
      <h2 class="card-title">${project ? 'Modifier le projet' : 'Ajouter un dossier projet'}</h2>
      <button class="btn btn-ghost btn-sm" type="button" data-close-modal>Fermer</button>
    </div>
    <div style="display:grid;gap:0.8rem">
      <div class="form-row">
        <div class="field"><label>Nom affiché</label><input type="text" id="np-name" placeholder="Ex: Mon Projet Web" value="${esc(project?.name)}"></div>
        <div class="field"><label>Étiquette (sert au filtre)</label><input type="text" id="np-tag" list="np-tag-list" value="${esc(project?.tag || 'Projet')}">
          <datalist id="np-tag-list">${[...new Set((appState.data?.projects || []).map((p) => p.tag).filter(Boolean))].map((tg) => `<option value="${esc(tg)}">`).join('')}</datalist></div>
      </div>
      <div class="form-row">
        <div class="field"><label>Machine où se trouve le dossier</label>
          <select id="np-node">${nodes.map((n) => `<option value="${esc(n.id)}" ${n.id === nodeId ? 'selected' : ''}>${esc(n.name)}</option>`).join('')}</select></div>
        <div class="field"><label for="np-path">Chemin complet sur cette machine</label>${mac ? '<button id="np-pick" type="button" class="btn btn-ghost btn-sm">Choisir un dossier…</button>' : ''}<input type="text" id="np-path" placeholder="Ex. /Users/moi/Documents/Projet" value="${esc(project?.path)}"></div>
      </div>
      <p class="muted" style="margin:0;font-size:0.76rem">Dossier de ce PC : vérifié tout de suite. Dossier d’un autre PC : vérifié au lancement d’une mission.</p>
      <div class="field"><label>Description</label><input type="text" id="np-desc" placeholder="Optionnel" value="${esc(project?.description)}"></div>
      <div class="field"><label>Modifications par les IA d’un fil</label>
        <select id="np-edit">
          <option value="full" ${project?.editPolicy !== 'none' ? 'selected' : ''}>Possibles, un tour à la fois, sur ta confirmation</option>
          <option value="none" ${project?.editPolicy === 'none' ? 'selected' : ''}>Aucune (lecture seule)</option>
        </select></div>
      <div class="flex-between">
        <span></span>
        <button class="btn btn-primary" type="button" id="np-save">${project ? 'Enregistrer' : 'Ajouter'}</button>
      </div>
    </div>
  `, (card, close) => {
    const pick = card.querySelector('#np-pick');
    if (pick) {
      const node = card.querySelector('#np-node');
      const refresh = () => { pick.hidden = node.value !== 'local'; };
      node.addEventListener('change', refresh);
      refresh();
      pick.addEventListener('click', async () => {
        if (node.value !== 'local') return;
        pick.disabled = true;
        try {
          const selected = await api.chooseMacFolder();
          if (!selected.path || node.value !== 'local' || !pick.isConnected) return;
          card.querySelector('#np-path').value = selected.path;
          const name = card.querySelector('#np-name');
          if (!name.value.trim()) name.value = selected.path.split('/').pop() || '';
        } catch (e) { notify(e.message, 'err'); }
        finally { pick.disabled = false; }
      });
    }
    card.querySelector('#np-save').addEventListener('click', async () => {
      const payload = {
        name: card.querySelector('#np-name').value.trim(),
        tag: card.querySelector('#np-tag').value.trim(),
        nodeId: card.querySelector('#np-node').value,
        path: card.querySelector('#np-path').value.trim(),
        description: card.querySelector('#np-desc').value.trim(),
        editPolicy: card.querySelector('#np-edit').value,
      };
      try {
        const saved = project ? await api.updateProject(project.id, payload) : await api.createProject(payload);
        appState.ui.selectedProjectId = saved.id;
        close();
        notify(project ? 'Projet modifié.' : 'Projet ajouté.', 'ok');
        await refreshState();
      } catch (err) {
        notify(err.message, 'err');
      }
    });
  });
}

function openNewProjectModal() {
  openProjectModal(null);
}

function openNewNodeModal() {
  openGenericModal(`
    <div class="card-header">
      <h2 class="card-title">Ajouter un PC distant (Pont SSH)</h2>
      <button class="btn btn-ghost btn-sm" type="button" data-close-modal>Fermer</button>
    </div>
    <div style="display:grid;gap:0.8rem">
      <div class="form-row">
        <div class="field"><label>Nom du PC</label><input type="text" id="nn-name" placeholder="Ex: PC Claude — Bureau"></div>
        <div class="field"><label>Alias SSH ou user@ip</label><input type="text" id="nn-alias" placeholder="Ex: pc-claude ou moi@192.168.1.50"></div>
      </div>
      <div class="form-row">
        <div class="field">
          <label>Système distant</label>
          <select id="nn-os"><option value="windows">Windows (PowerShell)</option><option value="linux">Linux / macOS / WSL (Bash)</option></select>
        </div>
        <div class="field"><label>Dossier par défaut distant</label><input type="text" id="nn-cwd" placeholder="Ex: C:\\Projets ou /home/user"></div>
      </div>
      <div class="field"><label>Notes</label><input type="text" id="nn-notes" placeholder="Ex: Héberge mes sessions Claude Code"></div>
      <div class="flex-between">
        <span class="muted" style="font-size:0.76rem">Utilise ta configuration OpenSSH existante.</span>
        <button class="btn btn-violet" type="button" id="nn-save">Enregistrer le nœud</button>
      </div>
    </div>
  `, (card, close) => {
    card.querySelector('#nn-save').addEventListener('click', async () => {
      try {
        await api.createNode({
          name: card.querySelector('#nn-name').value.trim(),
          sshAlias: card.querySelector('#nn-alias').value.trim(),
          remoteOs: card.querySelector('#nn-os').value,
          defaultCwd: card.querySelector('#nn-cwd').value.trim(),
          notes: card.querySelector('#nn-notes').value.trim(),
        });
        close();
        notify('Nœud SSH ajouté ! Clique sur "Tester" pour vérifier la liaison.', 'ok');
        await refreshState();
      } catch (err) {
        notify(err.message, 'err');
      }
    });
  });
}

function openNewIdeaModal() {
  openGenericModal(`
    <div class="card-header">
      <h2 class="card-title">Ajouter une idée au Coffre</h2>
      <button class="btn btn-ghost btn-sm" type="button" data-close-modal>Fermer</button>
    </div>
    <div style="display:grid;gap:0.8rem">
      <div class="form-row">
        <div class="field"><label>Titre</label><input type="text" id="ni-title" placeholder="Nom du projet"></div>
        <div class="field"><label>Badge</label><input type="text" id="ni-badge" value="Idée future"></div>
      </div>
      <div class="field"><label>Pitch court</label><textarea id="ni-pitch" placeholder="Pourquoi ce projet serait génial..."></textarea></div>
      <div class="field"><label>Stack ou brief initial</label><textarea id="ni-brief" placeholder="Consignes si on envoie cette idée à une IA..."></textarea></div>
      <div class="flex-between">
        <span></span>
        <button class="btn btn-primary" type="button" id="ni-save">Sauvegarder l’idée</button>
      </div>
    </div>
  `, (card, close) => {
    card.querySelector('#ni-save').addEventListener('click', async () => {
      try {
        await api.createIdea({
          title: card.querySelector('#ni-title').value.trim(),
          badge: card.querySelector('#ni-badge').value.trim(),
          pitch: card.querySelector('#ni-pitch').value.trim(),
          brief: card.querySelector('#ni-brief').value.trim(),
        });
        close();
        notify('Idée ajoutée au coffre !', 'ok');
        await refreshState();
      } catch (err) {
        notify(err.message, 'err');
      }
    });
  });
}

async function openSnapshotRestoreModal(project, snapId) {
  try {
    const preview = await api.previewSnapshot(project.id, snapId);
    const changements = preview.willOverwrite.length + preview.willRecreate.length;
    const blocage = preview.abimes?.length ? `Ce snapshot est abîmé (${preview.abimes.length} fichier${preview.abimes.length > 1 ? 's' : ''}) : ${preview.abimes.slice(0, 5).join(', ')}. Il ne peut pas être restauré.`
      : preview.obstacles?.length ? `Restauration impossible pour l’instant : ${preview.obstacles.slice(0, 5).join(', ')}. Fichier verrouillé, remplacé par un dossier ou situé hors du projet.` : '';
    openGenericModal(`
      <div class="card-header">
        <h2 class="card-title">Aperçu avant restauration</h2>
        <button class="btn btn-ghost btn-sm" type="button" data-close-modal>Annuler</button>
      </div>
      <div style="display:grid;gap:0.85rem">
        <p style="margin:0">Snapshot : <strong>${escapeHtml(preview.label)}</strong> (${new Date(preview.createdAt).toLocaleString('fr-FR')})</p>
        <div class="grid-3">
          <div class="kpi-card"><div class="kpi-label">Identiques</div><div class="kpi-value">${preview.unchangedCount}</div></div>
          <div class="kpi-card"><div class="kpi-label">Écrasés</div><div class="kpi-value" style="color:var(--amber)">${preview.willOverwrite.length}</div></div>
          <div class="kpi-card"><div class="kpi-label">Recréés</div><div class="kpi-value" style="color:var(--cyan)">${preview.willRecreate.length}</div></div>
        </div>
        ${changements ? `
          <div class="cmd-preview" style="max-height:170px;overflow-y:auto">${escapeHtml([
            ...preview.willOverwrite.map((f) => `[MODIFIÉ] ${f}`),
            ...preview.willRecreate.map((f) => `[MANQUANT -> RECRÉÉ] ${f}`),
          ].join('\n'))}</div>
        ` : blocage ? '' : '<p class="muted">Tous les fichiers actuels sont déjà identiques à ce snapshot.</p>'}
        ${blocage ? `<p role="alert" class="strip-danger" style="margin:0">${escapeHtml(blocage)}</p>` : ''}
        ${preview.incomplet || preview.horsCopie ? `<p class="muted" style="margin:0;font-size:0.78rem">Ce snapshot ne contient pas tout le projet : ${escapeHtml([preview.incomplet, preview.horsCopie].filter(Boolean).join(', '))}. Ces fichiers ne changeront pas.</p>` : ''}
        ${preview.reserves ? '<p class="muted" style="margin:0;font-size:0.78rem">Les données de NEXUS et de l’Atelier contenues dans ce snapshot sont laissées de côté.</p>' : ''}
        <p class="muted" style="margin:0;font-size:0.78rem">Avant de restaurer, NEXUS copie chaque fichier remplacé, même volumineux. Si une étape échoue, tout revient à l’état actuel. Les fichiers créés depuis restent en place.</p>
        <div class="flex-between">
          <button class="btn btn-ghost" type="button" data-close-modal>Annuler</button>
          <button class="btn btn-danger" type="button" id="confirm-restore-btn" ${blocage || !changements ? 'disabled' : ''}>Confirmer et restaurer</button>
        </div>
      </div>
    `, (card, close) => {
      card.querySelector('#confirm-restore-btn').addEventListener('click', async () => {
        const btn = card.querySelector('#confirm-restore-btn');
        btn.disabled = true;
        btn.textContent = 'Restauration…';
        try {
          const res = await api.restoreSnapshot(project.id, snapId);
          appState.ui.projectSnapshots[project.id] = await api.listSnapshots(project.id);
          close();
          notify(`Restauré : ${res.remplaces} fichier(s) remplacé(s), ${res.recrees} recréé(s).${res.safetyBackup ? ' L’état d’avant est gardé dans la liste (auto).' : ''}`, 'ok');
          renderCurrentView();
        } catch (err) {
          notify(err.message, 'err');
          btn.disabled = false;
          btn.textContent = 'Confirmer et restaurer';
        }
      });
    });
  } catch (err) {
    notify(err.message, 'err');
  }
}

/* ---------- Adresse par écran (#/fils/<id>, #/bibliotheque…) ---------- */

function currentHash() {
  const ui = appState.ui;
  const view = appState.activeView;
  if (view === 'livrables') return '#/livrables' + (ui.lvId ? '/' + encodeURIComponent(ui.lvId) : '');
  if (view === 'obsidian' || view === 'projects') {
    const id = ui.selectedProjectId;
    const file = view === 'obsidian' && id && ui.noteRoute;
    return `#/${ROUTES[view]}${id ? '/'+encodeURIComponent(id) : ''}${file ? '/'+encodeURIComponent(file) : ''}`;
  }
  if (view === 't3' && ui.reportId && ui.reportProject) return `#/discussion/${encodeURIComponent(ui.reportProject)}/${encodeURIComponent(ui.reportId)}`;
  const sub = view === 'threads' ? (ui.threadId === 'new' ? 'nouveau' : ui.threadId || '')
    : view === 'library' ? (ui.selectedHistoryRunId || '')
      : view === 'demande' ? (ui.demande?.projectId || '')
        : view === 'lots' ? (ui.lotId || '')
        : '';
  return `#/${ROUTES[view] || 'cockpit'}${sub ? `/${encodeURIComponent(sub)}` : ''}`;
}

/** Écrit l'adresse de l'écran affiché. L'accueil sans rien dans l'adresse reste tel quel (raccourci du bureau). */
function syncHash({ replace = false } = {}) {
  const hash = currentHash();
  if (location.hash === hash) return;
  if (!location.hash && hash === '#/cockpit') return;
  if (replace) history.replaceState(null, '', hash);
  else location.hash = hash;
}

/** Lit l'adresse et règle l'écran en conséquence. Renvoie false si l'adresse ne désigne aucun écran. */
function applyHash() {
  const m = location.hash.match(/^#\/([a-z]+)(?:\/(.+))?$/);
  const view = m ? Object.keys(ROUTES).find((k) => ROUTES[k] === m[1]) : '';
  if (!view) return false;
  let sub = '';
  try {
    sub = m[2] ? decodeURIComponent(m[2]) : '';
  } catch {
    sub = '';
  }
  const ui=appState.ui;
  ui.lvExpectedProject = '';
  ui.livrableSection = '';
  if (view === 'livrables') {
    ui.lvNewContext = true;
    if (sub && !/^ap-[a-z0-9-]{4,48}$/.test(sub)) return false;
    ui.lvId = sub;
    ui.lvTarget = null;
    ui.lvDecision = false;
  }
  if (['t3','obsidian','projects'].includes(view)) {
    const [id,part]=String(m[2]||'').split('/');
    if(id&&!/^[\w-]{1,80}$/.test(id))return false;
    ui.noteRoute='';ui.reportId='';ui.reportProject='';
    if(view==='obsidian'||view==='projects'){
      if (id || view === 'projects') ui.selectedProjectId = id || null;
      if(part&&view==='obsidian')try{ui.noteRoute=decodeURIComponent(part);}catch{return false;}
    }else if(id&&part&&/^ap-[\w-]+$/.test(part)){
      // Les liens enregistrés avant 1.29 restent lisibles même avec T3 arrêté.
      ui.lvId = part;
      ui.lvTarget = { projectId:id };
      ui.lvExpectedProject = id;
      ui.lvNewContext = true;
      ui.lvDecision = false;
      ui.openReport = false;
      appState.activeView = 'livrables';
      if (appState.data) history.replaceState(null, '', '#/livrables/' + encodeURIComponent(part));
      return true;
    }
  }
  appState.activeView = view;
  if (view === 'threads') appState.ui.threadId = sub === 'nouveau' ? 'new' : sub;
  if (view === 'library') {
    ui.selectedHistoryRunId = sub || null;
    ui.livrableRunId = sub;
  }
  if (view === 'lots') appState.ui.lotId = /^[A-Za-z0-9][A-Za-z0-9_-]{0,39}$/.test(sub) ? sub : '';
  // #/demande/<projet> : la page s'ouvre sur ce projet (les données doivent être chargées).
  if (view === 'demande' && appState.data && appState.ui.demande?.projectId !== sub) {
    presetDemande(buildContext(), sub);
  }
  return true;
}

/* ---------- Bandeau : gardien et quotas ---------- */

function renderStatusStrip() {
  const strip = document.getElementById('status-strip');
  if (!strip) return;
  const h = appState.health;
  const q = appState.quota;
  const parts = [];
  if (h) {
    const seen = h.guardianSeenAt ? Date.now() - new Date(h.guardianSeenAt).getTime() : Infinity;
    const watched = seen < 90 * 1000;
    parts.push(watched
      ? '<span class="strip-item" title="Le gardien veille : si NEXUS s’arrête, il le relance en moins d’une minute."><span class="dot dot-ok"></span> Surveillé</span>'
      : `<span class="strip-item strip-warn" title="Le gardien ne donne pas signe de vie${h.guardianSeenAt ? ` (dernier signe : ${formatClock(h.guardianSeenAt)})` : ''} : si NEXUS s’arrête, il ne sera pas relancé tout seul. Il revient normalement en 5 minutes (tâche planifiée « NEXUS (arriere-plan) »)."><span class="dot dot-warn"></span> Sans surveillance</span>`);
  }
  if (q) {
    if (q.exhaustedUntil) {
      parts.push(`<button class="strip-item strip-danger" type="button" id="strip-quota" title="Cliquer pour relire le quota">Quota Gemini épuisé · remise à zéro vers ${formatClock(q.exhaustedUntil)}</button>`);
    } else if (q.known) {
      parts.push(`<button class="strip-item" type="button" id="strip-quota" title="Cliquer pour relire le quota"><span class="strip-title">Gemini (Antigravity)</span>${gaugeHtml('5 h', q.fiveHour)}${gaugeHtml('semaine', q.weekly)}</button>`);
    } else {
      parts.push('<button class="strip-item muted" type="button" id="strip-quota" title="« agy usage » n’a pas répondu ou son format a changé. Cliquer pour réessayer.">Quota Gemini : inconnu</button>');
    }
  }
  const c = appState.codexQuota;
  if (c) {
    const gauges = c.known
      ? `<span class="strip-title">Codex (GPT)</span>${gaugeHtml('5 h', c.fiveHour, 'Codex')}${gaugeHtml('semaine', c.weekly, 'Codex')}`
      : 'Quota Codex indisponible';
    parts.push(`<button class="strip-item" type="button" title="Cliquer pour relire le quota">${gauges}</button>`);
  }
  const claude = appState.claudeQuota;
  if (claude?.known) {
    parts.push(`<button class="strip-item" type="button" title="${quotaStamp(claude)} · Relire le relevé local"><span class="strip-title">Claude${claude.stale ? ' ≈' : ''}</span>${gaugeHtml('5 h', claude.fiveHour, 'Claude')}${gaugeHtml('semaine', claude.weekly, 'Claude')}</button>`);
  }
  strip.innerHTML = parts.join('');
  strip.hidden = parts.length === 0;
  strip.querySelectorAll('button.strip-item').forEach((btn) => btn.addEventListener('click', () => loadQuotas(true)));
}

let quotaTimer = null;
async function loadQuotas(force = false) {
  const quota = await api.getQuota(force).catch(() => null);
  const t3Quotas = document.getElementById('t3-quotas');
  if (t3Quotas) t3Quotas.innerHTML = t3QuotasHtml(quota?.agy, quota?.codex, quota?.claude);
  if (quota?.agy) {
    appState.quota = quota.agy;
    appState.codexQuota = quota.codex;
    appState.claudeQuota = quota.claude;
    renderStatusStrip();
    document.dispatchEvent(new CustomEvent('nexus:quota'));
  }
  clearTimeout(quotaTimer);
  quotaTimer = setTimeout(() => loadQuotas(), 90_000);
}

let statusTimer = null;
async function loadStatus({ readQuota = true } = {}) {
  // Chaque partie s'affiche dès qu'elle arrive : la lecture du quota (« agy usage ») prend environ 2 s.
  await Promise.all([
    api.getHealth().then((health) => { if (health) { appState.health = health; renderStatusStrip(); } }).catch(() => null),
    readQuota && loadQuotas(),
    api.t3Etat().then((st) => { if (st) updateT3Health(st); }).catch(() => null),
    api.getHome().then((home) => { if (home) afficherPillsNav(home); }).catch(() => null),
  ]);
  clearTimeout(statusTimer);
  statusTimer = setTimeout(() => loadStatus({ readQuota: false }), 60 * 1000);
}

/**
 * Avant de lancer Gemini (agy) : s'il reste moins de 15 % du quota des 5 heures (ou s'il est épuisé),
 * le premier clic prévient, le deuxième lance quand même. Renvoie true si le lancement peut partir.
 */
function quotaGate(btn, usesAgy) {
  const q = appState.quota;
  if (!usesAgy || !q || !btn) return true;
  const pct = q.known && q.fiveHour ? Number(q.fiveHour.remainingPct) : null;
  if (!q.exhaustedUntil && !(pct !== null && pct < QUOTA_LOW_PCT)) return true;
  if (btn.dataset.quotaOk === '1') {
    delete btn.dataset.quotaOk;
    return true;
  }
  btn.dataset.quotaOk = '1';
  setTimeout(() => { delete btn.dataset.quotaOk; }, 20000);
  const reset = q.fiveHour?.resetAt ? ` (remise à zéro vers ${formatClock(q.fiveHour.resetAt)})` : '';
  notify(q.exhaustedUntil
    ? `Quota Gemini épuisé (remise à zéro vers ${formatClock(q.exhaustedUntil)}). Clique encore sur le bouton pour lancer quand même.`
    : `Il reste ${pct} % du quota Gemini${reset}. Clique encore sur le bouton pour lancer quand même.`, 'err');
  return false;
}

/** Chaque route identifie une révision précise. Ouvrir un résultat ne lance jamais d'IA. */
async function openLivrable(args = {}) {
  const view = appState.activeView;
  const ui = appState.ui;
  let id = args.id || '';
  if (!id && typeof args.contenu === 'string') {
    const item = await api.createApercu(publication(args));
    id = item.id;
    if (view !== appState.activeView) {
      notify('Le livrable reste disponible dans la bibliothèque.', 'info');
      return;
    }
  }
  if (appState.activeView !== 'livrables') ui.lvRetour = appState.activeView;
  ui.lvId = id;
  ui.lvNewContext = !id || Boolean(args.target || args.threadId || args.projectId);
  ui.lvExpectedProject = '';
  ui.lvTarget = args.target || (args.threadId ? { kind: args.kind || 'nexus', threadId: args.threadId,
    projectId: args.projectId || '', environmentId: args.environmentId || '', projetT3: args.projetT3 || '' }
    : args.projectId ? { projectId: args.projectId } : null);
  ui.lvDecision = args.decision === true;
  navigate('livrables');
}

function toggleLivrables() {
  const view = appState.activeView;
  if (view === 't3' || view === 'livrables') return toggleApercuPanel();
  const ui = appState.ui;
  if (view === 'threads' && ui.threadId && ui.threadId !== 'new') {
    const id = ui.threadId;
    return api.getThread(id).then(f => {
      if (appState.activeView !== view || ui.threadId !== id) return;
      return openLivrable({ target:{ kind:'nexus', threadId:id, projectId:f.projectId || '' } });
    }).catch(err => notify(err.message, 'err'));
  }
  const projectId = ['projects','obsidian'].includes(view) ? ui.selectedProjectId
    : view === 'missions' ? ui.missionProjectId : view === 'demande' ? ui.demande?.projectId : '';
  return openLivrable({ target: projectId ? {projectId} : null });
}

function prepareReply(id, texte, slot) {
  const ui = appState.ui;
  ui.threadId = id;
  ui.threadReplies ||= new Map();
  ui.threadReplies.set(id, [ui.threadReplies.get(id)?.trimEnd(), texte].filter(Boolean).join('\n\n'));
  if (['a','b'].includes(slot?.toLowerCase())) {
    ui.threadTargetFor = id;
    ui.threadTarget = slot.toLowerCase();
  }
  ui.livrableReply = id;
  navigate('threads');
}

function buildContext() {
  return {
    // Lu à chaque usage : un écran qui se redessine lui-même après un rafraîchissement voit les données à jour.
    get state() { return appState.data; },
    ui: appState.ui,
    // Jauge de quota de Gemini lue par le bandeau (null tant qu'elle n'est pas arrivée).
    get quota() { return appState.quota; },
    get codexQuota() { return appState.codexQuota; },
    get claudeQuota() { return appState.claudeQuota; },
    get health() { return appState.health; },
    activeView: () => appState.activeView,
    manageNotes,
    onNoteCreated: noteCreated,
    prepareT3: preparerPassage,
    notify,
    refreshState,
    recheckTools,
    navigate,
    syncHash,
    openProject,
    quotaGate,
    // « Nouvelle demande », au besoin déjà réglée sur un projet (undefined : on garde le brouillon en cours).
    // extra (1.10.0) : { title, text } pour une demande déjà écrite (« Travailler cette piste »).
    openDemande: (projectId, extra) => {
      if (projectId !== undefined && !presetDemande(buildContext(), projectId, extra)) return false;
      navigate('demande');
      return true;
    },
    refreshQuota: loadQuotas,
    openModal: openGenericModal,
    openNewMissionModal,
    openNewProjectModal,
    openEditProjectModal: (project) => openProjectModal(project),
    openNewNodeModal,
    openNewIdeaModal,
    openSnapshotRestoreModal,
    launchMissionById: (missionId) => {
      const ui = appState.ui;
      ui.selectedMissionId = missionId;
      ui.missionPromptOverride = null;
      // Mêmes remises à zéro qu'un clic sur la mission (ses réglages conseillés s'appliquent).
      ui.missionAgent = null;
      ui.missionMode = null;
      ui.missionEffort = null;
      ui.missionModel = undefined;
      ui.missionProjectId = undefined;
      ui.missionCustomCwd = undefined;
      ui.missionTimeout = undefined;
      ui.missionDirect = undefined;
      if (appState.data?.missions?.find((m) => m.id === missionId)?.recommendedNodeId) ui.missionNodeId = undefined;
      navigate('missions');
    },
    openLivrable,
    prepareReply,
    openRunInHistory: (runId) => {
      appState.ui.selectedHistoryRunId = runId;
      appState.ui.livrableRunId = runId;
      navigate('library');
    },
    openThread: (threadId) => {
      appState.ui.threadId = threadId;
      navigate('threads');
    },
    openT3: (opts = {}) => {
      appState.ui.reportId=opts.apercuId||'';
      appState.ui.reportProject=opts.projectId||'';
      appState.ui.openReport=false;
      navigate('t3');
      ouvrirDansT3(opts, appState.data, buildContext());
    },
    toggleFocusMode,
    toggleRailMode,
    toggleSidebar,
    updateNavPills: (home) => afficherPillsNav(home),
    sendIdeaToMission: (ideaId) => {
      const idea = appState.data.ideas.find((i) => i.id === ideaId);
      if (!idea) return;
      appState.ui.selectedMissionId = 'mission-libre';
      appState.ui.missionPromptOverride = idea.brief || idea.pitch;
      navigate('missions');
      notify(`Brief de "${idea.title}" prêt à lancer !`, 'info');
    },
    removeIdea: async (ideaId) => {
      await api.deleteIdea(ideaId);
      notify('Idée retirée du coffre.', 'info');
      await refreshState();
    },
  };
}

function renderCurrentView() {
  if (!appState.data) return;
  const container = document.getElementById('view-container');
  const meta = VIEW_META[appState.activeView] || VIEW_META.dashboard;
  document.getElementById('page-title').textContent = meta.title + (appState.data.env?.essai ? ' · Démo locale' : '');
  document.getElementById('page-subtitle').textContent = meta.subtitle;

  document.querySelectorAll('.nav-item').forEach((btn) => {
    btn.classList.toggle('active', btn.getAttribute('data-view') === appState.activeView);
  });

  syncHash();
  const ctx = buildContext();
  const inT3 = appState.activeView === 't3';
  document.body.classList.toggle('in-t3', inT3);
  if (!inT3 && appState.ui.focusMode) appState.ui.focusMode = false;
  syncSidebarMode();
  const inDot = appState.activeView === 'dot';
  const inLibrary = appState.activeView === 'livrables';
  // Au retour de F10, les anciens boutons du fil ne doivent pas redevenir
  // actifs pendant la lecture de sa nouvelle version.
  if (container.hidden && appState.activeView === 'threads') container.replaceChildren();
  container.hidden = inT3 || inDot || inLibrary;
  container.style.display = container.hidden ? 'none' : '';
  document.body.classList.toggle('in-livrables', inLibrary);
  montrerT3(inT3, appState.data, ctx);
  showDotView(inDot);
  renderNotes(container,ctx);
  mountLivrables(ctx);
  if(inT3 && appState.ui.openReport && appState.ui.reportId){
    const {reportProject:projectId,reportId:apercuId}=appState.ui;
    appState.ui.openReport=false;
    ouvrirDansT3({projectId,apercuId},appState.data,ctx).catch(e=>notify(e.message,'err'));
  }
  if (inT3 || inDot || inLibrary) return;
  if (appState.activeView === 'dashboard') renderDashboard(container, ctx);
  else if (appState.activeView === 'demande') renderDemande(container, ctx);
  else if (appState.activeView === 'missions') renderMissions(container, ctx);
  else if (appState.activeView === 'arena') renderArena(container, ctx);
  else if (appState.activeView === 'threads') renderThreads(container, ctx);
  else if (appState.activeView === 'projects') renderProjects(container, ctx);
  else if (appState.activeView === 'images') renderImages(container, ctx);
  else if (appState.activeView === 'queue') renderQueue(container, ctx);
  else if (appState.activeView === 'lots') renderLots(container, ctx);
  else if (appState.activeView === 'fleet') renderFleet(container, ctx);
  else if (appState.activeView === 'library') renderLibrary(container, ctx);
}

function openProject(id, section = '') {
  appState.ui.selectedProjectId = id || null;
  appState.ui.livrableSection = section;
  navigate('projects');
}

function navigate(viewName) {
  // Un lien profond ne doit pas choisir une note homonyme dans le projet suivant.
  if (viewName !== 'obsidian' || !appState.ui.vaultSelection) appState.ui.noteRoute = '';
  if (viewName !== 'obsidian') appState.ui.vaultSelection = null;
  if (viewName !== 'projects') appState.ui.livrableSection = '';
  if (viewName !== 'livrables') {
    appState.ui.lvId = '';
    appState.ui.lvTarget = null;
    appState.ui.lvDecision = false;
  }
  appState.activeView = VIEW_META[viewName] ? viewName : 'dashboard';
  document.getElementById('sidebar').classList.remove('open');
  renderCurrentView();
}

async function recheckTools() {
  const {ui} = appState;
  if (ui.localChecking) return;
  ui.localChecking = true;
  const source = document.activeElement?.id;
  const btn = document.getElementById('check-local-tools');
  if (btn) { btn.disabled = true; btn.textContent = 'Vérification…'; }
  try {
    await refreshState({silent:true, force:true});
    notify('Outils revérifiés.', 'ok');
  } catch (err) {
    notify(err.message, 'err');
  } finally {
    ui.localChecking = false;
    if (appState.activeView === 'fleet') {
      renderCurrentView();
      if (source === 'check-local-tools' && document.activeElement === document.body) {
        document.getElementById(source)?.focus({preventScroll:true});
      }
    }
  }
}

async function refreshState({ silent = false, force = false } = {}) {
  const [data,config]=await Promise.all([api.getState(force),notesConfiguration()]);
  setAgyModels(data.env?.agyModels);
  appState.data=data;
  appState.data.obsidian=config;
  document.getElementById('nc-nav').hidden=!config;
  attachNotes(buildContext());
  if (appState.data.modelesLocaux) setLocalModels(appState.data.modelesLocaux);
  updateSidebarHealth();
  // Une demande vient peut-être de finir : la jauge de quota est relue (le serveur la garde 90 s).
  if (appState.health) loadStatus();
  if (!silent) {
    renderCurrentView();
  }
}

/* Palette Ctrl+K */
function setupPalette() {
  const modal = document.getElementById('palette-modal');

  const getItems = () => {
    const items = [
      {
        id: 'composer',
        label: 'Atelier (T3) : Nouveau fil avec contexte NEXUS',
        badge: 'Atelier',
        action: () => buildContext().openT3({ compose: true }),
      },
      {
        id: 'focus',
        label: appState.ui.focusMode ? 'Afficher la barre latérale NEXUS (F9)' : 'Mode Focus : replier la barre latérale (F9)',
        badge: 'Affichage',
        action: () => toggleFocusMode(),
      },
      {
        id: 'livrables-fil',
        label: 'Ouvrir ou fermer les livrables du fil (F10)',
        badge: 'Livrables',
        action: toggleLivrables,
      },
      ...Object.entries(VIEW_META).filter(([id])=>id!=='obsidian'||!!appState.data?.obsidian).map(([key, val]) => ({
        id: 'page:' + key,
        names: [val.title, ...(navAliases[key] || [])],
        label: `Page : ${val.title}`,
        badge: 'Navigation',
        action: () => key === 'livrables' ? openLivrable() : navigate(key),
      })),
      ...[
        { id:'preferences', label:'Préférences', names:['préférences', 'réglages'] },
        { id:'skills', label:'Compétences et skills', names:['compétences', 'skills'] },
      ].map(item => ({ ...item, badge:'Historique', action: () => {
        appState.ui.librarySection = item.id;
        navigate('library');
      }})),
    ];
    if (appState.data) {
      for (const p of appState.data.projects) {
        if (!p.nodeId || p.nodeId === 'local') {
          items.push({
            id: 'atelier:' + p.id,
            label: `Atelier (T3) → ${p.name}`,
            badge: 'Ouvrir dans T3',
            action: () => buildContext().openT3({ projectId: p.id }),
          });
        }
      }
      for (const m of appState.data.missions) {
        items.push({
          id: 'mission:' + m.id,
          label: `Mission : ${m.title}`,
          badge: m.category || (m.recommendedAgent === 'claude' ? 'Claude' : 'agy'),
          action: () => buildContext().launchMissionById(m.id),
        });
      }
      for (const p of appState.data.projects) {
        items.push({
          id: 'projet:' + p.id,
          label: `Fiche projet : ${p.name}`,
          badge: p.tag || 'Projets',
          action: () => openProject(p.id),
        });
      }
    }
    items.push(...notesPalette());
    return items;
  };

  const quand = (d) => (d && Number.isFinite(Date.parse(d)) ? new Date(d).toLocaleDateString('fr-FR') : '');
  const ouvertures = {
    t3: ['Fil T3', (r) => buildContext().openT3({ projectId: r.projetId, threadUrl: r.page })],
    echange: ['Échange IA', (r) => buildContext().openThread(r.id)],
    livrable: ['Livrable', (r) => openLivrable({ id: r.id })],
    demande: ['Demande', (r) => buildContext().openRunInHistory(r.id)],
  };
  const chercher = async (q, signal) => {
    const { resultats, indisponibles } = await api.rechercher(q, signal);
    return {
      etat: indisponibles.length ? `Sans réponse : ${indisponibles.join(', ')}.` : '',
      items: resultats.filter((r) => ouvertures[r.type]).map((r) => {
        const [badge, ouvrir] = ouvertures[r.type];
        return { id: r.type + ':' + r.id, label: r.titre, badge: r.clos ? badge + ' · clos' : badge,
          detail: [r.projet, quand(r.date), r.extrait].filter(Boolean).join(' · '), action: () => ouvrir(r) };
      }),
    };
  };
  const toggle = bindPalette(getItems, refreshNotesPalette, chercher);
  window.addEventListener('keydown', (e) => {
    if (e.defaultPrevented || e.isComposing || document.querySelector('dialog[open]:not(#palette-modal)')) return;
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
      e.preventDefault();
      if (!e.repeat) toggle();
    } else if ((e.key === 'F9' || e.key === 'F10') && !e.shiftKey && !e.ctrlKey && !e.metaKey && !e.altKey) {
      if (!modal.classList.contains('hidden') || !document.getElementById('generic-modal').classList.contains('hidden')) return;
      if (e.key === 'F9' ? appState.activeView !== 't3' : appState.activeView === 'dot') return;
      // F9, pas Ctrl+B : T3 se sert déjà de Ctrl+B. Le pont du relais transmet F9 quand le curseur est dans T3.
      e.preventDefault();
      if (e.repeat) return;
      if (e.key === 'F9') toggleFocusMode();
      else toggleLivrables();
    }
  });
}

/** Textes commencés avant un rechargement : remis en place, puis gardés au fil de la frappe. */
function retrouverLesTextes() {
  const { ui } = appState;
  ui.threadReplies = new Map(retrouverTous('reponse').map(([id, v]) => [id, String(v.texte || '')]));
  garder('reponse', () => [...ui.threadReplies].map(([id, texte]) => [id, texte?.trim() ? { texte } : null]));
  garderLesDemandes(ui);
  garderLesFiches(ui);
  declarerTextes(() => textesDesFormulaires(ui));
  declarerPertes(() => fichiersDesFormulaires(ui));
  demarrerGarde();
}

/** Dire une fois ce qui a été retrouvé : un brouillon qu'on ne sait pas là ne sert à rien. */
function annoncerLesTextes(gardes) {
  const nom = (id) => appState.data?.projects?.find((p) => p.id === id)?.name;
  const lignes = [...new Set(gardes.map(({ nom: ecran, id }) => {
    if (ecran === 'reponse') return 'une réponse dans Échanges IA';
    if (ecran === 'remarque') return 'une remarque dans Livrables';
    if (id && !nom(id)) return ''; // projet retiré depuis
    const pour = id ? ` pour ${nom(id)}` : '';
    return { demande: 'une demande' + pour, echange: 'un échange' + pour, atelier: 'un fil T3' + pour, fiche: 'l’état ou le journal' + (id ? ` de ${nom(id)}` : '') }[ecran] || '';
  }).filter(Boolean))];
  if (lignes.length) notify(`Brouillon retrouvé : ${lignes.slice(0, 3).join(', ')}${lignes.length > 3 ? `, et ${lignes.length - 3} de plus` : ''}.`, 'info');
}

async function boot() {
  const gardes = inventaire();
  hydrateIcons(document);
  demarrerTheme();
  retrouverLesTextes();
  garderLesTextes();
  demarrerMiseAJour();
  setupPalette();

  document.querySelectorAll('.nav-item').forEach((btn) => {
    btn.addEventListener('click', () => {
      const view = btn.getAttribute('data-view');
      if (view === 'livrables') return openLivrable();
      navigate(view);
    });
  });

  const sidebar = document.getElementById('sidebar');
  const prefs = document.getElementById('display-menu');
  const topbar = document.querySelector('.topbar');
  const mobile = matchMedia('(max-width:820px)');
  const layout = () => {
    const width = topbar.clientWidth;
    if (!width) return;
    // Le retour de la barre latérale réduit la largeur utile au-delà de 820 px.
    // Les libellés complets des commandes occupent alors davantage de place.
    const group = width < (mobile.matches ? 650 : 910);
    if (group === prefs.hasAttribute('popover')) return;
    const trigger = document.getElementById('display-toggle');
    const active = document.activeElement;
    topbar.classList.toggle('ux-compact', group);
    if (group) {
      if (prefs.contains(active)) trigger.focus({preventScroll:true});
      prefs.setAttribute('popover', 'auto');
    } else {
      if (prefs.matches(':popover-open')) prefs.hidePopover();
      prefs.removeAttribute('popover');
      if (active === trigger) prefs.querySelector('button')?.focus({preventScroll:true});
      else if (prefs.contains(active)) active.focus({preventScroll:true});
    }
  };
  layout();
  if (typeof ResizeObserver === 'function') new ResizeObserver(layout).observe(topbar);
  else window.addEventListener('resize', layout);
  mobile.addEventListener('change', () => { syncSidebarMode(); layout(); });
  document.getElementById('toggle-sidebar-btn').addEventListener('click', () => toggleSidebar());
  document.getElementById('close-sidebar').addEventListener('click', () => toggleSidebar(false));
  document.addEventListener('pointerdown', event => {
    if (sidebar.classList.contains('open') && !event.target.closest('#sidebar,#toggle-sidebar-btn,#t3-mobile-menu,dialog')) toggleSidebar(false);
  });
  document.addEventListener('keydown', event => {
    if (!sidebar.classList.contains('open') || event.defaultPrevented || document.querySelector('dialog[open]')) return;
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      if (!event.repeat) toggleSidebar(false);
    } else trapTab(event, sidebar);
  }, true);

  document.getElementById('quick-mission-btn').addEventListener('click', () => buildContext().openT3());

  document.getElementById('sound-toggle-btn').addEventListener('click', async () => {
    if (!appState.data) return;
    const next = !appState.data.settings.soundEnabled;
    appState.data.settings = await api.updateSettings({ soundEnabled: next });
    updateSidebarHealth();
    notify(next ? 'Sons activés.' : 'Sons coupés.', 'info');
  });

  // Alertes (vague 5, A5) : notification du navigateur quand une IA a fini de répondre.
  const alertsLabel = () => { document.getElementById('alerts-toggle-label').textContent = alertsOn() ? 'Alertes ON' : 'Alertes OFF'; };
  alertsLabel();
  document.getElementById('alerts-toggle-btn').addEventListener('click', async () => {
    const res = await setAlerts(!alertsOn());
    alertsLabel();
    if (res.on) {
      notify('Alertes activées : tu seras prévenu quand une IA aura fini, tant que l’onglet NEXUS reste ouvert (même en arrière-plan).', 'ok');
      showAlert('NEXUS', 'Les alertes sont activées.');
    } else {
      notify(res.reason || 'Alertes coupées.', res.reason ? 'err' : 'info');
    }
  });
  startTurnWatch({
    onDone: (t) => {
      const failed = t.status === 'error';
      playTone(failed ? 'error' : 'done', Boolean(appState.data?.settings?.soundEnabled));
      // Tu regardes déjà cette conversation : pas de notification en plus.
      const watching = !document.hidden && appState.activeView === 'threads' && appState.ui.threadId === t.id;
      if (!watching) {
        showAlert(failed ? 'NEXUS : une demande a échoué' : 'NEXUS : réponse arrivée', t.title, () => { location.hash = `#/${ROUTES.threads}/${encodeURIComponent(t.id)}`; });
      }
    },
    onT3Wait: (f) => {
      playTone('done', Boolean(appState.data?.settings?.soundEnabled));
      const watching = !document.hidden && appState.activeView === 't3';
      if (!watching) {
        showAlert('Atelier T3 attend ta réponse', `${f.projetNom ? `${f.projetNom} · ` : ''}${f.titre}`, () => {
          buildContext().openT3({ projectId: f.projetId || '', threadUrl: f.page || '' });
        });
      }
    },
    onT3Done: (f) => {
      playTone(f.echec ? 'error' : 'done', Boolean(appState.data?.settings?.soundEnabled));
      if (document.hidden || appState.activeView !== 't3') {
        showAlert(f.echec ? 'Atelier T3 : un fil a échoué' : 'Atelier T3 : réponse arrivée', `${f.projetNom ? `${f.projetNom} · ` : ''}${f.titre}`, () => {
          buildContext().openT3({ projectId: f.projetId || '', threadUrl: f.page || '' });
        });
      }
    },
  });

  startPermissionDock();
  initDot({ navigate, notify, openT3: (opts) => buildContext().openT3(opts), openThread: (id) => buildContext().openThread(id) });
  initApercu({
    ctx: buildContext(),
    getProjects: () => (appState.data?.projects || []).filter((p) => !p.nodeId || p.nodeId === 'local'),
  });

  // Outils installés : gardés 10 minutes par le serveur ; un clic sur l'encadré les revérifie.
  const health = document.getElementById('sidebar-health');
  health.addEventListener('click', recheckTools);
  health.addEventListener('keydown', event => {
    if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault();
      if (!event.repeat) recheckTools();
    }
  });

  document.getElementById('t3-quotas')?.addEventListener('click', async (event) => {
    const btn = event.currentTarget;
    if (btn.getAttribute('aria-busy') === 'true') return;
    btn.setAttribute('aria-busy', 'true');
    try { await loadQuotas(true); } finally { btn.removeAttribute('aria-busy'); }
  });

  // Adresse par écran : lue au chargement, puis à chaque retour en arrière ou lien.
  applyHash();
  window.addEventListener('hashchange', () => {
    if (location.hash === currentHash()) return;
    if (!applyHash()) appState.activeView = 'dashboard';
    renderCurrentView();
  });
  loadStatus();

  try {
    await refreshState({ silent: true });
    annoncerLesTextes(gardes);
    // L'adresse est relue une fois les données là (#/demande/<projet> a besoin de la liste des projets).
    applyHash();
    renderCurrentView();
  } catch (err) {
    document.getElementById('view-container').innerHTML = `
      <div class="card">
        <h2 style="color:var(--danger)">Impossible de joindre le serveur NEXUS</h2>
        <p>${escapeHtml(err.message)}</p>
      </div>
    `;
  }
}

boot();
