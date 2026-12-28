/**
 * « Pistes de recherche » dans la fiche d'un projet (version 1.10.0, fiche B2 de l'audit).
 * Lues dans le leads.json du projet (par exemple data\leads.json), sans rien y changer.
 * Filtres par état, priorité et branche ; « Travailler cette piste » ouvre une demande déjà remplie.
 * La carte n'apparaît que pour un projet qui a un tel fichier.
 */
import { api } from '../api.mjs';
import { escapeHtml } from '../markdown.mjs';

const PRIORITY_ORDER = { haute: 0, moyenne: 1, basse: 2 };
const STATUS_ORDER = { a_demander: 0, archive_en_ligne: 1, a_verifier: 2, bloque: 3, resolue: 4 };
const PRIORITY_BADGE = { haute: 'badge-danger', moyenne: 'badge-amber', basse: 'badge-muted' };
const capitalize = (s) => (s ? s.charAt(0).toUpperCase() + s.slice(1) : s);

export function boardState(ui, projectId) {
  ui.projectBoards ||= {};
  ui.projectBoards[projectId] ||= { data: null, error: '', loading: false, status: 'ouvertes', priority: '', saga: '', open: {} };
  return ui.projectBoards[projectId];
}

export async function loadBoard(ui, project) {
  const st = boardState(ui, project.id);
  st.loading = true;
  try {
    st.data = await api.projectPistes(project.id);
    st.error = '';
  } catch (err) {
    st.error = err.message;
  }
  st.loading = false;
}

function filtered(st) {
  const d = st.data;
  return d.pistes
    .filter((p) => (st.status === 'ouvertes' ? p.status !== 'resolue' : st.status === 'toutes' ? true : p.status === st.status))
    .filter((p) => !st.priority || p.priority === st.priority)
    .filter((p) => !st.saga || p.saga === st.saga)
    .sort((a, b) => (PRIORITY_ORDER[a.priority] ?? 9) - (PRIORITY_ORDER[b.priority] ?? 9) || (STATUS_ORDER[a.status] ?? 9) - (STATUS_ORDER[b.status] ?? 9) || a.title.localeCompare(b.title, 'fr'));
}

