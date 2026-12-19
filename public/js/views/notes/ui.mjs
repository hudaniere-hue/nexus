import { escapeHtml as esc } from '../../markdown.mjs';
import { iconSvg } from '../../icons.mjs';
import { modal, confirmForm } from '../obsidian.mjs';
export { esc, modal, confirmForm };
const symbols = {
  memory: '<path d="M4 5a2 2 0 0 1 2-2h10v18H6a2 2 0 1 1 0-4h10M4 5v14"/><path d="M9 10h11m-3-3 3 3-3 3"/>',
  newNote: '<path d="M14 3H5v18h14v-9M9 14h5M9 17h3M18 2v7m-3.5-3.5h7"/>',
  stale: '<path d="M12 3 2 21h20L12 3Z M12 9v5m0 3h.01"/>',
  crystal: '<path d="m12 2 7 5 2 9-9 6-9-5 2-9Z"/><path d="m12 2-3 9 3 11 4-10-4-10M5 8l4 3 7 1 3-5"/>',
  graph:
    '<circle cx="6" cy="5" r="3"/><circle cx="19" cy="12" r="3"/><circle cx="7" cy="19" r="3"/><path d="m9 6 7 5M9 18l7-5M6 8l1 8"/>',
  pen: '<path d="m4 16 13-13 4 4L8 20l-5 1Z M14 6l4 4"/>',
  link: '<path d="m9 15 6-6m-2 7-3 3a5 5 0 0 1-7-7l3-3m5-1 3-3a5 5 0 0 1 7 7l-3 3"/>',
  back: '<path d="m10 5-7 7 7 7M3 12h18"/>',
  arrow: '<path d="M5 12h14m-6-6 6 6-6 6"/>',
  send: '<path d="M12 20V4m-7 7 7-7 7 7"/>',
  chev: '<path d="m7 10 5 5 5-5"/>',
  ok: '<path d="m5 13 4 4 10-10"/>',
  mail: '<rect x="3" y="5" width="18" height="14" rx="3"/><path d="m4 7 8 6 8-6"/>',
  clock: '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l4 2"/>',
  help: '<circle cx="12" cy="12" r="9"/><path d="M9 9a3 3 0 1 1 4 3c-1 .4-1 1-1 2m0 3h.01"/>',
  sound: '<path d="M3 10v4m4-8v12m5-15v18m5-14v10m4-7v4"/>',
  more: '<path stroke-width="3.3" d="M5 12h.1m6.9 0h.1m6.9 0h.1"/>',
  star: '<path d="m12 2 3 6 7 1-5 5 1 7-6-3-6 3 1-7-5-5 7-1Z"/>',
  comment: '<path d="M20 14a3 3 0 0 1-3 3H9l-5 4V7a3 3 0 0 1 3-3h10a3 3 0 0 1 3 3Z"/><path d="M8 9h8m-8 4h5"/>',
};
export function icon(name) {
  return (
    '<span class="nv-i" aria-hidden="true">' +
    (symbols[name]
      ? ' <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">' +
        symbols[name] +
        '</svg>'
      : iconSvg(name)) +
    '</span>'
  );
}
export function button(action, symbol, label, title = label, cls = '') {
  return `<button type="button" class="nv-btn ${cls}" data-do="${esc(action)}" title="${esc(title)}" aria-label="${esc(title)}">${symbol ? icon(symbol) : ''}${label ? '<span>' + esc(label) + '</span>' : ''}</button>`;
}
export function explain(title, html) {
  const d = modal(title, html);
  d.classList.add('nv-dialog');
  d.querySelector('.ob-confirm').remove();
  d.showModal();
  return d;
}
export function dialog(title, content, submit, action) {
  const d = modal(title, content);
  d.classList.add('nv-dialog');
  confirmForm(d, submit, () => action(d));
  return d;
}
export function get(key, fallback, session = false) {
  try {
    return JSON.parse((session ? sessionStorage : localStorage).getItem('nexus.obsidian.' + key)) ?? fallback;
  } catch {
    return fallback;
  }
}
export function set(key, data, session = false) {
  try {
    const store = session ? sessionStorage : localStorage;
    if (data === null) store.removeItem('nexus.obsidian.' + key);
    else store.setItem('nexus.obsidian.' + key, JSON.stringify(data));
    return true;
  } catch {
    return false;
  }
}
export const dt = (d) =>
  new Intl.DateTimeFormat('fr-FR', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }).format(
    new Date(d),
  );
export const $ = (q, root = document) => root.querySelector(q);
export const $$ = (q, root = document) => [...root.querySelectorAll(q)];
export function selectText(root) {
  const sel = window.getSelection();
  return root && sel && !sel.isCollapsed && root.contains(sel.anchorNode) && root.contains(sel.focusNode)
    ? sel.toString().trim().slice(0, 12000)
    : '';
}
export const trigger = (btn, fn) => {
  if (btn.disabled) return;
  btn.disabled = true;
  return Promise.resolve()
    .then(fn)
    .finally(() => {
      btn.disabled = false;
    });
};
export const format = (f) =>
  ({
    html: 'Interactif',
    markdown: 'Rapport',
    text: 'Texte',
    image: 'Image',
    svg: 'Illustration',
    lot: 'Lot',
    code: 'Code',
  })[f] || 'Document';
