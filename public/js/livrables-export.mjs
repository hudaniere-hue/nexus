import { articleRendu, parseRichMarkdown } from './apercu-render.mjs';
import { escapeHtml as esc } from './markdown.mjs';
import { theme } from './theme.mjs';
import { styleZone, zoneValide } from './livrables-zones.mjs';
import { renduBorne } from './livrables-diff.mjs';

const csp = "default-src 'none'; base-uri 'none'; form-action 'none'; script-src 'none'; connect-src 'none'; object-src 'none'; img-src data:; style-src 'unsafe-inline'";
const politique = (cadre = false) => `<meta http-equiv="Content-Security-Policy" content="${csp}; frame-src ${cadre ? 'about:' : "'none'"}">`;
const balises = new Set((`a abbr address article aside b bdi bdo blockquote br button caption cite code col colgroup
  data dd del details dfn div dl dt em fieldset figcaption figure footer h1 h2 h3 h4 h5 h6 header hgroup hr i img input
  ins kbd label legend li main mark meter nav ol optgroup option p pre progress q rp rt ruby s samp section select
  small span strong style sub summary sup table tbody td textarea tfoot th thead time tr u ul var wbr
  svg circle clippath defs desc ellipse filter feblend fecolormatrix fecomponenttransfer fecomposite feconvolvematrix
  fediffuselighting fedisplacementmap fedistantlight fedropshadow feflood fefunca fefuncb fefuncg fefuncr fegaussianblur
  femerge femergenode femorphology feoffset fepointlight fespecularlighting fespotlight fetile feturbulence
  foreignobject g image line lineargradient marker mask path pattern polygon polyline radialgradient rect stop
  switch symbol text textpath title tspan use`).split(/\s+/));
const attributs = new Set((`align alt checked class colspan datetime disabled dir for height hidden id lang max maxlength
  min multiple name open placeholder readonly reversed role rowspan scope selected size span start step style tabindex
  title type value width`).split(/\s+/));
const imageLocale = /^data:image\/(?:jpeg|png|gif|webp);base64,[a-z0-9+/]+=*$/i;
const fragment = /^#[\w:.-]+$/;

