import test from 'node:test';
import assert from 'node:assert/strict';
import { parseRichMarkdown } from '../public/js/apercu-render.mjs';
import { diffLignes, diffMots } from '../public/js/livrables-diff.mjs';
import { rectangle, zoneValide } from '../public/js/livrables-zones.mjs';
import { comparerLivrables, exporterLivrable } from '../public/js/livrables-rendu.mjs';

test('Livrables · numéros, insertions, suppressions et fin de ligne', () => {
  const d = diffLignes('A\r\nB\r\nC\r\nD\r\nE', 'A\nX\nB\nC\nE\n');
  assert.deepEqual(d.rows.map(r => [r.avant?.ligne, r.apres?.ligne, r.change]), [
    [1, 1, false], [undefined, 2, true], [2, 3, false], [3, 4, false], [4, undefined, true], [5, 5, false], [undefined, 6, true],
  ]);
  assert.equal(d.ajouts, 2);
  assert.equal(d.suppressions, 1);
  assert.equal(diffLignes('A\r\nB', 'A\nB').identique, true);
  assert.equal(diffLignes('', '').rows.length, 0);
  assert.equal(diffLignes('', 'A').ajouts, 1);
  assert.equal(diffLignes('A', '').suppressions, 1);
});

test('Livrables · l’alignement reste minimal et réversible avec des doublons', () => {
  const textes = ['a', 'b', 'c', 'a\nb', 'a\nb\nc', 'b\nc\na', 'a\na\nb\nc', 'c\nb\na\na', 'b\n\nb\n', 'b\na\nb\nb\na'];
  for (const a of textes) for (const b of textes) {
    const d = diffLignes(a, b);
    for (const [cle, texte] of [['avant', a], ['apres', b]]) {
      const cellules = d.rows.map(r => r[cle]).filter(Boolean);
      assert.equal(cellules.map(c => c.texte).join('\n'), texte);
      assert.ok(cellules.every((c, i) => c.ligne === i + 1));
    }
    const l = a.split('\n'), r = b.split('\n');
    const lcs = (i, j) => !i || !j ? 0 : l[i - 1] === r[j - 1]
      ? 1 + lcs(i - 1, j - 1) : Math.max(lcs(i - 1, j), lcs(i, j - 1));
    assert.equal(d.ajouts + d.suppressions, l.length + r.length - 2 * lcs(l.length, r.length));
  }
});

test('Livrables · comparaison bornée et position réelle du premier écart lointain', () => {
  const debut = 'commun\n'.repeat(100_000);
  const d = diffLignes(debut + 'prix 40', debut + 'prix 42');
  assert.match(d.avis, /ligne 100001, colonne 7/);
  assert.equal(d.rows[0].avant.ligne, 100001);
  assert.equal(d.rows[0].apres.texte, 'prix 42');
  assert.equal(d.identique, false);
  assert.equal(diffLignes(debut, debut).identique, true);
  assert.ok(diffLignes('A\n'.repeat(4000), 'B\n'.repeat(4000)).rows.length <= 6);
  const immense = 'x'.repeat(4 * 1024 * 1024);
  const long = diffLignes(immense, immense + 'y');
  assert.ok(long.rows[0].apres.texte.length < 1000);
  assert.match(long.rows[0].apres.texte, /xy$/);
});

test('Livrables · mots, espaces, code et caractères Unicode échappés', () => {
  assert.deepEqual(diffMots('Été 12 <a> ☀', 'Été 13 <b> ☀'), [
    'Été <del>12</del> &lt;<del>a</del>&gt; ☀', 'Été <ins>13</ins> &lt;<ins>b</ins>&gt; ☀',
  ]);
  assert.deepEqual(diffMots('a b', 'a  b'), ['a<del> </del>b', 'a<ins>  </ins>b']);
  assert.deepEqual(diffMots('', '<script>'), ['', '<ins>&lt;script&gt;</ins>']);
  assert.doesNotMatch(diffMots('<svg>'.repeat(2000), 'x')[0], /<svg>/);
});

test('Livrables · le texte littéral ne peut ni détourner ni dupliquer les blocs Markdown', () => {
  const source = ['@@AP_BLOCK_', '@@AP_BLOCK_0@@', '```mermaid', 'graph TD; A-->B;', '```'].join('\n');
  const parsed = parseRichMarkdown(source);
  assert.match(parsed.html, /@@AP_BLOCK_0@@/);
  assert.equal(parsed.html.match(/data-ap-mermaid/g)?.length, 1);
});

test('Livrables · normalisation des tracés inversés et refus des zones vides ou débordantes', () => {
  const zone = rectangle({ x: .75, y: .5 }, { x: .25, y: 0 });
  assert.deepEqual(zone, { x: .25, y: 0, w: .5, h: .5 });
  assert.equal(zoneValide(zone), true);
  for (const valeur of [null, { w: 0 }, { h: -1 }, { y: NaN }, { x: 1 }, { x: '0' }]) {
    assert.equal(zoneValide(valeur && { ...zone, ...valeur }), false);
  }
});

test('Livrables · une annulation préalable ne lance ni rendu ni téléchargement', async () => {
  const signal = AbortSignal.abort();
  await assert.rejects(comparerLivrables(null, {}, {}, { signal }), { name: 'AbortError' });
  await assert.rejects(exporterLivrable({ format: 'image' }, { signal }), { name: 'AbortError' });
  await assert.rejects(comparerLivrables(null, { format: 'lot' }, { format: 'markdown' }), /formats/);
});
