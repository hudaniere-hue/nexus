import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import { createNexusServer } from '../server/index.mjs';
import { isPrivateImagePath, renderHtmlForIframe } from '../server/apercus.mjs';
import { setLotClipboardForTests, setLotOpenerForTests } from '../server/lots.mjs';
import { pontScript } from '../server/t3-relais.mjs';
import { parseRichMarkdown } from '../public/js/apercu-render.mjs';

const execFileAsync = promisify(execFile);
const NEXUS_CLI = fileURLToPath(new URL('../outils/nexus.mjs', import.meta.url));

async function withServer(fn) {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'nexus-apercus-test-'));
  const dataDir = path.join(tmpDir, 'data');
  const projDir = path.join(tmpDir, 'projet-demo');
  const privImgDir = path.join(tmpDir, 'images', 'creations');
  await fs.mkdir(path.join(projDir, 'docs'), { recursive: true });
  await fs.mkdir(path.join(projDir, '.git'), { recursive: true });
  await fs.mkdir(privImgDir, { recursive: true });
  await fs.writeFile(path.join(projDir, 'README.md'), '# Démo\n\n## Détails\nTexte de test.\n', 'utf8');
  await fs.writeFile(path.join(projDir, 'docs', 'rapport.html'), '<h1>Visuel</h1><p>OK</p>', 'utf8');
  await fs.writeFile(path.join(projDir, '.env'), 'SECRET=ne-jamais-lire', 'utf8');
  await fs.writeFile(path.join(projDir, '.git', 'HEAD'), 'ref: refs/heads/main', 'utf8');
  await fs.writeFile(path.join(privImgDir, 'prive.png'), Buffer.from([137, 80, 78, 71]));

  const prevData = process.env.NEXUS_DATA_DIR;
  const prevDrive = process.env.NEXUS_NO_DRIVE_WATCH;
  const prevQuota = process.env.NEXUS_NO_QUOTA;
  const prevMaj = process.env.NEXUS_NO_MAJ_CHECK;
  process.env.NEXUS_DATA_DIR = dataDir;
  process.env.NEXUS_NO_DRIVE_WATCH = '1';
  process.env.NEXUS_NO_QUOTA = '1';
  process.env.NEXUS_NO_MAJ_CHECK = '1';

  const server = await createNexusServer();
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  const base = `http://127.0.0.1:${port}`;

  const req = async (route, { method = 'GET', body, headers = {} } = {}) => {
    const res = await fetch(`${base}${route}`, {
      method,
      headers: {
        ...(method !== 'GET' ? { 'Content-Type': 'application/json' } : {}),
        ...headers,
      },
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    const text = await res.text();
    let json = null;
    try { json = JSON.parse(text); } catch { /* pas du json */ }
    return { status: res.status, headers: res.headers, text, json };
  };

  try {
    await fn({ base, port, req, projDir, privImgDir, dataDir });
  } finally {
    server.closeAllConnections?.();
    await new Promise((resolve) => server.close(resolve));
    if (prevData === undefined) delete process.env.NEXUS_DATA_DIR; else process.env.NEXUS_DATA_DIR = prevData;
    if (prevDrive === undefined) delete process.env.NEXUS_NO_DRIVE_WATCH; else process.env.NEXUS_NO_DRIVE_WATCH = prevDrive;
    if (prevQuota === undefined) delete process.env.NEXUS_NO_QUOTA; else process.env.NEXUS_NO_QUOTA = prevQuota;
    if (prevMaj === undefined) delete process.env.NEXUS_NO_MAJ_CHECK; else process.env.NEXUS_NO_MAJ_CHECK = prevMaj;
    await fs.rm(tmpDir, { recursive: true, force: true }).catch(() => {});
  }
}

test('parseRichMarkdown : sommaire, callouts, mermaid, chart.js, checklists et échappement XSS', () => {
  const md = [
    '# Titre principal',
    '## Architecture',
    '> [!WARNING]',
    '> Vérifier <script>alert(1)</script> avant prod',
    '- [x] Fait',
    '- [ ] Reste',
    '```mermaid',
    'graph TD; A-->B;',
    '```',
    '```chart',
    '{"type":"bar","data":{"labels":["A"],"datasets":[{"data":[10]}]}}',
    '```',
    '### Conclusion',
  ].join('\n');

  const res = parseRichMarkdown(md);
  assert.equal(res.headings.length, 3);
  assert.equal(res.headings[0].text, 'Titre principal');
  assert.equal(res.headings[1].level, 2);
  assert.equal(res.mermaidBlocks.length, 1);
  assert.equal(res.chartBlocks.length, 1);
  assert.match(res.html, /ap-callout-warning/);
  assert.match(res.html, /ap-task-box done/);
  assert.doesNotMatch(res.html, /<script>/i);
  assert.match(res.html, /&lt;script&gt;/);
});

test('renderHtmlForIframe et pontScript F10 + détection dossiers images privés', () => {
  const html = renderHtmlForIframe('<html><head><title>X</title></head><body>Hi</body></html>', { theme: 'clair' });
  assert.match(html, /name="nexus-theme" content="clair"/);
  assert.match(html, /nexus-theme-change/);

  const pont = pontScript(['http://127.0.0.1:4242']);
  assert.doesNotThrow(() => new Function(pont));
  assert.match(pont, /nexus-t3-apercu/);

  assert.equal(isPrivateImagePath('C:\\demo\\images\\creations\\a.png'), true);
  assert.equal(isPrivateImagePath('C:\\demo\\data\\images\\a.png'), true);
  assert.equal(isPrivateImagePath('C:\\demo\\data\\images-travail\\x.png'), true);
  assert.equal(isPrivateImagePath('C:\\demo\\data\\partage-ia\\ok.png'), false);
});

test('API Aperçus : CRUD, rendu HTML sandboxé, notes, enregistrement projet, SSE, confidentialité et CLI', async () => {
  await withServer(async ({ base, port, req, projDir, privImgDir }) => {
    // 0. Créer un projet local dans NEXUS
    const pRes = await req('/api/projects', {
      method: 'POST',
      body: { name: 'Projet Démo', path: projDir, tag: 'Test' },
    });
    assert.equal(pRes.status, 201);
    const projectId = pRes.json.id;

    // 1. Vérifier les librairies vendor locales + en-tête CORS pour iframe sandboxée
    const mRes = await req('/vendor/mermaid.min.js');
    assert.equal(mRes.status, 200);
    assert.equal(mRes.headers.get('access-control-allow-origin'), '*');
    const cRes = await req('/vendor/chart.umd.min.js');
    assert.equal(cRes.status, 200);
    assert.equal(cRes.headers.get('access-control-allow-origin'), '*');

    // 2. Brancher un client SSE sur /api/apercus/flux
    const sseEvents = [];
    const sseReq = await new Promise((resolve, reject) => {
      const r = http.get(`${base}/api/apercus/flux`, (res) => {
        res.setEncoding('utf8');
        res.on('data', (chunk) => {
          for (const line of chunk.split('\n')) {
            if (line.startsWith('data: ')) {
              try { sseEvents.push(JSON.parse(line.slice(6))); } catch { /* ignore */ }
            }
          }
        });
        resolve({ r, res });
      });
      r.on('error', reject);
    });

    // 3. Créer un aperçu HTML
    const createHtml = await req('/api/apercus', {
      method: 'POST',
      body: {
        titre: 'Graphe RAM',
        format: 'html',
        contenu: '<h1>Test</h1><script>console.log("ok")</script>',
        projectId,
        auteur: 'Gemini Antigravity',
      },
    });
    assert.equal(createHtml.status, 201);
    const htmlId = createHtml.json.id;
    assert.equal(createHtml.json.lu, false);

    // 4. Vérifier /rendu (CSP connect-src 'none' + thème injecté) et téléchargement
    const rendu = await req(`/api/apercus/${htmlId}/rendu?theme=clair`);
    assert.equal(rendu.status, 200);
    assert.match(rendu.headers.get('content-security-policy') || '', /connect-src 'none'/);
    assert.match(rendu.text, /nexus-theme.*clair/);

    const dl = await req(`/api/apercus/${htmlId}/rendu?telecharger=1`);
    assert.equal(dl.status, 200);
    assert.match(dl.headers.get('content-disposition') || '', /attachment; filename=".*graphe-ram\.html"/);

    // 5. Lecture avec ?lu=1 + épinglage + annotations
    const readOne = await req(`/api/apercus/${htmlId}?lu=1`);
    assert.equal(readOne.status, 200);
    assert.equal(readOne.json.lu, true);

    const addNote = await req(`/api/apercus/${htmlId}/notes`, {
      method: 'POST',
      body: { texte: 'Mettre l’axe Y en Go', extrait: 'Test' },
    });
    assert.equal(addNote.status, 201);
    const noteId = addNote.json.note.id;
    assert.equal(addNote.json.apercu.notes.length, 1);

    // 6. Enregistrer dans le projet -> data/projets/<id>/documents/
    const saved = await req(`/api/apercus/${htmlId}/enregistrer`, {
      method: 'POST',
      body: { projectId },
    });
    assert.equal(saved.status, 200);
    assert.equal(saved.json.apercu.epingle, true);
    assert.match(saved.json.fichier.nom, /graphe-ram\.html$/);

    const docs = await req(`/api/projects/${projectId}/documents`);
    assert.equal(docs.status, 200);
    assert.equal(docs.json.apercus.length, 1);
    assert.equal(docs.json.enregistres.length, 1);

    const savedRead = await req(`/api/projects/${projectId}/documents/${encodeURIComponent(saved.json.fichier.nom)}`);
    assert.equal(savedRead.status, 200);
    assert.equal(savedRead.json.format, 'html');

    // 7. Confidentialité : refus .env et dossier images/creations
    const badEnv = await req('/api/apercus', {
      method: 'POST',
      body: { titre: 'Env', fichier: path.join(projDir, '.env') },
    });
    assert.equal(badEnv.status, 403);

    const badPriv = await req('/api/apercus', {
      method: 'POST',
      body: { titre: 'Priv', fichier: path.join(privImgDir, 'prive.png') },
    });
    assert.equal(badPriv.status, 403);

    // 8. Explorateur maison : liste les dossiers/fichiers sûrs, cache .env et .git, refuse ..
    const tree = await req(`/api/projects/${projectId}/fichiers`);
    assert.equal(tree.status, 200);
    const names = tree.json.entrees.map((e) => e.nom);
    assert.ok(names.includes('docs'));
    assert.ok(names.includes('README.md'));
    assert.ok(!names.includes('.env'));
    assert.ok(!names.includes('.git'));

    const trav = await req(`/api/projects/${projectId}/fichier?chemin=../secret.txt`);
    assert.equal(trav.status, 403);

    const envDirect = await req(`/api/projects/${projectId}/fichier?chemin=.env`);
    assert.equal(envDirect.status, 403);

    const pushed = await req(`/api/projects/${projectId}/fichier/apercu`, {
      method: 'POST',
      body: { chemin: 'docs/rapport.html' },
    });
    assert.equal(pushed.status, 201);
    assert.equal(pushed.json.format, 'html');

    // 9. CLI nexus.mjs : presenter, apercu liste, apercu notes, apercu supprimer
    const { stdout: cliIdRaw } = await execFileAsync(process.execPath, [
      NEXUS_CLI, '--port', String(port),
      'presenter', '--titre', 'Rapport CLI', '--projet', projectId, '--texte', '# Hello\n\nContenu CLI.',
    ]);
    const cliId = cliIdRaw.trim();
    assert.match(cliId, /^ap-/);

    const { stdout: notesOut } = await execFileAsync(process.execPath, [
      NEXUS_CLI, '--port', String(port), 'apercu', 'notes', htmlId,
    ]);
    assert.match(notesOut, /Mettre l’axe Y en Go/);

    const delNote = await req(`/api/apercus/${htmlId}/notes/${noteId}`, { method: 'DELETE' });
    assert.equal(delNote.status, 200);
    assert.equal(delNote.json.notes.length, 0);

    await execFileAsync(process.execPath, [
      NEXUS_CLI, '--port', String(port), 'apercu', 'supprimer', cliId,
    ]);
    const gone = await req(`/api/apercus/${cliId}`);
    assert.equal(gone.status, 404);

    // 10. Vérifier que le flux SSE a bien reçu la création
    await new Promise((r) => setTimeout(r, 80));
    sseReq.r.destroy();
    assert.ok(sseEvents.some((e) => e.type === 'created' && e.apercu?.id === htmlId));
  });
});

test('Mode Lot dans Aperçu : détail, copie presse-papiers (CF_HDROP), ouverture paquet et CLI --lot', async () => {
  await withServer(async ({ port, req, dataDir }) => {
    const lotsRootDir = path.join(path.dirname(dataDir), 'lots-root');
    const lotDir = path.join(lotsRootDir, 'L1-test-images');
    await fs.mkdir(path.join(lotDir, 'lot-01'), { recursive: true });
    await fs.mkdir(path.join(lotDir, 'lot-02'), { recursive: true });
    await fs.writeFile(path.join(lotDir, 'consigne.md'), '# Consigne\nLis ces 2 paquets.', 'utf8');
    await fs.writeFile(path.join(lotDir, 'lot-01', 'img1.jpg'), Buffer.from([255, 216, 255]));
    await fs.writeFile(path.join(lotDir, 'lot-01', 'img2.jpg'), Buffer.from([255, 216, 255]));
    await fs.writeFile(path.join(lotDir, 'lot-02', 'img3.png'), Buffer.from([137, 80, 78, 71]));

    const prevLots = process.env.NEXUS_LOTS_ROOT;
    process.env.NEXUS_LOTS_ROOT = lotsRootDir;
    const copiedBatches = [];
    const openedDirs = [];
    setLotClipboardForTests(async (files) => { copiedBatches.push(files); });
    setLotOpenerForTests((dir) => { openedDirs.push(dir); });

    try {
      const reg = await req('/api/lots', { method: 'POST', body: { folder: 'L1-test-images', id: 'L1', title: 'Test images' } });
      assert.equal(reg.status, 201);

      const det = await req('/api/lots/L1/detail');
      assert.equal(det.status, 200);
      assert.equal(det.json.packets.length, 2);
      assert.equal(det.json.packets[0].images, 2);
      assert.match(det.json.consigne, /Lis ces 2 paquets/);

      const clip = await req('/api/lots/L1/copier-images', { method: 'POST', body: { paquet: 1 } });
      assert.equal(clip.status, 200);
      assert.equal(clip.json.copied, 2);
      assert.equal(copiedBatches[0].length, 2);
      assert.match(copiedBatches[0][0], /lot-01[\\/]img1\.jpg$/);

      const openPkt = await req('/api/lots/L1/ouvrir', { method: 'POST', body: { paquet: 2 } });
      assert.equal(openPkt.status, 200);
      assert.match(openedDirs[0], /lot-02$/);

      // Pousser le lot dans Aperçu via CLI `nexus presenter --lot L1`
      const { stdout: apIdRaw } = await execFileAsync(process.execPath, [
        NEXUS_CLI, '--port', String(port), 'presenter', '--lot', 'L1',
      ]);
      const apId = apIdRaw.trim();
      const ap = await req(`/api/apercus/${apId}`);
      assert.equal(ap.status, 200);
      assert.equal(ap.json.format, 'lot');
      assert.equal(ap.json.lotId, 'L1');
      assert.match(ap.json.titre, /Lot L1/);
    } finally {
      if (prevLots === undefined) delete process.env.NEXUS_LOTS_ROOT; else process.env.NEXUS_LOTS_ROOT = prevLots;
    }
  });
});
