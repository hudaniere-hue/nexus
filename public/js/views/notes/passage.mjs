// « Vers T3 » n'est jamais un envoi. Ce tiroir ne possède aucun formulaire et
// ne touche ni au champ, ni au fournisseur, ni au modèle de « Nouveau fil ».
import { api } from '../../api.mjs';
import { escapeHtml as esc } from '../../markdown.mjs';
let active = null;

export function passage(id, text, { ctx, cadre, currentProject, visit }) {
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
    host.hidden = false;
    input.focus();
    return;
  }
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
    <small role="status">Rien ne sera envoyé. Pour un fil existant, utilise Copier puis Ctrl + V.</small>`;
  const input = host.querySelector('textarea'),
    insert = host.querySelector('#nc-insert'),
    copy = host.querySelector('[data-copy]');
  const check = host.querySelector('input'),
    status = host.querySelector('small');
  input.value = text;
  host.hidden = false;
  input.focus();
  const close = () => {
    document.getElementById('nc-resume').hidden = true;
    host.hidden = true;
    host.replaceChildren();
    active = null;
  };
  host.querySelector('[data-close]').onclick = () => {
    if (!insert.disabled) close();
  };
  host.querySelector('[data-visit]').onclick = () => visit(id);
  const act = async (copying) => {
    if (insert.disabled || !input.value.trim()) return;
    const target = cadre.projetT3,
      route = cadre.chemin,
      origin = cadre.origine;
    const value = input.value,
      context = check.checked;
    insert.disabled = copy.disabled = true;
    try {
      const ctxInfo = context ? await api.getProjectContext(id) : null;
      const message = [ctxInfo?.preview, ctxInfo?.tools, value].filter(Boolean).join('\n\n');
      if (value !== input.value || check.checked !== context) throw Error('Le passage a changé. Relis-le.');
      if (copying) {
        await navigator.clipboard.writeText(message);
        status.textContent = 'Copié. Colle le texte dans le fil de ton choix.';
        return;
      }
      const help = 'Ouvre un nouveau brouillon T3 dans « ' + project.name + ' » ou utilise Copier.';
      if (!cadre.pret || !target || !/^\/draft\/[^/]+$/.test(route) || id !== currentProject()?.id)
        throw Error(help);
      const projectNow = await api.t3Affiche({ projetT3: target });
      if (
        projectNow.projetId !== id ||
        id !== currentProject()?.id ||
        target !== cadre.projetT3 ||
        route !== cadre.chemin ||
        origin !== cadre.origine ||
        input.value !== value ||
        context !== check.checked ||
        host.hidden ||
        ctx.activeView() !== 't3'
      )
        throw Error('Le projet ou le texte a changé. ' + help);
      if (message.length > 48000) throw Error('Réduis le passage ou utilise Copier.');
      const answer = await new Promise((resolve) => {
        const { port1, port2 } = new MessageChannel();
        const finish = (r) => {
          clearTimeout(timer);
          port1.close();
          resolve(r);
        };
        const timer = setTimeout(() => finish({ code: 'incertain' }), 3300);
        port1.onmessage = (e) => finish(e.data);
        document
          .getElementById('t3-cadre')
          .contentWindow.postMessage(
            { type: 'nexus-notes-brouillon', texte: message, chemin: route, projetT3: target },
            origin,
            [port2],
          );
      });
      if (!answer?.ok) {
        if (answer?.code === 'incertain')
          throw Error('Insertion non confirmée. Vérifie le brouillon T3 avant tout nouvel essai.');
        throw Error('Aucun ajout. ' + help);
      }
      if (input.value === value) close();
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
