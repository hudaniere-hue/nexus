import { $, icon, button, esc } from './ui.mjs';
import { neighbours } from '../../coffre.mjs';

export const linkButton = (note, map = false) =>
  `<button type="button" class="nv-link-card" data-do="n-visit" data-id="${esc(note.id)}" data-file="${esc(note.file)}" ${map ? 'data-map="1"' : ''}>${icon('note')}<span>${esc(note.title)}</span>${icon('arrow')}</button>`;

export function relations(w, n) {
  const graph = neighbours(n, w.folders, w.notes);
  const links = (title, items) =>
    `<h4>${title}<span>${items.length}</span></h4>${items.map((item) => linkButton(item)).join('') || '<p class="nv-hint">Aucune pour le moment.</p>'}`;
  return `<aside class="nv-related"><div class="nv-row"><strong>Liens de la note</strong><div class="nv-spacer"></div>${button('n-map', 'graph', '', 'Voir sur la carte')}</div>
    ${links('Notes citées', graph.outbound)}
    ${links('Notes qui la citent', graph.inbound)}
    ${graph.missing.length ? '<h4>Liens à créer</h4>' + graph.missing.map((l) => '<span class="nv-hint">' + esc(l) + '</span>').join('') : ''}
    ${n.tags?.length ? '<h4>Étiquettes</h4><div class="nv-tags">' + n.tags.map((l) => '<span>#' + esc(l) + '</span>').join('') + '</div>' : ''}
    <p class="nv-hint">Écris [[ dans une note pour la relier à une autre.</p></aside>`;
}

// Une carte centrée sur la note. Les lignes montrent les liens réels, la couleur distingue le second projet.
export function graphView(w, n, host) {
  const graph = neighbours(n, w.folders, w.notes);
  const items = [...new Set([...graph.outbound, ...graph.inbound])];
  host.innerHTML = `<div class="nv-map-view">
    <div class="nv-row"><div><h2>Carte locale</h2><p>Choisis une note pour explorer ses liens.</p></div><div class="nv-spacer"></div>${w.full ? '' : button('n-page', 'book', 'Lire la note')}</div>
    <div class="nv-map-key"><span>${esc(w.story.name)}</span><span>Autre projet</span></div>
    <div class="nv-map"></div>
    <div class="nv-map-bottom">${items.length ? 'La note du centre cite ' + graph.outbound.length + ' note' + (graph.outbound.length > 1 ? 's' : '') + '. ' + graph.inbound.length + ' note' + (graph.inbound.length !== 1 ? 's la citent.' : ' la cite.') : 'Cette note n’a pas encore de lien. Écris [[ en mode édition pour en ajouter un.'}</div>
    ${
      items.length > 8
        ? '<div class="nv-more-links">' +
          items
            .slice(8)
            .map((x) => linkButton(x, true))
            .join('') +
          '</div>'
        : ''
    }</div>`;
  const canvas = $('.nv-map', host);
  const visible = items.slice(0, 8);
  // Sur un petit écran deux titres longs ne tiennent pas sur un même arc.
  // Positionner chaque voisin dans un emplacement distinct autour de la note.
  const layout = [
    [],
    [[50, 16]],
    [
      [50, 16],
      [50, 84],
    ],
    [
      [50, 16],
      [84, 82],
      [16, 82],
    ],
    [
      [50, 16],
      [84, 50],
      [50, 84],
      [16, 50],
    ],
    [
      [50, 16],
      [84, 50],
      [73, 84],
      [27, 84],
      [16, 50],
    ],
    [
      [27, 16],
      [73, 16],
      [84, 50],
      [73, 84],
      [27, 84],
      [16, 50],
    ],
    [
      [16, 16],
      [50, 16],
      [84, 16],
      [84, 50],
      [73, 84],
      [27, 84],
      [16, 50],
    ],
    [
      [16, 16],
      [50, 16],
      [84, 16],
      [84, 50],
      [84, 84],
      [50, 84],
      [16, 84],
      [16, 50],
    ],
  ][visible.length];
  const targets = visible.map((note, i) => ({ x: layout[i][0], y: layout[i][1], note }));
  const buttonAt = (item, pos, center) =>
    `<button type="button" class="nv-node ${center ? 'center' : item.id === w.id ? 'local' : 'other'}" title="${esc((w.folders[item.id] || '') + ' / ' + item.title)}" aria-label="${esc(item.title + ' · ' + w.folders[item.id])}" style="left:${pos.x}%;top:${pos.y}%" data-do="${center ? 'n-page' : 'n-visit'}" data-map="1" data-id="${esc(item.id)}" data-file="${esc(item.file)}">${icon(center ? 'crystal' : item.managed ? 'shield' : 'note')}<span>${esc(item.title)}</span></button>`;
  canvas.innerHTML = `<svg viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true">${targets.map(({ x, y, note }) => `<path d="M 50 50 L ${x} ${y}" class="${note.id === w.id ? 'local' : 'other'}" vector-effect="non-scaling-stroke"/>`).join('')}</svg>
    ${buttonAt(n, { x: 50, y: 50 }, true)}${targets.map((t) => buttonAt(t.note, t, false)).join('')}`;
}
