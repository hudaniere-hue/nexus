import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { creerVeille, trier } from '../server/veilleur-veille.mjs';

const VOIX = 'Voice mode (Gemini Live) is not supported on Antigravity Mobile.';
const EUROPE = 'available everywhere, except the European Economic Area (EEA)';
const page = (phrase) => `<html><script>var a="${phrase}"</script><p>Antigravity ${'mot '.repeat(1200)}</p><p>${phrase}</p></html>`;
async function banc(t) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'veille-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const b = { temps: Date.parse('2026-12-22T08:00:00Z'), journal: '# Journal\n\n## 1.6.2\n\n- Fixed voice mode typo.\n', voix: page(VOIX), europe: page(EUROPE), annonces: [], lus: 0 };
  b.options = {
    fichier: path.join(dir, 'veille.json'),
    ecrire: (f, d) => fs.writeFile(f, JSON.stringify(d)),
    maintenant: () => new Date(b.temps),
    signaler: async (a) => b.annonces.push(a.texte),
    lireUrl: async (url) => {
      b.lus++;
      const r = url.endsWith('CHANGELOG.md') ? b.journal : url.includes('voice') ? b.voix : b.europe;
      if (r === null) throw new Error('réseau');
      return r;
    },
  };
  b.v = creerVeille(b.options);
  b.jour = async (heures = 24) => { b.temps += heures * 3600000; await b.v.tic(); };
  await b.v.tic();
  return b;
}

test('tri · garde ce qui touche Dot, ignore les autres systèmes et les corrections', () => {
  const [v] = trier('## 1.6.3\n- Added voice mode to Remote Control on iOS.\n- Fixed voice mode crash.\n- Added voice mode on Linux.\n- Improved startup.\n- Changed PreToolUse hooks payload.\n### Autre\n## pas-une-version\n');
  assert.deepEqual(v.lignes.map((l) => [l.theme, l.fort]), [['voix', true], ['voix', false], ['outils', false]]);
});

test('première lecture silencieuse, puis une par jour, repère gardé après redémarrage', async (t) => {
  const b = await banc(t);
  assert.equal(b.annonces.length, 0);
  assert.equal(b.lus, 3);
  await b.jour(1);
  assert.equal(b.lus, 3);
  b.v = creerVeille(b.options);
  await b.jour(1);
  assert.equal(b.lus, 3);
  await b.jour(24);
  assert.equal(b.lus, 6);
  assert.equal((await b.v.voir()).derniereVersion, '1.6.2');
});

test('nouveauté utile annoncée une fois, détail gardé, version sans intérêt muette', async (t) => {
  const b = await banc(t);
  b.journal = '## 1.6.3\n- Improved startup speed.\n- Changed PreToolUse hooks payload.\n' + b.journal;
  await b.jour();
  assert.equal(b.annonces.length, 0);
  assert.match(JSON.stringify((await b.v.voir()).nouveautes), /PreToolUse/);
  b.journal = '## 1.6.10\n- Added voice mode to Antigravity Mobile.\n' + b.journal;
  await b.jour();
  await b.jour();
  assert.deepEqual(b.annonces, ['Antigravity 1.6.10 change la voix.']);
});

test('nouvelle branche · prévenir avant que Dot refuse de s’ouvrir, une seule fois', async (t) => {
  const b = await banc(t);
  b.journal = '## 1.7.0\n- Improved things.\n' + b.journal;
  await b.jour();
  b.journal = '## 1.7.1\n- Improved things.\n' + b.journal;
  await b.jour();
  assert.equal(b.annonces.length, 1);
  assert.match(b.annonces[0], /1\.7\.0 est sorti.*refuser de s’ouvrir/);
});

test('phrase disparue · confirmée par une deuxième lecture, jamais déduite d’une page cassée', async (t) => {
  const b = await banc(t);
  for (const cassee of [null, '', '<p>Erreur</p>', '<p>' + 'autre '.repeat(2000) + '</p>']) {
    b.voix = cassee;
    await b.jour();
    await b.jour();
  }
  assert.equal(b.annonces.length, 0);
  assert.match((await b.v.voir()).limite, /page de la voix/);
  b.voix = page('Voice mode is available on Antigravity Mobile.');
  await b.jour();
  assert.equal(b.annonces.length, 0);
  await b.jour(3);
  assert.equal(b.annonces.length, 1);
  assert.match(b.annonces[0], /voix.*À vérifier/);
  assert.match((await b.v.voir()).voixSurIphone, /n’est plus exclue/);
  await b.jour();
  assert.equal(b.annonces.length, 1);
});

test('journal illisible · repère conservé, nouvel essai trois heures plus tard ; veille coupée, aucun accès réseau', async (t) => {
  const b = await banc(t);
  const bon = b.journal;
  b.journal = null;
  await b.jour();
  assert.equal((await b.v.voir()).derniereVersion, '1.6.2');
  b.journal = '## 1.6.4\n- Added voice mode shortcuts.\n' + bon;
  await b.jour(3);
  assert.equal(b.annonces.length, 1);
  await b.v.regler({ active: false });
  const lus = b.lus;
  await b.jour(100);
  assert.equal(b.lus, lus);
  await assert.rejects(b.v.regler({ active: 'oui' }));
});
