import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { dialHtml } from '../public/js/dial.mjs';
import { pontScript } from '../server/t3-relais.mjs';

const lire = (f) => fs.readFileSync(new URL(`../${f}`, import.meta.url), 'utf8');

test('jauge du quota : rien sans quota lu, le vrai chiffre sinon, 0 % si épuisé', () => {
  assert.equal(dialHtml(null), '');
  assert.equal(dialHtml({ known: false }), '');
  const q = { known: true, fiveHour: { remainingPct: 74, resetAt: '2026-12-13T18:30:00Z' }, weekly: { remainingPct: 86, resetAt: null } };
  assert.match(dialHtml(q), /dial-val">74 %/);
  assert.match(dialHtml(q, '7j'), /dial-val">86 %[\s\S]*inconnue/);
  assert.match(dialHtml({ ...q, exhaustedUntil: '2026-12-13T18:30:00Z' }), /dial-val">0 %/);
  assert.match(dialHtml({ known: true, fiveHour: null, weekly: q.weekly }), /86 %/);
});

test('thème de T3 : version sombre et version claire complètes, en couleurs simples', () => {
  const t = JSON.parse(lire('outils/t3-theme-nexus-studio.json'));
  assert.equal(t.appearance, 'dark');
  assert.deepEqual(Object.keys(t.variants.light).sort(), Object.keys(t.colors).sort());
  for (const c of [...Object.values(t.colors), ...Object.values(t.variants.light)]) assert.match(c, /^#[0-9a-f]{6}$/i);
});

test('le pont T3 suit le thème de NEXUS seulement avec le thème « nexus-studio »', () => {
  const s = pontScript(['http://127.0.0.1:4242']);
  assert.doesNotThrow(() => new Function(s));
  assert.match(s, /choisi !== null && choisi !== 'nexus-studio'\) return/);
});

test('style : le thème est posé avant l’affichage, et chaque variable sert en clair et en sombre', () => {
  const html = lire('public/index.html');
  assert.ok(html.indexOf('nexus.theme') < html.indexOf('</head>'));
  const css = lire('public/css/soft-ui.css');
  const vars = (bloc) => new Set([...bloc.matchAll(/(--[\w-]+):/g)].map((m) => m[1]));
  const [sombre, clair] = [css.split(':root {')[1].split('}')[0], css.split(':root[data-theme="clair"] {')[1].split('}')[0]].map(vars);
  for (const v of sombre) if (!v.startsWith('--radius')) assert.ok(clair.has(v), `${v} manque en clair`);
});
