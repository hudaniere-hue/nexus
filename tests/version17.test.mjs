import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { ecrireFils, lireFils } from './aide-fils.mjs';

/**
 * Version 1.7.0 (fiche D2b de l'audit) : un fichier par conversation (data/fils/<id>.json) et un index léger,
 * conversion vérifiée de l'ancien threads.json au démarrage, /api/state sans le texte des demandes.
 * Aucune IA n'est lancée. Chaque partie travaille dans son propre dossier de données.
 */

let tempRoot;
let store;
let tstore;
let threads;
let attachments;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let n = 0;
async function useDataDir(name) {
  const dir = path.join(tempRoot, `${name}-${++n}`);
  await fs.mkdir(dir, { recursive: true });
  process.env.NEXUS_DATA_DIR = dir;
  return dir;
}

function conv(id, extra = {}) {
  const at = extra.createdAt || '2026-12-01T10:00:00.000Z';
  return {
    id,
    title: `Conversation ${id}`,
    status: 'idle',
    createdAt: at,
    updatedAt: extra.updatedAt || at,
    projectId: '',
    participants: { a: { agent: 'claude', nodeId: 'local', nodeName: 'Ce PC', model: '', effort: 'medium', cwd: '' } },
    sessions: { a: { id: '11111111-2222-4333-8444-555555555555', started: true } },
    auto: { active: false, remaining: 0, used: 0 },
    currentRunId: '',
    currentTarget: '',
    lastNote: '',
    seenAt: at,
    messages: [
      { id: 'msg-00000001', author: 'user', target: 'a', text: `Question é à ${id}`, at },
      { id: 'msg-00000002', author: 'a', runId: 'r1', status: 'success', mode: 'plan', signal: '', durationMs: 5, text: `Réponse « ${id} »`, at },
    ],
    ...extra,
  };
}

before(async () => {
  tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'nexus-v17-'));
  process.env.NEXUS_NO_QUOTA = '1';
  process.env.NEXUS_NO_DRIVE_WATCH = '1';
  process.env.NEXUS_LOTS_ROOT = path.join(tempRoot, 'lots-vide');
  await useDataDir('depart');
  store = await import('../server/store.mjs');
  tstore = await import('../server/thread-store.mjs');
  threads = await import('../server/threads.mjs');
  attachments = await import('../server/attachments.mjs');
});

after(async () => {
  store?.setRenameForTests(null);
  if (tempRoot) await fs.rm(tempRoot, { recursive: true, force: true });
});

