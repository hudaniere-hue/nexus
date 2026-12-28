import { escapeHtml } from './markdown.mjs';

/**
 * Bloc « Contexte + fichiers joints », partagé par Missions et Duel & Relais.
 * L'état ({ context, files: [{ name, size, b64 }] }) est gardé dans `ui` pour survivre aux
 * redessins de la page. Le serveur copie les fichiers dans un dossier que l'IA a le droit de lire.
 */

export const MAX_FILES = 10;
export const MAX_TOTAL_BYTES = 20 * 1024 * 1024;

export function newContextState() {
  return { context: '', files: [] };
}

function formatSize(bytes) {
  if (bytes < 1024) return `${bytes} o`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} Ko`;
  return `${(bytes / 1024 / 1024).toFixed(1)} Mo`;
}

function filesListHtml(state) {
  if (!state.files.length) {
    return '<span class="muted" style="font-size:0.78rem">Aucun fichier joint.</span>';
  }
  return state.files.map((f, i) => `
    <span class="badge badge-muted" style="gap:0.35rem">
      ${escapeHtml(f.name)} · ${formatSize(f.size)}
      <button type="button" data-remove-file="${i}" title="Retirer ce fichier" aria-label="Retirer ${escapeHtml(f.name)}"
        style="background:none;border:0;color:inherit;cursor:pointer;padding:0 0.1rem;font-size:0.9rem;line-height:1">×</button>
    </span>`).join('');
}

/** HTML du bloc. `prefix` rend les identifiants uniques (ex. 'mission', 'arena'). */
export function contextBlockHtml(prefix, state) {
  return `
        <div class="field">
          <label for="${prefix}-context">Contexte à transmettre (facultatif)</label>
          <textarea id="${prefix}-context" style="min-height:70px" placeholder="Colle ici ce que l’IA doit savoir : résumé de la situation, extrait de conversation, contraintes, décisions déjà prises…">${escapeHtml(state.context || '')}</textarea>
        </div>
        <div class="field">
          <label>Fichiers joints (facultatif)</label>
          <div class="flex-gap">
            <button class="btn btn-ghost btn-sm" type="button" id="${prefix}-attach-btn">
              <span class="icon-slot" data-icon="plus"></span> Joindre des fichiers
            </button>
            <input type="file" id="${prefix}-files" multiple class="hidden">
            <span class="flex-gap" id="${prefix}-files-list">${filesListHtml(state)}</span>
          </div>
          <span class="muted" style="font-size:0.72rem">Copiés dans un dossier que l’IA peut lire, même Gemini du portable (envoyés par SSH). ${MAX_FILES} fichiers et ${MAX_TOTAL_BYTES / 1024 / 1024} Mo au maximum. Claude sur un PC distant : pas encore pris en charge.</span>
        </div>`;
}

function readAsBase64(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const url = String(reader.result || '');
      resolve(url.slice(url.indexOf(',') + 1));
    };
    reader.onerror = () => reject(reader.error || new Error('lecture impossible'));
    reader.readAsDataURL(file);
  });
}

const lectures = new WeakSet();
const blocs = new WeakMap();
export const readingFiles = (state) => lectures.has(state);

/** Une lecture peut se terminer après un changement de projet ou un nouveau rendu. */
export function bindContextBlock(container, prefix, state, notify, onChange = () => {}) {
  const listEl = container.querySelector(`#${prefix}-files-list`);
  const input = container.querySelector(`#${prefix}-files`);
  const attach = container.querySelector(`#${prefix}-attach-btn`);
  if (listEl) blocs.set(listEl, { state, onChange });
  if (attach) attach.disabled = readingFiles(state);
  const refreshList = () => {
    const list = container.querySelector(`#${prefix}-files-list`);
    const block = blocs.get(list);
    if (block?.state !== state) return;
    list.innerHTML = filesListHtml(state);
    const btn = container.querySelector(`#${prefix}-attach-btn`);
    if (btn) btn.disabled = readingFiles(state);
    block.onChange();
  };

  container.querySelector(`#${prefix}-context`)?.addEventListener('input', (e) => { state.context = e.target.value; onChange(); });
  attach?.addEventListener('click', () => input.click());

  input?.addEventListener('change', async () => {
    const picked = [...input.files];
    input.value = '';
    if (!picked.length || readingFiles(state)) return;
    lectures.add(state);
    refreshList();
    try {
      for (const file of picked) {
        if (state.files.length >= MAX_FILES) {
          notify(`${MAX_FILES} fichiers au maximum.`, 'err');
          break;
        }
        const total = state.files.reduce((n, f) => n + f.size, 0);
        if (total + file.size > MAX_TOTAL_BYTES) {
          notify(`« ${file.name} » dépasse la limite de ${MAX_TOTAL_BYTES / 1024 / 1024} Mo au total.`, 'err');
          continue;
        }
        try {
          state.files.push({ name: file.name, size: file.size, b64: await readAsBase64(file) });
        } catch (err) {
          notify(`Lecture impossible : ${file.name} (${err.message})`, 'err');
        }
      }
    } finally {
      lectures.delete(state);
      refreshList();
    }
  });

  listEl?.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-remove-file]');
    if (!btn) return;
    state.files.splice(Number(btn.getAttribute('data-remove-file')), 1);
    refreshList();
  });
}

/** Champs à ajouter à la demande de lancement. */
export function contextPayload(state) {
  return {
    context: (state.context || '').trim(),
    attachments: state.files.map((f) => ({ name: f.name, b64: f.b64 })),
  };
}
