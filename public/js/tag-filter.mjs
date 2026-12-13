import { escapeHtml } from './markdown.mjs';

/**
 * Filtre par étiquette (Missions : catégorie ; Projets : tag) et repères de machine des projets.
 * Pas de nouveau concept : on filtre sur les étiquettes existantes (ex. « Cours », « Jeu »).
 */

export function distinctLabels(items, key) {
  return [...new Set(items.map((it) => String(it[key] || '').trim()).filter(Boolean))]
    .sort((a, b) => a.localeCompare(b, 'fr'));
}

/** Rangée de boutons « Toutes » + une par étiquette. `selected` vide = toutes. */
export function tagFilterHtml(id, labels, selected) {
  if (labels.length < 2) return '';
  const btn = (value, text) => `<button type="button" data-tag-value="${escapeHtml(value)}" class="${(selected || '') === value ? 'active-cyan' : ''}">${escapeHtml(text)}</button>`;
  return `<div class="segmented" id="${escapeHtml(id)}" style="flex-wrap:wrap;margin-bottom:0.7rem" title="Filtrer par étiquette">
    ${btn('', 'Toutes')}${labels.map((l) => btn(l, l)).join('')}
  </div>`;
}

export function bindTagFilter(container, id, onChange) {
  container.querySelectorAll(`#${id} [data-tag-value]`).forEach((b) => {
    b.addEventListener('click', () => onChange(b.getAttribute('data-tag-value')));
  });
}

/** Machine d'un projet : 'local' (ce PC) si non précisée (anciens projets). */
export function projectNodeId(project) {
  return project?.nodeId || 'local';
}

export function nodeName(nodes, nodeId) {
  if (!nodeId || nodeId === 'local') return 'Ce PC';
  return nodes.find((n) => n.id === nodeId)?.name || nodeId;
}

/** Liste <option> des projets groupés par machine (valeur = id du projet). */
export function projectOptionsHtml(projects, nodes, selectedId) {
  const groups = new Map();
  for (const p of projects) {
    const key = projectNodeId(p);
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(p);
  }
  return [...groups.entries()].map(([nodeId, list]) => `
    <optgroup label="${escapeHtml(nodeName(nodes, nodeId))}">
      ${list.map((p) => `<option value="${escapeHtml(p.id)}" ${p.id === selectedId ? 'selected' : ''}>${escapeHtml(p.name)}</option>`).join('')}
    </optgroup>`).join('');
}
