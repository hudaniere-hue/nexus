import { bindHistory, historyHtml, historyList } from './historique.mjs';
import { api } from '../api.mjs';
import { hydrateIcons } from '../icons.mjs';
import { bindMarkdownCopyButtons, escapeHtml, renderMarkdown } from '../markdown.mjs';
import { copyRich, copyRichMessage, printSections } from '../output-tools.mjs';
import { EFFORT_LABELS, EFFORT_ORDER, EFFORT_TIMEOUT_SEC, modelOptionsHtml } from '../models.mjs';
import { formatDuration, formatTimeoutChoice, statusBadgeHtml, statusInfo } from '../format.mjs';
import { highlightSource, showRunLivrables } from '../sources-livrables.mjs';

export function renderLibrary(container, ctx) {
  const { state, ui, notify, refreshState } = ctx;
  const { skills, runs, settings } = state;
  const back = state.ui?.livrableRunId ? state.ui : ui;
  if (back.livrableRunId) {
    ui.selectedHistoryRunId = back.livrableRunId;
    ui.historyFocusRunId = back.livrableRunId;
    back.livrableRunId = '';
    ui.historyRunDetail = null;
  }
  // Un lien explicite reste prioritaire, même hors filtre ou hors de la liste récente.
  const list = historyList(ctx);
  ui.historyCtx = ctx;
  const id = ui.selectedHistoryRunId || runs[0]?.id;
  const pickedRun = runs.find((r) => r.id === id) || list.rows.find((r) => r.id === id);
  const initial = !ui.selectedHistoryRunId;
  if (id) ui.selectedHistoryRunId = id;
  ctx.syncHash?.({replace:initial});
  const cached = ui.historyRunDetail;
  const detailReady = Boolean(id && cached?.id === id && cached.status === pickedRun?.status);
  const selectedRun = detailReady ? cached.run : null;
  if (id && !detailReady && ui.historyRunLoading?.id !== id) {
    const request = { id, status: pickedRun?.status };
    ui.historyRunLoading = request;
    if (!pickedRun) ui.historyFocusRunId = id;
    api.getRun(id).then((run) => {
      if (run?.id !== id) throw new Error('L’exécution reçue ne correspond pas au lien.');
      if (ui.historyRunLoading === request) ui.historyRunDetail = { ...request, run };
    }).catch((err) => {
      if (ui.historyRunLoading !== request) return;
      const error = err.status === 404 ? 'Exécution introuvable dans l’historique et ses archives.' : err.message || 'Lecture impossible.';
      ui.historyRunDetail = { ...request, error };
    }).finally(() => {
      if (ui.historyRunLoading !== request) return;
      ui.historyRunLoading = null;
      if (container.isConnected && container.querySelector('[data-history-loading]') &&
          (!ctx.activeView || ctx.activeView() === 'library')) renderLibrary(container, ui.historyCtx || ctx);
    });
  }

  const scroll = container.querySelector('#lib-rows')?.scrollTop || 0;
  const active = container.ownerDocument?.activeElement;
  const previous = active && container.contains(active) && active.id;
  const fields = [...container.querySelectorAll('#lib-preferences input, #lib-preferences select')]
    .map(el => [el.id, el.value]);
  const section = ui.librarySection;
  ui.librarySection = '';
  const opened = new Set([...container.querySelectorAll('.ux-history-fold[open]')].map(e => e.id));
  container.innerHTML = `
    <section class="split-main ux-history">
      ${historyHtml(ctx, id)}

      <!-- Détail du run sélectionné -->
      <div class="card" style="display:grid;gap:0.85rem" data-history-detail>
        <div class="card-header" style="margin-bottom:0">
          <h2 class="card-title"><span class="icon-slot" data-icon="file-text"></span> Détail de l’exécution</h2>
          <button type="button" class="btn btn-ghost btn-sm" id="lib-back">Retour à la liste</button>
        </div>
        <div>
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
        ${!id ? `
          <div class="empty-state">Sélectionne une exécution à gauche pour consulter son prompt, les commandes exactes et la sortie complète.</div>
        ` : !detailReady ? `
          <div class="empty-state" data-history-loading>Chargement du détail…</div>
        ` : cached.error ? `
          <div role="alert" class="empty-state">${escapeHtml(cached.error)} <code>${escapeHtml(id)}</code>
            <button type="button" class="btn btn-ghost btn-sm" id="lib-retry">Réessayer</button></div>
        ` : `
          <div class="flex-gap"><strong>${escapeHtml(selectedRun.title || selectedRun.id)}</strong>
            ${selectedRun.archivedAt ? '<span class="badge badge-muted">Archive mensuelle</span>' : ''}
            ${statusBadgeHtml(selectedRun)}</div>
          <div class="cmd-preview" style="max-height:200px;overflow-y:auto">${escapeHtml(selectedRun.prompt || '')}</div>
          <div style="display:grid;gap:0.85rem;max-height:460px;overflow-y:auto">
            ${(selectedRun.entries || []).map((e, index) => `
              <div class="card" style="padding:0.85rem;background:var(--surface-sub)">
                <div class="flex-between" style="margin-bottom:0.5rem">
                  <strong>${escapeHtml(e.label || e.agent)}</strong>
                  <span class="badge ${statusInfo(e)[1]}">${escapeHtml(statusInfo(e)[0])} · ${formatDuration(e.durationMs)}</span>
                </div>
                <div class="cmd-preview" style="margin-bottom:0.65rem">${escapeHtml(e.displayCommand)}</div>
                <div class="flex-gap" data-livrables-entry="${index}" hidden></div>
                <div class="md-body">${renderMarkdown(e.stdout || e.stderr || 'Aucune sortie.')}</div>
                ${e.stdout && e.stderr && e.status !== 'success' ? `<div class="cmd-preview" style="margin-top:0.65rem;color:var(--amber)">${escapeHtml(e.stderr)}</div>` : ''}
              </div>
            `).join('')}
          </div>
        `}
      </div>
    </section>

    <section class="grid-2">
      <details class="card ux-history-fold" id="lib-skills">
        <summary id="lib-skills-title">Compétences et skills Antigravity (${skills.length})</summary>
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
      </details>

      <details class="card ux-history-fold" id="lib-preferences">
        <summary id="lib-preferences-title">Préférences et garde-fous</summary>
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
      </details>
    </section>
  `;

  const left = container.querySelector('#lib-rows');
  if (left) left.scrollTop = scroll;
  for (const [field, value] of fields) {
    const el = container.querySelector('#' + field);
    if (el) el.value = value;
  }
  for (const key of opened) container.querySelector('#' + key).open = true;
  if (previous) {
    const el = container.querySelector('#' + CSS.escape(previous));
    el?.focus({preventScroll:true});
    if (el && active.selectionStart != null) el.setSelectionRange(active.selectionStart, active.selectionEnd);
  }
  if (section) {
    ui.historyFocusRunId = '';
    const fold = container.querySelector('#lib-' + section);
    if (fold) {
      fold.open = true;
      const title = fold.querySelector('summary');
      title.focus({preventScroll:true});
      title.scrollIntoView({block:'start'});
    }
  }
  bindHistory(container, ctx, id, () => renderLibrary(container, ctx));
  container.querySelector('#lib-back')?.addEventListener('click', () => {
    const target = container.querySelector('[data-open-run][aria-current]') || container.querySelector('#lib-query');
    target.focus({preventScroll:true});
    target.scrollIntoView({block:'center'});
  });
  hydrateIcons(container);
  bindMarkdownCopyButtons(container, () => notify('Copié.', 'ok'));
  container.querySelectorAll('[data-livrables-entry]').forEach((host) => {
    showRunLivrables(host, ctx, selectedRun, Number(host.dataset.livrablesEntry));
  });
  if (detailReady && ui.historyFocusRunId === id) {
    ui.historyFocusRunId = '';
    container.querySelector('.selected[data-pick-run]')?.scrollIntoView({ block: 'nearest' });
    highlightSource(container.querySelector('[data-history-detail]'));
  }
  container.querySelector('#lib-retry')?.addEventListener('click', () => {
    ui.historyRunDetail = null;
    renderLibrary(container, ctx);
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
    await refreshState({silent:true});
  });
}
