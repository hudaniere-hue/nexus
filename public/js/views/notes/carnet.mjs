import { $, $$, icon, button, esc, dt, set, selectText, explain, dialog } from './ui.mjs';
import { noteKey, withoutSourceLink } from '../../coffre.mjs';
import { bindNoteSearch } from './recherche.mjs';
import { api } from '../../api.mjs';
import { noteBody } from '../../obsidian-format.mjs';
import { parseRichMarkdown } from '../../apercu-render.mjs';
import { graphView, relations } from './carte.mjs';
import { editPage, editorAction, saveCurrent, warnConflict, updateEditWarning } from './edition.mjs';
import { referenceChoice, invalidate, nativeGuide } from './dialogues.mjs';

function accessTag(n) {
  if (n.unavailable) return 'Copie partagée indisponible';
  if (n.managed) return 'Fiche IA · partagée';
  if (n.linked) return 'Version approuvée';
  return n.revision ? 'Référence à revoir' : 'Non partagée';
}
const accessType = (n) => (n.managed ? 'managed' : n.linked ? 'shared' : n.revision ? 'stale' : 'private');
export const resultHTML = (
  w,
  n,
  attr = '',
) => `<button type="button" data-access="${accessType(n)}" title="${esc(accessTag(n))}" class="nv-result ${w.selected?.key === n.key ? 'picked' : ''}" ${attr}>
  ${icon(w.draftFor(n.file, n.id) ? 'pen' : n.managed ? 'memory' : n.linked ? 'shield' : n.revision ? 'stale' : 'note')}<span>${esc(n.title)}
  <small>${esc([w.folders[n.id], n.folder].filter(Boolean).join(' / '))} · ${esc(n.summary || 'Note vide')}</small></span></button>`;