function styleLocal(css) {
  // Les références de marqueurs SVG sont internes au dessin. Bloquer les URL
  // indirectes, les imports et les échappements CSS en plus de la CSP.
  const reste = css.replace(/\/\*[\s\S]*?\*\//g, '').replace(/url\(\s*['"]?#[\w:.-]+['"]?\s*\)/gi, '');
  return !/(?:@import|@namespace|url\s*\(|image-set\s*\(|\\|\/\*|<\/style)/i.test(reste);
}

function nettoyer(racine) {
  // Le contenu d’un template est inerte. On ne monte jamais le HTML de
  // l’auteur dans la page NEXUS, même le temps d’en extraire les éléments.
  for (const el of racine.querySelectorAll('*')) {
    const tag = el.localName.toLowerCase();
    const svg = el.namespaceURI === 'http://www.w3.org/2000/svg';
    if (!balises.has(tag) || (tag === 'style' && !styleLocal(el.textContent))
      || (tag === 'input' && !['checkbox', 'radio', 'range', 'number', 'color', 'text'].includes(el.type))) {
      el.remove();
      continue;
    }
    for (const attr of [...el.attributes]) {
      const nom = attr.localName.toLowerCase();
      const val = attr.value;
      let garder = !nom.startsWith('on') && (svg || attributs.has(nom) || /^(aria|data)-/.test(nom));
      if (nom === 'href' || nom === 'src') {
        garder = ((tag === 'img' || tag === 'image') && imageLocale.test(val))
          || (svg && tag !== 'a' && nom === 'href' && fragment.test(val));
      } else if (nom === 'style' || svg) garder &&= styleLocal(val);
      if (!garder) el.removeAttributeNode(attr);
    }
  }
}

function modele(html) {
  const tpl = document.createElement('template');
  tpl.innerHTML = html;
  return tpl;
}

function base64(octets) {
  if (octets.toBase64) return octets.toBase64();
  let brut = '';
  for (let i = 0; i < octets.length; i += 0x4000) brut += String.fromCharCode(...octets.subarray(i, i + 0x4000));
  return btoa(brut);
}

function dessin(source) {
  const tpl = modele(source);
  nettoyer(tpl.content);
  const svg = tpl.content.querySelector('svg');
  if (!svg) return '';
  const xml = new XMLSerializer().serializeToString(svg);
  return 'data:image/svg+xml;base64,' + base64(new TextEncoder().encode(xml));
}

async function imageBinaire(doc, signal) {
  // getApercu ne contient pas les octets d’une image. Seule cette route de
  // même origine est permise à la création du fichier, sans redirection.
  const res = await fetch(`/api/apercus/${encodeURIComponent(doc.id)}/rendu`, {
    mode: 'same-origin', redirect: 'error', signal,
  });
  const mime = res.headers.get('Content-Type')?.split(';')[0].trim().toLowerCase();
  if (!res.ok || !/^image\/(?:jpeg|png|gif|webp)$/.test(mime)) throw new Error('Image indisponible ou format non pris en charge.');
  const octets = new Uint8Array(await res.arrayBuffer());
  signal?.throwIfAborted();
  if (!octets.length) throw new Error('Le fichier image est vide.');
  return `data:${mime};base64,${base64(octets)}`;
}

const code = texte => `<pre><code>${esc(texte)}</code></pre>`;

function markdown(doc) {
  const vue = articleRendu(doc);
  if (!vue && !renduBorne(doc.contenu)) {
    return '<p class="avis">Document volumineux. Le texte Markdown intégral est conservé ci-dessous.</p>' + code(doc.contenu);
  }
  const parsed = vue?.parsed ?? parseRichMarkdown(doc.contenu);
  const tpl = modele(parsed.html);
  for (const btn of tpl.content.querySelectorAll('button')) btn.remove();
  for (const lien of tpl.content.querySelectorAll('a')) {
    lien.replaceWith(`${lien.textContent} (${lien.getAttribute('href')})`);
  }
  let taille = 0;
  for (const bloc of tpl.content.querySelectorAll('[data-ap-mermaid], [data-ap-chart]')) {
    const mermaid = bloc.hasAttribute('data-ap-mermaid');
    const attr = mermaid ? 'data-ap-mermaid' : 'data-ap-chart';
    const index = Number(bloc.getAttribute(attr));
    const brut = (mermaid ? parsed.mermaidBlocks : parsed.chartBlocks)[index] || '';
    const nom = mermaid ? 'Diagramme Mermaid' : 'Graphique Chart.js';
    const rendu = vue?.article.querySelector(`[${attr}="${index}"]`);
    let src = '';
    if (rendu && taille < 32 * 1024 * 1024) {
      try {
        if (mermaid) {
          const svg = rendu.querySelector('.ap-diagram-svg svg');
          if (svg) src = dessin(svg.outerHTML);
        } else {
          const canvas = rendu.querySelector('canvas');
          if (canvas?.width && canvas.height) {
            // Si le clic précède la fin de l’animation, capturer tout le tracé.
            window.Chart?.getChart?.(canvas)?.update('none');
            src = canvas.toDataURL('image/png');
            if (!src.startsWith('data:image/png;base64,')) src = '';
          }
        }
      } catch { /* Le code reste disponible si la capture échoue. */ }
    }
    taille += src.length;
    bloc.removeAttribute(attr);
    bloc.innerHTML = src
      ? `<img src="${esc(src)}" alt="${nom}"><details><summary>Code source · ${nom}</summary>${code(brut)}</details>`
      : `<p class="avis">${nom} indisponible. Voici son code source.</p>${code(brut)}`;
  }
  return tpl.innerHTML;
}

function cadreHtml(source, titre, clair) {
  const tpl = modele(source);
  nettoyer(tpl.content);
  if (!tpl.content.textContent.trim() && !tpl.content.querySelector('img,svg,input,details')) {
    return '<p>Ce visuel a besoin de scripts ou de ressources externes pour s’afficher.</p>';
  }
  const contenu = `<!doctype html><html lang="fr" data-nexus-theme="${clair ? 'clair' : 'sombre'}"><head><meta charset="utf-8">
    ${politique()}<style>:root{color-scheme:${clair ? 'light' : 'dark'}}body{font-family:system-ui,sans-serif}</style></head>
    <body>${tpl.innerHTML}</body></html>`;
  // Un script arbitraire pourrait naviguer dans sa propre iframe. Conserver
  // uniquement les interactions HTML/CSS natives et un bac à sable sans droit.
  return `<iframe sandbox="" referrerpolicy="no-referrer" title="${esc(titre)}" srcdoc="${esc(contenu)}"></iframe>`;
}

function visuel(media, doc, notes) {
  const reperes = notes.map((n, i) => zoneValide(n.zone) && !n.aReplacer
    ? `<span class="repere" style="${styleZone(n.zone)}"><b>${i + 1}</b></span>` : '').join('');
  return (reperes ? '<label><input id="reperes" type="checkbox" checked> Afficher les zones annotées</label>' : '')
    + `<figure class="${doc.format}">${media}${reperes}</figure>`;
}

function date(iso) {
  if (!iso || !Number.isFinite(Date.parse(iso))) return '';
  return new Date(iso).toLocaleDateString('fr-FR', { dateStyle: 'long' });
}

function annotations(notes) {
  if (!notes.length) return '';
  return `<section><h2>Annotations · ${notes.length}</h2><ol>${notes.map(n => `<li>
    <div class="meta">${esc([n.auteur, date(n.le), n.statut === 'traitee' ? 'Traitée' : 'Ouverte',
      n.aReplacer ? 'À replacer' : zoneValide(n.zone) ? 'Zone annotée' : '',
      n.provenance?.revision ? `Reportée de la révision ${n.provenance.revision}` : ''].filter(Boolean).join(' · '))}</div>
    ${n.extrait ? `<blockquote>${esc(n.extrait)}</blockquote>` : ''}<p>${esc(n.texte)}</p></li>`).join('')}</ol></section>`;
}

const style = `
*{box-sizing:border-box}body{margin:0 auto;padding:clamp(1rem,5vw,4rem);max-width:68rem;font:16px/1.65 system-ui,-apple-system,"Segoe UI",sans-serif;overflow-wrap:anywhere;color:var(--encre);background:var(--fond)}
:root{color-scheme:light;--fond:#fff;--encre:#202733;--secondaire:#4f5766;--accent:#035a8c;--panneau:#f2f5f8;--trait:#ced6df}
@media screen{[data-theme=sombre]{color-scheme:dark;--fond:#1c1f26;--encre:#eef2f8;--secondaire:#b9c3d1;--accent:#57c7f8;--panneau:#262b35;--trait:#424b59}}
header,section{padding-block:1.5rem;border-block-end:1px solid var(--trait)}main{padding-block:1.5rem}section{border-block-start:1px solid var(--trait);border-block-end:none}
h1,h2,h3,h4{line-height:1.25;letter-spacing:-.02em}h1{font-size:clamp(1.6rem,4vw,2.4rem);margin:.5rem 0}main h1{font-size:1.7rem}
.meta,.avis,summary,.code-block-bar{font-size:.87rem;font-weight:600;color:var(--secondaire)}header .meta,.ap-callout-title,summary,label{color:var(--accent);font-weight:650}summary,label{cursor:pointer}
blockquote,.ap-callout{padding:.75rem 1rem;margin:1rem 0;border-inline-start:4px solid var(--accent);background:var(--panneau);border-radius:0 .6rem .6rem 0}
pre,code{font:.93em/1.55 ui-monospace,Consolas,monospace;background:var(--panneau);border-radius:.5rem}pre{padding:1rem;white-space:pre-wrap}pre code{font:inherit}
.ap-table-wrap{overflow:auto}table{border-collapse:collapse;width:100%}th,td{text-align:start;padding:.55rem;border-bottom:1px solid var(--trait)}th{background:var(--panneau)}
.ap-task{list-style:none}.ap-task-box{display:inline-grid;place-items:center;vertical-align:middle;border:1px solid var(--secondaire);width:1.15rem;height:1.15rem;line-height:1;margin-inline-end:.5rem}
figure{margin:1rem auto;position:relative;width:fit-content;max-width:100%}figure.html,figure.svg,figure.svg img{width:100%}img,iframe{display:block;max-width:100%;height:auto;margin:auto}iframe{width:100%;height:72vh;border:1px solid var(--trait);border-radius:.75rem}
.ap-diagram,.ap-chart{padding:1rem;background:var(--panneau);margin:1rem 0;border-radius:.75rem}.ap-diagram img,.ap-chart img{max-height:70vh}details{margin-top:.65rem}
.repere{position:absolute;pointer-events:none;border:2px solid #035a8c;outline:1px solid white;border-radius:4px;background:#38bdf819}.repere b{position:absolute;top:0;left:0;padding:0 .45rem;border-radius:0 0 .45rem 0;color:#fff;background:#035a8c;font-size:.81rem}main:has(#reperes:not(:checked)) .repere{display:none}
section li{padding:.9rem 0;break-inside:avoid}section li+li{border-top:1px solid var(--trait)}section p,section blockquote{margin:.45rem 0;white-space:pre-wrap}
@media print{body{padding:0;font-size:11pt}details:not([open]),label{display:none}figure,.ap-chart,.ap-diagram{break-inside:avoid}iframe{height:80vh}}
`;

export async function pageAutonome(doc, { signal } = {}) {
  signal?.throwIfAborted();
  const titre = doc.titre || doc.nom || 'Livrable';
  const clair = theme() === 'clair';
  const notes = Array.isArray(doc.notes) ? doc.notes : [];
  if (doc.format !== 'image' && typeof doc.contenu !== 'string') throw new Error('Ouvre la révision complète avant de l’exporter.');
  let corps;
  if (doc.format === 'markdown') corps = markdown(doc);
  else if (doc.format === 'html') {
    corps = visuel(cadreHtml(doc.contenu, titre, clair), doc, notes)
      + '<p class="avis">Copie hors ligne. Les scripts et les ressources externes sont désactivés. Les zones correspondent à la fenêtre du visuel.</p>'
      + `<details><summary>Consulter le code HTML original</summary>${code(doc.contenu)}</details>`;
  } else if (doc.format === 'svg' || doc.format === 'image') {
    const src = doc.format === 'svg' ? dessin(doc.contenu) : await imageBinaire(doc, signal);
    corps = src ? visuel(`<img src="${src}" alt="${esc(titre)}">`, doc, notes)
      : '<p class="avis">Dessin SVG indisponible. Voici son code source.</p>' + code(doc.contenu);
  } else if (doc.format === 'code' || doc.format === 'text') corps = code(doc.contenu);
  else throw new Error('Ce format ne peut pas être exporté en HTML.');
  signal?.throwIfAborted();
  const meta = ['NEXUS', `Révision ${doc.revision ?? 1}`, doc.valide && 'Validée', doc.auteur, date(doc.creeLe)].filter(Boolean);
  return `<!doctype html><html lang="fr" data-theme="${clair ? 'clair' : 'sombre'}"><head><meta charset="utf-8">
    ${politique(doc.format === 'html')}<meta name="viewport" content="width=device-width, initial-scale=1">
    <meta name="referrer" content="no-referrer"><title>${esc(titre)}</title><style>${style}</style></head>
    <body><header><div class="meta">${esc(meta.join(' · '))}</div><h1>${esc(titre)}</h1>${doc.resume ? `<p>${esc(doc.resume)}</p>` : ''}</header>
    <main>${corps}</main>${annotations(notes)}</body></html>`;
}

export async function exporterLivrable(doc, { notify, signal } = {}) {
  const html = await pageAutonome(doc, { signal });
  signal?.throwIfAborted();
  const nom = String(doc.titre || doc.nom || '').normalize('NFC').replace(/[^\p{L}\p{N}_-]+/gu, '-')
    .slice(0, 100).replace(/^-+|-+$/g, '') || 'livrable';
  const lien = document.createElement('a');
  lien.download = `${nom}-r${Number(doc.revision) || 1}.html`;
  lien.hidden = true;
  lien.href = URL.createObjectURL(new Blob([html], { type: 'text/html;charset=utf-8' }));
  try {
    document.body.append(lien);
    lien.click();
  } finally {
    lien.remove();
    // Laisser au navigateur le temps de démarrer la copie du Blob.
    setTimeout(() => URL.revokeObjectURL(lien.href), 1500);
  }
  notify?.('Téléchargement de la copie HTML autonome lancé.', 'ok');
}
