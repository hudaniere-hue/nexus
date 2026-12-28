import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import vm from 'node:vm';
import path from 'node:path';
import { brancherAtelier, capaciteAtelier, cibleAtelier, insererBrouillon } from '../public/js/atelier-pont.mjs';

const ecouter = server => new Promise(resolve => server.listen(0, '127.0.0.1', () => resolve(server.address().port)));
const fermer = server => new Promise(resolve => { server.close(resolve); server.closeAllConnections(); });

test('Relais HTTP et collage dans T3 0.1.16 simulé · aucun contact avec T3 ou les données réelles', async t => {
  const appels = [];
  const nexus = http.createServer((req, res) => {
    const url = new URL(req.url, 'http://127.0.0.1');
    appels.push([req.method, url.pathname, url.searchParams.get('projetT3')]);
    res.end(JSON.stringify({ connu: true, projetId: 'nexus-1' }));
  });
  const html = '<html><head><title>Essai</title></head><body>Texte privé</body></html>';
  const t3 = http.createServer((req, res) => {
    res.writeHead(200, {
      'content-type': 'text/html',
      'content-security-policy': "default-src 'self'; sandbox allow-scripts; frame-ancestors 'none'",
    });
    res.end(html);
  });
  t.after(() => Promise.all([fermer(nexus), fermer(t3)]));
  const nexusPort = await ecouter(nexus);
  const origineParent = 'http://127.0.0.1:' + nexusPort;
  process.env.NEXUS_PORT = String(nexusPort);
  process.env.NEXUS_DATA_DIR = path.join(import.meta.dirname, '.fixture-atelier-' + process.pid);
  const { createT3Relay, PONT_PATH } = await import('../server/t3-relais.mjs');
  const relais = createT3Relay({ port: 0, cible: await ecouter(t3), nexusPort });
  const origine = 'http://127.0.0.1:' + await ecouter(relais);
  t.after(() => relais.closeNow());
  const chemin = '/draft/cle';
  const page = await fetch(origine + chemin, { headers: { accept: 'text/html' } });
  assert.ok((await page.text()).includes(PONT_PATH));
  for (const route of ['/api/assets/fixture.A-a_01/rapport.html?inline', '/api/assets/id/sous/document.html']) {
    const asset = await fetch(origine + route, { headers: { accept: 'text/html' } });
    assert.equal(await asset.text(), html);
    assert.match(asset.headers.get('content-security-policy'), /sandbox allow-scripts/);
  }
  assert.equal((await fetch(origine + PONT_PATH, { headers: { origin: 'http://autre.invalid' } })).status, 403);
  const script = await (await fetch(origine + PONT_PATH)).text();
  const vraiFetch = globalThis.fetch;
  t.mock.method(globalThis, 'fetch', route => {
    assert.ok(route.startsWith('/api/t3/affiche?'));
    return vraiFetch(origineParent + route);
  });

  const fichier = { threadId: 'fil-1', environmentId: 'env-1', projectId: 't3-1', promotedTo: null };
  const stockage = { version: 9, state: {
    draftsByThreadKey: { cle: { prompt: 'Texte privé' } },
    draftThreadsByThreadKey: { cle: fichier },
  } };
  const messages = [], collages = [], fonctions = {}, lieu = { pathname: chemin, ancestorOrigins: [origineParent] };
  let battement, traiter, dialogue = false;
  const parent = { postMessage: (data, origin) => {
    assert.equal(origin, origineParent);
    messages.push(data);
    traiter = pont.recevoir({ source: cadreT3, origin: origine, data });
  } };
  const cadreT3 = {
    parent, addEventListener: (nom, fn) => { fonctions[nom] = fn; },
    getSelection: () => ({ removeAllRanges() {}, addRange() {} }),
    postMessage: (data, origin, ports) => {
      assert.equal(origin, origine);
      assert.equal(data.type, 'nexus-notes-brouillon');
      fonctions.message({ source: parent, origin: origineParent, data, ports });
    },
  };
  const cadre = { origine, chemin, environnement: 'env-1', pret: true };
  globalThis.window = new EventTarget();
  const pont = brancherAtelier({
    cadre, fenetre: () => cadreT3, visible: () => true, local: id => id === 'nexus-1',
    projetActif: () => 'nexus-1', afficher() {},
  });
  t.after(() => { pont.oublier(); delete globalThis.window; });
  const champ = {
    textContent: 'Déjà présent', isConnected: true, getClientRects: () => [1], getAttribute() {}, focus() {},
    dispatchEvent(e) {
      assert.equal(e.type, 'paste');
      collages.push(e.clipboardData.html);
      this.textContent += e.clipboardData.html.replace(/<br>/g, '\n').replaceAll('&lt;', '<');
    },
  };
  const contexte = {
    window: cadreT3, location: lieu, setInterval: fn => { battement = fn; }, setTimeout: fn => fn(),
    localStorage: { getItem(k) { assert.equal(k, 't3code:composer-drafts:v1'); return JSON.stringify(stockage); } },
    document: {
      querySelectorAll(q) {
        if (q.startsWith('[data-testid="composer-editor"]')) return [champ];
        assert.match(q, /role=dialog/);
        return dialogue ? [champ] : [];
      },
      createElement: tag => tag === 'br' ? '<br>' : { outerHTML: '', append(v) { this.outerHTML += v; } },
      createTextNode: texte => texte.replaceAll('<', '&lt;'),
      createRange: () => ({ selectNodeContents() {}, collapse() {} }),
    },
    DataTransfer: class { setData(type, html) { assert.equal(type, 'text/html'); this.html = html; } },
    ClipboardEvent: class { constructor(type, options) { this.type = type; this.clipboardData = options.clipboardData; } },
  };
  vm.runInNewContext(script, { ...contexte, location: { ...lieu, ancestorOrigins: ['http://autre.invalid'] } });
  assert.deepEqual(messages, []);
  vm.runInNewContext(script, contexte);
  await traiter;
  assert.deepEqual(cibleAtelier(), { projectId: 'nexus-1', threadId: 'fil-1', environmentId: 'env-1', projetT3: 't3-1', chemin });
  assert.equal(capaciteAtelier(), 'brouillon');
  const demande = { ...cibleAtelier(), texte: '## Titre\n<texte>' };
  const data = { ...demande, type: 'nexus-notes-brouillon', version: 1 };
  fonctions.message({ data, origin: origineParent, source: {}, ports: [{}] });
  fonctions.message({ data, origin: 'null', source: parent, ports: [{}] });
  assert.deepEqual(collages, []);
  assert.deepEqual(await insererBrouillon(demande), { ok: true, code: 'ajoute' });
  assert.deepEqual(collages, ['<br><br>## Titre<br>&lt;texte>']);
  assert.equal(champ.textContent, 'Déjà présent\n\n## Titre\n<texte>');
  // Le passage Notes existant ne précise pas de numéro de version.
  const { port1, port2 } = new MessageChannel();
  const recu = new Promise(resolve => { port1.onmessage = e => resolve(e.data); });
  fonctions.message({
    source: parent, origin: origineParent, ports: [port2],
    data: { type: 'nexus-notes-brouillon', chemin, projetT3: 't3-1', texte: 'Passage' },
  });
  assert.deepEqual(await recu, { ok: true, code: 'ajoute' });
  port1.close();
  assert.equal(champ.textContent, 'Déjà présent\n\n## Titre\n<texte>\n\nPassage');
  dialogue = true;
  assert.equal((await insererBrouillon(demande)).code, 'champ');
  dialogue = false;
  fichier.threadId = 'nouveau';
  assert.equal((await insererBrouillon(demande)).code, 'onglet');
  fichier.promotedTo = 'fil-1';
  assert.equal((await insererBrouillon(demande)).code, 'projet');
  battement();
  await traiter;
  assert.equal(cibleAtelier(), null);
  assert.equal(collages.length, 2);
  assert.ok(appels.every(a => a.join(' ') === 'GET /api/t3/affiche t3-1'));
  assert.doesNotMatch(JSON.stringify(messages), /présent|privé|Titre/);
});
