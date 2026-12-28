import { api } from '../api.mjs';
import { escapeHtml as esc } from '../markdown.mjs';
import { formatDuration, statusBadgeHtml } from '../format.mjs';

export function historyList(ctx) {
  const {ui, state} = ctx;
  const h = ui.historyList ||= { q: '', projectId: '', rows: null, request: null, error: '', skipped: 0 };
  if (!h.rows) {
    h.rows = state.runs;
    h.more = state.runsMore ?? state.runs.length === 40;
    h.recent = true;
  } else if (h.recent && !h.request && h.rows !== state.runs) {
    h.rows = state.runs;
    h.more = state.runsMore ?? state.runs.length === 40;
  }
  return h;
}

const runKinds = new Map([['thread','Échange IA'],['mission','Mission'],['duel','Duel'],['relay','Relais']]);
const countText = (n) => n + (n === 1 ? ' exécution' : ' exécutions');

function results(ctx, selected) {
  const h = historyList(ctx);
  const projects = new Map((ctx.state.projects || []).map(p => [p.id, p.name]));
  const scope = h.recent ? (h.more ? countText(h.rows.length) + (h.rows.length === 1 ? ' récente' : ' récentes') : countText(h.rows.length))
    : countText(h.rows.length) + (h.rows.length === 1 ? ' affichée' : ' affichées');
  const loading = Boolean(h.request);
  const status = loading ? 'Recherche dans l’historique et ses archives…' :
    h.error ? h.error : scope + (h.more ? ' · Plus de résultats disponibles' : ' · Fin de la liste');
  return `<div role="status" id="lib-count" class="muted">${esc(status)}
      ${h.skipped ? `<span class="ux-history-warning">${h.skipped} ligne(s) d’archive illisible(s) ignorée(s).</span>` : ''}
      ${h.absents?.length ? `<span class="ux-history-warning">Archive indisponible pour l’instant : ${esc(h.absents.join(', '))}. Les autres mois sont affichés.</span>` : ''}
    </div>
    ${!loading && !h.error && !h.rows.length ? '<div class="empty-state">Aucun résultat dans la liste et les archives.</div>' : ''}
    <div id="lib-rows" class="list-stack" aria-label="Exécutions" aria-busy="${loading}">
      ${h.rows.map(r => {
        const name = projects.get(r.projectId) || r.projectId || 'Sans projet';
        const kind = runKinds.get(r.kind) || r.kind || (r.threadId ? 'Échange IA' : 'Mission');
        return `<div class="list-row ${r.id === selected ? 'selected' : ''}" data-pick-run="${esc(r.id)}">
          <button type="button" class="list-row-main home-open" data-open-run="${esc(r.id)}" ${r.id === selected ? 'aria-current="true"' : ''}>
            <span class="list-row-title">${esc(r.title || r.id)}</span>
            <span class="list-row-sub">${esc(name)} · ${esc(kind)} · ${new Date(r.createdAt).toLocaleString('fr-FR')} · ${formatDuration(r.durationMs)}</span>
          </button>
          <div class="row-actions">
            ${statusBadgeHtml(r)}
            ${r.archivedAt ? '<span class="badge badge-muted">Archive</span>'
              : `<button class="btn btn-ghost btn-sm" type="button" data-del-run="${esc(r.id)}" aria-label="Supprimer l’exécution ${esc(r.title || r.id)}">Suppr.</button>`}
          </div>
        </div>`;
      }).join('')}
    </div>
    ${!loading && h.error ? '<button type="button" id="lib-refresh" class="btn btn-ghost btn-sm">Recharger la liste</button>' :
       h.more ? `<button class="btn btn-ghost btn-sm" type="button" id="lib-more" ${loading ? 'disabled' : ''}>${h.rows.length ? 'Charger les précédentes' : 'Parcourir les archives'}</button>` : ''}`;
}

export function historyHtml(ctx, selected) {
  const h = historyList(ctx);
  const projects = ctx.state.projects || [];
  return `<section class="card" id="lib-catalogue">
    <h2 class="card-title"><span class="icon-slot" data-icon="terminal"></span> Exécutions et archives</h2>
    <form id="lib-search" role="search" aria-label="Rechercher dans l’historique et les archives">
      <input type="search" id="lib-query" placeholder="Titre ou projet…" aria-label="Titre ou projet" value="${esc(h.q)}" maxlength="200">
      <select id="lib-project" aria-label="Filtrer par projet">
        <option value="">Tous les projets</option>
        ${projects.map(p => `<option value="${esc(p.id)}" ${p.id === h.projectId ? 'selected' : ''}>${esc(p.name)}</option>`).join('')}
        ${h.projectId && !projects.some(p => p.id === h.projectId) ? `<option selected value="${esc(h.projectId)}">${esc(h.projectId)} (retiré)</option>` : ''}
      </select>
      <button type="submit" class="btn btn-ghost btn-sm">Rechercher</button>
      <button type="button" class="btn btn-ghost btn-sm" id="lib-reset" ${!h.q && !h.projectId && h.recent ? 'hidden' : ''}>Réinitialiser</button>
    </form>
    <div id="lib-results">${results(ctx,selected)}</div>
  </section>`;
}

