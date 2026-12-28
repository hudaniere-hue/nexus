import { $, button, dt, esc, set, dialog, explain } from './ui.mjs';
import { api } from '../../api.mjs';
import { draftDiff, noteKey } from '../../coffre.mjs';
import { newNote } from '../obsidian.mjs';

import { splitNexusNote as splitBody } from '../../obsidian-format.mjs';
export function updateEditWarning(current, root = document) {
  const warning = $('.nc-edit-warning', root);
  if (!warning) return;
  warning.hidden = !current.revision;
  warning.textContent = current.unavailable
    ? 'Copie partagée indisponible. Vérifie les références IA de ce projet.'
    : (current.managed
      ? 'Enregistrer rend tes changements privés et arrête les ajouts automatiques sur cette fiche. '
      : 'Tes modifications resteront privées. ') + 'Les IA gardent la version déjà partagée.';
}
export function stash(w, id, file, draft) {
  const key = noteKey(id, file);
  if (draft) w.drafts.set(key, draft);
  else w.drafts.delete(key);
  if (!set('draft.' + key, draft, true) && draft)
    w.notice('Brouillon en mémoire uniquement. Garde cet onglet ouvert.', true);
}
export function editPage(w, slot, current, draft) {
  const base = draft || { original: current.text, version: current.version, body: splitBody(current.text).body };
  const { id, file } = current;
  const conflict = current.version !== base.version;
  slot.innerHTML = `<div class="nv-edit-bar">
    ${button('n-bold', '', 'G', 'Gras (Ctrl + B)')}
    ${button('n-heading', '', 'H2', 'Intertitre')}
    ${button('n-todo', 'ok', '', 'Insérer une tâche')}
    ${button('n-link', 'link', 'Lien', 'Insérer un lien vers une note')}
    <div class="nv-spacer"></div>
    ${button('n-compare', 'columns', '', 'Relire les changements')}
    ${button('n-cancel', 'close', '', 'Annuler les modifications')}
    ${button('n-save', 'save', 'Enregistrer', 'Enregistrer (Ctrl + S)', 'nv-primary')}
    </div>
    <p class="nc-edit-warning" hidden></p>
    <div class="nv-conflict" ${conflict ? '' : 'hidden'} role="alert">La note a changé ailleurs. Ton brouillon est conservé.
      <div class="nv-row">${button('n-compare', 'columns', 'Comparer')}${button('n-copydraft', 'copy', 'Créer une copie')}${button('n-cancel', 'refresh', 'Relire le disque')}</div>
    </div>
    <textarea class="nv-editor" aria-label="Contenu Markdown" spellcheck="true"></textarea>
    <div class="nv-edit-status" role="status"></div>`;
  updateEditWarning(current, slot);
  const input = $('.nv-editor', slot);
  input.value = base.body;
  const save = $('[data-do="n-save"]', slot);
  save.disabled = conflict;
  const record = () => {
    base.body = input.value;
    stash(w, id, file, base);
    $('.nv-edit-status', slot).textContent =
      'Brouillon de cet onglet · ' + input.value.length.toLocaleString('fr-FR') + ' caractères';
  };
  input.oninput = (e) => {
    record();
    if (e.data === '[' && input.value.slice(input.selectionStart - 2, input.selectionStart) === '[[')
      linkDialog(w, input, true);
  };
  input.onkeydown = (e) => {
    if ((e.ctrlKey || e.metaKey) && ['s', 'b'].includes(e.key.toLowerCase())) {
      e.preventDefault();
      if (e.key.toLowerCase() === 's') save.click();
      else insert(input, '**', '**', 'texte');
    }
  };
  record();
  input.focus();
  input.scrollTop = w.scroll[w.currentKey] || 0;
}
function insert(area, start, end = '', fallback = '') {
  const pos = area.selectionStart;
  const selected = area.value.slice(pos, area.selectionEnd);
  area.setRangeText(start + (selected || fallback) + end, pos, area.selectionEnd, 'end');
  if (!selected && fallback) area.setSelectionRange(pos + start.length, pos + start.length + fallback.length);
  area.dispatchEvent(new Event('input'));
  area.focus();
}
function linkDialog(w, area, typed = false) {
  const start = area.selectionStart,
    end = area.selectionEnd;
  const candidates = w.notes.filter((n) => n.key !== w.selected?.key);
  const d = explain(
    'Relier une note',
    '<label class="nv-field"><input type="search" autofocus placeholder="Chercher une note…" aria-label="Chercher une note à relier"></label><div class="nv-choices"></div>',
  );
  const search = $('input', d);
  function paint() {
    const items = candidates.filter((n) => n.title.toLowerCase().includes(search.value.toLowerCase()));
    $('.nv-choices', d).innerHTML =
      items
        .map(
          (n, i) =>
            '<button type="button" class="nv-result" data-i="' +
            i +
            '"><span>' +
            esc(n.title) +
            '<small>' +
            esc([w.folders[n.id], n.folder].filter(Boolean).join(' / ')) +
            '</small></span></button>',
        )
        .join('') || '<p>Aucune note correspondante. Tu peux aussi saisir toi-même le titre entre crochets.</p>';
    $('.nv-choices', d).onclick = (e) => {
      const btn = e.target.closest('[data-i]');
      if (!btn) return;
      const n = items[Number(btn.dataset.i)];
      const target =
        n.id === w.id && w.index.resolve(n.title, w.id, w.prefs.file) === n
          ? n.title
          : w.folders[n.id] + '/' + n.file.slice(0, -3) + '|' + n.title;
      d.close();
      area.setRangeText((typed ? '' : '[[') + target + ']]', start, end, 'end');
      area.dispatchEvent(new Event('input'));
      area.focus();
    };
  }
  search.oninput = paint;
  search.onkeydown = (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      $('.nv-result', d)?.click();
    }
  };
  paint();
}
export function warnConflict() {
  const alert = $('.nv-conflict');
  if (!alert) return;
  alert.hidden = false;
  $('[data-do="n-save"]').disabled = true;
}
export async function saveCurrent(w, current, raw) {
  try {
    await api.obsidianWrite(current.id, {
      action: 'enregistrer',
      file: current.file,
      version: current.version,
      text: raw,
    });
  } catch (e) {
    if (e.status === 409 || e.status === 404) warnConflict();
    throw e;
  }
  stash(w, current.id, current.file, null);
  await w.refresh();
  if (w.selected?.key === current.key && w.view !== 'projects') await w.paint();
  w.notice('Note enregistrée. La version précédente est disponible dans l’historique.');
}
export async function editorAction(w, key) {
  const area = $('.nv-editor');
  const current = w.current;
  const { id, file, title } = current;
  const draft = w.draftFor(file, id);
  const now = draft && splitBody(draft.original);
  switch (key) {
    case 'n-edit':
      stash(w, id, file, {
        original: current.text,
        version: current.version,
        body: splitBody(current.text).body,
      });
      return w.paint();
    case 'n-save': {
      if (!area.value.trim()) throw Error('Écris quelque chose avant d’enregistrer.');
      const body =
        /\r\n/.test(draft.original) && !/(?<!\r)\n/.test(draft.original)
          ? area.value.replaceAll('\n', '\r\n')
          : area.value;
      const text = now.prefix + body + now.suffix;
      area.readOnly = true;
      try {
        await saveCurrent(w, { ...current, version: draft.version }, text);
      } finally {
        area.readOnly = false;
        if ($('.nv-conflict') && !$('.nv-conflict').hidden) setTimeout(warnConflict, 0);
      }
      return;
    }
    case 'n-cancel': {
      const cancel = async () => {
        stash(w, id, file, null);
        await w.refresh();
        await w.paint();
      };
      if (draft.body === now.body) return cancel();
      return dialog(
        'Abandonner ce brouillon',
        '<p>Tu retrouveras la version enregistrée sur le disque.</p>',
        'Abandonner le brouillon',
        cancel,
      );
    }
    case 'n-history': {
      const { versions } = await api.obsidianNotes(id, { versions: file });
      const d = explain(
        'Versions avant enregistrement',
        '<p>Les 80 dernières sauvegardes faites par NEXUS sont proposées ici. Les modifications réalisées dans Obsidian ne sont pas suivies en continu.</p><div class="nv-choices">' +
          (versions
            .map(
              (v, i) =>
                '<button type="button" class="nv-result" data-v="' +
                i +
                '">Avant le ' +
                dt(+v.slice(0, 13)) +
                '</button>',
            )
            .join('') || '<p>Aucune version antérieure pour le moment.</p>') +
          '</div>',
      );
      $('.nv-choices', d).onclick = async (e) => {
        const btn = e.target.closest('[data-v]');
        if (!btn) return;
        try {
          const { text } = await api.obsidianNotes(id, { versions: file, v: versions[+btn.dataset.v] });
          dialog(
            'Ancienne version',
            '<p>Tu peux la reprendre dans un brouillon et la relire avant d’enregistrer.</p><pre>' +
              esc(splitBody(text).body) +
              '</pre>',
            'Reprendre dans l’éditeur',
            async () => {
              if (w.draftFor(file, id))
                throw Error('Termine le brouillon en cours avant de reprendre une autre version.');
              d.close();
              stash(w, id, file, {
                version: current.version,
                original: current.text,
                body: splitBody(text).body,
              });
              await w.paint();
            },
          );
        } catch (e) {
          w.handle(e);
        }
      };
      return;
    }
    case 'n-bold':
      return insert(area, '**', '**', 'texte');
    case 'n-heading':
      return insert(area, '\n## ', '', 'Titre');
    case 'n-todo':
      return insert(area, '\n- [ ] ', '', 'À faire');
    case 'n-link':
      return linkDialog(w, area);
    case 'n-copydraft':
      return newNote(w.ctx, id, { title: title + ' (copie)', text: draft.body });
    case 'n-compare': {
      const actual = await api.obsidianNotes(id, { note: file }).catch((e) => {
        if (e.status === 404) return { text: '', version: '' };
        throw e;
      });
      const delta = draftDiff(splitBody(actual.text).body, draft.body);
      if (actual.version !== draft.version) warnConflict();
      return explain(
        'Comparer avec le disque',
        !delta.added.length && !delta.removed.length
          ? '<p>Le texte est identique.</p>'
          : `<p>Passage modifié à partir de la ligne ${delta.line}</p><strong>Sur le disque</strong><pre class="nv-removed">${esc(delta.removed.join('\n') || 'Aucune ligne')}</pre>
        <strong>Ton brouillon</strong><pre class="nv-added">${esc(delta.added.join('\n') || 'Aucune ligne')}</pre>`,
      );
    }
  }
}
