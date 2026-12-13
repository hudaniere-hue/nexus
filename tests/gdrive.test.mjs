import assert from 'node:assert/strict';
import { ecrireFils, lireFils } from './aide-fils.mjs';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';

/** Gemini Drive : boîte aux lettres dans Google Drive (dossier temporaire à la place de G:). */

let tempRoot;
let dataDir;
let driveRoot;
let server;
let baseUrl;
let threads;
let gdrive;

async function apiJson(route, options = {}) {
  const res = await fetch(`${baseUrl}${route}`, {
    headers: { 'Content-Type': 'application/json', ...(options.headers || {}) },
    ...options,
  });
  return { status: res.status, body: await res.json().catch(() => ({})) };
}

async function readThreadsFile() {
  return lireFils(dataDir);
}

before(async () => {
  tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'nexus-gdrive-'));
  dataDir = path.join(tempRoot, 'data');
  driveRoot = path.join(tempRoot, 'Mon Drive', 'NEXUS');
  await fs.mkdir(dataDir, { recursive: true });
  await fs.mkdir(driveRoot, { recursive: true });
  process.env.NEXUS_DATA_DIR = dataDir;
  process.env.NEXUS_GDRIVE_ROOT = driveRoot;
  process.env.NEXUS_NO_DRIVE_WATCH = '1';
  await fs.writeFile(path.join(dataDir, 'nodes.json'), JSON.stringify([
    { id: 'local', name: 'Ce PC', type: 'local', remoteOs: 'windows', defaultCwd: '', agents: ['agy', 'claude'], lastCheck: null },
  ]), 'utf8');
  await fs.writeFile(path.join(dataDir, 'projects.json'), '[]', 'utf8');
  threads = await import('../server/threads.mjs');
  gdrive = await import('../server/gdrive.mjs');
  const { createNexusServer } = await import('../server/index.mjs');
  server = await createNexusServer();
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  baseUrl = `http://127.0.0.1:${server.address().port}`;
});

after(async () => {
  await new Promise((resolve) => server.close(resolve));
  await fs.rm(tempRoot, { recursive: true, force: true });
});

describe('outils Gemini Drive', () => {
  it('nettoie l’export Markdown de Google', () => {
    assert.equal(gdrive.cleanDriveAnswer('a 1526\\.  \nb \\*x\\* \\- c\n\n\n\nfin'), 'a 1526.\nb *x* - c\n\nfin');
  });
  it('n’accepte que des noms de dossier sûrs', () => {
    assert.equal(gdrive.sanitizeDriveFolder('Mémoires 2'), 'Mémoires 2');
    assert.equal(gdrive.sanitizeDriveFolder('../../Windows'), 'Windows');
    assert.equal(gdrive.sanitizeDriveFolder('a/b\\c'), 'a-b-c');
    assert.equal(gdrive.sanitizeDriveFolder('...'), '');
  });
  it('donne un repère et un nom de réponse par tour', () => {
    assert.deepEqual(gdrive.driveTurnIds('thread-17-abc123', 2), { tag: 'NEXUS-abc123-2', answerName: 'reponse-abc123-2' });
  });
});

