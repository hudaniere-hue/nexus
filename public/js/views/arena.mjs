import { api, subscribeRunStream } from '../api.mjs';
import { hydrateIcons } from '../icons.mjs';
import { bindMarkdownCopyButtons, escapeHtml, renderMarkdown } from '../markdown.mjs';
import { showRunLivrables } from '../sources-livrables.mjs';
import { copyRich, copyRichMessage, printSections } from '../output-tools.mjs';
import { playTone } from '../sound.mjs';
import { effortOptionsHtml, modelOptionsHtml } from '../models.mjs';
import { formatDuration, statusInfo } from '../format.mjs';
import { bindContextBlock, contextBlockHtml, contextPayload, newContextState } from '../attachments-ui.mjs';
import { agentMissingMessage, nodeHasAgent, pickAvailableAgent } from '../node-agents.mjs';
import { nodeName, projectNodeId, projectOptionsHtml } from '../tag-filter.mjs';
import { ARENA_PRESETS, presetUiValues } from '../arena-presets.mjs';

export function renderArena(container, ctx) {
  const { state, ui, notify, refreshState } = ctx;
  const { nodes, projects, settings } = state;

  const modeType = ui.arenaKind || 'duel'; // 'duel' | 'relay'
  const nodeAId = ui.arenaNodeAId || 'local';
  const nodeBId = ui.arenaNodeBId || (nodes.find((n) => n.type === 'ssh')?.id || 'local');
  const nodeA = nodes.find((n) => n.id === nodeAId);
  const nodeB = nodes.find((n) => n.id === nodeBId);
  // IA absente de la machine choisie (ex. Claude sur le portable) : on bascule sur celle qui y est.
  const agentA = pickAvailableAgent(nodeA, ui.arenaAgentA || 'agy');
  const agentB = pickAvailableAgent(nodeB, ui.arenaAgentB || 'claude');
  const agentOption = (node, agent, selected) => nodeHasAgent(node, agent)
    ? `<option value="${agent}" ${selected === agent ? 'selected' : ''}>${agent === 'agy' ? 'Antigravity (agy)' : 'Claude Code'}</option>`
    : `<option value="${agent}" disabled title="${escapeHtml(agentMissingMessage(node, agent))}">${agent === 'agy' ? 'Antigravity (agy)' : 'Claude Code'} — absent de cette machine</option>`;
  const defaultModel = (agent) => (agent === 'claude' ? settings.defaultClaudeModel : settings.defaultAgyModel) || '';
  // Modèle gardé seulement s'il appartient à l'IA affichée (elle a pu basculer selon la machine).
  const modelA = agentA === (ui.arenaAgentA || 'agy') ? (ui.arenaModelA ?? defaultModel(agentA)) : defaultModel(agentA);
  const modelB = agentB === (ui.arenaAgentB || 'claude') ? (ui.arenaModelB ?? defaultModel(agentB)) : defaultModel(agentB);
  const effortA = ui.arenaEffortA || settings.defaultEffort || 'medium';
  const effortB = ui.arenaEffortB || settings.defaultEffort || 'medium';
  const arenaMode = ui.arenaMode || 'plan';
  const modelEffortRow = (slot, agent, model, effort) => `
          <div class="form-row" style="margin-top:0.55rem">
            <div class="field">
              <label for="arena-model-${slot}">Modèle</label>
              <select id="arena-model-${slot}">${modelOptionsHtml(agent, model)}</select>
            </div>
            <div class="field">
              <label for="arena-effort-${slot}">Effort</label>
              <select id="arena-effort-${slot}">${effortOptionsHtml(agent, model, effort)}</select>
            </div>
          </div>`;

  const nodeOptions = (selectedId) =>
    nodes.map((n) => `<option value="${escapeHtml(n.id)}" ${n.id === selectedId ? 'selected' : ''}>${escapeHtml(n.name)}${n.type === 'ssh' ? ` [SSH]` : ''}</option>`).join('');

  container.innerHTML = `
    <section class="card" style="display:grid;gap:1rem">
      <div class="flex-between">
        <div>
          <h2 class="card-title"><span class="icon-slot" data-icon="swords"></span> Arène Claude × Antigravity</h2>
          <p class="muted" style="margin:0.2rem 0 0;font-size:0.82rem">
            ${modeType === 'duel'
              ? 'Mode Duel : envoie le même prompt aux deux IA en parallèle (même sur deux PC différents via SSH) et compare leurs réponses.'
              : 'Mode Relais : l’IA 1 produit une première version, puis NEXUS passe automatiquement son résultat à l’IA 2 pour relecture critique et amélioration.'}
          </p>
        </div>
        <div class="flex-gap" style="flex-wrap:wrap;justify-content:flex-end">
          <select id="arena-preset" style="width:auto;padding:0.32rem 0.55rem;font-size:0.78rem" title="Remplit le mode, les IA, les machines et la consigne ; tout reste modifiable.">
            <option value="">Préréglage…</option>
            ${ARENA_PRESETS.map((p) => `<option value="${escapeHtml(p.id)}" title="${escapeHtml(p.title)}">${escapeHtml(p.label)}</option>`).join('')}
          </select>
          <div class="segmented" id="arena-kind-seg">
            <button type="button" data-kind="duel" class="${modeType === 'duel' ? 'active-cyan' : ''}">Duel Parallèle (A vs B)</button>
            <button type="button" data-kind="relay" class="${modeType === 'relay' ? 'active-amber' : ''}">Relais Critique (1 → 2)</button>
          </div>
        </div>
      </div>

      <div class="grid-2">
        <div class="card" style="padding:0.9rem;border-top:3px solid var(--cyan)">
          <div class="card-header" style="margin-bottom:0.55rem">
            <strong>${modeType === 'duel' ? 'Combattant A' : 'Étape 1 — Producteur'}</strong>
            <span class="badge badge-cyan">Slot A</span>
          </div>
          <div class="form-row">
            <div class="field">
              <label for="arena-agent-a">Agent</label>
              <select id="arena-agent-a">
                ${agentOption(nodeA, 'agy', agentA)}
                ${agentOption(nodeA, 'claude', agentA)}
              </select>
            </div>
            <div class="field">
              <label for="arena-node-a">Machine</label>
              <select id="arena-node-a">${nodeOptions(nodeAId)}</select>
            </div>
          </div>${modelEffortRow('a', agentA, modelA, effortA)}
        </div>

        <div class="card" style="padding:0.9rem;border-top:3px solid var(--amber)">
          <div class="card-header" style="margin-bottom:0.55rem">
            <strong>${modeType === 'duel' ? 'Combattant B' : 'Étape 2 — Relecteur / Améliorateur'}</strong>
            <span class="badge badge-amber">Slot B</span>
          </div>
          <div class="form-row">
            <div class="field">
              <label for="arena-agent-b">Agent</label>
              <select id="arena-agent-b">
                ${agentOption(nodeB, 'claude', agentB)}
                ${agentOption(nodeB, 'agy', agentB)}
              </select>
            </div>
            <div class="field">
              <label for="arena-node-b">Machine</label>
              <select id="arena-node-b">${nodeOptions(nodeBId)}</select>
            </div>
          </div>${modelEffortRow('b', agentB, modelB, effortB)}
        </div>
      </div>

      <div class="form-row">
        <div class="field">
          <label for="arena-project">Dossier cible (optionnel)</label>
          <select id="arena-project">
            <option value="">(Aucun dossier spécifique)</option>
            ${projectOptionsHtml(projects, nodes, ui.arenaProjectId)}
          </select>
          <span id="arena-cwd-warn" class="hidden" style="font-size:0.74rem;color:var(--amber, #fbbf24)"></span>
        </div>
        <div class="field">
          <label for="arena-mode">Mode de sécurité (les deux IA)</label>
          <select id="arena-mode">
            <option value="plan" ${arenaMode === 'plan' ? 'selected' : ''}>plan (lecture seule)</option>
            <option value="accept-edits" ${arenaMode === 'accept-edits' ? 'selected' : ''}>accept-edits</option>
            <option value="auto" ${arenaMode === 'auto' ? 'selected' : ''}>auto (Claude seulement ; Gemini → accept-edits)</option>
          </select>
        </div>
      </div>

      <div class="field">
        <label for="arena-prompt">Prompt partagé</label>
        <textarea id="arena-prompt" placeholder="Ex: Propose une architecture claire pour ajouter une lettre d’information automatique à mon site, avec ses risques et cas limites...">${escapeHtml(ui.arenaPrompt || '')}</textarea>
      </div>

        <label class="flex-gap" style="font-size:0.8rem;cursor:pointer" title="Décoché : Gemini peut rédiger un plan ou un artefact (fichier) ; NEXUS te le rapporte à la fin de la réponse, même depuis un autre PC.">
          <input type="checkbox" id="arena-direct" ${ui.arenaDirect !== false ? 'checked' : ''}>
          Gemini : réponse directe (sans plan ni fichier). Décoche pour qu’il fasse un plan ou un artefact : NEXUS te le rapporte.
        </label>
${contextBlockHtml('arena', ui.arenaContext || (ui.arenaContext = newContextState()))}

      ${modeType === 'relay' ? `
        <div class="field">
          <label for="arena-review-inst">Consigne pour l’IA relectrice (Étape 2)</label>
          <textarea id="arena-review-inst" style="min-height:70px">${escapeHtml(ui.arenaReviewInst || 'Relis attentivement la proposition ci-dessous, pointe ses failles ou oublis, puis livre une version finale améliorée.')}</textarea>
        </div>
      ` : ''}

      <div class="flex-between">
        <div class="flex-gap">
          <button class="btn btn-ghost hidden" type="button" id="arena-dry-btn" tabindex="-1" aria-hidden="true">
            <span class="icon-slot" data-icon="shield"></span> Simuler (Dry-Run)
          </button>
          <button class="btn ${modeType === 'duel' ? 'btn-primary' : 'btn-amber'}" type="button" id="arena-go-btn">
            <span class="icon-slot" data-icon="swords"></span> ${modeType === 'duel' ? 'Lancer le Duel' : 'Lancer le Relais'}
          </button>
        </div>
        <div class="flex-gap">
          <button class="btn btn-danger btn-sm hidden" type="button" id="arena-stop-btn">Stopper</button>
          <button class="btn btn-ghost btn-sm" type="button" id="arena-export-btn">
            <span class="icon-slot" data-icon="download"></span> Exporter le comparatif .md
          </button>
        </div>
      </div>
    </section>

    <section class="arena-grid">
      <div class="card fighter-panel">
        <div class="card-header" style="margin-bottom:0">
          <h3 class="card-title" id="arena-title-a">Sortie A</h3>
          <div class="flex-gap">
            <span class="badge badge-cyan" id="arena-status-a">Prêt</span>
            <button class="btn btn-ghost btn-sm" type="button" data-out-copy="a" title="Copier avec la mise en forme, pour Word, Google Docs ou un mail"><span class="icon-slot" data-icon="copy"></span> Copier mis en forme</button>
            <button class="btn btn-ghost btn-sm" type="button" data-out-print="a" title="Imprimer en A4 ou enregistrer en PDF"><span class="icon-slot" data-icon="printer"></span> PDF</button>
          </div>
        </div>
        <div class="cmd-preview" id="arena-cmd-a">En attente…</div>
        <div class="stream-box md-body" id="arena-out-a"><p class="muted">En attente de lancement…</p></div>
        <div class="flex-gap" id="arena-livrables-a" hidden></div>
      </div>

      <div class="card fighter-panel fighter-b">
        <div class="card-header" style="margin-bottom:0">
          <h3 class="card-title" id="arena-title-b">Sortie B</h3>
          <div class="flex-gap">
            <span class="badge badge-amber" id="arena-status-b">Prêt</span>
            <button class="btn btn-ghost btn-sm" type="button" data-out-copy="b" title="Copier avec la mise en forme, pour Word, Google Docs ou un mail"><span class="icon-slot" data-icon="copy"></span> Copier mis en forme</button>
            <button class="btn btn-ghost btn-sm" type="button" data-out-print="b" title="Imprimer en A4 ou enregistrer en PDF"><span class="icon-slot" data-icon="printer"></span> PDF</button>
          </div>
        </div>
        <div class="cmd-preview" id="arena-cmd-b">En attente…</div>
        <div class="stream-box md-body" id="arena-out-b"><p class="muted">En attente de lancement…</p></div>
        <div class="flex-gap" id="arena-livrables-b" hidden></div>
      </div>
    </section>
  `;

  hydrateIcons(container);

  container.querySelector('#arena-preset')?.addEventListener('change', (e) => {
    const preset = ARENA_PRESETS.find((p) => p.id === e.target.value);
    if (!preset) return;
    Object.assign(ui, presetUiValues(preset, nodes));
    notify(`Préréglage appliqué : ${preset.label}. Écris ta demande, joins tes supports, puis lance.`, 'info');
    renderArena(container, ctx);
  });

  container.querySelectorAll('#arena-kind-seg button').forEach((btn) => {
    btn.addEventListener('click', () => {
      ui.arenaKind = btn.getAttribute('data-kind');
      renderArena(container, ctx);
    });
  });
  // Changer d'agent change la liste des modèles : on redessine (le prompt est conservé dans ui).
  container.querySelector('#arena-agent-a')?.addEventListener('change', (e) => { ui.arenaAgentA = e.target.value; ui.arenaModelA = undefined; renderArena(container, ctx); });
  // Le dossier est commun aux deux IA : prévenir si l'une tourne sur un autre PC que celui du projet.
  const updateArenaCwdWarning = () => {
    const warn = container.querySelector('#arena-cwd-warn');
    const proj = projects.find((p) => p.id === container.querySelector('#arena-project').value);
    const otherNames = proj
      ? ['#arena-node-a', '#arena-node-b']
        .map((sel) => container.querySelector(sel).value)
        .filter((id) => id !== projectNodeId(proj))
        .map((id) => nodeName(nodes, id))
      : [];
    const show = otherNames.length > 0;
    warn.classList.toggle('hidden', !show);
    if (show) {
      warn.textContent = `⚠ « ${proj.name} » est sur « ${nodeName(nodes, projectNodeId(proj))} » : l’IA qui tourne sur « ${[...new Set(otherNames)].join(' », « ')} » ne le trouvera pas. Mets les deux IA sur cette machine, ou laisse « Aucun dossier ».`;
    }
  };
  updateArenaCwdWarning();
  container.querySelector('#arena-node-a')?.addEventListener('change', (e) => {
    ui.arenaNodeAId = e.target.value;
    if (pickAvailableAgent(nodes.find((n) => n.id === e.target.value), agentA) !== agentA) ui.arenaModelA = undefined;
    renderArena(container, ctx);
  });
  container.querySelector('#arena-agent-b')?.addEventListener('change', (e) => { ui.arenaAgentB = e.target.value; ui.arenaModelB = undefined; renderArena(container, ctx); });
  for (const [slot, agent] of [['a', agentA], ['b', agentB]]) {
    const key = slot.toUpperCase();
    container.querySelector(`#arena-model-${slot}`)?.addEventListener('change', (e) => {
      ui[`arenaModel${key}`] = e.target.value;
      const effortSel = container.querySelector(`#arena-effort-${slot}`);
      effortSel.innerHTML = effortOptionsHtml(agent, e.target.value, effortSel.value);
      ui[`arenaEffort${key}`] = effortSel.value;
    });
    container.querySelector(`#arena-effort-${slot}`)?.addEventListener('change', (e) => { ui[`arenaEffort${key}`] = e.target.value; });
  }
  container.querySelector('#arena-mode')?.addEventListener('change', (e) => { ui.arenaMode = e.target.value; });
  container.querySelector('#arena-node-b')?.addEventListener('change', (e) => {
    ui.arenaNodeBId = e.target.value;
    if (pickAvailableAgent(nodes.find((n) => n.id === e.target.value), agentB) !== agentB) ui.arenaModelB = undefined;
    renderArena(container, ctx);
  });
  container.querySelector('#arena-project')?.addEventListener('change', (e) => { ui.arenaProjectId = e.target.value; updateArenaCwdWarning(); });
  container.querySelector('#arena-prompt')?.addEventListener('input', (e) => { ui.arenaPrompt = e.target.value; });
  bindContextBlock(container, 'arena', ui.arenaContext, notify);
  container.querySelector('#arena-direct')?.addEventListener('change', (e) => { ui.arenaDirect = e.target.checked; });
  container.querySelector('#arena-review-inst')?.addEventListener('input', (e) => { ui.arenaReviewInst = e.target.value; });

  const outA = container.querySelector('#arena-out-a');
  const outB = container.querySelector('#arena-out-b');
  const cmdA = container.querySelector('#arena-cmd-a');
  const cmdB = container.querySelector('#arena-cmd-b');
  const statusA = container.querySelector('#arena-status-a');
  const statusB = container.querySelector('#arena-status-b');
  const titleA = container.querySelector('#arena-title-a');
  const titleB = container.querySelector('#arena-title-b');
  const goBtn = container.querySelector('#arena-go-btn');
  const dryBtn = container.querySelector('#arena-dry-btn');
  const stopBtn = container.querySelector('#arena-stop-btn');

  const livrables = run => {
    showRunLivrables(container.querySelector('#arena-livrables-a'), ctx, run, 0);
    showRunLivrables(container.querySelector('#arena-livrables-b'), ctx, run, 1);
  };
  livrables(ui.lastArenaRun || null);
  let currentRunId = ui.lastArenaRun?.id || null;
  let unsub = null;
  const outText = {
    a: ui.lastArenaRun?.entries?.[0] ? (ui.lastArenaRun.entries[0].stdout || ui.lastArenaRun.entries[0].stderr || '') : '',
    b: ui.lastArenaRun?.entries?.[1] ? (ui.lastArenaRun.entries[1].stdout || ui.lastArenaRun.entries[1].stderr || '') : '',
  };
  const outTitle = (slot) => (slot === 'a' ? titleA : titleB).textContent || (slot === 'a' ? 'Sortie A' : 'Sortie B');
  container.querySelectorAll('[data-out-copy]').forEach((btn) => btn.addEventListener('click', async () => {
    const slot = btn.dataset.outCopy;
    notify(...copyRichMessage(await copyRich([{ markdown: outText[slot] }])));
  }));
  container.querySelectorAll('[data-out-print]').forEach((btn) => btn.addEventListener('click', () => {
    const slot = btn.dataset.outPrint;
    const prompt = (ui.lastArenaRun?.prompt || '').trim();
    const sections = [{ heading: outTitle(slot), markdown: outText[slot] }];
    if (!printSections(prompt ? prompt.slice(0, 90) + (prompt.length > 90 ? '…' : '') : 'Duel NEXUS', sections)) notify('Rien à imprimer.', 'info');
  }));

  if (ui.lastArenaRun) {
    const [eA, eB] = ui.lastArenaRun.entries || [];
    if (eA) {
      titleA.textContent = eA.label;
      cmdA.textContent = eA.displayCommand;
      statusA.textContent = eA.status;
      outA.innerHTML = renderMarkdown(eA.stdout || eA.stderr || '');
    }
    if (eB) {
      titleB.textContent = eB.label;
      cmdB.textContent = eB.displayCommand;
      statusB.textContent = eB.status;
      outB.innerHTML = renderMarkdown(eB.stdout || eB.stderr || '');
    }
  }

  const runArenaAction = async (dryRun) => {
    const prompt = container.querySelector('#arena-prompt').value.trim();
    if (!prompt) return notify('Écris un prompt avant de lancer.', 'err');
    const anyAgy = ['a', 'b'].some((s) => container.querySelector(`#arena-agent-${s}`)?.value === 'agy');
    if (!dryRun && !ctx.quotaGate(goBtn, anyAgy)) return;
    if (unsub) { unsub(); unsub = null; }

    livrables(null);
    let bufA = '';
    let bufB = '';
    outText.a = '';
    outText.b = '';
    outA.innerHTML = '<p class="muted">Démarrage…</p>';
    outB.innerHTML = '<p class="muted">' + (modeType === 'relay' ? 'En attente de l’étape 1…' : 'Démarrage…') + '</p>';
    statusA.textContent = dryRun ? 'Simulation…' : 'En cours…';
    statusB.textContent = dryRun ? 'Simulation…' : (modeType === 'relay' ? 'En attente' : 'En cours…');
    goBtn.disabled = true;
    dryBtn.disabled = true;
    if (!dryRun) stopBtn.classList.remove('hidden');
    playTone('launch', settings.soundEnabled);

    const common = {
      prompt,
      projectId: container.querySelector('#arena-project').value || '',
      cwd: projects.find((p) => p.id === container.querySelector('#arena-project').value)?.path || '',
      mode: container.querySelector('#arena-mode').value,
      ...contextPayload(ui.arenaContext),
      directAnswer: container.querySelector('#arena-direct').checked,
      // 0 = automatique : le serveur prend le délai du plus gros des deux efforts.
      timeoutSec: Number(settings.timeoutSec) > 0 ? Number(settings.timeoutSec) : 0,
      dryRun,
    };

    try {
      const run = modeType === 'duel'
        ? await api.runDuel({
            ...common,
            title: `Duel : ${prompt.slice(0, 42)}`,
            agentA: container.querySelector('#arena-agent-a').value,
            nodeAId: container.querySelector('#arena-node-a').value,
            modelA: container.querySelector('#arena-model-a').value,
            effortA: container.querySelector('#arena-effort-a').value,
            agentB: container.querySelector('#arena-agent-b').value,
            nodeBId: container.querySelector('#arena-node-b').value,
            modelB: container.querySelector('#arena-model-b').value,
            effortB: container.querySelector('#arena-effort-b').value,
          })
        : await api.runRelay({
            ...common,
            title: `Relais : ${prompt.slice(0, 42)}`,
            reviewInstruction: container.querySelector('#arena-review-inst')?.value.trim(),
            agent1: container.querySelector('#arena-agent-a').value,
            node1Id: container.querySelector('#arena-node-a').value,
            model1: container.querySelector('#arena-model-a').value,
            effort1: container.querySelector('#arena-effort-a').value,
            agent2: container.querySelector('#arena-agent-b').value,
            node2Id: container.querySelector('#arena-node-b').value,
            model2: container.querySelector('#arena-model-b').value,
            effort2: container.querySelector('#arena-effort-b').value,
          });

      currentRunId = run.id;
      ui.lastArenaRun = run;
      titleA.textContent = run.entries[0]?.label || 'Sortie A';
      titleB.textContent = run.entries[1]?.label || 'Sortie B';
      cmdA.textContent = run.entries[0]?.displayCommand || '';
      cmdB.textContent = run.entries[1]?.displayCommand || '';

      unsub = subscribeRunStream(run.id, {
        onPhase: (pkt) => {
          if (pkt.slot === 'B') {
            statusB.textContent = 'Relecture…';
            outB.innerHTML = '<p class="muted">Étape 2 démarrée…</p>';
          }
        },
        onChunk: (pkt) => {
          if (pkt.slot === 'A') {
            bufA += pkt.text || '';
            outText.a = bufA;
            outA.innerHTML = renderMarkdown(bufA);
            bindMarkdownCopyButtons(outA, () => notify('Copié.', 'ok'));
            outA.scrollTop = outA.scrollHeight;
          } else {
            bufB += pkt.text || '';
            outText.b = bufB;
            outB.innerHTML = renderMarkdown(bufB);
            bindMarkdownCopyButtons(outB, () => notify('Copié.', 'ok'));
            outB.scrollTop = outB.scrollHeight;
          }
        },
        onDone: async (pkt) => {
          const finalRun = pkt.run;
          ui.lastArenaRun = finalRun;
          livrables(finalRun);
          const [rA, rB] = finalRun.entries || [];
          if (rA) {
            statusA.textContent = `${statusInfo(rA)[0]} (${formatDuration(rA.durationMs)})`;
            outText.a = rA.stdout || rA.stderr || bufA;
            outA.innerHTML = renderMarkdown(outText.a);
            bindMarkdownCopyButtons(outA, () => notify('Copié.', 'ok'));
          }
          if (rB) {
            statusB.textContent = `${statusInfo(rB)[0]} (${formatDuration(rB.durationMs)})`;
            outText.b = rB.stdout || rB.stderr || bufB;
            outB.innerHTML = renderMarkdown(outText.b);
            bindMarkdownCopyButtons(outB, () => notify('Copié.', 'ok'));
          }
          goBtn.disabled = false;
          dryBtn.disabled = false;
          stopBtn.classList.add('hidden');
          playTone(finalRun.status === 'error' ? 'error' : 'done', settings.soundEnabled);
          await refreshState({ silent: true });
        },
      });
    } catch (err) {
      goBtn.disabled = false;
      dryBtn.disabled = false;
      stopBtn.classList.add('hidden');
      notify(err.message, 'err');
      playTone('error', settings.soundEnabled);
    }
  };

  goBtn.addEventListener('click', () => runArenaAction(false));
  dryBtn.addEventListener('click', () => runArenaAction(true));
  stopBtn.addEventListener('click', async () => {
    if (currentRunId) {
      await api.cancelRun(currentRunId);
      notify('Arrêt demandé.', 'info');
    }
  });
  container.querySelector('#arena-export-btn')?.addEventListener('click', async () => {
    if (!currentRunId) return notify('Lance d’abord un duel ou un relais.', 'info');
    const res = await api.exportRun(currentRunId);
    notify(`Comparatif exporté : ${res.fileName}`, 'ok');
  });
}
