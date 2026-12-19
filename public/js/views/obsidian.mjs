import { api } from '../api.mjs';
import { iconSvg } from '../icons.mjs';
import { escapeHtml as esc } from '../markdown.mjs';

const icon = (name) => `<span class="icon-slot" aria-hidden="true">${iconSvg(name)}</span>`;
const kindNames = { note: 'Note', etat: 'État du projet', journal: 'Journal', reponse: 'Réponse IA' };
export const connected = (ctx, id) => !!id && Object.hasOwn(ctx.state.obsidian?.folders || {}, id);

export function openLibrary(ctx, id, file) {
  ctx.ui.selectedProjectId = id;
  ctx.ui.projectTagFilter = '';
  ctx.ui.vaultSelection = { id, file };
  ctx.ui.reportId = '';
  ctx.ui.noteRoute = file || '';
  ctx.navigate('obsidian');
}

export function modal(title, content) {
  const d = document.createElement('dialog');
  d.className = 'ob-dialog';
  d.setAttribute('aria-labelledby', 'ob-dialog-title');
  d.innerHTML = `<form>
    <div class="ob-row"><h2 id="ob-dialog-title">${esc(title)}</h2>
      <button type="button" class="icon-btn" data-cancel aria-label="Fermer">${icon('close')}</button></div>
    ${content}
    <div class="ob-error" role="alert"></div>
    <div class="ob-row ob-confirm">
      <button type="button" class="btn btn-ghost" data-cancel>Annuler</button>
      <button type="submit" class="btn ob-primary"></button>
    </div>
  </form>`;
  d.querySelectorAll('[data-cancel]').forEach((btn) => (btn.onclick = () => d.close()));
  d.onclose = () => d.remove();
  document.body.append(d);
  return d;
}

export function confirmForm(d, label, action) {
  const ok = d.querySelector('[type=submit]');
  ok.textContent = label;
  const error = d.querySelector('[role=alert]');
  d.querySelector('form').onsubmit = async (ev) => {
    ev.preventDefault();
    if (ok.disabled) return;
    ok.disabled = true;
    d.querySelectorAll('[data-cancel]').forEach((b) => (b.disabled = true));
    d.oncancel = (e) => e.preventDefault();
    error.textContent = '';
    try {
      await action();
      d.close();
    } catch (e) {
      error.textContent = e.message;
      ok.disabled = false;
      d.querySelectorAll('[data-cancel]').forEach((b) => (b.disabled = false));
      d.oncancel = null;
    }
  };
  d.showModal();
}

/** Une validation humaine avant chaque export, même depuis une réponse IA. */
export function newNote(ctx, id, { kind = 'note', title = '', text = '' } = {}) {
  if (!connected(ctx, id)) return ctx.notify('Ce projet n’est pas relié au coffre.', 'err');
  const vault = ctx.state.obsidian;
  const dialog = modal(
    kind === 'note' ? 'Nouvelle note' : 'Vers Obsidian',
    `
    <p class="ob-location">${icon('folder')} ${esc(vault.name)} / ${esc(vault.folders[id])} · ${kindNames[kind]}</p>
    <label>Titre<input name="title" type="text" required autofocus maxlength="110" autocomplete="off" placeholder="Titre de la note"></label>
    <label>Dossier facultatif<input name="folder" type="text" maxlength="160" placeholder="Par exemple, Méthodes/Studio"></label>
    <label>Contenu Markdown<textarea name="text" required placeholder="Écris ou colle le passage à conserver…"></textarea></label>
    <p class="muted">Relis le contenu avant de créer le fichier. NEXUS ajoute la date, l’origine et un lien de retour au projet. La note est privée pour les outils IA. Un export de l’état, du journal ou d’une réponse crée une copie ponctuelle.</p>`,
  );
  const fields = dialog.querySelector('form').elements;
  fields.title.value = title
    .replace(/[\\/:*?"<>|#^[\]\x00-\x1f]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 110);
  fields.text.value = text;
  const snapshot = () => JSON.stringify([fields.title.value, fields.folder.value, fields.text.value]);
  const initial = snapshot();
  const dismiss = (e) => {
    e.preventDefault();
    if (dialog.querySelector('[type=submit]').disabled || dialog.querySelector('[data-discard]')) return;
    if (snapshot() === initial) {
      dialog.close();
      return;
    }
    const warning = document.createElement('div');
    warning.className = 'ob-row ob-confirm';
    warning.dataset.discard = '';
    warning.innerHTML =
      '<strong>Abandonner la saisie ?</strong><button type="button" class="btn btn-ghost">Continuer à écrire</button><button type="button" class="btn">Abandonner</button>';
    const [keep, discard] = warning.querySelectorAll('button');
    keep.onclick = () => {
      warning.remove();
      fields.text.focus();
    };
    discard.onclick = () => dialog.close();
    dialog.querySelector('.ob-confirm').before(warning);
    keep.focus();
  };
  dialog.addEventListener('cancel', dismiss);
  dialog.querySelectorAll('[data-cancel]').forEach((btn) => (btn.onclick = dismiss));
  dialog.querySelector('form').addEventListener('input', () => dialog.querySelector('[data-discard]')?.remove());
  confirmForm(dialog, 'Créer dans Obsidian', async () => {
    const { file } = await api.obsidianWrite(id, {
      action: 'creer',
      title: fields.title.value,
      text: fields.text.value,
      folder: fields.folder.value.trim(),
      kind,
    });
    ctx.notify('Note créée dans le coffre.', 'ok');
    if (ctx.onNoteCreated) await ctx.onNoteCreated(id, file);
    else openLibrary(ctx, id, file);
  });
}