describe('D2b : conversion de threads.json au démarrage', () => {
  it('3 conversations → 3 fichiers et un index, contenu identique, ancien fichier renommé (jamais supprimé)', async () => {
    const dir = await useDataDir('conv');
    const list = [conv('thread-3-cccccc', { createdAt: '2026-12-03T10:00:00.000Z' }), conv('thread-2-bbbbbb', { createdAt: '2026-12-02T10:00:00.000Z', attachments: { id: 'att-aaaaaaaaaaaa', dir: 'x', files: [] } }), conv('thread-1-aaaaaa')];
    const raw = JSON.stringify(list, null, 2);
    await fs.writeFile(path.join(dir, 'threads.json'), raw, 'utf8');
    const res = await tstore.migrateThreadsToFiles();
    assert.equal(res.converted, 3);
    const names = await fs.readdir(dir);
    assert.ok(!names.includes('threads.json'), 'threads.json renommé');
    const old = names.find((x) => x.startsWith('threads.json.converti-'));
    assert.ok(old, 'ancien fichier gardé sous un autre nom');
    assert.equal(await fs.readFile(path.join(dir, old), 'utf8'), raw, 'ancien fichier intact');
    assert.deepEqual((await fs.readdir(path.join(dir, 'fils'))).sort(), ['index.json', 'thread-1-aaaaaa.json', 'thread-2-bbbbbb.json', 'thread-3-cccccc.json']);
    assert.deepEqual(await lireFils(dir), list, 'chaque conversation identique, dans le même ordre');
    const index = JSON.parse(await fs.readFile(path.join(dir, 'fils', 'index.json'), 'utf8'));
    assert.deepEqual(index.map((e) => e.id), list.map((t) => t.id));
    assert.equal(index[1].attachmentsId, 'att-aaaaaaaaaaaa');
    assert.ok(!('messages' in index[0]), 'pas de messages dans l’index');
    // Liste et lecture par l'API interne : comme avant.
    const summaries = await threads.listThreads();
    assert.equal(summaries.length, 3);
    assert.equal(summaries[0].messagesCount, 2);
    assert.equal(summaries[0].lastAuthor, 'a');
    assert.deepEqual(await threads.getThread('thread-2-bbbbbb'), list[1]);
  });

  it('rejouée : ne refait rien', async () => {
    const dir = process.env.NEXUS_DATA_DIR;
    const before1 = (await fs.stat(path.join(dir, 'fils', 'thread-1-aaaaaa.json'))).mtimeMs;
    const beforeIdx = (await fs.stat(path.join(dir, 'fils', 'index.json'))).mtimeMs;
    await sleep(30);
    assert.equal((await tstore.migrateThreadsToFiles()).converted, 0);
    assert.equal((await fs.stat(path.join(dir, 'fils', 'thread-1-aaaaaa.json'))).mtimeMs, before1);
    assert.equal((await fs.stat(path.join(dir, 'fils', 'index.json'))).mtimeMs, beforeIdx);
  });

  it('threads.json revenu à côté de data/fils (renommage raté) : rangé sous un autre nom, data/fils fait foi', async () => {
    const dir = process.env.NEXUS_DATA_DIR;
    await fs.writeFile(path.join(dir, 'threads.json'), '[]', 'utf8');
    const res = await tstore.migrateThreadsToFiles();
    assert.equal(res.converted, 0);
    assert.ok(!(await fs.readdir(dir)).includes('threads.json'));
    assert.equal((await threads.listThreads()).length, 3);
  });

  it('échec simulé (renommage refusé) : threads.json intact, aucun dossier fils, aucun dossier temporaire ; NEXUS refuse de démarrer', async () => {
    const dir = await useDataDir('echec');
    const raw = JSON.stringify([conv('thread-1-aaaaaa')]);
    await fs.writeFile(path.join(dir, 'threads.json'), raw, 'utf8');
    store.setRenameForTests(async (from, to) => {
      if (path.basename(from).startsWith('fils.tmp-')) throw Object.assign(new Error('disque plein (simulé)'), { code: 'ENOSPC' });
      return fs.rename(from, to);
    });
    try {
      await assert.rejects(tstore.migrateThreadsToFiles(), /Conversion des conversations impossible.*disque plein.*threads\.json est intact/s);
      const { createNexusServer } = await import('../server/index.mjs');
      await assert.rejects(createNexusServer(), /Conversion des conversations impossible/);
    } finally {
      store.setRenameForTests(null);
    }
    assert.equal(await fs.readFile(path.join(dir, 'threads.json'), 'utf8'), raw);
    const names = await fs.readdir(dir);
    assert.ok(!names.includes('fils'), 'pas de dossier fils');
    assert.ok(!names.some((x) => x.startsWith('fils.tmp-')), 'pas de dossier temporaire oublié');
    // Cause levée : la conversion se fait au démarrage suivant.
    assert.equal((await tstore.migrateThreadsToFiles()).converted, 1);
  });

  it('fichier source illisible ou identifiants en double : refus, source intacte', async () => {
    for (const raw of ['{pas du json', JSON.stringify([conv('thread-1-aaaaaa'), conv('thread-1-aaaaaa')]), JSON.stringify([conv('../evasion')])]) {
      const dir = await useDataDir('refus');
      await fs.writeFile(path.join(dir, 'threads.json'), raw, 'utf8');
      await assert.rejects(tstore.migrateThreadsToFiles(), /Conversion des conversations impossible/);
      assert.equal(await fs.readFile(path.join(dir, 'threads.json'), 'utf8'), raw);
      assert.deepEqual(await fs.readdir(dir), ['threads.json']);
    }
  });

  it('installation neuve : dossier fils vide créé', async () => {
    const dir = await useDataDir('neuf');
    await tstore.migrateThreadsToFiles();
    assert.deepEqual(JSON.parse(await fs.readFile(path.join(dir, 'fils', 'index.json'), 'utf8')), []);
    assert.deepEqual(await threads.listThreads(), []);
  });
});

