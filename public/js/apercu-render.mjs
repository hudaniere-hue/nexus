/**
 * Moteur de rendu riche pour le panneau Aperçu, la page plein écran et l'explorateur maison des projets.
 *
 * - Markdown enrichi : sommaire auto, callouts [!NOTE]/[...], tableaux scrollables, tâches [x]/[ ],
 *   blocs de code copiables, diagrammes Mermaid (/vendor/mermaid.min.js) et graphiques Chart.js (/vendor/chart.umd.min.js).
 * - Visuels HTML : iframe isolée sandbox="allow-scripts allow-downloads allow-modals" (jamais allow-same-origin)
 *   avec synchro du thème clair/sombre par postMessage.
 * - Images & SVG : visionneuse avec zoom (− / + / 100 % / Ajuster / molette) et sélecteur de fond.
 * - Code / Texte brut : numérotation discrète des lignes et copie rapide.
 * - Recherche interne dans le document rendu avec surlignage et navigation précédent/suivant.
 */
import { api } from './api.mjs';
import { hydrateIcons } from './icons.mjs';
import { escapeHtml } from './markdown.mjs';
import { theme } from './theme.mjs';

const loadedScripts = new Map();
// L’export peut retrouver les graphiques d’une révision encore affichée, même
// après une actualisation de ses notes. Aucune référence forte vers le DOM.
const articles = new WeakMap();

export function articleRendu(doc) {
  if (!doc.id) return null;
  for (const article of document.querySelectorAll('.ap-article')) {
    const source = articles.get(article);
    if (source?.id === doc.id && source.contenu === doc.contenu) return { article, parsed: source.parsed };
  }
  return null;
}

function loadVendorScript(src, globalName) {
  if (window[globalName]) return Promise.resolve(window[globalName]);
  if (loadedScripts.has(src)) return loadedScripts.get(src);
  const p = new Promise((resolve, reject) => {
    const s = document.createElement('script');
    s.src = src;
    s.async = true;
    s.onload = () => (window[globalName] ? resolve(window[globalName]) : reject(new Error(`${globalName} indisponible`)));
    s.onerror = () => reject(new Error(`Impossible de charger ${src}`));
    document.head.appendChild(s);
  });
  loadedScripts.set(src, p);
  return p;
}

const CALLOUT_LABELS = {
  NOTE: { cls: 'note', title: 'Note' },
  TIP: { cls: 'tip', title: 'Conseil' },
  IMPORTANT: { cls: 'important', title: 'Important' },
  WARNING: { cls: 'warning', title: 'Attention' },
  CAUTION: { cls: 'caution', title: 'Prudence' },
};

