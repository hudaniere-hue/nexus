// « Vers T3 » n'est jamais un envoi. Ce tiroir ne possède aucun formulaire et
// ne touche ni au champ, ni au fournisseur, ni au modèle de « Nouveau fil ».
import { api } from '../../api.mjs';
import { cibleAtelier, capaciteAtelier, insererBrouillon } from '../../atelier-pont.mjs';
import { escapeHtml as esc } from '../../markdown.mjs';
let active = null;
const limit = 48000;

export function passage(id, text, { ctx, currentProject, visit }) {
  const project = ctx.state.projects.find((p) => p.id === id);
  if (!project || !Object.hasOwn(ctx.state.obsidian?.folders || {}, id)) throw Error('Projet non relié.');
  const host = document.getElementById('nc-passage');
  if (active) {
    if (active.id !== id) {
      host.hidden = false;
      throw Error('Un passage d’un autre projet est en attente. Copie-le ou ferme-le avant de continuer.');
    }
    const input = host.querySelector('textarea');
    if (input.value !== text) input.value += '\n\n' + text;
    input.dispatchEvent(new Event('input'));
    host.hidden = false;
    input.focus();
    return;
  }
  const events = new AbortController();
  active = { id };
  document.getElementById('nc-resume').hidden = false;
  host.innerHTML = `<div class="t3-drawer-head">
    <strong>Vers T3 · ${esc(project.name)}</strong>
    <button type="button" class="btn btn-ghost btn-sm" data-close>Fermer</button></div>
    <textarea id="nc-passage-text" aria-label="Passage pour le brouillon" rows="4" spellcheck="true"></textarea>
    <div class="t3-drawer-foot">
      <label class="nc-context"><input type="checkbox" id="nc-with-context"> Ajouter le contexte du projet</label>
      <div class="flex-gap">
        <button type="button" class="btn btn-ghost btn-sm" data-visit>Ouvrir le projet</button>
        <button type="button" class="btn btn-ghost btn-sm" data-copy>Copier</button>
        <button type="button" class="btn btn-primary btn-sm" id="nc-insert">Insérer dans le brouillon</button>
      </div>
    </div>
    <small role="status" aria-live="polite"></small>`;
  const input = host.querySelector('textarea'),
    insert = host.querySelector('#nc-insert'),
    copy = host.querySelector('[data-copy]');
  const check = host.querySelector('input'),
    status = host.querySelector('small');
  input.value = text;
  const describe = () => {
    const over = input.value.length > limit;
    const c = cibleAtelier();
    const mode = c?.projectId === id ? capaciteAtelier() : 'copie';
    const native = mode === 'native' && !!c.threadId;
    insert.hidden = mode === 'copie';
    insert.textContent = native ? 'Insérer dans le fil affiché' : 'Insérer dans le brouillon';
    status.setAttribute('role', over ? 'alert' : 'status');
    status.textContent = input.value.length.toLocaleString('fr-FR') + ' caractères · ' + (over
      ? 'Le brouillon accepte 48 000 caractères, contexte compris. Réduis le passage ou copie le texte complet.'
      : native ? 'Fil ' + c.threadId.slice(0,12) + ' · insertion dans le brouillon, sans envoi.'
      : mode === 'brouillon' ? 'Nouveau brouillon du projet, sans envoi.'
      : 'Aucun envoi. Ouvre un brouillon de ce projet ou utilise Copier puis Ctrl + V.');
  };
  input.oninput = check.onchange = describe;
  for (const event of ['nexus:cible-atelier','nexus:capacite-atelier']) {
    window.addEventListener(event, describe, {signal:events.signal});
  }
  describe();
  host.hidden = false;
  input.focus();
  const close = () => {
    document.getElementById('nc-resume').hidden = true;
    host.hidden = true;
    events.abort();
    host.replaceChildren();
    active = null;
  };
  host.querySelector('[data-close]').onclick = () => {
    if (!insert.disabled) close();
  };
  host.querySelector('[data-visit]').onclick = () => visit(id);
  const act = async (copying) => {
    if (insert.disabled || !input.value.trim()) return;
    const target = cibleAtelier();
    const mode = capaciteAtelier();
    const value = input.value,
      context = check.checked;
    insert.disabled = copy.disabled = true;
    try {
      if (!Object.hasOwn(ctx.state.obsidian?.folders || {}, id)) throw Error('Ce projet n’est plus relié.');
      const ctxInfo = context ? await api.getProjectContext(id) : null;
      const message = [ctxInfo?.preview, ctxInfo?.tools, value].filter(Boolean).join('\n\n');
      if (value !== input.value || check.checked !== context) throw Error('Le passage a changé. Relis-le.');
      if (copying) {
        await navigator.clipboard.writeText(message);
        status.textContent = 'Copié. Colle le texte dans le fil de ton choix.';
        return;
      }
      if (message.length > limit)
        throw Error('Le brouillon accepte 48 000 caractères, contexte compris. Réduis le texte ou utilise Copier.');
      const help = 'Vérifie le fil de « ' + project.name + ' » ou utilise Copier.';
      if (!target || target !== cibleAtelier() || mode === 'copie' || mode !== capaciteAtelier() ||
          target.projectId !== id || currentProject()?.id !== id || ctx.activeView() !== 't3' || host.hidden ||
          !Object.hasOwn(ctx.state.obsidian?.folders || {}, id)) {
        throw Error('Aucun ajout. ' + help);
      }
      const answer = await insererBrouillon({...target, texte:message});
      if (!answer?.ok) {
        if (answer?.code === 'incertain')
          throw Error('Insertion non confirmée. Vérifie le brouillon T3 avant tout nouvel essai.');
        throw Error('Aucun ajout. ' + help);
      }
      if (input.value === value && check.checked === context) close();
      ctx.notify('Passage ajouté au brouillon de ' + project.name + '. Aucun envoi.', 'ok');
    } catch (e) {
      status.textContent = e.message;
      status.setAttribute('role', 'alert');
    } finally {
      insert.disabled = copy.disabled = false;
    }
  };
  insert.onclick = () => act(false);
  copy.onclick = () => act(true);
  input.onkeydown = (e) => {
    if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
      e.preventDefault();
      e.stopPropagation();
      if (!e.repeat) act(e.shiftKey);
    }
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      host.hidden = true;
    }
  };
}
