import { api } from '../../api.mjs';
import { connected } from '../obsidian.mjs';
import { $, $$, dialog, esc } from './ui.mjs';

const fields = [
  ['decision', 'Décision', 'Quel choix retiens-tu ?'],
  ['options', 'Options envisagées', 'Quelles autres possibilités as-tu étudiées ?'],
  ['raisons', 'Raisons', 'Quels critères ou essais ont guidé le choix ?'],
  ['consequences', 'Conséquences', 'Qu’est-ce qui change ? Que reste-t-il à vérifier ?'],
  ['source', 'Source', 'Précise le passage ou le contexte utile.'],
];

export function decisionSheet(w, doc) {
  const id = doc?.projectId;
  if (!doc?.id || doc.format === 'lot' || doc.lotId)
    return w.notice('Sélectionne un livrable individuel pour préparer une décision.', true);
  if (!id) return w.notice('Classe d’abord ce livrable dans un projet relié à Obsidian.', true);
  if (!connected(w.ctx, id))
    return w.notice('Ce projet n’est pas relié à Obsidian. Ouvre Projets puis « Relier à Obsidian ».', true);
  const active = () => !w.inPanel || (w.doc?.id === doc.id && w.doc.majLe === doc.majLe &&
    w.doc.projectId === id && (!w.panelId || w.panelId === id));
  if (!active()) return w.notice('Vérifie le livrable sélectionné et son projet avant de continuer.', true);
  const source = doc.titre + ' · révision ' + (doc.revision || 1);
  const title = ('Décision · ' + doc.titre).replace(/[\\/:*?"<>|#^[\]\x00-\x1f]/g, ' ')
    .replace(/%%/g, ' ').replace(/\s+/g, ' ').slice(0, 110).replace(/[\s.]+$/, '');
  const d = dialog(
    'Fiche de décision',
    `<p class="ob-location">${esc(w.folders[id])} / ${esc(source)}</p>
    <p>Cette note restera privée, quel que soit le mode de mémoire. À l’enregistrement, NEXUS épinglera cette révision et ajoutera son lien.</p>
    ${doc.notes?.length ? `<details class="nc-decisions"><summary>Consulter les annotations · ${doc.notes.length}</summary>${doc.notes.map((n) =>
      `<article class="nv-mark">${n.extrait ? '<blockquote>' + esc(n.extrait) + '</blockquote>' : ''}<p>${esc(n.texte)}</p></article>`,
    ).join('')}</details>` : ''}
    <label>Titre de la fiche<input type="text" name="title" value="${esc(title)}" maxlength="110" required></label>
    <div class="nc-decision-fields">${fields.map(([name, label, hint]) =>
      `<label>${label}<textarea name="${name}" rows="2" placeholder="${esc(hint)}" ${name === 'decision' ? 'required autofocus' : ''}>${name === 'source' ? esc(source) : ''}</textarea></label>`,
    ).join('')}</div>
    <small>Seuls les champs ci-dessus et le lien vers la révision seront conservés. Les annotations restent dans Livrables.</small>`,
    'Créer la note privée',
    async (box) => {
      if (!active() || !connected(w.ctx, id)) throw Error('La sélection ou le projet a changé. Vérifie la source.');
      const inputs = $('form', box).elements;
      const values = Object.fromEntries(fields.map(([key]) => [key, inputs.namedItem(key).value]));
      const response = await api.workshop('fiche-decision', {
        id: doc.id, projectId: id, version: doc.majLe, title: inputs.namedItem('title').value, fields: values,
      });
      w.notice(response.existing ? 'Cette fiche est déjà enregistrée.' : 'Fiche de décision créée sans partage.');
      await w.openNote(response.file, id, { full: !w.inPanel || !w.enabled });
    },
  );
  const dismiss = (e) => {
    e.preventDefault();
    if ($('[type=submit]', d).disabled) return;
    if ($$('input,textarea', d).every((f) => f.value === f.defaultValue)) return d.close();
    if ($('[data-discard]', d)) return;
    const warning = document.createElement('div');
    warning.dataset.discard = '';
    warning.className = 'ob-row';
    warning.innerHTML = '<strong>Abandonner la saisie ?</strong><button type="button" class="nv-btn">Continuer</button><button type="button" class="nv-btn">Abandonner</button>';
    const [keep, discard] = $$('button', warning);
    keep.onclick = () => warning.remove();
    discard.onclick = () => d.close();
    $('.ob-confirm', d).before(warning);
    keep.focus();
  };
  d.addEventListener('cancel', dismiss);
  for (const b of $$('[data-cancel]', d)) b.onclick = dismiss;
  d.addEventListener('input', () => $('[data-discard]', d)?.remove());
  return d;
}

// Un dessin SVG autonome et simple peut être figé en PNG dans le navigateur.
// Ni page HTML, ni script, ni ressource externe, ni contenu du cadre de l'Atelier.
export async function staticPreview(svg) {
  if (!svg || svg.length > 300000 || /<!|<\?[^x]|<\?xml-|\\|url\s*\(|@/i.test(svg)) return '';
  let url;
  try {
    const root = new DOMParser().parseFromString(svg, 'image/svg+xml').documentElement;
    if (root.localName !== 'svg' || root.namespaceURI !== 'http://www.w3.org/2000/svg') return '';
    const nodes = [root, ...root.querySelectorAll('*')];
    if (nodes.length > 1500) return '';
    for (const n of nodes) {
      if (n.namespaceURI !== root.namespaceURI ||
          !/^(?:svg|g|path|circle|ellipse|line|polyline|polygon|rect|text|tspan|desc|title)$/.test(n.localName)) return '';
      for (const attr of n.attributes) {
        if (/^(?:on|style$|href$|base$|src$)/i.test(attr.localName) || /url\s*\(|\\|@/i.test(attr.value)) return '';
      }
    }
    const view = root.viewBox.baseVal;
    const width = view.width || parseFloat(root.getAttribute('width'));
    const height = view.height || parseFloat(root.getAttribute('height'));
    if (![width, height].every((v) => v > 0 && v <= 10000)) return '';
    if (!view.width) root.setAttribute('viewBox', '0 0 ' + width + ' ' + height);
    const scale = Math.min(1, 1280 / width, 960 / height);
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(width * scale));
    canvas.height = Math.max(1, Math.round(height * scale));
    root.setAttribute('width', String(canvas.width));
    root.setAttribute('height', String(canvas.height));
    const xml = new XMLSerializer().serializeToString(root);
    url = URL.createObjectURL(new Blob([xml], { type: 'image/svg+xml' }));
    const image = new Image();
    image.src = url;
    await image.decode();
    canvas.getContext('2d').drawImage(image, 0, 0);
    const data = canvas.toDataURL('image/png').split(',')[1];
    return data?.length <= 700000 ? data : '';
  } catch {
    return '';
  } finally {
    if (url) URL.revokeObjectURL(url);
  }
}
