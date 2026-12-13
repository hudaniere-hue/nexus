import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { exportHtml, sectionsHtml, sectionsText } from '../public/js/output-tools.mjs';

describe('Vague 4 : sorties mises en forme', () => {
  it('exportHtml retire la barre des blocs de code et met des styles en ligne', () => {
    const md = '# Titre\n\nTexte **gras**.\n\n```js\nconst a = 1;\n```\n\n| A | B |\n|---|---|\n| 1 | 2 |\n\n> citation';
    const html = exportHtml(md);
    assert.match(html, /<h1>Titre<\/h1>/);
    assert.match(html, /<strong>gras<\/strong>/);
    assert.doesNotMatch(html, /code-block-bar|copy-code-btn|Copier/);
    assert.match(html, /<pre style="[^"]+"><code style="[^"]+">const a = 1;<\/code><\/pre>/);
    assert.match(html, /<table style="border-collapse:collapse/);
    assert.match(html, /<th style="border:1px solid #999/);
    assert.match(html, /<td style="border:1px solid #999/);
    assert.match(html, /<blockquote style="/);
  });

  it('exportHtml échappe le HTML brut et rend vide une sortie vide', () => {
    assert.equal(exportHtml(''), '');
    assert.equal(exportHtml('   \n '), '');
    const html = exportHtml('<script>alert(1)</script> <img src=x onerror=alert(1)>');
    assert.doesNotMatch(html, /<script|<img/);
    assert.match(html, /&lt;script&gt;/);
  });

  it('sectionsHtml / sectionsText : titres de section, séparateurs, sections vides ignorées', () => {
    const sections = [
      { heading: 'Gemini <portable>', markdown: 'Réponse A' },
      { heading: 'Vide', markdown: '  ' },
      { heading: 'Claude', markdown: 'Réponse B' },
    ];
    const html = sectionsHtml(sections);
    assert.match(html, /<h2>Gemini &lt;portable&gt;<\/h2>/);
    assert.doesNotMatch(html, /Vide/);
    assert.equal(html.split('<hr>').length, 2);
    assert.equal(sectionsText(sections), '## Gemini <portable>\n\nRéponse A\n\n---\n\n## Claude\n\nRéponse B');
    assert.equal(sectionsHtml([{ markdown: 'Seul' }]), '<p>Seul</p>');
  });
});