export function boardHtml(project, ui) {
  const st = boardState(ui, project.id);
  const d = st.data;
  if (st.error) return '';
  if (!d) return st.loading ? '<section class="card" id="proj-board"><div class="empty-state">Lecture des pistes…</div></section>' : '';
  if (!d.available) return '';
  const chip = (value, label, n) => `<button type="button" class="btn btn-sm ${st.status === value ? 'btn-primary' : 'btn-ghost'}" data-pb-status="${escapeHtml(value)}">${escapeHtml(label)} : ${n}</button>`;
  const open = d.pistes.filter((p) => p.status !== 'resolue').length;
  const chips = [
    chip('ouvertes', 'Ouvertes', open),
    ...Object.entries(d.statuses).filter(([k]) => d.counts.status[k]).map(([k, label]) => chip(k, label, d.counts.status[k])),
    chip('toutes', 'Toutes', d.counts.total),
  ].join('');
  const sagas = Object.keys(d.counts.saga).filter(Boolean).sort((a, b) => a.localeCompare(b, 'fr'));
  const list = filtered(st);
  const rows = list.map((p) => {
    const isOpen = Boolean(st.open[p.id]);
    return `<div class="list-row" data-pb-id="${escapeHtml(p.id)}" style="display:grid;gap:0.45rem;align-items:start">
      <div class="flex-between" style="gap:0.6rem;flex-wrap:wrap">
        <button type="button" class="btn btn-ghost btn-sm" data-pb-toggle="${escapeHtml(p.id)}" aria-expanded="${isOpen}" style="text-align:left;white-space:normal;flex:1 1 260px;justify-content:flex-start"><strong>${escapeHtml(p.title)}</strong></button>
        <span class="flex-gap" style="flex-wrap:wrap">
          ${p.saga ? `<span class="badge badge-muted">${escapeHtml(capitalize(p.saga))}</span>` : ''}
          <span class="badge badge-cyan">${escapeHtml(d.statuses[p.status] || p.status)}</span>
          <span class="badge ${PRIORITY_BADGE[p.priority] || 'badge-muted'}">${escapeHtml(p.priority || '?')}</span>
          <button type="button" class="btn btn-primary btn-sm" data-pb-work="${escapeHtml(p.id)}" title="Ouvre « Nouvelle demande » sur ce projet, avec la piste déjà écrite : tu choisis l’IA et tu relis avant d’envoyer">Travailler cette piste</button>
        </span>
      </div>
      ${isOpen ? `<div class="pb-detail" style="display:grid;gap:0.35rem;font-size:0.84rem">
        <div style="white-space:pre-wrap">${escapeHtml(p.text)}</div>
        ${p.hint ? `<div class="muted"><strong>Indice :</strong> ${escapeHtml(p.hint)}</div>` : ''}
        ${p.persons.length ? `<div class="muted"><strong>Personnes :</strong> ${p.persons.map((x) => escapeHtml(x.name)).join(', ')}</div>` : ''}
        <div class="muted mono" style="font-size:0.72rem">${escapeHtml(p.id)}</div>
      </div>` : ''}
    </div>`;
  }).join('');
  return `
    <section class="card" id="proj-board" style="display:grid;gap:0.7rem">
      <div class="card-header" style="margin-bottom:0;flex-wrap:wrap;gap:0.4rem">
        <h2 class="card-title"><span class="icon-slot" data-icon="search"></span> Pistes de recherche</h2>
        <span class="muted" style="font-size:0.74rem">lu dans <span class="mono" style="word-break:break-all">${escapeHtml(d.source)}</span>, sans rien y changer</span>
      </div>
      <div class="flex-gap" style="flex-wrap:wrap" id="pb-status">${chips}</div>
      <div class="flex-gap" style="flex-wrap:wrap;font-size:0.82rem">
        <label class="flex-gap">Priorité
          <select id="pb-priority" style="width:auto"><option value="">toutes</option>${Object.entries(d.priorities).filter(([k]) => d.counts.priority[k]).map(([k, label]) => `<option value="${escapeHtml(k)}" ${st.priority === k ? 'selected' : ''}>${escapeHtml(label)} (${d.counts.priority[k]})</option>`).join('')}</select></label>
        <label class="flex-gap">Branche
          <select id="pb-saga" style="width:auto"><option value="">toutes</option>${sagas.map((s) => `<option value="${escapeHtml(s)}" ${st.saga === s ? 'selected' : ''}>${escapeHtml(capitalize(s))} (${d.counts.saga[s]})</option>`).join('')}</select></label>
        <span class="muted" id="pb-count">${list.length} piste${list.length > 1 ? 's' : ''} affichée${list.length > 1 ? 's' : ''}</span>
      </div>
      <div class="list-stack" id="pb-list" style="max-height:640px;overflow:auto">${rows || '<div class="empty-state">Aucune piste avec ces filtres.</div>'}</div>
    </section>`;
}

export function bindBoard(container, ctx, project, rerender) {
  const st = boardState(ctx.ui, project.id);
  if (!st.data?.available) return;
  container.querySelectorAll('[data-pb-status]').forEach((b) => b.addEventListener('click', () => { st.status = b.getAttribute('data-pb-status'); rerender(); }));
  container.querySelector('#pb-priority')?.addEventListener('change', (e) => { st.priority = e.target.value; rerender(); });
  container.querySelector('#pb-saga')?.addEventListener('change', (e) => { st.saga = e.target.value; rerender(); });
  container.querySelectorAll('[data-pb-toggle]').forEach((b) => b.addEventListener('click', () => {
    const id = b.getAttribute('data-pb-toggle');
    st.open[id] = !st.open[id];
    rerender();
  }));
  container.querySelectorAll('[data-pb-work]').forEach((b) => b.addEventListener('click', () => {
    const p = st.data.pistes.find((x) => x.id === b.getAttribute('data-pb-work'));
    if (!p) return;
    if (ctx.openDemande(project.id, { title: `Piste : ${p.title}`.slice(0, 120), text: pisteText(p, st.data.statuses) }) === false) return;
    ctx.notify('La piste est écrite dans la demande : choisis l’IA, relis, puis envoie.', 'info');
  }));
}

/** Même texte que server/project-board.mjs (pisteDemandeText). */
function pisteText(p, statuses) {
  const persons = p.persons?.length ? `\nPersonnes : ${p.persons.map((x) => (x.name && x.name !== x.id ? `${x.name} [${x.id}]` : x.id)).join(', ')}.` : '';
  return `Piste de recherche « ${p.title} » (${p.id} ; branche ${p.saga || '?'} ; ${statuses[p.status] || p.status || 'état inconnu'} ; priorité ${p.priority || '?'}).

${p.text.trim()}
${p.hint ? `\nIndice : ${p.hint.trim()}` : ''}${persons}

Fais avancer cette piste : rappelle ce qu'on sait déjà (contexte du projet), dis ce qu'il reste à chercher et où, puis cherche ce que tu peux. Donne tes sources ; ne devine pas un nom ou une date.`;
}