function explorer(w, root) {
  root.innerHTML = `<div class="nv-row"><strong>Notes</strong><div class="nv-spacer"></div>${button('refresh', 'refresh', '', 'Actualiser le coffre')}${button('new', 'newNote', '', 'Nouvelle note', 'nv-primary')}</div>
    <label class="nv-field">${icon('search')}<input type="search" aria-label="Rechercher dans les notes" placeholder="Titre ou contenu…" value="${esc(w.filter || '')}"></label>
    <select aria-label="Filtrer les notes"><option value="">Ce projet</option><option value="all">Tous les projets</option><option value="references">Références IA</option><option value="managed">Fiches gérées par les IA</option>
    ${[...new Set(w.local.map((n) => n.folder).filter(Boolean))]
      .sort()
      .map((v) => '<option value="/' + esc(v) + '">Dossier · ' + esc(v) + '</option>')
      .join('')}
    ${[...new Set(w.local.flatMap((n) => n.tags))]
      .sort()
      .map((v) => '<option value="#' + esc(v) + '">#' + esc(v) + '</option>')
      .join('')}</select>
    <div class="nv-notes-list"></div><div class="nv-row">${button('references', 'shield', 'Références IA')}<div class="nv-spacer"></div>${button('n-map', 'graph', '', 'Explorer les liens')}</div>`;
  $('select', root).value = w.kind || '';
  const filter = $('input', root);
  const scope = $('select', root);
  const list = $('.nv-notes-list', root);
  bindNoteSearch(filter, scope, list, {
    remember(value) {
      w.filter = value;
      w.kind = scope.value;
    },
    async read(value) {
      const kind = scope.value;
      const ids = kind === 'all' ? w.projects.map((p) => p.id) : [w.id];
      let entries = w.notes.filter((n) => ids.includes(n.id));
      if (value.trim() || kind === 'all') {
        const found = await Promise.all(ids.map(async (id) => {
          const { notes } = await api.obsidianNotes(id, { q: value });
          return notes.map((n) => ({ ...n, id, key: noteKey(id, n.file) }));
        }));
        entries = found.flat();
      }
      return entries.filter((n) => {
        if (kind === 'references') return n.revision;
        if (kind === 'managed') return n.managed;
        if (kind.startsWith('/')) return n.folder === kind.slice(1);
        if (kind.startsWith('#')) return n.tags.includes(kind.slice(1));
        return true;
      });
    },
    render(items) {
      list.innerHTML = items.map((n) => resultHTML(w, n, 'data-do="n-visit" data-id="' + esc(n.id) + '" data-file="' + esc(n.file) + '"'))
        .join('') || '<p class="nv-hint">Aucune note pour ce filtre.</p>';
    },
    onError: (e) => w.handle(e),
  });
}
function tabs(w, n) {
  if (n && !w.tabs.some((t) => t.id === n.id && t.file === n.file)) {
    w.tabs.push({ id: n.id, file: n.file });
    if (w.tabs.length > 12) {
      const i = w.tabs.findIndex((t) => !w.draftFor(t.file, t.id) && t.file !== n.file);
      if (i >= 0) w.tabs.splice(i, 1);
    }
    set('tabs', w.tabs);
  }
  return `<nav class="nv-tabs" aria-label="Notes ouvertes">${w.tabs
    .map(
      (t, i) => `<div class="nv-tab ${t.id === n?.id && t.file === n?.file ? 'active' : ''}">
  <button type="button" data-do="n-visit" data-id="${esc(t.id)}" data-file="${esc(t.file)}" title="${esc(t.file)}">${icon(w.draftFor(t.file, t.id) ? 'pen' : 'note')}<span>${esc(t.file.split('/').at(-1).slice(0, -3))}</span></button>
  <button type="button" title="Fermer cet onglet" data-do="n-close" data-idx="${i}">${icon('close')}</button></div>`,
    )
    .join('')}</nav>`;
}
function richNote(w, host, current) {
  // Remplacer les liens dans les nœuds texte uniquement, jamais par substitution dans le HTML.
  const source = withoutSourceLink(noteBody(current.text), current.source);
  host.innerHTML = parseRichMarkdown(source.replace(/```(mermaid|chartjs|chart)/g, '```text')).html;
  // Rien n’est chargé à la lecture. Afficher la destination complète avant de quitter NEXUS.
  for (const a of $$('a', host)) {
    let url;
    try {
      url = new URL(a.getAttribute('href'));
    } catch {}
    if (!url || !['https:', 'http:'].includes(url.protocol) || url.username || url.password) {
      a.replaceWith(document.createTextNode(a.textContent));
      continue;
    }
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'nv-wiki nc-web';
    b.title = url.href;
    b.textContent = a.textContent + ' ↗';
    b.onclick = () =>
      explain(
        'Lien externe',
        '<p>Ce lien ouvre un autre site.</p><pre>' +
          esc(url.href) +
          '</pre><a target="_blank" rel="noopener noreferrer" referrerpolicy="no-referrer" class="nv-btn nv-primary" href="' +
          esc(url.href) +
          '">Ouvrir ' +
          esc(url.host) +
          '</a>',
      );
    a.replaceWith(b);
  }
  const walker = document.createTreeWalker(host, NodeFilter.SHOW_TEXT),
    candidates = [];
  while (walker.nextNode())
    if (walker.currentNode.data.includes('[[') && !walker.currentNode.parentElement.closest('code,pre,button,a'))
      candidates.push(walker.currentNode);
  for (const node of candidates) {
    const text = node.data;
    const parts = document.createDocumentFragment();
    let pos = 0;
    for (const m of text.matchAll(/(?<!!)\[\[([^\]\n]{1,250})\]\]/g)) {
      const attached = m[1].match(
        /^([^/]+)\/Fichiers\/([a-f0-9]{64}\.(?:html|svg|markdown|text|code)\.txt)(?:\|(.+))?$/,
      );
      if (attached && attached[1] === w.folders[current.id]) {
        parts.append(text.slice(pos, m.index));
        const source = document.createElement('a');
        source.textContent = attached[3] || 'Lire la source en texte';
        source.href = '/api/notes/media/' + encodeURIComponent(current.id) + '/' + attached[2];
        source.target = '_blank';
        source.rel = 'noopener noreferrer';
        source.className = 'nv-wiki nc-source';
        parts.append(source);
        pos = m.index + m[0].length;
        continue;
      }
      const target = w.index.resolve(m[1], current.id, current.file);
      if (!target) continue;
      parts.append(text.slice(pos, m.index));
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'nv-wiki';
      b.dataset.do = 'n-visit';
      b.dataset.id = target.id;
      b.dataset.file = target.file;
      b.textContent = m[1].split('|')[1] || target.title;
      b.title = w.folders[target.id] + ' / ' + target.title;
      parts.append(b);
      pos = m.index + m[0].length;
    }
    parts.append(text.slice(pos));
    node.replaceWith(parts);
  }
  // Seules les pièces jointes de ce projet, validées par le serveur, sont affichées.
  const attach = document.createTreeWalker(host, NodeFilter.SHOW_TEXT),
    chunks = [];
  while (attach.nextNode())
    if (attach.currentNode.data.includes('![[') && !attach.currentNode.parentElement.closest('code,pre,button,a'))
      chunks.push(attach.currentNode);
  for (const node of chunks) {
    const text = node.data,
      parts = document.createDocumentFragment();
    let pos = 0;
    for (const m of text.matchAll(/!\[\[([^/\]\n]+)\/Fichiers\/([a-f0-9]{64}\.(?:png|jpg|webp|gif))\]\]/g)) {
      if (m[1] !== w.folders[current.id]) continue;
      parts.append(text.slice(pos, m.index));
      const img = document.createElement('img');
      img.className = 'nc-figure';
      img.loading = 'lazy';
      img.src = '/api/notes/media/' + encodeURIComponent(current.id) + '/' + m[2];
      img.alt = 'Image conservée avec la note ' + current.title;
      img.onerror = () => img.replaceWith('Pièce jointe absente ou modifiée.');
      parts.append(img);
      pos = m.index + m[0].length;
    }
    parts.append(text.slice(pos));
    node.replaceWith(parts);
  }
  $$('.ap-task-box', host).forEach((el, i) => {
    const done = el.classList.contains('done');
    const box = document.createElement('input');
    box.type = 'checkbox';
    box.checked = done;
    box.setAttribute('aria-label', el.nextElementSibling?.textContent || 'Tâche');
    box.onchange = async () => {
      try {
        box.disabled = true;
        let j = -1,
          code = false;
        const text = current.text
          .split('\n')
          .map((l) => {
            if (/^\s*```/.test(l)) code = !code;
            if (code) return l;
            return l.replace(/^(\s*[-+*]\s+\[)[ xX](\])/, (m, a, b) =>
              ++j === i ? a + (box.checked ? 'x' : ' ') + b : m,
            );
          })
          .join('\n');
        if (text === current.text) throw Error('Modifie cette tâche dans l’éditeur.');
        if (current.linked) {
          box.checked = done;
          box.disabled = false;
          return dialog(
            'Modifier cette tâche',
            '<p>La coche sera enregistrée dans ta note. Les IA garderont la version déjà partagée.' +
              (current.managed ? ' Elles ne pourront plus compléter la fiche automatiquement.' : '') +
              '</p>',
            'Enregistrer la coche',
            () => saveCurrent(w, current, text),
          );
        }
        await saveCurrent(w, current, text);
      } catch (e) {
        box.checked = done;
        box.disabled = false;
        w.handle(e);
      }
    };
    el.replaceWith(box);
  });
  $$('.copy-code-btn', host).forEach(
    (b) =>
      (b.onclick = async () => {
        try {
          await navigator.clipboard.writeText(b.closest('.code-block-wrap').querySelector('code').textContent);
          w.notice('Texte copié.');
        } catch (e) {
          w.handle(e);
        }
      }),
  );
}
export async function renderNotebook(w, root, map) {
  w.priorList = w.inventory;
  root.classList.add('nv-book');
  if (w.full) root.classList.add('all');
  const id = w.id,
    file = w.prefs.file;
  const draft = w.draftFor(file, id);
  const current =
    w.selected ||
    (draft || file ? { id, file, key: noteKey(id, file), title: file.slice(0, -3), links: [], tags: [] } : null);
  root.innerHTML =
    (w.full ? '<aside class="nv-explorer"></aside>' : '') +
    `<div class="nv-paper">
    <div class="nv-note-bar">${w.full ? button('search', 'search', '', 'Chercher une note', 'nv-narrow') : button('search', 'search', 'Toutes les notes')}
    ${w.full ? tabs(w, current) : button('new', 'newNote', '', 'Nouvelle note')}<div class="nv-spacer"></div>
    ${w.full ? button('new', 'newNote', '', 'Nouvelle note', 'nv-narrow') : button('n-full', 'expand', '', 'Ouvrir dans l’espace Obsidian')}
    ${w.full ? button('references', 'shield', '', 'Références IA', 'nv-narrow') + button(map ? 'n-page' : 'n-map', map ? 'book' : 'graph', map ? 'Lecture' : 'Carte', 'Changer de vue', 'nv-wide-btn') : ''}</div>
    <div class="nv-book-slot"></div></div>`;
  if (w.full) explorer(w, $('.nv-explorer', root));
  const active = $('.nv-tab.active', root);
  if (active)
    active.parentElement.scrollLeft = Math.max(0, active.offsetLeft - active.parentElement.offsetLeft - 30);
  const slot = $('.nv-book-slot', root);
  if (!current || (w.issue && !draft)) {
    slot.innerHTML = `<div class="nv-empty"><strong>${w.issue ? 'Coffre inaccessible' : 'Choisis une note'}</strong>
      <p>${esc(w.issue || 'Ouvre une note ou commence à écrire. Relie deux notes en tapant [[ dans l’éditeur.')}</p>${button(w.issue ? 'refresh' : 'new', w.issue ? 'refresh' : 'plus', w.issue ? 'Réessayer' : 'Nouvelle note')}</div>`;
    return;
  }
  let raw;
  try {
    raw = await api.obsidianNotes(id, { note: current.file });
  } catch (e) {
    if (!slot.isConnected) return;
    if (!draft) {
      slot.innerHTML = `<div class="nv-empty"><strong>Note déplacée ou inaccessible</strong><p>${esc(e.message)}</p>${button('refresh', 'refresh', 'Actualiser')}${button('search', 'search', 'Retrouver une note')}</div>`;
      return;
    }
    raw = { ...current, version: '', text: '', uri: '' };
  }
  if (!slot.isConnected || id !== w.id || w.prefs.file !== file) return;
  const n = (w.current = { ...current, ...raw, id, key: noteKey(id, file) });
  if (map) {
    graphView(w, n, slot);
    return;
  }
  const tag = accessTag(n);
  slot.innerHTML = `<div class="nv-note-top">
      <div class="nv-sub"><span>${esc([w.folders[id], n.folder].filter(Boolean).join(' / '))}</span> · <strong class="nc-access" data-access="${accessType(n)}">${esc(tag)}</strong>${n.modified ? ' · ' + dt(n.modified) : ''}</div>
      <h2>${esc(n.title)}</h2>
      ${w.skipped ? '<small>' + w.skipped + ' note(s) non lisible(s) ou hors limites.</small>' : ''}
    </div>
    <div class="nv-edit-zone"></div>`;
  const zone = $('.nv-edit-zone', root);
  if (draft) {
    editPage(w, zone, n, draft);
    return;
  }
  zone.innerHTML = `<div class="nv-note-tools">
      ${button('n-edit', 'pen', 'Modifier', 'Modifier la note', 'nv-primary')}
      <a class="nv-btn" id="nv-open-one" href="${esc(n.uri)}" title="Ouvrir cette note dans Obsidian" aria-label="Ouvrir cette note dans Obsidian">${icon('crystal')}<span>Obsidian</span>${icon('external')}</a>
      ${button('n-to-t3', 'messages', 'Vers T3', 'Préparer un brouillon avec le passage sélectionné ou la note')}
      <div class="nv-spacer"></div>${button('n-more', 'more', '', 'Autres actions de la note')}</div>
    ${n.revision && !n.linked ? '<div class="nv-note-foot"><span>' + (n.unavailable ? 'Copie partagée indisponible.' : 'Les IA ont encore l’ancienne version.') + '</span>' + button('n-ref', 'shield', 'Revoir le partage') + '</div>' : ''}
    <div class="nv-page-scroll"><article class="nv-article nv-prose md-body"></article>
    ${n.source ? button('n-source', 'file', 'Revoir le livrable' + (n.sourceRevision ? ' · révision ' + n.sourceRevision : '')) : ''}

    ${relations(w, n)}</div>`;
  const article = $('.nv-article', zone);
  richNote(w, article, n);
  $$('[data-do="n-to-t3"],[data-do="n-more"]', zone).forEach((b) => (b.onmousedown = (e) => e.preventDefault()));
  $('.nv-page-scroll', slot).scrollTop = w.scroll[w.currentKey] || 0;
}
export async function updateVisibleNote(w) {
  if (w.view === 'projects' || (!w.full && !w.open)) return;
  const selected = w.selected;
  if (w.isEditing()) {
    if (w.draftFor(w.prefs.file)?.version !== selected?.version) warnConflict();
    // Changer les badges sans remplacer le textarea, le curseur ni le brouillon.
    const mode = $('.nc-tools .nc-mode span:not(.nv-i)');
    if (mode) mode.textContent = 'Mémoire · ' + w.modeLabel;
    const tag = $('.nv-note-top .nc-access');
    if (selected && tag) {
      tag.dataset.access = accessType(selected);
      tag.textContent = accessTag(selected);
      updateEditWarning(selected);
    }
    if (w.priorList !== w.inventory) {
      const panel = $('.nv-explorer');
      if (panel) explorer(w, panel);
      w.priorList = w.inventory;
    }
    return;
  }
  if (w.current?.version !== selected?.version || w.issue || w.priorList !== w.inventory) await w.paint();
}
export async function noteAction(w, key, btn) {
  const n = w.current;
  switch (key) {
    case 'n-visit':
      return w.openNote(btn.dataset.file, btn.dataset.id, { map: !!btn.dataset.map });
    case 'n-full':
      return w.openNote(w.prefs.file, w.id, { full: true });
    case 'n-map':
      return w.openNote(w.prefs.file, w.id, { map: true });
    case 'n-page':
      return w.openNote(w.prefs.file);
    case 'n-close': {
      const i = +btn.dataset.idx;
      const item = w.tabs[i];
      if (!item) return;
      if (w.draftFor(item.file, item.id))
        throw Error('Enregistre ou annule le brouillon avant de fermer cet onglet.');
      w.tabs.splice(i, 1);
      set('tabs', w.tabs);
      if (w.id === item.id && item.file === w.prefs.file) {
        const next = w.tabs[i - 1] || w.tabs[0];
        if (next) return w.openNote(next.file, next.id);
        w.prefs.file = '';
      }
      return w.paint();
    }
    case 'n-source':
      return w.showReport(n.source);
    case 'n-ref':
      return referenceChoice(w, n, n.linked);
    case 'n-to-t3': {
      const selection = selectText($('.nv-article'));
      const content = selection || noteBody(n.text);
      // Le tiroir NEXUS est le seul lieu de relecture et reste modifiable.
      await w.compose('Depuis « ' + n.title + ' »\n\n' + content, n.id);
      return;
    }
    case 'n-journal': {
      const excerpt = btn?.excerpt || selectText($('.nv-article'));
      const text =
        (excerpt || n.summary || n.title).slice(0, 1200) +
        '\n\nNote · ' +
        n.title +
        ' — ' +
        location.origin +
        '/#/connaissances/' +
        n.id +
        '/' +
        encodeURIComponent(n.file);
      const d = dialog(
        'Consigner dans le journal',
        `<p>Projet « ${esc(w.story.name)} ». Garde une trace de l’étape effectuée. L’état et la note restent inchangés.</p>
        <label>Entrée à relire<textarea required maxlength="2000">${esc(text)}</textarea></label>`,
        'Ajouter au journal',
        async (box) => {
          await api.addProjectJournal(n.id, {
            text: $('textarea', box).value.trim(),
            author: 'Depuis les notes',
          });
          await invalidate(w, n.id);
          w.notice('Étape ajoutée au journal de ce projet.');
        },
      );
      $('textarea', d).focus();
      return;
    }
    case 'n-more': {
      const excerpt = selectText($('.nv-article'));
      const d = explain(
        'Actions de la note',
        `<div class="nv-choices">
        <button type="button" class="nv-result" data-note="n-ref">${icon('shield')} ${n.linked ? 'Retirer le partage' : n.revision ? 'Revoir le partage' : 'Partager une version'}</button>
        <button type="button" class="nv-result" data-note="n-journal">${icon('note')} Consigner au journal</button>
        <button type="button" class="nv-result" data-note="n-history">${icon('clock')} Historique des versions</button>
        <button type="button" class="nv-result" id="nv-native">${icon('crystal')} Retrouver ou configurer le coffre</button>
        <button type="button" class="nv-result" id="nv-raw">${icon('terminal')} Markdown complet</button>
        <button type="button" class="nv-result" id="nv-linkcopy">${icon('link')} Copier le lien NEXUS</button>
        </div>`,
      );
      $$('[data-note]', d).forEach(
        (b) =>
          (b.onclick = async () => {
            d.close();
            try {
              if (w.current?.key !== n.key) throw Error('La note affichée a changé. Rouvre son menu.');
              await noteAction(w, b.dataset.note, { excerpt });
            } catch (e) {
              w.handle(e);
            }
          }),
      );
      $('#nv-native', d).onclick = () => {
        d.close();
        nativeGuide(w);
      };
      $('#nv-raw', d).onclick = () => {
        d.close();
        explain(n.title, '<pre>' + esc(n.text) + '</pre>');
      };
      $('#nv-linkcopy', d).onclick = async () => {
        try {
          await navigator.clipboard.writeText(
            location.origin + '/#/connaissances/' + n.id + '/' + encodeURIComponent(n.file),
          );
          d.close();
          w.notice('Lien copié.');
        } catch (e) {
          w.handle(e);
        }
      };
      return;
    }
    default:
      return editorAction(w, key);
  }
}
