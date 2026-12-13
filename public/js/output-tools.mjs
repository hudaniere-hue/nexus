import { escapeHtml, renderMarkdown } from './markdown.mjs';

/**
 * Sorties (vague 4) : copier une réponse « mise en forme » (HTML dans le presse-papiers,
 * collable dans Word / Google Docs / un mail) et l'imprimer en A4 (ou l'enregistrer en PDF).
 */

const STYLES = {
  table: 'border-collapse:collapse;margin:6px 0',
  th: 'border:1px solid #999;padding:4px 8px;text-align:left;background:#eee',
  td: 'border:1px solid #999;padding:4px 8px;text-align:left;vertical-align:top',
  pre: 'background:#f4f4f4;border:1px solid #ddd;padding:8px;white-space:pre-wrap;font-family:Consolas,monospace;font-size:10pt',
  code: 'font-family:Consolas,monospace',
  blockquote: 'border-left:3px solid #bbb;margin:6px 0;padding-left:10px;color:#444',
};

/** HTML propre d'une réponse Markdown, sans les boutons de l'interface, avec des styles en ligne. */
export function exportHtml(raw) {
  const text = String(raw || '');
  if (!text.trim()) return '';
  return renderMarkdown(text)
    // Bloc de code : on garde seulement <pre><code>, sans la barre « langue + Copier ».
    .replace(/<div class="code-block-wrap"><div class="code-block-bar">[\s\S]*?<\/div>(<pre>[\s\S]*?<\/pre>)<\/div>/g, '$1')
    .replace(/<pre><code>/g, `<pre style="${STYLES.pre}"><code>`)
    .replace(/<code>/g, `<code style="${STYLES.code}">`)
    .replace(/<table>/g, `<table style="${STYLES.table}">`)
    .replace(/<th>/g, `<th style="${STYLES.th}">`)
    .replace(/<td>/g, `<td style="${STYLES.td}">`)
    .replace(/<blockquote>/g, `<blockquote style="${STYLES.blockquote}">`);
}

/** Document HTML d'une ou plusieurs sections [{ heading, markdown }] (heading facultatif). */
export function sectionsHtml(sections) {
  return sections
    .filter((s) => String(s.markdown || '').trim())
    .map((s) => `${s.heading ? `<h2>${escapeHtml(s.heading)}</h2>\n` : ''}${exportHtml(s.markdown)}`)
    .join('\n<hr>\n');
}

/** Texte brut équivalent (pour les applis qui n'acceptent pas le HTML). */
export function sectionsText(sections) {
  return sections
    .filter((s) => String(s.markdown || '').trim())
    .map((s) => `${s.heading ? `## ${s.heading}\n\n` : ''}${String(s.markdown).trim()}`)
    .join('\n\n---\n\n');
}

/**
 * Copie mise en forme. Renvoie 'html' (mise en forme gardée), 'text' (repli texte brut) ou 'empty'.
 */
export async function copyRich(sections) {
  const html = sectionsHtml(sections);
  const plain = sectionsText(sections);
  if (!html) return 'empty';
  const doc = `<div style="font-family:Calibri,Arial,sans-serif;font-size:11pt;line-height:1.4">${html}</div>`;
  if (window.ClipboardItem && navigator.clipboard?.write) {
    try {
      await navigator.clipboard.write([new ClipboardItem({
        'text/html': new Blob([doc], { type: 'text/html' }),
        'text/plain': new Blob([plain], { type: 'text/plain' }),
      })]);
      return 'html';
    } catch { /* repli ci-dessous */ }
  }
  // Repli : sélection d'un bloc caché puis copie classique (garde aussi la mise en forme).
  const holder = document.createElement('div');
  holder.setAttribute('contenteditable', 'true');
  holder.style.cssText = 'position:fixed;left:-9999px;top:0;opacity:0';
  holder.innerHTML = doc;
  document.body.appendChild(holder);
  const range = document.createRange();
  range.selectNodeContents(holder);
  const sel = window.getSelection();
  sel.removeAllRanges();
  sel.addRange(range);
  let ok = false;
  try { ok = document.execCommand('copy'); } catch { ok = false; }
  sel.removeAllRanges();
  holder.remove();
  if (ok) return 'html';
  await navigator.clipboard.writeText(plain);
  return 'text';
}

/** Message à afficher après copyRich. */
export function copyRichMessage(result) {
  if (result === 'empty') return ['Rien à copier.', 'info'];
  if (result === 'text') return ['Copié en texte brut (mise en forme refusée par le navigateur).', 'info'];
  return ['Copié avec la mise en forme : colle-le dans Word, Google Docs ou un mail.', 'ok'];
}

/**
 * Imprime en A4 (ou « Enregistrer en PDF » dans la fenêtre d'impression).
 * Le bloc #print-root est caché à l'écran et seul visible à l'impression (voir nexus.css).
 */
export function printSections(title, sections) {
  const html = sectionsHtml(sections);
  if (!html) return false;
  let root = document.getElementById('print-root');
  if (!root) {
    root = document.createElement('div');
    root.id = 'print-root';
    document.body.appendChild(root);
  }
  const date = new Date().toLocaleString('fr-FR', { dateStyle: 'long', timeStyle: 'short' });
  root.innerHTML = `<h1>${escapeHtml(title || 'Résultat NEXUS')}</h1>
<p class="print-meta">NEXUS · ${escapeHtml(date)}</p>
${html}`;
  window.print();
  return true;
}
