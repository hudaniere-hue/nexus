// Test d’intégration facultatif, sans dépendance ni service NEXUS.
// NEXUS_TEST_CHROMIUM = chemin de l’exécutable Chrome/Chromium. Profil jetable.
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import http from 'node:http';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

async function scenario() {
  const { activerZone, comparerLivrables, exporterLivrable, montrerZone } = await import('/js/livrables-rendu.mjs');
  const { renderDocumentView } = await import('/js/apercu-render.mjs');
  const { pageAutonome } = await import('/js/livrables-export.mjs');
  const verifier = (condition, message) => { if (!condition) throw new Error(message); };
  const stage = document.querySelector('#scene');
  const pause = () => new Promise(resolve => setTimeout(resolve, 50));
  const avant = { id: 'ap-avant', revision: 1, format: 'markdown', titre: 'Rapport', contenu: '# Rapport\n\nPrix 10 €\n' + 'stable\n'.repeat(80) };
  const apres = { ...avant, id: 'ap-apres', revision: 2, contenu: avant.contenu.replace('10', '15') + '\nSuite' };
  const controleur = new AbortController();
  const comparaison = await comparerLivrables(stage, avant, apres, { signal: controleur.signal });
  verifier(stage.querySelector('del')?.textContent === '10' && stage.querySelector('ins')?.textContent === '15', 'Écart absent');
  verifier(stage.querySelectorAll('[data-lr-ecart]').length === 2, 'Deux écarts attendus');
  stage.querySelector('[data-sens="1"]').click();
  verifier(stage.querySelector('.lr-courant'), 'Navigation entre écarts');
  stage.querySelector('summary').click();
  await pause();
  verifier(stage.querySelectorAll('.lr-pli .lr-ligne').length > 50, 'Dépliage');
  stage.querySelector('[data-lr-mode="visuel"]').click();
  await pause();
  const titres = stage.querySelectorAll('.ap-article h1');
  verifier(titres.length === 2 && titres[0].id !== titres[1].id, 'Sommaires séparés');
  stage.style.width = '310px';
  verifier(titres[0].getBoundingClientRect().top < titres[1].getBoundingClientRect().top && stage.scrollWidth <= 310, 'Rendu étroit');
  stage.style.width = '880px';
  verifier(titres[0].getBoundingClientRect().left < titres[1].getBoundingClientRect().left, 'Rendu large');
  controleur.abort();
  comparaison.destroy();
  verifier(!stage.children.length, 'Comparaison détruite');

  const cible = { ...apres, format: 'html', contenu: '<meta http-equiv="refresh" content="0;url=/fuite"><h2>Démo</h2><script>fetch("/fuite")</script><img src="/fuite" onerror="fetch(1)"><iframe src="/fuite"></iframe><a href="/fuite">Lien</a><style>body{background:url(/fuite)}</style><details><summary>Test</summary>Texte</details>' };
  const htmlVue = await comparerLivrables(stage, cible, { ...cible, id: 'ap-avant', revision: 1 });
  const cadres = stage.querySelectorAll('iframe');
  verifier(cadres.length === 2 && [...cadres].every(c => c.getAttribute('sandbox') === 'allow-scripts allow-downloads allow-modals'), 'Isolation des visuels');
  htmlVue.destroy();
  const rendu = await renderDocumentView(stage, cible, { rawUrl: '/api/apercus/ap-apres/rendu' });
  const resultats = [];
  const touche = (key, shiftKey = false) => document.activeElement.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, key, shiftKey }));
  const annuler = activerZone(stage, z => resultats.push(z));
  touche('Escape');
  annuler();
  verifier(resultats.length === 1 && resultats[0] === null, 'Annulation unique');
  activerZone(stage, z => resultats.push(z));
  touche('ArrowRight'); touche('ArrowDown', true); touche('Enter');
  verifier(resultats[1].x > .35 && resultats[1].h > .2, 'Zone au clavier');
  activerZone(stage, z => resultats.push(z));
  const surface = stage.querySelector('.lr-surface');
  const r = surface.getBoundingClientRect();
  // Un événement synthétique n’a pas d’identifiant matériel capturable.
  surface.setPointerCapture = () => {};
  const doigt = (type, x, y) => surface.dispatchEvent(new PointerEvent(type, {
    pointerId: 7, isPrimary: true, pointerType: 'touch', clientX: r.left + x * r.width, clientY: r.top + y * r.height,
  }));
  doigt('pointerdown', .75, .7); doigt('pointermove', .3, .25); doigt('pointerup', .25, .2);
  verifier(Math.abs(resultats[2].w - .5) < .001 && Math.abs(resultats[2].h - .5) < .001, 'Zone tactile inversée');
  const enlever = montrerZone(stage, resultats[2]);
  verifier(stage.querySelector('.lr-zone').style.width === '50%', 'Repositionnement');
  enlever();
  rendu.destroy();
  verifier(!stage.querySelector('.lr-calque'), 'Nettoyage des zones');

  const visuel = await renderDocumentView(stage, { ...apres, format: 'svg' }, { rawUrl: '/api/apercus/ap-vecteur/rendu' });
  const dessin = stage.querySelector('img');
  await dessin.decode();
  const retirer = montrerZone(stage, { x: .6, y: .65, w: .2, h: .15 });
  const positionCorrecte = () => {
    const z = stage.querySelector('.lr-zone').getBoundingClientRect();
    const img = dessin.getBoundingClientRect();
    return Math.abs(z.left - img.left - img.width * .6) < 1 && Math.abs(z.height - img.height * .15) < 1;
  };
  verifier(positionCorrecte(), 'Repère sur image ajustée');
  stage.querySelector('[data-ap-zoom="100"]').click();
  const defilement = stage.querySelector('.ap-media-stage');
  defilement.scrollTop = 90;
  defilement.scrollLeft = 160;
  await pause();
  verifier(defilement.scrollTop > 0 && positionCorrecte(), 'Repère après zoom et défilement');
  retirer();
  visuel.destroy();

  const ouvrir = async doc => {
    const html = await pageAutonome(doc);
    const url = URL.createObjectURL(new Blob([html], { type: 'text/html' }));
    const cadre = document.createElement('iframe');
    const lu = new Promise(resolve => { cadre.onload = resolve; });
    cadre.src = url;
    document.body.append(cadre);
    await lu;
    const copie = cadre.contentDocument;
    verifier(copie && !copie.querySelector('script,a[href],link,img[src^="/"]'), 'Export actif ou référence extérieure');
    for (const img of copie.images) verifier(img.naturalWidth > 0 && img.src.startsWith('data:image/'), 'Image autonome illisible');
    URL.revokeObjectURL(url);
    return copie;
  };
  const copie = await ouvrir({ ...cible, titre: '</title><script>fetch("/fuite")</script>', notes: [
    { auteur: 'A', texte: '<img src="/fuite">', zone: resultats[2], statut: 'traitee', extrait: 'Démo' },
    { auteur: 'B', texte: 'Test', aReplacer: true, zone: resultats[2] },
  ] });
  const cadre = copie.querySelector('iframe');
  verifier(cadre.getAttribute('sandbox') === '' && !cadre.contentDocument, 'Sandbox autonome');
  verifier(!cadre.srcdoc.includes('/fuite') && cadre.srcdoc.includes('<details>'), 'HTML isolé et nettoyé');
  verifier(copie.querySelectorAll('.repere').length === 1 && copie.body.textContent.includes('Traitée') && copie.body.textContent.includes('À replacer'), 'Annotations');
  const rapport = { ...apres, contenu: [
    '# Bilan', '[Lien](https://exemple.invalid)', '```mermaid', 'graph TD; A-->B;', '```',
    '```chart', '{"type":"bar","data":{"labels":["A"],"datasets":[{"data":[10]}]}}', '```',
  ].join('\n') };
  const source = await ouvrir(rapport);
  verifier(source.querySelectorAll('pre').length === 2, 'Repli sans graphique déjà rendu');
  const vue = await renderDocumentView(stage, rapport);
  verifier(!stage.querySelector('.ap-diagram-err'), stage.querySelector('.ap-diagram-err')?.textContent);
  const articles = await ouvrir({ ...rapport });
  verifier(articles.images.length === 2, 'Mermaid et Chart.js intégrés');
  const xml = atob(articles.images[0].src.split(',')[1]);
  verifier(xml.includes('<style') && xml.includes('<path') && xml.includes('foreignObject'), 'Structure Mermaid et styles préservés');
  const canvas = stage.querySelector('canvas');
  verifier(window.Chart.getChart(canvas), 'Chart.js actif');
  document.documentElement.dataset.theme = 'sombre';
  await vue.syncTheme();
  const nouveau = stage.querySelector('canvas');
  verifier(!window.Chart.getChart(canvas) && window.Chart.getChart(nouveau), 'Rendu après changement de thème');
  vue.destroy();
  verifier(!window.Chart.getChart(nouveau), 'Chart.js détruit');
  const svg = await ouvrir({ ...apres, format: 'svg', contenu: '<svg xmlns="http://www.w3.org/2000/svg" width="100" height="80"><script>fetch("/fuite")</script><circle r="50"/><image href="/fuite"/></svg>' });
  verifier(svg.images.length === 1 && !atob(svg.images[0].src.split(',')[1]).includes('/fuite'), 'SVG inerte');
  const image = await ouvrir({ ...apres, id: 'ap-image', format: 'image' });
  verifier(image.images[0].naturalWidth === 1, 'Image binaire');
  const texte = await ouvrir({ ...apres, format: 'code', contenu: '<script>fetch("/fuite")</script>' });
  verifier(texte.querySelector('pre').textContent.includes('<script>'), 'Texte échappé');
  let fichier;
  document.addEventListener('click', e => {
    if (e.target.download) { e.preventDefault(); fichier = e.target; }
  });
  await exporterLivrable({ ...apres, titre: 'Bilan / été' });
  verifier(fichier?.download === 'Bilan-été-r2.html' && fichier.href.startsWith('blob:') && !fichier.isConnected, 'Déclenchement du téléchargement');
  verifier((await (await fetch(fichier.href)).text()).includes('Prix 15'), 'Contenu téléchargé');
}