describe('D2b : index (un cache) et écritures', () => {
  it('index absent ou faux : reconstruit à partir des fichiers (au démarrage comme en cours de route)', async () => {
    const dir = await useDataDir('index');
    const list = [conv('thread-2-bbbbbb', { createdAt: '2026-12-02T10:00:00.000Z' }), conv('thread-1-aaaaaa')];
    await ecrireFils(dir, list);
    await fs.rm(path.join(dir, 'fils', 'index.json'));
    assert.deepEqual((await threads.listThreads()).map((t) => t.id), ['thread-2-bbbbbb', 'thread-1-aaaaaa'], 'reconstruit à la lecture');
    assert.ok((await fs.readdir(path.join(dir, 'fils'))).includes('index.json'), 'et réécrit');
    // Index faux (une entrée manque) : reconstruit au démarrage.
    await fs.writeFile(path.join(dir, 'fils', 'index.json'), JSON.stringify([tstore.indexEntry(list[0])]), 'utf8');
    await tstore.migrateThreadsToFiles();
    assert.equal(JSON.parse(await fs.readFile(path.join(dir, 'fils', 'index.json'), 'utf8')).length, 2);
    // Index illisible : reconstruit à la lecture.
    await fs.writeFile(path.join(dir, 'fils', 'index.json'), '{abîmé', 'utf8');
    assert.equal((await threads.listThreads()).length, 2);
  });

  it('une conversation modifiée : seul son fichier est réécrit (et l’index)', async () => {
    const dir = await useDataDir('un-seul');
    await ecrireFils(dir, [conv('thread-2-bbbbbb'), conv('thread-1-aaaaaa')]);
    const other = path.join(dir, 'fils', 'thread-1-aaaaaa.json');
    const otherBefore = (await fs.stat(other)).mtimeMs;
    const otherText = await fs.readFile(other, 'utf8');
    await sleep(30);
    await threads.ignoreThread('thread-2-bbbbbb', true);
    assert.equal((await fs.stat(other)).mtimeMs, otherBefore, 'l’autre conversation n’est pas réécrite');
    assert.equal(await fs.readFile(other, 'utf8'), otherText);
    assert.ok((await threads.getThread('thread-2-bbbbbb')).ignoredAt);
    assert.equal((await threads.listThreads()).find((t) => t.id === 'thread-2-bbbbbb').ignored, true, 'l’index suit');
  });

  it('modifications simultanées : aucune perdue, sur une même conversation comme sur deux', async () => {
    const dir = await useDataDir('simultane');
    await ecrireFils(dir, [conv('thread-2-bbbbbb'), conv('thread-1-aaaaaa')]);
    const push = (id, i) => tstore.updateThread(id, (t) => { t.messages.push({ id: `msg-x${i}`, author: 'user', text: `n° ${i}`, at: new Date().toISOString() }); });
    await Promise.all([...Array(20).keys()].flatMap((i) => [push('thread-2-bbbbbb', i), push('thread-1-aaaaaa', i)]));
    for (const id of ['thread-2-bbbbbb', 'thread-1-aaaaaa']) {
      assert.equal((await threads.getThread(id)).messages.length, 22, id);
    }
    const index = JSON.parse(await fs.readFile(path.join(dir, 'fils', 'index.json'), 'utf8'));
    assert.deepEqual(index.map((e) => [e.id, e.messagesCount]), [['thread-2-bbbbbb', 22], ['thread-1-aaaaaa', 22]]);
    assert.ok(!(await fs.readdir(path.join(dir, 'fils'))).some((x) => x.endsWith('.tmp')), 'aucun .tmp oublié');
  });

  it('création, suppression, conversation introuvable', async () => {
    const dir = await useDataDir('creation');
    await ecrireFils(dir, [conv('thread-1-aaaaaa')]);
    await tstore.addThread(conv('thread-2-bbbbbb', { createdAt: '2026-12-02T10:00:00.000Z' }));
    assert.deepEqual((await threads.listThreads()).map((t) => t.id), ['thread-2-bbbbbb', 'thread-1-aaaaaa'], 'nouvelle en tête');
    await assert.rejects(tstore.addThread(conv('thread-2-bbbbbb')), /déjà cet identifiant/);
    await assert.rejects(threads.deleteThread('thread-9-zzzzzz'), /introuvable/);
    await tstore.updateThread('thread-2-bbbbbb', (t) => { t.status = 'running'; });
    await assert.rejects(threads.deleteThread('thread-2-bbbbbb'), /Arrête d’abord/);
    await tstore.updateThread('thread-2-bbbbbb', (t) => { t.status = 'idle'; });
    assert.equal(await threads.deleteThread('thread-2-bbbbbb'), true);
    assert.deepEqual(await fs.readdir(path.join(dir, 'fils')), ['index.json', 'thread-1-aaaaaa.json']);
    assert.deepEqual((await threads.listThreads()).map((t) => t.id), ['thread-1-aaaaaa']);
    await assert.rejects(threads.getThread('thread-2-bbbbbb'), /introuvable/);
  });

  it('au-delà de 60 : la plus ancienne conversation finie part aux archives du mois (archive d’abord), rien n’est perdu', async () => {
    const dir = await useDataDir('archives');
    const old = (d) => new Date(Date.UTC(2026, 9, d, 10)).toISOString();
    const list = [];
    for (let i = 60; i >= 1; i--) list.push(conv(`thread-${i}-aaaaaa`, { createdAt: old(i % 28 + 1), updatedAt: old(i % 28 + 1) }));
    list[59].status = 'waiting_human';
    await ecrireFils(dir, list);
    await tstore.addThread(conv('thread-99-ffffff', { createdAt: new Date().toISOString() }));
    const index = await tstore.readIndex();
    assert.equal(index.length, 60);
    assert.ok(index.some((e) => e.id === 'thread-99-ffffff'));
    const gone = list.find((t) => !index.some((e) => e.id === t.id));
    assert.ok(gone && gone.status !== 'waiting_human');
    assert.ok(!(await fs.readdir(path.join(dir, 'fils'))).includes(`${gone.id}.json`));
    const archived = await store.readArchive('threads', '2026-10');
    assert.deepEqual(archived.map((t) => t.id), [gone.id]);
    assert.equal(archived[0].messages.length, 2, 'conversation entière dans l’archive');
  });

  it('au redémarrage : une conversation restée « en cours » repasse en attente ; seules les concernées sont réécrites', async () => {
    const dir = await useDataDir('reprise');
    await ecrireFils(dir, [conv('thread-2-bbbbbb', { status: 'running', currentRunId: 'run-x' }), conv('thread-1-aaaaaa')]);
    const quiet = path.join(dir, 'fils', 'thread-1-aaaaaa.json');
    const quietBefore = (await fs.stat(quiet)).mtimeMs;
    await sleep(30);
    assert.equal(await threads.recoverThreads(), 1);
    assert.equal((await threads.getThread('thread-2-bbbbbb')).status, 'waiting_human');
    assert.equal((await fs.stat(quiet)).mtimeMs, quietBefore);
  });
});