export function bindHistory(container, ctx, id, redraw) {
  const {ui, notify} = ctx;
  const h = historyList(ctx);
  const q = container.querySelector('#lib-query');
  const project = container.querySelector('#lib-project');
  const current = () => h === ui.historyList && (!ctx.activeView || ctx.activeView() === 'library');
  // Une lecture du détail peut avoir remplacé le formulaire entre-temps.
  const paint = (scroll = 0) => {
    const host = container.querySelector('#lib-results');
    if (!host || !current()) return;
    host.innerHTML = results(ctx, ui.selectedHistoryRunId || ctx.state.runs[0]?.id);
    container.querySelector('#lib-rows').scrollTop = scroll;
    container.querySelector('#lib-reset').hidden = !h.q && !h.projectId && h.recent;
  };
  const load = (append = false, delay = 0) => {
    clearTimeout(h.timer);
    h.request?.abort();
    const after = append ? h.rows.at(-1)?.id || '' : '';
    const scroll = append ? container.querySelector('#lib-rows').scrollTop : 0;
    const before = append ? h.rows : [];
    h.q = q.value;
    h.projectId = project.value;
    h.rows = before;
    h.recent = false;
    h.error = '';
    h.more = false;
    h.skipped = 0;
    const controller = h.request = new AbortController();
    paint(scroll);
    const run = async () => {
      try {
        const page = await api.runHistory({q:h.q.trim(), projectId:h.projectId, after}, controller.signal);
        if (controller !== h.request) return;
        if (page.expired) throw new Error('La liste a changé. Recharge-la pour poursuivre.');
        const known = new Set(before.map(row => row.id));
        h.rows = before.concat(page.rows.filter(row => !known.has(row.id)));
        h.more = Boolean(page.after);
        h.skipped = page.skipped;
        h.absents = page.indisponibles || [];
      } catch (error) {
        if (controller === h.request) h.error = error.message || 'Historique indisponible.';
      } finally {
        if (controller === h.request) {
          h.request = null;
          paint(scroll);
          if (current() && append && document.activeElement === document.body) {
            const next = container.querySelectorAll('[data-open-run]')[before.length];
            (next || container.querySelector('#lib-refresh') || q).focus();
          }
        }
      }
    };
    if (delay) h.timer = setTimeout(run, delay);
    else run();
  };
  container.querySelector('#lib-search').addEventListener('submit', event => { event.preventDefault(); load(); });
  q.addEventListener('input', () => load(false, 260));
  project.addEventListener('change', () => load());
  container.querySelector('#lib-reset').addEventListener('click', () => {
    clearTimeout(h.timer);
    h.request?.abort();
    h.request = null;
    ui.historyList = null;
    redraw();
    container.querySelector('#lib-query')?.focus();
  });
  container.querySelector('#lib-results').addEventListener('click', async event => {
    if (event.target.closest('#lib-more')) return load(true);
    if (event.target.closest('#lib-refresh')) return load();
    const row = event.target.closest('[data-pick-run]');
    if (!row) return;
    const run = h.rows.find(item => item.id === row.dataset.pickRun);
    if (!run) return;
    if (!event.target.closest('[data-del-run]')) {
      ui.historyFocusRunId = ui.selectedHistoryRunId = run.id;
      ui.historyRunDetail = null;
      redraw();
      return;
    }
    if (run.archivedAt || !confirm(`Supprimer « ${run.title || run.id} » de l’historique ? La sortie de cette exécution sera supprimée.`)) return;
    try {
      await api.deleteRun(run.id);
      if (ui.selectedHistoryRunId === run.id) ui.selectedHistoryRunId = null;
      ui.historyRunDetail = null;
      await ctx.refreshState({ silent:true });
      notify('Exécution supprimée de l’historique.', 'info');
      if (h !== ui.historyList) return;
      h.rows = h.recent ? ctx.state.runs : h.rows.filter(r => r.id !== run.id);
      h.more = h.recent ? ctx.state.runsMore : h.more;
      if (current()) redraw();
    } catch (error) { notify(error.message, 'err'); }
  });
}