function renderInlineRich(text) {
  const escaped = escapeHtml(text);
  return escaped
    .replace(/`([^`]+)`/g, '<code>$1</code>')
    .replace(/~~([^~]+)~~/g, '<del>$1</del>')
    .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
    .replace(/\*([^*]+)\*/g, '<em>$1</em>')
    .replace(/\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/g, '<a href="$2" target="_blank" rel="noopener noreferrer">$1</a>');
}

function slugifyHeading(text, seen) {
  const base = String(text || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '') || 'section';
  const count = seen.get(base) || 0;
  seen.set(base, count + 1);
  return count ? `${base}-${count + 1}` : base;
}

/**
 * Convertit un Markdown en HTML enrichi et retourne aussi la table des matières + blocs dynamiques (Mermaid, Chart.js).
 */
export function parseRichMarkdown(raw) {
  const text = String(raw || '').replace(/\r\n/g, '\n').replace(/\0/g, '\uFFFD');
  if (!text.trim()) return { html: '<p class="muted">Document vide.</p>', headings: [], mermaidBlocks: [], chartBlocks: [] };

  const blocks = [];
  // Le texte peut contenir le nom de notre marqueur. Il doit rester littéral
  // et ne jamais dupliquer un bloc dynamique ni bloquer la boucle ci-dessous.
  const marker = '\0AP_BLOCK_';
  const isBlock = (line) => line.startsWith(marker) && line.endsWith('@@');
  const mermaidBlocks = [];
  const chartBlocks = [];

  const withPlaceholders = text.replace(/```([a-zA-Z0-9_+-]*)\n([\s\S]*?)```/g, (_m, langRaw, codeRaw) => {
    const lang = String(langRaw || '').trim().toLowerCase();
    const code = codeRaw.replace(/\n$/, '');
    const idx = blocks.length;

    if (lang === 'mermaid') {
      const mIdx = mermaidBlocks.length;
      mermaidBlocks.push(code);
      blocks.push(`<div class="ap-diagram" data-ap-mermaid="${mIdx}"><div class="ap-diagram-loading">Rendu du diagramme Mermaid…</div></div>`);
      return `\n${marker}${idx}@@\n`;
    }
    if (lang === 'chart' || lang === 'chartjs') {
      const cIdx = chartBlocks.length;
      chartBlocks.push(code);
      blocks.push(`<div class="ap-chart" data-ap-chart="${cIdx}"><canvas></canvas></div>`);
      return `\n${marker}${idx}@@\n`;
    }
    const cleanCode = escapeHtml(code);
    const cleanLang = escapeHtml(lang || 'texte');
    blocks.push(
      `<div class="code-block-wrap"><div class="code-block-bar"><span>${cleanLang}</span><button class="btn btn-ghost btn-sm copy-code-btn" type="button" data-copy-code="${idx}">Copier</button></div><pre><code>${cleanCode}</code></pre></div>`,
    );
    return `\n${marker}${idx}@@\n`;
  });

  const lines = withPlaceholders.split('\n');
  const out = [];
  const headings = [];
  const seenSlugs = new Map();
  let i = 0;

  while (i < lines.length) {
    const line = lines[i];
    const trimmed = line.trim();

    if (!trimmed) { i++; continue; }

    if (isBlock(trimmed)) {
      out.push(blocks[Number(trimmed.slice(marker.length, -2))]);
      i++;
      continue;
    }

    if (/^---+$/.test(trimmed) || /^\*\*\*+$/.test(trimmed)) {
      out.push('<hr>');
      i++;
      continue;
    }

    const headingMatch = trimmed.match(/^(#{1,4})\s+(.*)$/);
    if (headingMatch) {
      const level = headingMatch[1].length;
      const rawTitle = headingMatch[2].replace(/\s+#+\s*$/, '').trim();
      const id = `ap-h-${slugifyHeading(rawTitle, seenSlugs)}`;
      if (level <= 3) headings.push({ id, level, text: rawTitle.replace(/[`*_~]/g, '') });
      out.push(`<h${level} id="${id}">${renderInlineRich(rawTitle)}</h${level}>`);
      i++;
      continue;
    }

    // Citations et callouts [!NOTE] / [!TIP] / [!IMPORTANT] / [!WARNING] / [!CAUTION]
    if (trimmed.startsWith('>')) {
      const quoteLines = [];
      while (i < lines.length && lines[i].trim().startsWith('>')) {
        quoteLines.push(lines[i].trim().replace(/^>\s?/, ''));
        i++;
      }
      const firstCallout = quoteLines[0]?.match(/^\[!(NOTE|TIP|IMPORTANT|WARNING|CAUTION)\]\s*(.*)$/i);
      if (firstCallout) {
        const key = firstCallout[1].toUpperCase();
        const cfg = CALLOUT_LABELS[key] || CALLOUT_LABELS.NOTE;
        const bodyLines = [firstCallout[2], ...quoteLines.slice(1)].filter((l, idx) => idx > 0 || l.trim());
        out.push(`<div class="ap-callout ap-callout-${cfg.cls}"><div class="ap-callout-title">${cfg.title}</div><div class="ap-callout-body">${bodyLines.map((l) => renderInlineRich(l)).join('<br>')}</div></div>`);
      } else {
        out.push(`<blockquote>${quoteLines.map((l) => renderInlineRich(l)).join('<br>')}</blockquote>`);
      }
      continue;
    }

    // Tableaux Markdown avec conteneur scrollable
    if (trimmed.includes('|') && i + 1 < lines.length && /^\s*\|?[\s:-]+\|/.test(lines[i + 1])) {
      const splitCells = (row) => row.trim().replace(/^\|/, '').replace(/\|$/, '').split('|').map((c) => c.trim());
      const headers = splitCells(trimmed);
      i += 2;
      const rows = [];
      while (i < lines.length && lines[i].trim().includes('|')) {
        rows.push(splitCells(lines[i].trim()));
        i++;
      }
      const thead = `<thead><tr>${headers.map((h) => `<th>${renderInlineRich(h)}</th>`).join('')}</tr></thead>`;
      const tbody = `<tbody>${rows.map((r) => `<tr>${r.map((c) => `<td>${renderInlineRich(c)}</td>`).join('')}</tr>`).join('')}</tbody>`;
      out.push(`<div class="ap-table-wrap"><table>${thead}${tbody}</table></div>`);
      continue;
    }

    // Listes à puces (avec tâches [x] / [ ])
    if (/^[-*+]\s+/.test(trimmed)) {
      const items = [];
      while (i < lines.length && /^\s*[-*+]\s+/.test(lines[i])) {
        const rawItem = lines[i].trim().replace(/^[-*+]\s+/, '');
        const task = rawItem.match(/^\[(x|X| )\]\s+(.*)$/);
        if (task) {
          const checked = task[1].toLowerCase() === 'x';
          items.push(`<li class="ap-task"><span class="ap-task-box${checked ? ' done' : ''}">${checked ? '✓' : ''}</span><span>${renderInlineRich(task[2])}</span></li>`);
        } else {
          items.push(`<li>${renderInlineRich(rawItem)}</li>`);
        }
        i++;
      }
      out.push(`<ul>${items.join('')}</ul>`);
      continue;
    }

    // Listes numérotées
    if (/^\d+\.\s+/.test(trimmed)) {
      const items = [];
      while (i < lines.length && /^\s*\d+\.\s+/.test(lines[i])) {
        items.push(`<li>${renderInlineRich(lines[i].trim().replace(/^\d+\.\s+/, ''))}</li>`);
        i++;
      }
      out.push(`<ol>${items.join('')}</ol>`);
      continue;
    }

    // Paragraphe normal
    const para = [];
    while (
      i < lines.length
      && lines[i].trim()
      && !isBlock(lines[i].trim())
      && !/^(#{1,4}\s|>|[-*+]\s|\d+\.\s|---+$|\*\*\*+$)/.test(lines[i].trim())
    ) {
      para.push(renderInlineRich(lines[i].trim()));
      i++;
    }
    out.push(`<p>${para.join('<br>')}</p>`);
  }

  return { html: out.join('\n'), headings, mermaidBlocks, chartBlocks };
}