describe('fil avec Gemini Drive', () => {
  let id;
  let tag;

  it('refuse deux Gemini Drive, et un fil sans dossier', async () => {
    const both = await apiJson('/api/threads', { method: 'POST', body: JSON.stringify({ text: 'x', driveFolder: 'f', participants: { a: { agent: 'gdrive' }, b: { agent: 'gdrive' } } }) });
    assert.equal(both.status, 400);
    const noFolder = await apiJson('/api/threads', { method: 'POST', body: JSON.stringify({ text: 'x', participants: { a: { agent: 'gdrive' }, b: { agent: 'claude' } } }) });
    assert.equal(noFolder.status, 400);
    assert.match(noFolder.body.error || noFolder.body.message || '', /dossier/i);
  });

  it('écrit boite.md + contexte et attend la réponse', async () => {
    const res = await apiJson('/api/threads', {
      method: 'POST',
      body: JSON.stringify({
        title: 'Essai Drive',
        text: 'Trouve trois titres.',
        context: 'Paul Durand, né en 1496.',
        driveFolder: 'essai',
        target: 'a',
        participants: { a: { agent: 'gdrive' }, b: { agent: 'claude', nodeId: 'local' } },
      }),
    });
    assert.equal(res.status, 202, JSON.stringify(res.body));
    const t = res.body.thread;
    id = t.id;
    assert.equal(t.status, 'running');
    assert.equal(t.participants.a.nodeName, 'Google Drive');
    assert.ok(t.drive && t.drive.slot === 'a');
    tag = t.drive.tag;
    const boite = await fs.readFile(path.join(driveRoot, 'essai', 'boite.md'), 'utf8');
    assert.match(boite, new RegExp(`# Tâche ${tag}`));
    assert.match(boite, /Trouve trois titres\./);
    assert.match(boite, new RegExp(`Google Doc nommé exactement « ${t.drive.answerName} »`));
    assert.match(boite, /dossier « contexte »/);
    const ctx = await fs.readdir(path.join(driveRoot, 'essai', 'contexte'));
    assert.equal(ctx.length, 1);
    assert.match(await fs.readFile(path.join(driveRoot, 'essai', 'contexte', ctx[0]), 'utf8'), /1496/);
  });

  it('refuse un autre tour pendant l’attente, et l’édition pour Gemini Drive', async () => {
    const busy = await apiJson(`/api/threads/${id}/turn`, { method: 'POST', body: JSON.stringify({ target: 'b', text: 'hop' }) });
    assert.equal(busy.status, 409);
  });

  it('survit à un redémarrage (recoverThreads garde l’attente)', async () => {
    await threads.recoverThreads();
    const t = (await readThreadsFile()).find((x) => x.id === id);
    assert.equal(t.status, 'running');
    assert.ok(t.drive);
  });

  it('prend la réponse (autre nom de fichier, repère présent) seulement quand elle est stable', async () => {
    const file = path.join(driveRoot, 'essai', 'reponse-autre-nom.md');
    await fs.writeFile(file, `Réponse à ${tag}  \n\nTitre 1\\.\nTitre 2\n`, 'utf8');
    const t0 = Date.now();
    assert.equal(await threads.pollDriveAnswers(t0), 0); // vu une première fois
    assert.equal(await threads.pollDriveAnswers(t0 + 5000), 0); // pas encore stable
    assert.equal(await threads.pollDriveAnswers(t0 + 13000), 1); // stable : pris
    const t = (await readThreadsFile()).find((x) => x.id === id);
    assert.equal(t.status, 'idle');
    assert.equal(t.drive, null);
    assert.equal(t.sessions.a.started, true);
    const m = t.messages.at(-1);
    assert.equal(m.author, 'a');
    assert.equal(m.mode, 'drive');
    assert.equal(m.text, 'Titre 1.\nTitre 2');
  });

  it('repère un bloc « =====DEBUT » non fermé (export partiel du Doc)', () => {
    assert.equal(gdrive.looksUnfinished('Réponse\n\n\\=====DEBUT R'), true);
    assert.equal(gdrive.looksUnfinished('**=====DEBUT R1=====**\ntexte\n=====FIN R1====='), false);
    assert.equal(gdrive.looksUnfinished('Titre 1.\nTitre 2'), false);
  });

  it('ignore un fichier sans repère ni bon nom', async () => {
    // Nouveau tour vers Gemini Drive (message de l'utilisateur).
    const res = await apiJson(`/api/threads/${id}/turn`, { method: 'POST', body: JSON.stringify({ target: 'a', text: 'Encore un.' }) });
    assert.equal(res.status, 202, JSON.stringify(res.body));
    tag = res.body.thread.drive.tag;
    assert.match(tag, /-2$/);
    const hist = await fs.readdir(path.join(driveRoot, 'essai', 'historique'));
    assert.equal(hist.length, 1);
    await fs.writeFile(path.join(driveRoot, 'essai', 'notes.md'), 'sans repère', 'utf8');
    const t0 = Date.now();
    await threads.pollDriveAnswers(t0);
    assert.equal(await threads.pollDriveAnswers(t0 + 20000), 0);
  });

  it('accepte une réponse collée à la main', async () => {
    const res = await apiJson(`/api/threads/${id}/drive-answer`, { method: 'POST', body: JSON.stringify({ text: 'Réponse collée.' }) });
    assert.equal(res.status, 200, JSON.stringify(res.body));
    assert.equal(res.body.thread.status, 'idle');
    assert.equal(res.body.thread.messages.at(-1).text, 'Réponse collée.');
    const again = await apiJson(`/api/threads/${id}/drive-answer`, { method: 'POST', body: JSON.stringify({ text: 'x' }) });
    assert.equal(again.status, 409);
  });

  it('refuse l’édition et « demander mon accord » pour Gemini Drive', async () => {
    const ed = await apiJson(`/api/threads/${id}/turn`, { method: 'POST', body: JSON.stringify({ target: 'a', text: 'x', mode: 'accept-edits', confirmEdit: true }) });
    assert.equal(ed.status, 400);
    const ask = await apiJson(`/api/threads/${id}/turn`, { method: 'POST', body: JSON.stringify({ target: 'a', text: 'x', askPermissions: true }) });
    assert.equal(ask.status, 400);
  });

  it('attend la suite d’un Doc exporté en partie, puis prend la version complète', async () => {
    const res = await apiJson(`/api/threads/${id}/turn`, { method: 'POST', body: JSON.stringify({ target: 'a', text: 'Tour en morceaux.' }) });
    assert.equal(res.status, 202, JSON.stringify(res.body));
    const tg = res.body.thread.drive.tag;
    const file = path.join(driveRoot, 'essai', `${res.body.thread.drive.answerName}.md`);
    await fs.writeFile(file, `Réponse à ${tg}\n\n\\=====DEBUT R`, 'utf8');
    const t0 = Date.now();
    assert.equal(await threads.pollDriveAnswers(t0), 0);
    assert.equal(await threads.pollDriveAnswers(t0 + 60000), 0); // stable 1 min mais inachevé : on attend
    await fs.writeFile(file, `Réponse à ${tg}\n\n\\=====DEBUT R\nQuestion 1\n\\=====FIN R\n`, 'utf8');
    assert.equal(await threads.pollDriveAnswers(t0 + 180000), 0); // nouvelle version vue
    assert.equal(await threads.pollDriveAnswers(t0 + 195000), 1); // complète et stable : prise
    const t = (await readThreadsFile()).find((x) => x.id === id);
    assert.match(t.messages.at(-1).text, /Question 1/);
  });

  it('prend quand même un bloc jamais fermé au bout de 20 min', async () => {
    const res = await apiJson(`/api/threads/${id}/turn`, { method: 'POST', body: JSON.stringify({ target: 'a', text: 'Bloc jamais fermé.' }) });
    assert.equal(res.status, 202, JSON.stringify(res.body));
    const tg = res.body.thread.drive.tag;
    await fs.writeFile(path.join(driveRoot, 'essai', `${res.body.thread.drive.answerName}.md`), `Réponse à ${tg}\n\n=====DEBUT X\ntexte sans fin`, 'utf8');
    const t0 = Date.now();
    assert.equal(await threads.pollDriveAnswers(t0), 0);
    assert.equal(await threads.pollDriveAnswers(t0 + 5 * 60000), 1); // immobile 5 min (> 4 min) : pris tel quel
  });

  it('Arrêter met fin à l’attente', async () => {
    const res = await apiJson(`/api/threads/${id}/turn`, { method: 'POST', body: JSON.stringify({ target: 'a', text: 'Troisième.' }) });
    assert.equal(res.status, 202);
    const stop = await apiJson(`/api/threads/${id}/stop`, { method: 'POST', body: '{}' });
    assert.equal(stop.status, 200);
    assert.equal(stop.body.thread.status, 'stopped');
    assert.equal(stop.body.thread.drive, null);
  });

  it('la consigne automatique autorise le Doc de réponse', () => {
    const t = {
      title: 'x',
      participants: { a: { agent: 'gdrive', nodeName: 'Google Drive' }, b: { agent: 'claude', nodeName: 'Ce PC' } },
      sessions: { a: { started: true }, b: { started: true } },
      messages: [{ author: 'b', text: 'Salut' }],
    };
    const p = threads.buildTurnPrompt(t, 'a', { auto: true });
    assert.match(p, /seul le Google Doc de ta réponse/);
    assert.doesNotMatch(p, /ne modifie aucun fichier\./);
  });

  it('fil piloté par Claude Code (terminal) : messages du pilote, pas de tour pour lui', async () => {
    const bad = await apiJson('/api/threads', { method: 'POST', body: JSON.stringify({ text: 'x', participants: { a: { agent: 'pilot' }, b: { agent: 'claude', nodeId: 'local' } } }) });
    assert.equal(bad.status, 400);
    const res = await apiJson('/api/threads', {
      method: 'POST',
      body: JSON.stringify({ title: 'Piloté', text: 'Cherche les registres.', driveFolder: 'pilote', participants: { a: { agent: 'gdrive' }, b: { agent: 'pilot' } } }),
    });
    assert.equal(res.status, 202, JSON.stringify(res.body));
    const t = res.body.thread;
    assert.equal(t.messages[0].author, 'b');
    assert.equal(t.drive.slot, 'a');
    const boite = await fs.readFile(path.join(driveRoot, 'pilote', 'boite.md'), 'utf8');
    assert.match(boite, /--- Message de Claude Code \(pilote, terminal\) ---\nCherche les registres\./);
    await apiJson(`/api/threads/${t.id}/drive-answer`, { method: 'POST', body: JSON.stringify({ text: 'Registres trouvés.' }) });
    const toPilot = await apiJson(`/api/threads/${t.id}/turn`, { method: 'POST', body: JSON.stringify({ target: 'b', text: 'x' }) });
    assert.equal(toPilot.status, 400);
    const auto = await apiJson(`/api/threads/${t.id}/turn`, { method: 'POST', body: JSON.stringify({ target: 'a', text: 'x', autoTurns: 2 }) });
    assert.equal(auto.status, 400);
    const next = await apiJson(`/api/threads/${t.id}/turn`, { method: 'POST', body: JSON.stringify({ target: 'a', text: 'Et ensuite ?', asPilot: true }) });
    assert.equal(next.status, 202, JSON.stringify(next.body));
    assert.equal(next.body.thread.messages.at(-1).author, 'b');
    const boite2 = await fs.readFile(path.join(driveRoot, 'pilote', 'boite.md'), 'utf8');
    assert.match(boite2, /suite de la discussion/);
    assert.match(boite2, /Message de Claude Code \(pilote, terminal\) ---\nEt ensuite \?/);

    // L'outil en ligne de commande du pilote lit la dernière réponse de Gemini.
    const { execFile } = await import('node:child_process');
    const port = new URL(baseUrl).port;
    const stdout = await new Promise((resolve, reject) => {
      execFile(process.execPath, [path.join(import.meta.dirname, '..', 'outils', 'fil-gemini.mjs'), 'lire', '--fil', t.id, '--port', port], (err, so) => (err ? reject(err) : resolve(so)));
    });
    assert.equal(stdout.trim(), 'Registres trouvés.');
  });

  it('GET /api/gdrive liste les dossiers', async () => {
    const res = await apiJson('/api/gdrive');
    assert.equal(res.status, 200);
    assert.equal(res.body.available, true);
    assert.deepEqual(res.body.folders, ['essai', 'pilote']);
  });
});
