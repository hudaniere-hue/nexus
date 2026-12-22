import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { adressePublique, comparer, creerPages, lignes, verifierAdresse } from '../server/veilleur-pages.mjs';

const corps = (...l) => '<html><title>Mon école &eacute;</title><nav>Menu</nav><main>' + l.map((x) => `<p>${x}</p>`).join('') + '<p>' + 'Texte stable du site. '.repeat(25) + '</p></main><footer>Pied</footer></html>';
async function banc(t) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'pages-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const b = { temps: Number(new Date(2026, 11, 22, 10, 0)), html: corps('Rentrée le 5'), alertes: [], lus: 0 };
  b.options = {
    fichier: path.join(dir, 'pages.json'),
    ecrire: (f, d) => fs.writeFile(f, JSON.stringify(d)),
    maintenant: () => new Date(b.temps),
    signaler: async (a) => b.alertes.push(a),
    lireUrl: async () => { b.lus++; if (b.html === null) throw new Error('réseau'); return b.html; },
  };
  b.v = creerPages(b.options);
  b.jours = async (n = 1) => { b.temps += n * 86400000; await b.v.tic(); };
  return b;
}

test('adresses · seul le Web public, y compris par le nom', async () => {
  for (const ip of ['127.0.0.1', '10.1.2.3', '192.168.1.1', '172.20.0.1', '100.100.1.1', '169.254.169.254', '0.0.0.0', '224.0.0.1', '::1', 'fe80::1', 'fd00::1', '::ffff:127.0.0.1', '2002:7f00:1::', '64:ff9b::7f00:1'])
    assert.equal(adressePublique(ip), false, ip);
  for (const ip of ['8.8.8.8', '100.63.0.1', '172.32.0.1', '2a00:1450:4007::1']) assert.equal(adressePublique(ip), true, ip);
  const vers = (address) => async () => [{ address }];
  assert.equal(await verifierAdresse('https://exemple.fr/a#b', vers('8.8.8.8')), 'https://exemple.fr/a');
  for (const u of ['http://127.0.0.1:4242/', 'http://localhost/', 'https://pc.reseau.ts.net/', 'file:///c:/x', 'https://a:b@exemple.fr/', 'https://exemple.fr:8443/', 'http://[::1]/', 'http://nas/', 'http://2130706433/', 'pas une adresse'])
    await assert.rejects(verifierAdresse(u, vers('8.8.8.8')), undefined, u);
  await assert.rejects(verifierAdresse('https://piege.fr/', vers('192.168.1.10')), /publique/);
});

test('texte · menus et scripts retirés, accents, flux RSS', () => {
  const l = lignes('<nav>Menu</nav><script>x</script><h1>L&rsquo;&eacute;t&#233;</h1><p>Un<br>Deux</p><p>Deux</p>');
  assert.deepEqual(l, ['L’été', 'Deux']);
  assert.deepEqual(lignes('<rss><item><title><![CDATA[Article un]]></title></item><item><title>Article deux</title></item></rss>'), ['Article un', 'Article deux']);
});

test('comparaison · un compteur est ignoré, un prix ou une version compte', () => {
  assert.deepEqual(comparer(['Vu 12 fois', 'Prix 10 €', 'Version 1.2', 'A'], ['Vu 13 fois', 'Prix 9 €', 'Version 1.3', 'A', 'B']).ajouts, ['Prix 9 €', 'Version 1.3', 'B']);
  assert.deepEqual(comparer(['A', 'B'], ['A']).retraits, ['B']);
});