describe('D2b : fichiers joints', () => {
  it('un dossier cité par une conversation n’est jamais supprimé ; index illisible : rien n’est supprimé', async () => {
    const dir = await useDataDir('joints');
    const root = path.join(dir, 'attachments');
    const old = new Date(Date.now() - 30 * 24 * 3600 * 1000);
    const mk = async () => {
      for (const id of ['att-aaaaaaaaaaaa', 'att-bbbbbbbbbbbb']) {
        await fs.mkdir(path.join(root, id), { recursive: true });
        await fs.writeFile(path.join(root, id, 'doc.txt'), 'x', 'utf8');
        await fs.utimes(path.join(root, id), old, old);
      }
    };
    await mk();
    await ecrireFils(dir, [conv('thread-1-aaaaaa', { attachments: { id: 'att-aaaaaaaaaaaa', dir: path.join(root, 'att-aaaaaaaaaaaa'), files: [] } })]);
    await fs.writeFile(path.join(dir, 'fils', 'index.json'), '{abîmé', 'utf8');
    assert.equal(await attachments.cleanupOldAttachments(), 0, 'index illisible : rien n’est supprimé');
    assert.deepEqual((await fs.readdir(root)).sort(), ['att-aaaaaaaaaaaa', 'att-bbbbbbbbbbbb']);
    await ecrireFils(dir, [conv('thread-1-aaaaaa', { attachments: { id: 'att-aaaaaaaaaaaa', dir: path.join(root, 'att-aaaaaaaaaaaa'), files: [] } })]);
    assert.equal(await attachments.cleanupOldAttachments(), 1);
    assert.deepEqual(await fs.readdir(root), ['att-aaaaaaaaaaaa'], 'le dossier cité reste');
  });
});