function themeChartPalette(isLight) {
  return {
    ink: isLight ? '#242830' : '#eef2f8',
    muted: isLight ? '#4f5766' : '#a3adbe',
    grid: isLight ? 'rgba(100, 110, 130, 0.2)' : 'rgba(255, 255, 255, 0.08)',
    series: isLight
      ? ['#035a8c', '#8a4209', '#6527d4', '#05603f', '#b01818', '#0b5e55']
      : ['#38bdf8', '#f59e0b', '#b7a1fc', '#34d399', '#f87171', '#2dd4bf'],
  };
}

let mermaidSeq = 0;

/**
 * Hydrate tous les blocs Mermaid et Chart.js d'un conteneur. Retourne un cleanup pour détruire les graphiques.
 */
async function hydrateDynamicBlocks(container, { mermaidBlocks, chartBlocks }, signal) {
  const charts = [];
  const isLight = theme() === 'clair';

  if (mermaidBlocks.length) {
    try {
      const mermaid = await loadVendorScript('/vendor/mermaid.min.js', 'mermaid');
      if (signal.aborted) return;
      mermaid.initialize({
        startOnLoad: false,
        securityLevel: 'strict',
        theme: isLight ? 'default' : 'dark',
        fontFamily: 'system-ui, -apple-system, Segoe UI, sans-serif',
      });
      const nodes = container.querySelectorAll('[data-ap-mermaid]');
      for (const el of nodes) {
        const code = mermaidBlocks[Number(el.getAttribute('data-ap-mermaid'))];
        if (!code) continue;
        try {
          const { svg } = await mermaid.render(`ap-mmd-${++mermaidSeq}`, code);
          if (signal.aborted) return;
          el.innerHTML = `<div class="ap-diagram-bar"><span>Mermaid</span><button type="button" class="btn btn-ghost btn-sm" data-copy-mmd>Copier code</button></div><div class="ap-diagram-svg">${svg}</div>`;
          el.querySelector('[data-copy-mmd]')?.addEventListener('click', async (ev) => {
            const button = ev.currentTarget;
            try {
              await navigator.clipboard.writeText(code);
              button.textContent = 'Copié ✓';
              setTimeout(() => { button.textContent = 'Copier code'; }, 1400);
            } catch { /* presse-papiers refusé */ }
          });
        } catch (err) {
          if (signal.aborted) return;
          el.innerHTML = `<div class="ap-diagram-err">Diagramme Mermaid invalide : ${escapeHtml(err?.message || String(err))}</div><pre><code>${escapeHtml(code)}</code></pre>`;
        }
      }
    } catch (err) {
      if (signal.aborted) return;
      container.querySelectorAll('[data-ap-mermaid]').forEach((el) => {
        const code = mermaidBlocks[Number(el.getAttribute('data-ap-mermaid'))] || '';
        el.innerHTML = `<div class="ap-diagram-err">Bibliothèque Mermaid indisponible (${escapeHtml(err.message)}).</div><pre><code>${escapeHtml(code)}</code></pre>`;
      });
    }
  }

  if (chartBlocks.length) {
    try {
      const Chart = await loadVendorScript('/vendor/chart.umd.min.js', 'Chart');
      if (signal.aborted) return;
      const pal = themeChartPalette(isLight);
      const nodes = container.querySelectorAll('[data-ap-chart]');
      for (const el of nodes) {
        const raw = chartBlocks[Number(el.getAttribute('data-ap-chart'))];
        if (!raw) continue;
        const canvas = el.querySelector('canvas');
        try {
          const cfg = JSON.parse(raw);
          if (!cfg || typeof cfg !== 'object') throw new Error('Configuration JSON attendue.');
          // Injecte automatiquement des couleurs lisibles si le dataset n'en précise pas.
          if (Array.isArray(cfg.data?.datasets)) {
            cfg.data.datasets.forEach((ds, idx) => {
              const color = pal.series[idx % pal.series.length];
              if (!ds.borderColor) ds.borderColor = color;
              if (!ds.backgroundColor) ds.backgroundColor = cfg.type === 'pie' || cfg.type === 'doughnut' ? pal.series : `${color}33`;
            });
          }
          cfg.options = {
            responsive: true,
            maintainAspectRatio: false,
            ...(cfg.options || {}),
            plugins: {
              legend: { labels: { color: pal.ink } },
              title: { color: pal.ink },
              ...(cfg.options?.plugins || {}),
            },
          };
          if (!['pie', 'doughnut', 'polarArea', 'radar'].includes(cfg.type)) {
            cfg.options.scales = {
              x: { ticks: { color: pal.muted }, grid: { color: pal.grid }, ...(cfg.options?.scales?.x || {}) },
              y: { ticks: { color: pal.muted }, grid: { color: pal.grid }, ...(cfg.options?.scales?.y || {}) },
              ...(cfg.options?.scales || {}),
            };
          }
          charts.push(new Chart(canvas.getContext('2d'), cfg));
        } catch (err) {
          // Chart.js peut enregistrer l’instance avant de rejeter sa configuration.
          try { Chart.getChart?.(canvas)?.destroy(); } catch { /* aucune instance utilisable */ }
          el.innerHTML = `<div class="ap-diagram-err">Graphique Chart.js invalide : ${escapeHtml(err?.message || String(err))}</div><pre><code>${escapeHtml(raw)}</code></pre>`;
        }
      }
    } catch (err) {
      if (signal.aborted) return;
      container.querySelectorAll('[data-ap-chart]').forEach((el) => {
        const raw = chartBlocks[Number(el.getAttribute('data-ap-chart'))] || '';
        el.innerHTML = `<div class="ap-diagram-err">Bibliothèque Chart.js indisponible (${escapeHtml(err.message)}).</div><pre><code>${escapeHtml(raw)}</code></pre>`;
      });
    }
  }

  return () => {
    for (const c of charts) {
      try { c.destroy(); } catch { /* déjà détruit */ }
    }
  };
}

