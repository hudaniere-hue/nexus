import { api } from '../api.mjs';
import { hydrateIcons } from '../icons.mjs';
import { bindMarkdownCopyButtons, escapeHtml, renderMarkdown } from '../markdown.mjs';
import { copyRich, copyRichMessage, printSections } from '../output-tools.mjs';
import { EFFORT_LABELS, EFFORT_ORDER, EFFORT_TIMEOUT_SEC, modelOptionsHtml } from '../models.mjs';
import { formatDuration, formatTimeoutChoice, statusBadgeHtml, statusInfo } from '../format.mjs';

export function renderLibrary(container, ctx) {
  const { state, ui, notify, refreshState } = ctx;
  const { skills, runs, settings } = state;
  ctx.syncHash?.();

  // Version 1.7.0 : la liste est légère (state.runs sans texte) ; le détail de la demande choisie est lu
  // par api.getRun et gardé dans ui (relu seulement si son statut a changé).
  ui.historyCtx = ctx;
  const pickedRun = runs.find((r) => r.id === ui.selectedHistoryRunId) || runs[0] || null;
  const cached = ui.historyRunDetail;
  const detailReady = Boolean(pickedRun && cached && cached.id === pickedRun.id && cached.status === pickedRun.status);
  const selectedRun = detailReady ? { ...cached.run, ...pickedRun, prompt: cached.run.prompt, entries: cached.run.entries } : pickedRun;
  if (pickedRun && !detailReady && ui.historyRunLoading !== pickedRun.id) {
    ui.historyRunLoading = pickedRun.id;
    api.getRun(pickedRun.id).then((run) => {
      ui.historyRunDetail = { id: pickedRun.id, status: pickedRun.status, run };
    }).catch((err) => {
      ui.historyRunDetail = { id: pickedRun.id, status: pickedRun.status, run: { prompt: '', entries: [], error: err?.message || 'Lecture impossible.' } };
    }).finally(() => {
      ui.historyRunLoading = '';
      // Toujours sur la page « Historique » en attente du détail : on redessine (avec l'état le plus récent).
      if (container.isConnected && container.querySelector('[data-history-loading]')) renderLibrary(container, ui.historyCtx || ctx);
    });
  }

  container.innerHTML = `
    <section class="split-main">
      <!-- Journal complet des exécutions -->
      <div class="card" style="display:grid;gap:0.85rem">
        <div class="card-header" style="margin-bottom:0">
          <h2 class="card-title"><span class="icon-slot" data-icon="terminal"></span> Journal des Exécutions (${runs.length})</h2>
        </div>
        ${runs.length === 0 ? `
          <div class="empty-state">Aucune exécution enregistrée pour l’instant.</div>
        ` : `
          <div class="list-stack" style="max-height:480px;overflow-y:auto">
            ${runs.map((r) => `
              <div class="list-row ${selectedRun?.id === r.id ? 'selected' : ''}" style="cursor:pointer;${selectedRun?.id === r.id ? 'border-color:var(--cyan)' : ''}" data-pick-run="${escapeHtml(r.id)}">
                <div class="list-row-main">
                  <div class="list-row-title">${escapeHtml(r.title)}</div>
                  <div class="list-row-sub">${escapeHtml(r.kind.toUpperCase())} · ${new Date(r.createdAt).toLocaleString('fr-FR')} · ${formatDuration(r.durationMs)}</div>
                </div>
                <div class="row-actions">
                  ${statusBadgeHtml(r)}
                  <button class="btn btn-ghost btn-sm" type="button" data-del-run="${escapeHtml(r.id)}">Suppr.</button>
                </div>
              </div>
            `).join('')}
          </div>
        `}
      </div>

      <!-- Détail du run sélectionné -->
      <div class="card" style="display:grid;gap:0.85rem">
        <div class="card-header" style="margin-bottom:0">
          <h2 class="card-title"><span class="icon-slot" data-icon="file-text"></span> Détail de l’Exécution</h2>
          ${selectedRun ? `
            <div class="flex-gap">
              <button class="btn btn-ghost btn-sm" type="button" id="lib-copy-rich" title="Copier toutes les réponses avec la mise en forme, pour Word, Google Docs ou un mail">
                <span class="icon-slot" data-icon="copy"></span> Copier mis en forme
              </button>
              <button class="btn btn-ghost btn-sm" type="button" id="lib-print-run" title="Imprimer en A4 ou enregistrer en PDF">
                <span class="icon-slot" data-icon="printer"></span> Imprimer / PDF
              </button>
              <button class="btn btn-primary btn-sm" type="button" id="lib-export-run">
                <span class="icon-slot" data-icon="download"></span> Exporter .md
              </button>
            </div>
          ` : ''}
        </div>
        ${!selectedRun ? `
          <div class="empty-state">Sélectionne une exécution à gauche pour consulter son prompt, les commandes exactes et la sortie complète.</div>
        ` : !detailReady ? `
          <div class="empty-state" data-history-loading>Chargement du détail…</div>
        ` : selectedRun.error ? `
          <div class="empty-state">Détail illisible : ${escapeHtml(selectedRun.error)}</div>
        ` : `
          <div class="cmd-preview" style="max-height:200px;overflow-y:auto">${escapeHtml(selectedRun.prompt || '')}</div>
          <div style="display:grid;gap:0.85rem;max-height:460px;overflow-y:auto">
            ${(selectedRun.entries || []).map((e) => `
              <div class="card" style="padding:0.85rem;background:var(--surface-sub)">
                <div class="flex-between" style="margin-bottom:0.5rem">
                  <strong>${escapeHtml(e.label || e.agent)}</strong>
                  <span class="badge ${statusInfo(e)[1]}">${escapeHtml(statusInfo(e)[0])} · ${formatDuration(e.durationMs)}</span>
                </div>
                <div class="cmd-preview" style="margin-bottom:0.65rem">${escapeHtml(e.displayCommand)}</div>
                <div class="md-body">${renderMarkdown(e.stdout || e.stderr || 'Aucune sortie.')}</div>
                ${e.stdout && e.stderr && e.status !== 'success' ? `<div class="cmd-preview" style="margin-top:0.65rem;color:var(--amber)">${escapeHtml(e.stderr)}</div>` : ''}
              </div>
            `).join('')}
          </div>
        `}
      </div>
    </section>

    <section class="grid-2">
      <!-- Skills Antigravity détectés -->
      <div class="card" style="display:grid;gap:0.85rem">
        <div class="card-header" style="margin-bottom:0">
          <h2 class="card-title"><span class="icon-slot" data-icon="book"></span> Skills Antigravity Installés (${skills.length})</h2>
        </div>
        ${skills.length === 0 ? `
          <div class="empty-state">Aucun skill détecté dans <code>~/.gemini/config/skills</code>.</div>
        ` : `
          <div class="list-stack">
            ${skills.map((s) => `
              <details class="list-row" style="display:block">
                <summary style="cursor:pointer;font-weight:700;list-style:none" class="flex-between">
                  <span>${escapeHtml(s.name)}</span>
                  <span class="badge badge-cyan">SKILL.md</span>
                </summary>
                <p class="muted" style="font-size:0.8rem;margin:0.5rem 0">${escapeHtml(s.description)}</p>
                <div class="md-body" style="padding-top:0.5rem;border-top:1px solid var(--line);font-size:0.8rem">${renderMarkdown(s.content)}</div>
              </details>
            `).join('')}
          </div>
        `}
      </div>

      <!-- Réglages globaux -->
      <div class="card" style="display:grid;gap:0.85rem;align-content:start">
        <div class="card-header" style="margin-bottom:0">
          <h2 class="card-title"><span class="icon-slot" data-icon="shield"></span> Préférences &amp; Garde-fous</h2>
        </div>
        <div class="form-row">
          <div class="field">
            <label for="set-agent">IA par défaut</label>
            <select id="set-agent">
              <option value="agy" ${settings.defaultAgent === 'agy' ? 'selected' : ''}>Antigravity (agy)</option>
              <option value="claude" ${settings.defaultAgent === 'claude' ? 'selected' : ''}>Claude Code</option>
            </select>
          </div>
          <div class="field">
            <label for="set-mode">Mode par défaut</label>
            <select id="set-mode">
              <option value="plan" ${settings.defaultMode === 'plan' ? 'selected' : ''}>plan (sécurisé)</option>
              <option value="accept-edits" ${settings.defaultMode === 'accept-edits' ? 'selected' : ''}>accept-edits</option>
              <option value="auto" ${settings.defaultMode === 'auto' ? 'selected' : ''}>auto (Claude seulement ; Gemini → accept-edits)</option>
            </select>
          </div>
        </div>
        <div class="form-row">
          <div class="field">
            <label for="set-effort">Effort par défaut</label>
            <select id="set-effort">
              ${EFFORT_ORDER.map((e) => `<option value="${e}" ${(settings.defaultEffort || 'medium') === e ? 'selected' : ''}>${EFFORT_LABELS[e]}</option>`).join('')}
            </select>
          </div>
          <div class="field">
            <label for="set-timeout" title="Vide ou 0 : le délai suit l’effort choisi (${EFFORT_ORDER.map((e) => `${EFFORT_LABELS[e].split(' (')[0]} ${formatTimeoutChoice(EFFORT_TIMEOUT_SEC[e])}`).join(', ')}).">Délai par défaut (secondes ; vide = selon l’effort)</label>
            <input type="number" id="set-timeout" min="0" max="3600" placeholder="Automatique, selon l’effort" value="${Number(settings.timeoutSec) > 0 ? Number(settings.timeoutSec) : ''}">
          </div>
        </div>
        <div class="form-row">
          <div class="field">
            <label for="set-model-claude">Modèle Claude par défaut</label>
            <select id="set-model-claude">${modelOptionsHtml('claude', settings.defaultClaudeModel || '')}</select>
          </div>
          <div class="field">
            <label for="set-model-agy">Modèle Gemini (agy) par défaut</label>
            <select id="set-model-agy">${modelOptionsHtml('agy', settings.defaultAgyModel || '')}</select>
          </div>
        </div>
        <div class="flex-between">
          <span class="muted" style="font-size:0.78rem">Garantie active : <code>--dangerously-skip-permissions</code> est toujours bloqué.</span>
          <button class="btn btn-primary btn-sm" type="button" id="btn-save-settings">Enregistrer</button>
        </div>
      </div>
    </section>
  `;

  hydrateIcons(container);
  bindMarkdownCopyButtons(container, () => notify('Copié.', 'ok'));

  container.querySelectorAll('[data-pick-run]').forEach((row) => {
    row.addEventListener('click', (ev) => {
      if (ev.target.closest('[data-del-run]')) return;
      ui.selectedHistoryRunId = row.getAttribute('data-pick-run');
      renderLibrary(container, ctx);
    });
  });

  container.querySelectorAll('[data-del-run]').forEach((btn) => {
    btn.addEventListener('click', async (ev) => {
      ev.stopPropagation();
      const id = btn.getAttribute('data-del-run');
      await api.deleteRun(id);
      if (ui.selectedHistoryRunId === id) ui.selectedHistoryRunId = null;
      notify('Exécution supprimée de l’historique.', 'info');
      await refreshState();
    });
  });

  const runSections = (run) => {
    const entries = run.entries || [];
    return entries.map((e) => ({
      heading: entries.length > 1 ? (e.label || e.agent) : '',
      markdown: e.stdout || e.stderr || '',
    }));
  };
  container.querySelector('#lib-copy-rich')?.addEventListener('click', async () => {
    if (!selectedRun) return;
    notify(...copyRichMessage(await copyRich(runSections(selectedRun))));
  });
  container.querySelector('#lib-print-run')?.addEventListener('click', () => {
    if (!selectedRun) return;
    if (!printSections(selectedRun.title || 'Résultat NEXUS', runSections(selectedRun))) notify('Rien à imprimer.', 'info');
  });

  container.querySelector('#lib-export-run')?.addEventListener('click', async () => {
    if (!selectedRun) return;
    const res = await api.exportRun(selectedRun.id);
    notify(`Exporté dans data/exports/${res.fileName}`, 'ok');
  });

  container.querySelector('#btn-save-settings')?.addEventListener('click', async () => {
    const payload = {
      defaultAgent: container.querySelector('#set-agent').value,
      defaultMode: container.querySelector('#set-mode').value,
      defaultEffort: container.querySelector('#set-effort').value,
      defaultClaudeModel: container.querySelector('#set-model-claude').value,
      defaultAgyModel: container.querySelector('#set-model-agy').value,
      timeoutSec: Math.max(0, Math.min(3600, Number(container.querySelector('#set-timeout').value) || 0)),
    };
    await api.updateSettings(payload);
    notify('Préférences enregistrées.', 'ok');
    await refreshState();
  });
}