test('surveillance · repère, alerte unique, détail pour Dot, reprise après redémarrage', async (t) => {
  const b = await banc(t);
  const r = await b.v.surveiller({ url: 'https://exemple.fr/', chaque: 'jour', heure: '08:00' });
  assert.equal(r.page.nom, 'Mon école é');
  await b.v.tic();
  assert.equal(b.lus, 1);
  await b.jours();
  assert.equal(b.alertes.length, 0);
  b.html = corps('Rentrée le 5', 'Examen blanc avancé');
  b.v = creerPages(b.options);
  await b.jours();
  await b.v.tic();
  assert.equal(b.alertes.length, 1);
  assert.match(b.alertes[0].texte, /^Examen blanc avancé\. Demande à Dot/);
  assert.deepEqual((await b.v.voir({ id: r.page.id })).changements[0].ajouts, ['Examen blanc avancé']);
  await b.jours();
  assert.equal(b.alertes.length, 1);
  await b.jours(30);
  assert.equal(b.lus, 5, 'un long arrêt donne une seule lecture');
  await b.v.arreter({ id: r.page.id });
  await b.jours();
  assert.equal(b.lus, 5);
});

test('mot choisi · silence tant qu’il n’apparaît pas, sans tenir compte des accents', async (t) => {
  const b = await banc(t);
  await b.v.surveiller({ url: 'https://exemple.fr/', mot: 'résultats' });
  b.html = corps('Rentrée le 5', 'Cantine fermée');
  await b.jours();
  assert.equal(b.alertes.length, 0);
  b.html = corps('Rentrée le 5', 'Cantine fermée', 'RESULTATS en ligne');
  await b.jours();
  assert.equal(b.alertes.length, 1);
});

test('pannes · page vide ou injoignable jamais prise pour un changement, alerte à la troisième', async (t) => {
  const b = await banc(t);
  await b.v.surveiller({ url: 'https://exemple.fr/' });
  const bon = b.html;
  for (const h of [null, '<p>Erreur</p>']) { b.html = h; await b.jours(); }
  assert.equal(b.alertes.length, 0);
  await b.jours();
  assert.match(b.alertes[0].titre, /plus lisible/);
  await b.jours();
  assert.equal(b.alertes.length, 1);
  b.html = bon;
  await b.jours();
  assert.equal((await b.v.voir()).pages[0].probleme, undefined);
  assert.equal(b.alertes.length, 1);
});

test('jour choisi · chaque lundi tombe bien un lundi, heure à venir comprise', async (t) => {
  const b = await banc(t);
  const r = await b.v.surveiller({ url: 'https://exemple.fr/', jour: 'lundi', heure: '09:00' });
  assert.match(r.page.rythme, /^chaque semaine, prochaine lecture lun\. 28 déc/);
  const m = await b.v.surveiller({ url: 'https://exemple.fr/m', jour: 'mardi', heure: '18:00' });
  assert.match(m.page.rythme, /mar\. 22 déc/);
  assert.throws(() => b.v.surveiller({ url: 'https://exemple.fr/z', jour: 'lundredi' }), /Jour/);
});

test('flux · titres très courts acceptés, nouvelle version annoncée', async (t) => {
  const b = await banc(t);
  const flux = (...v) => '<?xml version="1.0"?><feed><title>Versions</title>' + v.map((x) => `<entry><title>${x}</title></entry>`).join('') + '</feed>';
  b.html = flux('1.6.2', '1.6.1');
  const r = await b.v.surveiller({ url: 'https://exemple.fr/releases.atom' });
  assert.equal(r.page.nom, 'Versions');
  b.html = flux('1.6.3', '1.6.2');
  await b.jours();
  assert.match(b.alertes[0].texte, /^1\.6\.3/);
});

test('refus · site sans texte, doublon, réglages invalides', async (t) => {
  const b = await banc(t);
  await b.v.surveiller({ url: 'https://exemple.fr/' });
  await assert.rejects(b.v.surveiller({ url: 'https://exemple.fr/' }), /déjà/);
  b.html = '<div id="root"></div><script>app()</script>';
  await assert.rejects(b.v.surveiller({ url: 'https://autre.fr/' }), /presque aucun texte/);
  for (const x of [{ chaque: 'minute' }, { heure: '25:00' }, { nom: 'x'.repeat(90) }]) assert.throws(() => b.v.surveiller({ url: 'https://autre.fr/', ...x }));
  assert.equal((await b.v.voir()).pages.length, 1);
});
