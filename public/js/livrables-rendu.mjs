import { renderDocumentView } from './apercu-render.mjs';
import { diffLignes, diffMots, renduBorne } from './livrables-diff.mjs';
import { escapeHtml } from './markdown.mjs';
export { exporterLivrable } from './livrables-export.mjs';
export { activerZone, montrerZone } from './livrables-zones.mjs';

const comparaisons = new WeakMap();
let sequence = 0;

function entete(doc, cote) {
  const titre = escapeHtml(doc.titre || doc.nom || 'Sans titre');
  return `<div class="lr-titre"><strong>${cote} · V${escapeHtml(doc.revision ?? 1)}</strong><span title="${titre}">${titre}</span></div>`;
}

function cellule(cote, ligne, html, change) {
  if (!ligne) return '<div class="lr-vide" aria-hidden="true"></div>';
  const signe = cote === 'avant' ? '−' : '+';
  const action = cote === 'avant' ? 'supprimée' : 'ajoutée';
  return `<div class="lr-cellule lr-${cote}"><span class="lr-gouttiere">
    <span class="lr-lecteur">${cote}, ligne ${change ? action : ''} </span>${ligne.ligne}<b aria-hidden="true">${change ? signe : ''}</b></span>
    <code>${html || '<br>'}</code></div>`;
}

function ligneHtml({ avant, apres, change }, debut) {
  const [ancien, nouveau] = change
    ? diffMots(avant?.texte || '', apres?.texte || '')
    : [escapeHtml(avant.texte), escapeHtml(apres.texte)];
  return `<div class="lr-ligne${change ? ' lr-change' : ''}"${debut ? ' data-lr-ecart' : ''}>`
    + cellule('avant', avant, ancien, change) + cellule('apres', apres, nouveau, change) + '</div>';
}

function differences(corps, info, avant, apres, signal) {
  const { rows, avis, identique, ajouts, suppressions } = diffLignes(avant.contenu, apres.contenu);
  const fragments = [];
  const plis = [];
  for (let i = 0; i < rows.length;) {
    if (rows[i].change) {
      fragments.push(ligneHtml(rows[i], !rows[i - 1]?.change));
      i++;
      continue;
    }
    const debut = i;
    while (i < rows.length && !rows[i].change) i++;
    if (i - debut <= 12) {
      for (let n = debut; n < i; n++) fragments.push(ligneHtml(rows[n]));
      continue;
    }
    for (let n = debut; n < debut + 4; n++) fragments.push(ligneHtml(rows[n]));
    plis.push(rows.slice(debut + 4, i - 4));
    fragments.push(`<details class="lr-pli"><summary>${i - debut - 8} lignes inchangées</summary></details>`);
    for (let n = i - 4; n < i; n++) fragments.push(ligneHtml(rows[n]));
  }
  corps.innerHTML = `<div class="lr-texte" role="region" aria-label="Comparaison ligne par ligne" tabindex="0">${fragments.join('')}</div>`;
  corps.querySelectorAll('.lr-pli').forEach((pli, index) => {
    pli.addEventListener('toggle', () => {
      if (pli.open && pli.childElementCount === 1) {
        pli.insertAdjacentHTML('beforeend', plis[index].map(row => ligneHtml(row)).join(''));
      }
    }, { signal });
  });

  if (avis || identique) {
    info.textContent = avis || 'Les textes sont identiques.';
    return;
  }
  info.innerHTML = `<span class="lr-moins">− ${suppressions} suppression${suppressions > 1 ? 's' : ''}</span>
    <span class="lr-plus">+ ${ajouts} ajout${ajouts > 1 ? 's' : ''}</span>
    <div class="lr-navigation">
      <button type="button" class="ap-icon-btn" title="Écart précédent" aria-label="Écart précédent" data-sens="-1">↑</button>
      <output></output>
      <button type="button" class="ap-icon-btn" title="Écart suivant" aria-label="Écart suivant" data-sens="1">↓</button>
    </div>`;
  const ecarts = [...corps.querySelectorAll('[data-lr-ecart]')];
  const compteur = info.querySelector('output');
  compteur.textContent = `${ecarts.length} écart${ecarts.length > 1 ? 's' : ''}`;
  let index = -1;
  for (const bouton of info.querySelectorAll('[data-sens]')) {
    bouton.addEventListener('click', () => {
      ecarts[index]?.classList.remove('lr-courant');
      const sens = Number(bouton.dataset.sens);
      index = index < 0 && sens < 0 ? ecarts.length - 1 : (index + sens + ecarts.length) % ecarts.length;
      ecarts[index].classList.add('lr-courant');
      ecarts[index].scrollIntoView({ block: 'center', inline: 'nearest' });
      compteur.textContent = `Écart ${index + 1} / ${ecarts.length}`;
    }, { signal });
  }
}