const executable = process.env.NEXUS_TEST_CHROMIUM;
test('Livrables · intégration dans Chromium isolé', { skip: !executable && 'Définir NEXUS_TEST_CHROMIUM pour ce test' }, async () => {
  const racine = fileURLToPath(new URL('../', import.meta.url));
  const profil = await fs.mkdtemp(path.join(racine, '.tmp-livrables-chromium-'));
  const fuites = [];
  // --dump-dom attend le chargement complet. Garder une ressource en attente
  // jusqu'au bilan évite une course entre les sous-cadres et l’horloge simulée.
  const fin = Promise.withResolvers();
  const serveur = http.createServer(async (req, res) => {
    const envoyer = (type, corps) => { res.writeHead(200, { 'Content-Type': type }); res.end(corps); };
    const route = req.url.split('?')[0];
    if (route === '/') return envoyer('text/html; charset=utf-8', `<!doctype html><html lang="fr" data-theme="clair">
      <link rel="icon" href="data:,"><link rel="stylesheet" href="/css/soft-ui.css"><link rel="stylesheet" href="/css/apercu.css">
      <link rel="stylesheet" href="/livrables-rendu.css"><div id="scene" class="ap-stage" style="width:880px;height:520px"></div>
      <img hidden src="/attendre"><script type="module" src="/essai.mjs"></script></html>`);
    if (route === '/attendre') { await fin.promise; res.writeHead(204); return res.end(); }
    if (route === '/fini') { fin.resolve(); res.writeHead(204); return res.end(); }
    if (route === '/essai.mjs') return envoyer('text/javascript; charset=utf-8', `(${scenario})().then(
      () => document.body.textContent = 'ESSAI RÉUSSI',
      e => document.body.textContent = 'ÉCHEC ' + e.stack
    ).finally(() => fetch('/fini'));`);
    if (route === '/api/apercus/ap-image/rendu') return envoyer('image/png', Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=', 'base64'));
    if (route === '/api/apercus/ap-vecteur/rendu') return envoyer('image/svg+xml', '<svg xmlns="http://www.w3.org/2000/svg" width="1400" height="900"><rect width="100%" height="100%"/></svg>');
    if (/^\/api\/apercus\/ap-a(?:vant|pres)\/rendu$/.test(route)) return envoyer('text/html', '<p>Visuel</p>');
    if (/^\/(?:js\/[\w-]+\.mjs|vendor\/(?:mermaid|chart.umd)\.min\.js|css\/(?:soft-ui|apercu)\.css|livrables-rendu\.css)$/.test(route)) {
      const fichier = await fs.readFile(path.join(racine, 'public', route)).catch(() => null);
      if (fichier) return envoyer(route.endsWith('.css') ? 'text/css' : 'text/javascript', fichier);
    }
    fuites.push(route);
    res.writeHead(404);
    res.end();
  });
  try {
    await new Promise(resolve => serveur.listen(0, '127.0.0.1', resolve));
    const { stdout } = await promisify(execFile)(executable, [
      '--headless=new', '--disable-gpu', '--no-first-run', '--no-default-browser-check', '--disable-background-networking',
      '--disable-component-update', '--disable-sync', '--disable-extensions', '--no-proxy-server', '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1',
      `--user-data-dir=${profil}`, '--dump-dom', `http://127.0.0.1:${serveur.address().port}/`,
    ], { windowsHide: true, timeout: 35000, maxBuffer: 8 * 1024 * 1024 });
    assert.ok(stdout.includes('ESSAI RÉUSSI'), stdout.slice(-1400));
    assert.deepEqual(fuites, []);
  } finally {
    fin.resolve();
    serveur.closeAllConnections();
    serveur.close();
    if (path.dirname(profil) === path.resolve(racine) && path.basename(profil).startsWith('.tmp-livrables-chromium-')) {
      await fs.rm(profil, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    }
  }
});