/**
 * Surligne les occurrences d'un mot-clé dans un conteneur DOM texte (hors balises SVG/code interactif).
 */
export function highlightSearch(root, query) {
  // Retirer anciens surlignages
  root.querySelectorAll('mark.ap-hit').forEach((m) => {
    m.replaceWith(document.createTextNode(m.textContent || ''));
  });
  root.normalize();
  const q = String(query || '').trim();
  if (!q) return [];
  const lower = q.toLowerCase();
  const hits = [];
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, {
    acceptNode(node) {
      const parent = node.parentElement;
      if (!parent) return NodeFilter.FILTER_REJECT;
      if (parent.closest('svg, script, style, button, .ap-diagram-bar, .code-block-bar')) return NodeFilter.FILTER_REJECT;
      return node.nodeValue && node.nodeValue.toLowerCase().includes(lower) ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_SKIP;
    },
  });
  const textNodes = [];
  while (walker.nextNode()) textNodes.push(walker.currentNode);

  for (const node of textNodes) {
    const val = node.nodeValue;
    const low = val.toLowerCase();
    let start = 0;
    let pos = low.indexOf(lower, start);
    if (pos === -1) continue;
    const frag = document.createDocumentFragment();
    while (pos !== -1) {
      if (pos > start) frag.appendChild(document.createTextNode(val.slice(start, pos)));
      const mark = document.createElement('mark');
      mark.className = 'ap-hit';
      mark.textContent = val.slice(pos, pos + q.length);
      frag.appendChild(mark);
      hits.push(mark);
      start = pos + q.length;
      pos = low.indexOf(lower, start);
    }
    if (start < val.length) frag.appendChild(document.createTextNode(val.slice(start)));
    node.replaceWith(frag);
  }
  return hits;
}