async function rendus(corps, docs, notify, signal) {
  const numero = ++sequence;
  corps.innerHTML = '<div class="lr-rendus"><section class="ap-stage"></section><section class="ap-stage"></section></div>';
  const vues = [];
  const observer = new MutationObserver(() => {
    for (const vue of vues) vue.syncTheme().catch(e => { if (!signal.aborted) notify?.(e.message, 'err'); });
  });
  observer.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
  signal.addEventListener('abort', () => observer.disconnect(), { once: true });
  await Promise.all([...corps.querySelectorAll('.ap-stage')].map(async (colonne, i) => {
    const doc = docs[i];
    colonne.setAttribute('aria-label', `${i ? 'Après' : 'Avant'}, révision ${doc.revision ?? 1}`);
    if (['markdown', 'text', 'code'].includes(doc.format) && !renduBorne(doc.contenu || '')) {
      colonne.innerHTML = '<p class="lr-avis">Document trop long pour le double rendu. Consulte la révision seule pour lire le texte complet.</p>';
      return;
    }
    try {
      const vue = await renderDocumentView(colonne, doc, {
        rawUrl: `/api/apercus/${encodeURIComponent(doc.id)}/rendu`, headingPrefix: `lr-${numero}-${i}-`, notify, signal,
      });
      if (signal.aborted) { vue.destroy(); return; }
      vues.push(vue);
      if (vue.scrollContainer) vue.scrollContainer.tabIndex = 0;
      const image = colonne.querySelector('.ap-media-img');
      if (image) {
        const echec = () => { colonne.innerHTML = '<p class="lr-avis">Impossible d’afficher cette image.</p>'; };
        image.addEventListener('error', echec, { signal, once: true });
        if (image.complete && !image.naturalWidth) echec();
      }
    } catch (e) {
      if (!signal.aborted) colonne.innerHTML = `<p class="lr-avis">Rendu indisponible. ${escapeHtml(e.message)}</p>`;
    }
  }));
}

/** Une seule comparaison par scène. Le signal interrompt aussi les rendus en cours. */
export async function comparerLivrables(stage, avant, apres, { notify, signal } = {}) {
  signal?.throwIfAborted();
  const docs = [avant, apres];
  if (docs.some(doc => !doc || !['text', 'code', 'markdown', 'html', 'svg', 'image'].includes(doc.format))) {
    throw new Error('Ces formats ne peuvent pas être comparés.');
  }
  comparaisons.get(stage)?.();
  const texte = docs.every(doc => doc.format !== 'image');
  const visuel = docs.some(doc => ['markdown', 'html', 'svg', 'image'].includes(doc.format));
  const section = document.createElement('section');
  section.className = 'lr-comparaison';
  section.setAttribute('aria-label', 'Comparaison de révisions');
  section.innerHTML = `<div class="lr-outils">${texte && visuel ? `
    <div class="lr-modes" role="group" aria-label="Affichage">
      <button type="button" class="ap-icon-btn" data-lr-mode="texte">Différences</button>
      <button type="button" class="ap-icon-btn" data-lr-mode="visuel">Rendu</button>
    </div>` : ''}<div class="lr-info" aria-live="polite"></div></div>
    <div class="lr-titres">${entete(avant, 'Avant')}${entete(apres, 'Après')}</div>
    <div class="lr-corps"></div>`;
  const info = section.querySelector('.lr-info');
  const corps = section.querySelector('.lr-corps');
  const boutons = section.querySelectorAll('[data-lr-mode]');
  const vie = new AbortController();
  let vue;
  function destroy() {
    if (vie.signal.aborted) return;
    vie.abort();
    vue?.abort();
    signal?.removeEventListener('abort', destroy);
    section.remove();
    corps.replaceChildren();
    comparaisons.delete(stage);
  }
  comparaisons.set(stage, destroy);
  signal?.addEventListener('abort', destroy, { once: true });
  stage.replaceChildren(section);

  async function afficher(mode) {
    vue?.abort();
    vue = new AbortController();
    for (const b of boutons) b.setAttribute('aria-pressed', String(mode === b.dataset.lrMode));
    if (mode === 'texte') differences(corps, info, avant, apres, vue.signal);
    else {
      info.textContent = 'Défilement indépendant des deux révisions';
      await rendus(corps, docs, notify, vue.signal);
    }
  }
  for (const b of boutons) {
    b.addEventListener('click', () => {
      if (b.getAttribute('aria-pressed') === 'true') return;
      afficher(b.dataset.lrMode).catch(e => notify?.(e.message, 'err'));
    }, { signal: vie.signal });
  }
  try {
    await afficher(docs.some(d => ['html', 'svg', 'image'].includes(d.format)) ? 'visuel' : 'texte');
    return { destroy };
  } catch (e) {
    destroy();
    throw e;
  }
}
