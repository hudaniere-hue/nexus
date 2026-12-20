import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

test('Navigation principale : Échanges IA conserve sa pastille juste avant Historique', async () => {
  const html = await readFile(new URL('../public/index.html', import.meta.url), 'utf8');
  const menu = html.match(/<nav class="nav-menu"[^>]*>([\s\S]*?)<\/nav>/)?.[1];
  assert.ok(menu);
  const views = [...menu.matchAll(/data-view="([^"]+)"/g)].map(m => m[1]);
  assert.equal(views.filter(id => id === 'threads').length, 1);
  assert.equal(views[views.indexOf('threads') + 1], 'library');
  assert.match(menu, /data-view="threads"[^>]*>[\s\S]*?Échanges IA[\s\S]*?id="nav-threads-pill"/);
  assert.doesNotMatch(menu, /nav-group|nav-item-minor|data-view="(demande|missions|arena)"/);
  assert.match(html, /id="open-palette-btn"/);
});
