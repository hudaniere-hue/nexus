import { api, subscribeRunStream } from '../api.mjs';
import { hydrateIcons } from '../icons.mjs';
import { bindMarkdownCopyButtons, escapeHtml, renderMarkdown } from '../markdown.mjs';
import { copyRich, copyRichMessage, printSections } from '../output-tools.mjs';
import { playTone } from '../sound.mjs';
import { showRunLivrables } from '../sources-livrables.mjs';
import { EFFORT_TIMEOUT_SEC, effortOptionsHtml, modelOptionsHtml } from '../models.mjs';
import { bindContextBlock, contextBlockHtml, contextPayload, newContextState } from '../attachments-ui.mjs';
import { agentMissingMessage, nodeHasAgent, pickAvailableAgent } from '../node-agents.mjs';
import { bindTagFilter, distinctLabels, projectNodeId, projectOptionsHtml, tagFilterHtml } from '../tag-filter.mjs';

function buildPromptFromTemplate(mission, values) {
  let out = mission.promptTemplate || '';
  for (const v of mission.variables || []) {
    const val = (values[v.key] ?? v.defaultValue ?? '').trim();
    out = out.replaceAll(`{{${v.key}}}`, val || '[Non précisé]');
  }
  return out.trim();
}

export function renderMissions(container, ctx) {
  const { state, ui, notify, refreshState, openNewMissionModal } = ctx;
  const { missions, nodes, projects, settings, skills } = state;

  if (!ui.selectedMissionId || !missions.some((m) => m.id === ui.selectedMissionId)) {
    ui.selectedMissionId = missions[0]?.id || null;
  }
  const mission = missions.find((m) => m.id === ui.selectedMissionId) || missions[0];
  if (!ui.missionDrafts[mission.id]) {
    const initial = {};
    for (const v of mission.variables || []) {
      initial[v.key] = v.defaultValue || '';
    }
    ui.missionDrafts[mission.id] = initial;
  }
  const draft = ui.missionDrafts[mission.id];

  // Projet choisi (ou projet par défaut de la mission) : il impose sa machine.
  const selectedProjectId = ui.missionProjectId !== undefined ? ui.missionProjectId : (mission.defaultProjectId || '');
  const currentProject = projects.find((p) => p.id === selectedProjectId);
  const currentCwd = ui.missionCustomCwd !== undefined ? ui.missionCustomCwd : (currentProject?.path || '');
  // Machine : celle du projet, sinon celle choisie, sinon celle conseillée par la mission.
  const selectedNodeId = currentProject
    ? projectNodeId(currentProject)
    : (ui.missionNodeId || (nodes.some((n) => n.id === mission.recommendedNodeId) ? mission.recommendedNodeId : 'local'));
  // « Réponse directe » : choix de l'utilisateur, sinon celui de la mission (décochée pour produire des fichiers).
  const directAnswer = ui.missionDirect ?? (mission.recommendedDirectAnswer !== false);
  const categoryLabels = distinctLabels(missions, 'category');
  if (ui.missionCategoryFilter && !categoryLabels.includes(ui.missionCategoryFilter)) ui.missionCategoryFilter = '';
  const shownMissions = ui.missionCategoryFilter ? missions.filter((m) => m.category === ui.missionCategoryFilter) : missions;
  const selectedNode = nodes.find((n) => n.id === selectedNodeId);
  // IA absente de la machine choisie (ex. Claude sur le portable) : on bascule sur celle qui y est.
  const selectedAgent = pickAvailableAgent(selectedNode, ui.missionAgent || mission.recommendedAgent || settings.defaultAgent || 'agy');
  const claudeHere = nodeHasAgent(selectedNode, 'claude');
  const agyHere = nodeHasAgent(selectedNode, 'agy');
  const selectedMode = ui.missionMode || mission.recommendedMode || settings.defaultMode || 'plan';
  const selectedEffort = ui.missionEffort || mission.recommendedEffort || settings.defaultEffort || 'medium';
  // Délai : celui que tu as tapé, sinon celui de la mission, sinon celui des Préférences, sinon selon l'effort.
  const autoTimeout = (effort) => mission.recommendedTimeoutSec || (Number(settings.timeoutSec) > 0 ? Number(settings.timeoutSec) : (EFFORT_TIMEOUT_SEC[effort] || 600));
  const selectedTimeout = ui.missionTimeout ?? autoTimeout(selectedEffort);
  const wantedAgent = ui.missionAgent || mission.recommendedAgent || settings.defaultAgent || 'agy';
  const defaultModelHere = (selectedAgent === 'claude' ? settings.defaultClaudeModel : settings.defaultAgyModel) || '';
  const selectedModel = selectedAgent === wantedAgent ? (ui.missionModel ?? defaultModelHere) : defaultModelHere;

  container.innerHTML = `
    <div class="card">
      <div class="card-header">
        <h2 class="card-title"><span class="icon-slot" data-icon="rocket"></span> Bibliothèque de Missions</h2>
        <button class="btn btn-ghost btn-sm" type="button" id="btn-new-mission">
          <span class="icon-slot" data-icon="plus"></span> Créer un modèle
        </button>
      </div>
      ${tagFilterHtml('mission-cat-filter', categoryLabels, ui.missionCategoryFilter)}
      <div class="mission-grid">
        ${shownMissions.map((m) => `
          <button class="mission-card ${m.id === mission.id ? 'selected' : ''}" type="button" data-select-mission="${escapeHtml(m.id)}">
            <div class="mission-card-top">
              <span class="badge badge-${m.accent === 'amber' ? 'amber' : m.accent === 'violet' ? 'violet' : 'cyan'}">${escapeHtml(m.category)}</span>
              <span class="badge badge-muted">${m.recommendedAgent === 'claude' ? 'Claude' : 'agy'}</span>
            </div>
            <h3>${escapeHtml(m.title)}</h3>
            <p>${escapeHtml(m.description)}</p>
          </button>
        `).join('')}
      </div>
    </div>

    <div class="split-main">
      <!-- Configurateur -->
      <section class="card" style="display:grid;gap:0.95rem">
        <div class="card-header" style="margin-bottom:0">
          <h2 class="card-title">${escapeHtml(mission.title)}</h2>
          <div class="flex-gap">
            ${skills.length ? `
              <select id="inject-skill-select" style="width:auto;padding:0.32rem 0.55rem;font-size:0.78rem">
                <option value="">+ Injecter un skill…</option>
                ${skills.map((s) => `<option value="${escapeHtml(s.id)}">${escapeHtml(s.name)}</option>`).join('')}
              </select>
            ` : ''}
          </div>
        </div>

        <div class="form-row">
          <div class="field">
            <label>IA Cible</label>
            <div class="segmented" id="seg-agent">
              <button type="button" data-agent="agy" class="${selectedAgent === 'agy' ? 'active-cyan' : ''}" ${agyHere ? '' : `disabled title="${escapeHtml(agentMissingMessage(selectedNode, 'agy'))}" style="opacity:0.4;cursor:not-allowed"`}>Antigravity (agy)</button>
              <button type="button" data-agent="claude" class="${selectedAgent === 'claude' ? 'active-amber' : ''}" ${claudeHere ? '' : `disabled title="${escapeHtml(agentMissingMessage(selectedNode, 'claude'))}" style="opacity:0.4;cursor:not-allowed"`}>Claude Code</button>
            </div>
          </div>
          <div class="field">
            <label for="mission-node">Machine d’exécution (Local ou SSH)</label>
            <select id="mission-node">
              ${nodes.map((n) => `<option value="${escapeHtml(n.id)}" ${n.id === selectedNodeId ? 'selected' : ''}>${escapeHtml(n.name)}${n.type === 'ssh' ? ` [SSH: ${escapeHtml(n.sshAlias)}]` : ''}</option>`).join('')}
            </select>
          </div>
        </div>

        <div class="form-row">
          <div class="field">
            <label for="mission-model">Modèle</label>
            <select id="mission-model">${modelOptionsHtml(selectedAgent, selectedModel)}</select>
          </div>
          <div class="field">
            <label for="mission-effort">Effort de réflexion</label>
            <select id="mission-effort">${effortOptionsHtml(selectedAgent, selectedModel, selectedEffort)}</select>
          </div>
        </div>

        <div class="form-row">
          <div class="field">
            <label for="mission-mode">Mode de sécurité</label>
            <select id="mission-mode">
              <option value="plan" ${selectedMode === 'plan' ? 'selected' : ''}>plan (lecture / proposition)</option>
              <option value="accept-edits" ${selectedMode === 'accept-edits' ? 'selected' : ''}>accept-edits (édition guidée)</option>
              <option value="auto" ${selectedMode === 'auto' ? 'selected' : ''}>auto (Claude seulement ; Gemini → accept-edits)</option>
            </select>
          </div>
          <div class="field">
            <label for="mission-project">Dossier cible</label>
            <select id="mission-project">
              <option value="">(Aucun / défaut du nœud)</option>
              ${projectOptionsHtml(projects, nodes, selectedProjectId)}
            </select>
          </div>
        </div>

        <div class="field">
          <label for="mission-timeout" title="Temps laissé à l’IA. Par défaut : celui de la mission, sinon celui des Préférences, sinon il suit l’effort choisi. Passé ce délai, ce qui est écrit est gardé.">Délai max (secondes, 15 à 3600)</label>
          <input type="number" id="mission-timeout" min="15" max="3600" step="15" value="${escapeHtml(String(selectedTimeout))}">
        </div>

        <div class="field">
          <label for="mission-cwd">Chemin de travail exact (optionnel)</label>
          <input type="text" id="mission-cwd" value="${escapeHtml(currentCwd)}" placeholder="Ex. /Users/moi/Documents/Projet">
          <span id="mission-cwd-warn" class="hidden" style="font-size:0.74rem;color:var(--amber, #fbbf24)"></span>
        </div>

        ${currentProject ? `
        <div class="flex-gap" style="flex-wrap:wrap">
          <label class="flex-gap" style="font-size:0.82rem;cursor:pointer" title="NEXUS écrit au début de la demande l’état du projet, ses consignes permanentes et les fichiers à lire. La simulation montre exactement ce qui part.">
            <input type="checkbox" id="mission-project-context" ${ui.missionNoProjectContext ? '' : 'checked'}> Donner à l’IA le contexte du projet « ${escapeHtml(currentProject.name)} » (état, consignes, fichiers à lire)
          </label>
          <button class="btn btn-ghost btn-sm" type="button" id="mission-project-fiche">Voir la fiche du projet</button>
        </div>` : ''}

        ${(mission.variables || []).map((v) => `
          <div class="field">
            <label for="var-${escapeHtml(v.key)}">${escapeHtml(v.label)}</label>
            ${v.type === 'textarea'
              ? `<textarea id="var-${escapeHtml(v.key)}" data-var-key="${escapeHtml(v.key)}" placeholder="${escapeHtml(v.placeholder || '')}">${escapeHtml(draft[v.key] ?? '')}</textarea>`
              : `<input type="text" id="var-${escapeHtml(v.key)}" data-var-key="${escapeHtml(v.key)}" value="${escapeHtml(draft[v.key] ?? '')}" placeholder="${escapeHtml(v.placeholder || '')}">`
            }
          </div>
        `).join('')}


        <label class="flex-gap" style="font-size:0.8rem;cursor:pointer" title="Décoché : Gemini peut rédiger un plan ou un artefact (fichier) ; NEXUS te le rapporte à la fin de la réponse, même depuis un autre PC.">
          <input type="checkbox" id="mission-direct" ${directAnswer ? 'checked' : ''}>
          Gemini : réponse directe (sans plan ni fichier). Décoche pour qu’il fasse un plan ou un artefact : NEXUS te le rapporte.
        </label>
        ${selectedAgent === 'claude' && selectedNode?.type !== 'ssh' ? `<label class="flex-gap" style="font-size:0.8rem;cursor:pointer;color:var(--amber)" title="Claude pourra lancer des commandes, télécharger ou modifier des fichiers : chaque action t’est d’abord présentée dans un panneau (Autoriser une fois / Refuser). Sans réponse en 10 min : refusé.">
          <input type="checkbox" id="mission-ask" ${ui.missionAsk ? 'checked' : ''}>
          Claude : demander mon accord pour chaque commande, téléchargement ou modification (sinon il reste dans le mode choisi).
        </label>` : ''}
${contextBlockHtml('mission', ui.missionContext || (ui.missionContext = newContextState()))}

        <div class="field">
          <label>Aperçu du prompt final (modifiable avant envoi)</label>
          <textarea id="mission-final-prompt" style="min-height:115px;font-family:var(--font-mono);font-size:0.78rem">${escapeHtml(ui.missionPromptOverride ?? buildPromptFromTemplate(mission, draft))}</textarea>
        </div>

        <div class="flex-between">
          <div class="flex-gap">
            <button class="btn btn-ghost hidden" type="button" id="btn-dry-run" tabindex="-1" aria-hidden="true">
              <span class="icon-slot" data-icon="shield"></span> Simuler (Dry-Run)
            </button>
            <button class="btn btn-primary" type="button" id="btn-launch-mission">
              <span class="icon-slot" data-icon="play"></span> Lancer la mission
            </button>
          </div>
          <button class="btn btn-danger btn-sm hidden" type="button" id="btn-stop-mission">
            <span class="icon-slot" data-icon="stop"></span> Stopper
          </button>
        </div>
      </section>

      <!-- Sortie temps réel -->
      <section class="card" style="display:grid;gap:0.8rem">
        <div class="card-header" style="margin-bottom:0">
          <h2 class="card-title"><span class="icon-slot" data-icon="terminal"></span> Console &amp; Résultat</h2>
          <div class="flex-gap">
            <span class="badge badge-muted" id="mission-run-status">Prêt</span>
            <button class="btn btn-ghost btn-sm" type="button" id="btn-copy-output" title="Copier le texte brut (Markdown)">
              <span class="icon-slot" data-icon="copy"></span> Copier
            </button>
            <button class="btn btn-ghost btn-sm" type="button" id="btn-copy-rich" title="Copier avec la mise en forme, pour Word, Google Docs ou un mail">
              <span class="icon-slot" data-icon="copy"></span> Copier mis en forme
            </button>
            <button class="btn btn-ghost btn-sm" type="button" id="btn-print-output" title="Imprimer en A4 ou enregistrer en PDF">
              <span class="icon-slot" data-icon="printer"></span> PDF
            </button>
            <button class="btn btn-ghost btn-sm" type="button" id="btn-export-output" title="Exporter en fichier Markdown UTF-8">
              <span class="icon-slot" data-icon="download"></span> Exporter .md
            </button>
          </div>
        </div>
        <div class="cmd-preview" id="mission-cmd-preview">La commande exacte exécutée s’affichera ici en toute transparence.</div>
        <div class="stream-box md-body" id="mission-stream-output">
          <p class="muted">Choisis une mission à gauche, puis clique sur <strong>Lancer la mission</strong>.</p>
        </div>
        <div class="flex-gap" id="mission-livrables" hidden></div>
      </section>
    </div>
  `;

  hydrateIcons(container);

  const promptTextarea = container.querySelector('#mission-final-prompt');
  const syncPreviewFromVars = () => {
    ui.missionPromptOverride = null;
    promptTextarea.value = buildPromptFromTemplate(mission, ui.missionDrafts[mission.id]);
  };

  const selectMission = (id) => {
    ui.selectedMissionId = id;
    ui.missionPromptOverride = null;
    ui.missionAgent = null;
    ui.missionMode = null;
    ui.missionEffort = null;
    ui.missionModel = undefined;
    ui.missionProjectId = undefined;
    ui.missionCustomCwd = undefined;
    ui.missionTimeout = undefined;
    ui.missionDirect = undefined;
    // Mission avec une machine conseillée : on l'applique (le choix précédent valait pour l'autre mission).
    if (missions.find((m) => m.id === id)?.recommendedNodeId) ui.missionNodeId = undefined;
  };
  container.querySelectorAll('[data-select-mission]').forEach((btn) => {
    btn.addEventListener('click', () => {
      selectMission(btn.getAttribute('data-select-mission'));
      renderMissions(container, ctx);
    });
  });

  container.querySelector('#btn-new-mission')?.addEventListener('click', () => openNewMissionModal());

  container.querySelectorAll('#seg-agent button').forEach((btn) => {
    btn.addEventListener('click', () => {
      ui.missionAgent = btn.getAttribute('data-agent');
      ui.missionModel = undefined;
      renderMissions(container, ctx);
    });
  });

  bindTagFilter(container, 'mission-cat-filter', (value) => {
    ui.missionCategoryFilter = value;
    // La mission affichée doit faire partie de la catégorie choisie.
    const first = missions.find((m) => m.category === value);
    if (value && mission.category !== value && first) selectMission(first.id);
    renderMissions(container, ctx);
  });

  // Chemin tapé à la main pour un autre PC, qui n'est pas un projet déclaré de ce PC : prévenir.
  const updateCwdWarning = () => {
    const warn = container.querySelector('#mission-cwd-warn');
    const node = nodes.find((n) => n.id === container.querySelector('#mission-node').value);
    const cwdValue = container.querySelector('#mission-cwd').value.trim();
    const known = projects.some((p) => projectNodeId(p) === node?.id && p.path === cwdValue);
    const remote = node && node.type === 'ssh' && cwdValue && !known;
    warn.classList.toggle('hidden', !remote);
    if (remote) {
      warn.textContent = `⚠ Ce chemin n’est pas un projet déclaré sur « ${node.name} » : vérifie qu’il existe sur ce PC (NEXUS vérifiera au lancement).`;
    }
  };
  updateCwdWarning();
  container.querySelector('#mission-node')?.addEventListener('change', (e) => {
    ui.missionNodeId = e.target.value;
    // Projet d'une autre machine : on le retire (son chemin n'existe pas sur la nouvelle machine).
    if (currentProject && projectNodeId(currentProject) !== ui.missionNodeId) {
      ui.missionProjectId = '';
      ui.missionCustomCwd = '';
    }
    // Les IA proposées dépendent de la machine : on redessine (saisies gardées dans ui).
    const node = nodes.find((n) => n.id === ui.missionNodeId);
    if (pickAvailableAgent(node, selectedAgent) !== selectedAgent) ui.missionModel = undefined;
    renderMissions(container, ctx);
  });
  container.querySelector('#mission-timeout')?.addEventListener('input', (e) => {
    const v = Number(e.target.value);
    ui.missionTimeout = Number.isFinite(v) && v > 0 ? v : undefined;
  });
  container.querySelector('#mission-mode')?.addEventListener('change', (e) => {
    ui.missionMode = e.target.value;
  });
  // Tant que tu n'as pas tapé de délai, il suit l'effort choisi.
  const followEffort = () => {
    if (ui.missionTimeout === undefined) container.querySelector('#mission-timeout').value = String(autoTimeout(container.querySelector('#mission-effort').value));
  };
  container.querySelector('#mission-effort')?.addEventListener('change', (e) => {
    ui.missionEffort = e.target.value;
    followEffort();
  });
  container.querySelector('#mission-model')?.addEventListener('change', (e) => {
    ui.missionModel = e.target.value;
    // Les niveaux d'effort disponibles dépendent du modèle.
    container.querySelector('#mission-effort').innerHTML = effortOptionsHtml(selectedAgent, ui.missionModel, container.querySelector('#mission-effort').value);
    ui.missionEffort = container.querySelector('#mission-effort').value;
    followEffort();
  });
  container.querySelector('#mission-project')?.addEventListener('change', (e) => {
    ui.missionProjectId = e.target.value;
    const proj = projects.find((p) => p.id === e.target.value);
    ui.missionCustomCwd = proj ? proj.path : '';
    // Le projet impose sa machine (et donc les IA proposées) : on redessine.
    if (proj) ui.missionNodeId = projectNodeId(proj);
    // IA proposée d'abord par le projet : elle préremplit les choix, qui restent modifiables.
    const pref = proj?.context?.preferred;
    if (pref?.agent) { ui.missionAgent = pref.agent; ui.missionModel = pref.model || undefined; }
    if (pref?.effort) { ui.missionEffort = pref.effort; ui.missionTimeout = undefined; }
    if (pickAvailableAgent(nodes.find((n) => n.id === (proj ? projectNodeId(proj) : selectedNodeId)), selectedAgent) !== selectedAgent) ui.missionModel = undefined;
    renderMissions(container, ctx);
  });
  container.querySelector('#mission-project-context')?.addEventListener('change', (e) => { ui.missionNoProjectContext = !e.target.checked; });
  container.querySelector('#mission-project-fiche')?.addEventListener('click', () => {
    ui.selectedProjectId = currentProject.id;
    ctx.navigate('projects');
  });
  container.querySelector('#mission-cwd')?.addEventListener('input', (e) => {
    ui.missionCustomCwd = e.target.value;
    updateCwdWarning();
  });

  container.querySelectorAll('[data-var-key]').forEach((el) => {
    el.addEventListener('input', () => {
      const k = el.getAttribute('data-var-key');
      ui.missionDrafts[mission.id][k] = el.value;
      syncPreviewFromVars();
    });
  });

  promptTextarea.addEventListener('input', () => {
    ui.missionPromptOverride = promptTextarea.value;
  });

  container.querySelector('#inject-skill-select')?.addEventListener('change', (e) => {
    const skillId = e.target.value;
    if (!skillId) return;
    const sk = skills.find((s) => s.id === skillId);
    if (sk) {
      const prefix = `[Consigne du skill "${sk.name}"]\n${sk.description}\n\n`;
      promptTextarea.value = prefix + promptTextarea.value;
      ui.missionPromptOverride = promptTextarea.value;
      notify(`Skill "${sk.name}" injecté dans le prompt.`, 'info');
    }
    e.target.value = '';
  });

  const outputEl = container.querySelector('#mission-stream-output');
  const livrables = container.querySelector('#mission-livrables');
  const cmdEl = container.querySelector('#mission-cmd-preview');
  const statusEl = container.querySelector('#mission-run-status');
  const stopBtn = container.querySelector('#btn-stop-mission');
  const launchBtn = container.querySelector('#btn-launch-mission');
  const dryBtn = container.querySelector('#btn-dry-run');

  let activeRunId = ui.lastMissionRun?.id || null;
  let activeText = ui.lastMissionRun?.entries?.[0]?.stdout || '';
  if (ui.lastMissionRun) {
    cmdEl.textContent = ui.lastMissionRun.entries?.[0]?.displayCommand || '';
    statusEl.textContent = ui.lastMissionRun.status;
    outputEl.innerHTML = renderMarkdown(activeText);
    bindMarkdownCopyButtons(outputEl, () => notify('Bloc copié.', 'ok'));
    showRunLivrables(livrables, ctx, ui.lastMissionRun);
  }

  let unsub = null;

  bindContextBlock(container, 'mission', ui.missionContext, notify);
  container.querySelector('#mission-direct')?.addEventListener('change', (e) => { ui.missionDirect = e.target.checked; });
  container.querySelector('#mission-ask')?.addEventListener('change', (e) => { ui.missionAsk = e.target.checked; });

  const executeMission = async (dryRun) => {
    const finalPrompt = promptTextarea.value.trim();
    if (!finalPrompt) {
      notify('Renseigne un prompt avant de lancer.', 'err');
      return;
    }
    if (!dryRun && !ctx.quotaGate(launchBtn, selectedAgent === 'agy')) return;
    if (unsub) { unsub(); unsub = null; }

    activeText = '';
    activeRunId = null;
    ui.lastMissionRun = null;
    showRunLivrables(livrables, ctx, null);
    outputEl.innerHTML = '<p class="muted">Démarrage en cours…</p>';
    statusEl.textContent = dryRun ? 'Simulation…' : 'Exécution…';
    statusEl.className = 'badge badge-amber';
    launchBtn.disabled = true;
    dryBtn.disabled = true;
    if (!dryRun) stopBtn.classList.remove('hidden');
    playTone('launch', settings.soundEnabled);

    try {
      const run = await api.runMission({
        title: mission.title,
        prompt: finalPrompt,
        agent: selectedAgent,
        nodeId: container.querySelector('#mission-node').value,
        cwd: container.querySelector('#mission-cwd').value.trim(),
        // Le contexte du projet ne part que si la demande travaille bien dans le dossier de ce projet.
        projectId: currentProject && container.querySelector('#mission-cwd').value.trim() === currentProject.path ? currentProject.id : '',
        noProjectContext: container.querySelector('#mission-project-context')?.checked === false,
        mode: container.querySelector('#mission-mode').value,
        effort: container.querySelector('#mission-effort').value,
        model: container.querySelector('#mission-model').value,
        ...contextPayload(ui.missionContext),
        directAnswer: container.querySelector('#mission-direct').checked,
        askPermissions: Boolean(container.querySelector('#mission-ask')?.checked),
        timeoutSec: Math.max(15, Math.min(3600, Number(container.querySelector('#mission-timeout').value) || selectedTimeout)),
        dryRun,
      });

      activeRunId = run.id;
      ui.lastMissionRun = run;
      cmdEl.textContent = run.entries[0]?.displayCommand || '';

      unsub = subscribeRunStream(run.id, {
        onChunk: (pkt) => {
          activeText += pkt.text || '';
          outputEl.innerHTML = renderMarkdown(activeText);
          bindMarkdownCopyButtons(outputEl, () => notify('Bloc copié.', 'ok'));
          outputEl.scrollTop = outputEl.scrollHeight;
        },
        onDone: async (pkt) => {
          const finalRun = pkt.run;
          if (finalRun.id !== ui.lastMissionRun?.id) return;
          ui.lastMissionRun = finalRun;
          activeText = finalRun.entries[0]?.stdout || finalRun.entries[0]?.stderr || activeText;
          outputEl.innerHTML = renderMarkdown(activeText);
          bindMarkdownCopyButtons(outputEl, () => notify('Bloc copié.', 'ok'));
          statusEl.textContent = finalRun.status;
          showRunLivrables(livrables, ctx, finalRun);
          statusEl.className = `badge ${finalRun.status === 'success' ? 'badge-ok' : finalRun.status === 'dry-run' ? 'badge-cyan' : 'badge-danger'}`;
          launchBtn.disabled = false;
          dryBtn.disabled = false;
          stopBtn.classList.add('hidden');
          playTone(finalRun.status === 'error' ? 'error' : 'done', settings.soundEnabled);
          // La personne peut avoir changé de modèle ou quitté puis rouvert la vue pendant le flux.
          if (!outputEl.isConnected && ctx.activeView?.() === 'missions') renderMissions(container, ctx);
          await refreshState({ silent: true });
        },
        onError: () => {
          launchBtn.disabled = false;
          dryBtn.disabled = false;
          stopBtn.classList.add('hidden');
          statusEl.textContent = 'Erreur flux';
          statusEl.className = 'badge badge-danger';
        },
      });
    } catch (err) {
      launchBtn.disabled = false;
      dryBtn.disabled = false;
      stopBtn.classList.add('hidden');
      statusEl.textContent = 'Erreur';
      statusEl.className = 'badge badge-danger';
      outputEl.innerHTML = `<p style="color:var(--danger)">${escapeHtml(err.message)}</p>`;
      notify(err.message, 'err');
      playTone('error', settings.soundEnabled);
    }
  };

  launchBtn.addEventListener('click', () => executeMission(false));
  dryBtn.addEventListener('click', () => executeMission(true));
  stopBtn.addEventListener('click', async () => {
    if (!activeRunId) return;
    await api.cancelRun(activeRunId);
    notify('Signal d’arrêt envoyé.', 'info');
  });

  container.querySelector('#btn-copy-output')?.addEventListener('click', async () => {
    if (!activeText) return notify('Rien à copier.', 'info');
    await navigator.clipboard.writeText(activeText);
    notify('Réponse copiée dans le presse-papiers.', 'ok');
  });

  container.querySelector('#btn-copy-rich')?.addEventListener('click', async () => {
    const result = await copyRich([{ markdown: activeText }]);
    notify(...copyRichMessage(result));
  });

  container.querySelector('#btn-print-output')?.addEventListener('click', () => {
    const title = ui.lastMissionRun?.title || mission?.title || 'Résultat NEXUS';
    if (!printSections(title, [{ markdown: activeText }])) notify('Rien à imprimer.', 'info');
  });

  container.querySelector('#btn-export-output')?.addEventListener('click', async () => {
    if (!activeRunId) return notify('Lance d’abord une mission ou simulation.', 'info');
    const res = await api.exportRun(activeRunId);
    notify(`Exporté : ${res.fileName}`, 'ok');
  });
}
