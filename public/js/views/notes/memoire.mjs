import { $, $$, icon, esc, dt, explain } from './ui.mjs';
import { api } from '../../api.mjs';
import { mailbox, references } from './dialogues.mjs';
const MODES = [
  [
    'autonome',
    'Autonome',
    'Les IA créent et complètent leurs fiches dans « Mémoire IA ». Après une modification de ta part, elles doivent passer par ta relecture.',
  ],
  ['assiste', 'Assisté', 'Chaque création et chaque complément attend ta décision dans « À relire ».'],
  [
    'manuel',
    'Manuel',
    'Toi seul écris des notes. Les IA peuvent toujours consulter les versions déjà partagées.',
  ],
];
export function modeChoices(mode = 'autonome') {
  return `<div class="nc-modes" role="radiogroup" aria-label="Mode de mémoire IA">${MODES.map(
    ([key, title, desc]) => `<label class="nc-mode-card"><input type="radio" name="mode" value="${key}" ${mode === key ? 'checked' : ''}>
      <span><strong>${title}</strong><small>${desc}</small></span></label>`,
  ).join('')}</div>`;
}
export async function memoryView(w) {
  const id = w.id,
    cfg = await api.workshop('memoire', { projectId: id });
  if (w.id !== id) return;
  const activities = cfg.events
    .map(
      (e, i) => `<div class="nc-log">
    <span>${esc(e.what)} · ${esc(e.author)}<small>${dt(e.at)}${e.detail ? ' · ' + esc(e.detail) : ''}</small></span>
    ${e.file ? '<button class="nv-btn" type="button" data-activity="' + i + '">' + esc(e.title) + icon('arrow') + '</button>' : ''}</div>`,
    )
    .join('');
  const d = explain(
    'Mémoire IA · ' + w.story.name,
    `<p>Le mode s’applique à ce projet. Les outils de notes des IA ne voient tes notes personnelles que si tu partages une version.</p>
    ${modeChoices(cfg.mode)}
    <div class="nv-row"><small id="nc-policy-status" role="status">Mode actuel · ${MODES.find((m) => m[0] === cfg.mode)[1]}</small>
      <div class="nv-spacer"></div><button type="button" class="nv-btn nv-primary" id="nc-save-policy" disabled>Appliquer</button></div>
    <div class="nc-actions nv-row">
      <button type="button" class="nv-btn" id="nc-refs">${icon('shield')} Versions partagées · ${cfg.references}</button>
      <button type="button" class="nv-btn" id="nc-pending">${icon('mail')} À relire · ${cfg.pending}</button>
      </div>
    ${cfg.stale ? '<p class="nc-stale">' + cfg.stale + ' référence' + (cfg.stale === 1 ? '' : 's') + ' à revoir. Les outils signalent la version dépassée.</p>' : ''}
    <details class="nc-history"><summary>Activité récente · ${cfg.managed} ${cfg.managed === 1 ? 'fiche gérée' : 'fiches gérées'} par les IA</summary>
      ${activities || '<p>Aucune activité.</p>'}</details>
    <small>Les fiches IA sont consultables sur demande par les outils du projet. Les outils ne suppriment aucune fiche.</small>`,
  );
  const selected = () => $('[name=mode]:checked', d).value;
  const save = $('#nc-save-policy', d),
    status = $('#nc-policy-status', d);
  $$('[name=mode]', d).forEach(
    (input) =>
      (input.onchange = () => {
        save.disabled = selected() === cfg.mode;
        status.textContent = save.disabled ? 'Mode actuel · ' + w.modeLabel : 'Changement en attente';
      }),
  );
  save.onclick = async () => {
    save.disabled = true;
    try {
      const answer = await api.workshop('memoire', { projectId: id, revision: cfg.revision, mode: selected() });
      w.ctx.state.obsidian.modes[id] = answer.mode;
      await w.refresh(id);
      d.close();
      w.notice('Mémoire de ce projet · ' + MODES.find((x) => x[0] === answer.mode)[1]);
      if (w.id === id && !w.isEditing() && (w.full || w.open)) await w.paint();
    } catch (error) {
      status.textContent = error.message;
      save.disabled = false;
    }
  };
  $('#nc-refs', d).onclick = () => {
    d.close();
    references(w).catch((e) => w.handle(e));
  };
  $('#nc-pending', d).onclick = () => {
    d.close();
    mailbox(w).catch((e) => w.handle(e));
  };
  $$('[data-activity]', d).forEach(
    (btn) =>
      (btn.onclick = async () => {
        const e = cfg.events[+btn.dataset.activity];
        d.close();
        await w.refresh(id);
        if (w.notes.some((n) => n.id === id && n.file === e.file))
          await w.openNote(e.file, id, { full: !w.inPanel });
        else w.notice('La note a été déplacée ou renommée. Cherche-la par son titre.', true);
      }),
  );
}