describe('D2b : /api/state léger', () => {
  let server;
  let baseUrl;
  before(async () => {
    const dir = await useDataDir('state');
    const big = 'x'.repeat(50 * 1024);
    const runs = [...Array(40).keys()].map((i) => ({
      id: `run-${i}`, kind: 'mission', title: `Demande ${i}`, prompt: big, context: big, createdAt: new Date(Date.now() - i * 1000).toISOString(),
      finishedAt: new Date().toISOString(), durationMs: 1000, status: i === 3 ? 'error' : 'success', ...(i === 3 ? { reason: 'quota' } : {}), dryRun: false,
      entries: [{ slot: 'a', label: 'Claude', agent: 'claude', effort: 'high', nodeId: 'local', displayCommand: 'claude -p', stdout: big, stderr: '', exitCode: 0, durationMs: 1000, status: 'success' }],
    }));
    await fs.writeFile(path.join(dir, 'runs.json'), JSON.stringify(runs), 'utf8');
    const { createNexusServer } = await import('../server/index.mjs');
    server = await createNexusServer();
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    baseUrl = `http://127.0.0.1:${server.address().port}`;
  });
  after(async () => {
    if (server) await new Promise((resolve) => server.close(resolve));
  });

  it('sans questions ni réponses, sous 200 Ko avec 40 demandes de 50 Ko ; le détail reste lisible demande par demande', async () => {
    const res = await fetch(`${baseUrl}/api/state`);
    const text = await res.text();
    assert.ok(text.length < 200 * 1024, `${text.length} octets`);
    const state = JSON.parse(text);
    assert.equal(state.runs.length, 40);
    for (const r of state.runs) {
      assert.ok(!('entries' in r) && !('prompt' in r) && !('context' in r), 'rien de lourd');
    }
    assert.deepEqual(
      Object.fromEntries(Object.entries(state.runs[3]).filter(([k]) => ['id', 'title', 'kind', 'status', 'reason', 'agent', 'effort', 'nodeId', 'entriesCount'].includes(k))),
      { id: 'run-3', title: 'Demande 3', kind: 'mission', status: 'error', reason: 'quota', agent: 'claude', effort: 'high', nodeId: 'local', entriesCount: 1 },
    );
    const detail = await (await fetch(`${baseUrl}/api/runs/run-3`)).json();
    assert.equal(detail.entries[0].stdout.length, 50 * 1024);
    const all = await (await fetch(`${baseUrl}/api/runs`)).json();
    assert.ok(all[0].entries, 'GET /api/runs reste complet pour les outils');
    const [major, minor] = (await (await fetch(`${baseUrl}/api/health`)).json()).version.split('.').map(Number);
    assert.ok(major > 1 || minor >= 7, 'version 1.7.0 ou plus');
  });
});