/**
 * Affiche un document (markdown, html, svg, image, code, text) dans `host`.
 * Retourne un contrôleur `{ destroy(), syncTheme(), headings, search(q), getSelectionText() }`.
 */
export async function renderDocumentView(host, doc, { rawUrl = '', onCopied, notify, signal, headingPrefix = '' } = {}) {
  signal?.throwIfAborted();
  const cleanups = [];
  let dynamic;
  function destroy() {
    signal?.removeEventListener('abort', destroy);
    dynamic?.abort();
    articles.delete(contentRoot);
    while (cleanups.length) {
      try { cleanups.pop()(); } catch { /* ok */ }
    }
  }
  const format = doc.format || 'markdown';
  let iframeEl = null;
  let contentRoot = null;
  let headings = [];
  let cachedMd = null;

  if (format === 'lot') {
    let lotId = doc.lotId || '';
    if (!lotId && doc.contenu) {
      try { lotId = JSON.parse(doc.contenu).lotId || ''; } catch { /* ignore */ }
    }
    const say = (msg, kind = 'info') => notify?.(msg, kind);
    const drawLot = async () => {
      host.innerHTML = '<div class="loading-state">Chargement du lot…</div>';
      try {
        const d = await api.getLotDetail(lotId);
        const l = d.lot;
        const sent = new Set(l.packetsSent || []);
        const consigneHtml = d.consigne ? parseRichMarkdown(d.consigne).html : '<p class="muted">Aucune consigne trouvée dans ce dossier.</p>';
        host.innerHTML = `
          <div class="ap-doc-scroll">
            <div class="ap-lot">
              <div class="ap-lot-card">
                <h3>
                  <span>Lot ${escapeHtml(l.id)} — ${escapeHtml(l.title)}</span>
                  <span class="badge badge-cyan">${escapeHtml(l.status)}</span>
                </h3>
                <div class="muted" style="font-size:0.76rem">
                  ${l.images || 0} image${(l.images || 0) > 1 ? 's' : ''}${d.packets.length > 1 ? ` · ${d.packets.length} paquets` : ''} · <span class="mono">${escapeHtml(l.folder)}</span>
                </div>
                ${!d.exists ? '<div style="color:var(--amber);font-size:0.8rem">Dossier introuvable : vérifie que Google Drive pour ordinateur est lancé.</div>' : ''}
                <div class="flex-gap" style="flex-wrap:wrap">
                  <button type="button" class="btn btn-primary btn-sm" id="ap-lot-copy-consigne" ${d.consigne ? '' : 'disabled'}><span class="icon-slot" data-icon="copy"></span> Copier la consigne</button>
                  <button type="button" class="btn btn-ghost btn-sm" id="ap-lot-open-root"><span class="icon-slot" data-icon="folder"></span> Ouvrir le dossier</button>
                  <button type="button" class="btn btn-ghost btn-sm" id="ap-lot-refresh" title="Relire le dossier du lot"><span class="icon-slot" data-icon="refresh"></span></button>
                </div>
              </div>

              ${d.packets.length ? `
              <div class="ap-lot-card">
                <h3><span>Paquets d’images (Ctrl+V dans l’appli Gemini)</span><span class="muted" style="font-size:0.74rem">${sent.size} / ${d.packets.length} envoyé${sent.size > 1 ? 's' : ''}</span></h3>
                <div class="ap-lot-pkts">
                  ${d.packets.map((p) => `
                    <div class="ap-lot-pkt ${sent.has(p.numero) ? 'sent' : ''}">
                      <label class="ap-lot-pkt-left">
                        <input type="checkbox" data-ap-pkt-sent="${p.numero}" ${sent.has(p.numero) ? 'checked' : ''}>
                        <span>${escapeHtml(p.nom)}</span>
                        <span class="muted" style="font-weight:400">(${p.images} image${p.images > 1 ? 's' : ''})</span>
                      </label>
                      <div class="flex-gap">
                        <button type="button" class="btn btn-primary btn-sm" data-ap-pkt-copy="${p.numero}" title="Place les ${p.images} fichiers dans le presse-papiers Windows pour faire Ctrl+V dans l’appli Gemini">
                          <span class="icon-slot" data-icon="copy"></span> Copier les ${p.images} image${p.images > 1 ? 's' : ''}
                        </button>
                        <button type="button" class="btn btn-ghost btn-sm" data-ap-pkt-open="${p.numero}" title="Ouvrir ce paquet dans l’Explorateur Windows">
                          <span class="icon-slot" data-icon="folder"></span>
                        </button>
                      </div>
                    </div>`).join('')}
                </div>
                ${l.status !== 'envoye' ? '<div><button type="button" class="btn btn-amber btn-sm" id="ap-lot-all-sent">Tout est envoyé</button></div>' : ''}
              </div>` : ''}

              <div class="ap-lot-card">
                <details ${d.packets.length ? '' : 'open'}>
                  <summary style="cursor:pointer;font-weight:700;font-size:0.84rem">Consigne (${escapeHtml(d.consigneFile || 'absente')})</summary>
                  <div class="ap-lot-consigne-body md-body" style="margin-top:0.55rem">${consigneHtml}</div>
                </details>
              </div>

              <div class="ap-lot-card">
                <h3><span>Déposer la réponse de Gemini</span></h3>
                <textarea id="ap-lot-report" style="min-height:84px" placeholder="Colle ici la réponse de Gemini pour ce lot…"></textarea>
                <div class="flex-between">
                  <span class="muted" style="font-size:0.74rem">Rangée dans NEXUS (sans toucher à Google Drive) et contrôlée automatiquement.</span>
                  <button type="button" class="btn btn-primary btn-sm" id="ap-lot-report-save">Ranger la réponse</button>
                </div>
              </div>
            </div>
          </div>`;
        hydrateIcons(host);
        contentRoot = host.querySelector('.ap-lot');

        host.querySelector('#ap-lot-refresh')?.addEventListener('click', () => drawLot());
        host.querySelector('#ap-lot-copy-consigne')?.addEventListener('click', async () => {
          try {
            await navigator.clipboard.writeText(d.consigne || '');
            say('Consigne copiée : colle-la dans l’appli Gemini.', 'ok');
          } catch {
            say('Le navigateur a refusé la copie.', 'err');
          }
        });
        host.querySelector('#ap-lot-open-root')?.addEventListener('click', async () => {
          try { await api.openLot(lotId); say('Dossier du lot ouvert dans l’Explorateur.', 'info'); }
          catch (err) { say(err.message, 'err'); }
        });
        host.querySelectorAll('[data-ap-pkt-copy]').forEach((b) => {
          b.addEventListener('click', async () => {
            const num = Number(b.getAttribute('data-ap-pkt-copy'));
            b.disabled = true;
            try {
              const r = await api.copyLotImages(lotId, num);
              say(`${r.copied} image${r.copied > 1 ? 's' : ''} (${r.nom}) copiée${r.copied > 1 ? 's' : ''} : fais Ctrl+V dans l’appli Gemini !`, 'ok');
            } catch (err) {
              say(err.message, 'err');
            } finally {
              b.disabled = false;
            }
          });
        });
        host.querySelectorAll('[data-ap-pkt-open]').forEach((b) => {
          b.addEventListener('click', async () => {
            const num = Number(b.getAttribute('data-ap-pkt-open'));
            try { await api.openLot(lotId, num); say(`Paquet ${num} ouvert dans l’Explorateur.`, 'info'); }
            catch (err) { say(err.message, 'err'); }
          });
        });
        host.querySelectorAll('[data-ap-pkt-sent]').forEach((cb) => {
          cb.addEventListener('change', async () => {
            const packetsSent = [...host.querySelectorAll('[data-ap-pkt-sent]')].filter((x) => x.checked).map((x) => Number(x.getAttribute('data-ap-pkt-sent')));
            const status = packetsSent.length && ['a-classer', 'prepare'].includes(l.status) ? { status: 'envoye' } : {};
            try {
              await api.updateLot(lotId, { packetsSent, ...status });
              await drawLot();
            } catch (err) { say(err.message, 'err'); }
          });
        });
        host.querySelector('#ap-lot-all-sent')?.addEventListener('click', async () => {
          try {
            await api.updateLot(lotId, { status: 'envoye', packetsSent: d.packets.map((p) => p.numero) });
            say('Lot marqué « envoyé ».', 'ok');
            await drawLot();
          } catch (err) { say(err.message, 'err'); }
        });
        host.querySelector('#ap-lot-report-save')?.addEventListener('click', async (ev) => {
          const btn = ev.currentTarget;
          const text = host.querySelector('#ap-lot-report')?.value || '';
          if (!text.trim()) { say('Colle d’abord la réponse de Gemini.', 'err'); return; }
          btn.disabled = true;
          try {
            const res = await api.saveLotReport(lotId, { text });
            const warn = (res.controles || []).filter((c) => c.etat === 'attention').length;
            say(`Réponse rangée (${String(res.file).split(/[\\/]/).pop()})${warn ? ` · ${warn} point(s) à vérifier` : ''}.`, warn ? 'info' : 'ok');
            await drawLot();
          } catch (err) {
            say(err.message, 'err');
            btn.disabled = false;
          }
        });
      } catch (err) {
        host.innerHTML = `<div class="ap-empty"><div class="ap-empty-card"><h3>Lot introuvable</h3><p>${escapeHtml(err.message)}</p></div></div>`;
      }
    };
    await drawLot();
    return {
      headings: [],
      get scrollContainer() { return host.querySelector('.ap-doc-scroll'); },
      syncTheme() {},
      search(query) { return contentRoot ? highlightSearch(contentRoot, query) : []; },
      getSelectionText() { return ''; },
      destroy() {},
    };
  }

  signal?.addEventListener('abort', destroy, { once: true });

  async function drawMarkdown() {
    // Changer de thème ou quitter la comparaison peut interrompre un rendu.
    dynamic?.abort();
    const current = new AbortController();
    dynamic = current;
    contentRoot.innerHTML = cachedMd.html;
    if (headingPrefix) {
      for (const h of contentRoot.querySelectorAll('[id]')) h.id = headingPrefix + h.id;
    }
    const dispose = await hydrateDynamicBlocks(contentRoot, cachedMd, current.signal);
    if (current.signal.aborted) dispose?.();
    else current.signal.addEventListener('abort', dispose, { once: true });
  }

  if (format === 'html') {
    const sep = rawUrl.includes('?') ? '&' : '?';
    const src = `${rawUrl}${sep}theme=${encodeURIComponent(theme())}`;
    host.innerHTML = `<iframe class="ap-iframe" title="${escapeHtml(doc.titre || doc.nom || 'Visuel HTML')}" sandbox="allow-scripts allow-downloads allow-modals" src="${escapeHtml(src)}"></iframe>`;
    iframeEl = host.querySelector('iframe');
  } else if (format === 'image' || format === 'svg') {
    let zoom = 1;
    let bg = 'auto';
    host.innerHTML = `
      <div class="ap-media-wrap">
        <div class="ap-media-bar">
          <div class="ap-media-group">
            <button type="button" class="btn btn-ghost btn-sm" data-ap-zoom="out" title="Zoom arrière">−</button>
            <span class="ap-zoom-val" data-ap-zoom-val>Ajusté</span>
            <button type="button" class="btn btn-ghost btn-sm" data-ap-zoom="in" title="Zoom avant">+</button>
            <button type="button" class="btn btn-ghost btn-sm" data-ap-zoom="100">100 %</button>
            <button type="button" class="btn btn-ghost btn-sm" data-ap-zoom="fit">Ajuster</button>
          </div>
          <div class="ap-media-group">
            <button type="button" class="btn btn-ghost btn-sm active" data-ap-bg="auto">Fond auto</button>
            <button type="button" class="btn btn-ghost btn-sm" data-ap-bg="check">Damier</button>
            <button type="button" class="btn btn-ghost btn-sm" data-ap-bg="dark">Sombre</button>
            <button type="button" class="btn btn-ghost btn-sm" data-ap-bg="light">Clair</button>
          </div>
        </div>
        <div class="ap-media-stage bg-auto" data-ap-media-stage>
          <img class="ap-media-img fit" src="${escapeHtml(rawUrl)}" alt="${escapeHtml(doc.titre || doc.nom || 'Visuel')}">
        </div>
      </div>`;
    const stage = host.querySelector('[data-ap-media-stage]');
    const img = host.querySelector('.ap-media-img');
    const zoomLabel = host.querySelector('[data-ap-zoom-val]');

    const applyZoom = (mode) => {
      if (mode === 'fit') {
        zoom = 1;
        img.classList.add('fit');
        img.style.width = '';
        zoomLabel.textContent = 'Ajusté';
        return;
      }
      img.classList.remove('fit');
      if (mode === 'in') zoom = Math.min(5, +(zoom * 1.25).toFixed(2));
      else if (mode === 'out') zoom = Math.max(0.2, +(zoom / 1.25).toFixed(2));
      else if (mode === '100') zoom = 1;
      const baseW = img.naturalWidth || 800;
      img.style.width = `${Math.round(baseW * zoom)}px`;
      zoomLabel.textContent = `${Math.round(zoom * 100)} %`;
    };

    host.querySelectorAll('[data-ap-zoom]').forEach((b) => b.addEventListener('click', () => applyZoom(b.getAttribute('data-ap-zoom'))));
    host.querySelectorAll('[data-ap-bg]').forEach((b) => b.addEventListener('click', () => {
      bg = b.getAttribute('data-ap-bg');
      stage.className = `ap-media-stage bg-${bg}`;
      host.querySelectorAll('[data-ap-bg]').forEach((x) => x.classList.toggle('active', x === b));
    }));
    const onWheel = (e) => {
      if (!e.ctrlKey && !e.shiftKey) return;
      e.preventDefault();
      applyZoom(e.deltaY < 0 ? 'in' : 'out');
    };
    stage.addEventListener('wheel', onWheel, { passive: false });
    cleanups.push(() => stage.removeEventListener('wheel', onWheel));
  } else if (format === 'code' || format === 'text') {
    const lines = String(doc.contenu || '').replace(/\r\n/g, '\n').split('\n');
    const gutter = lines.map((_, idx) => `<span>${idx + 1}</span>`).join('');
    host.innerHTML = `
      <div class="ap-doc-scroll">
        <div class="ap-code-view">
          <div class="ap-code-gutter" aria-hidden="true">${gutter}</div>
          <pre class="ap-code-pre"><code>${escapeHtml(doc.contenu || '')}</code></pre>
        </div>
      </div>`;
    contentRoot = host.querySelector('.ap-code-pre');
  } else {
    // Markdown enrichi
    const parsed = parseRichMarkdown(doc.contenu || '');
    cachedMd = parsed;
    headings = parsed.headings.map(h => ({ ...h, id: headingPrefix + h.id }));
    host.innerHTML = '<div class="ap-doc-scroll"><article class="md-body ap-article"></article></div>';
    contentRoot = host.querySelector('.ap-article');
    articles.set(contentRoot, { id: doc.id, contenu: doc.contenu, parsed });
    const copyCode = async (event) => {
      const btn = event.target.closest('.copy-code-btn');
      if (!btn) return;
      const codeEl = btn.closest('.code-block-wrap')?.querySelector('pre code');
      if (!codeEl) return;
      try {
        await navigator.clipboard.writeText(codeEl.textContent || '');
        btn.textContent = 'Copié ✓';
        setTimeout(() => { btn.textContent = 'Copier'; }, 1400);
        onCopied?.();
      } catch { /* refus */ }
    };
    contentRoot.addEventListener('click', copyCode);
    cleanups.push(() => contentRoot.removeEventListener('click', copyCode));
    await drawMarkdown();
  }

  return {
    headings,
    get scrollContainer() {
      return host.querySelector('.ap-doc-scroll');
    },
    async syncTheme() {
      if (dynamic?.signal.aborted || signal?.aborted) return;
      if (iframeEl?.contentWindow) {
        iframeEl.contentWindow.postMessage({ type: 'nexus-theme', theme: theme() }, '*');
      } else if (format === 'markdown' && cachedMd && contentRoot && (cachedMd.mermaidBlocks.length || cachedMd.chartBlocks.length)) {
        await drawMarkdown();
      }
    },
    search(query) {
      if (!contentRoot) return [];
      return highlightSearch(contentRoot, query);
    },
    getSelectionText() {
      const sel = window.getSelection();
      if (!sel || sel.isCollapsed || !host.contains(sel.anchorNode)) return '';
      return sel.toString().trim().slice(0, 600);
    },
    destroy,
  };
}
