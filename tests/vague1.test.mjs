import assert from 'node:assert/strict';
import { ecrireFils, lireFils } from './aide-fils.mjs';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';

/**
 * Vague 1 de l'audit du 09/12/2026 : rien n'est effacé (archives), écritures sûres, demandes longues
 * par fichier, statuts justes (quota, délai, réponse partielle), santé légère, jauge de quota.
 * Aucune IA n'est lancée : commandes factices (node) et `agy usage` remplacé.
 */

let tempRoot;
let dataDir;
let server;
let baseUrl;
let store;
let threads;
let attachments;
let runner;
let quota;
let limits;

const UUID = '11111111-2222-4333-8444-555555555555';
const OLD = '2026-10-01T10:00:00.000Z';

function seedThread(overrides = {}) {
  return {
    id: 'thread-1-aaaaaa',
    title: 'Essai',
    status: 'idle',
    createdAt: OLD,
    updatedAt: OLD,
    projectId: '',
    timeoutSec: 0,
    context: '',
    attachments: null,
    attachNames: { a: 'nexus-att-0123456789abcdef', b: 'nexus-att-fedcba9876543210' },
    participants: {
      a: { agent: 'agy', nodeId: 'local', nodeName: 'Ce PC', model: '', effort: 'low', cwd: '' },
      b: { agent: 'claude', nodeId: 'local', nodeName: 'Ce PC', model: '', effort: 'low', cwd: '' },
    },
    sessions: { a: { id: '', started: false }, b: { id: UUID, started: false } },
    auto: { active: false, remaining: 0, used: 0 },
    currentRunId: '',
    currentTarget: '',
    lastNote: '',
    messages: [],
    ...overrides,
  };
}

const file = (name) => path.join(dataDir, name);
const writeJson = (name, data) => (name === 'threads.json' ? ecrireFils(dataDir, data) : fs.writeFile(file(name), JSON.stringify(data), 'utf8'));
const readJson = async (name) => (name === 'threads.json' ? lireFils(dataDir) : JSON.parse(await fs.readFile(file(name), 'utf8')));
async function readLines(name) {
  const raw = await fs.readFile(file(name), 'utf8').catch(() => '');
  return raw.split('\n').filter(Boolean).map((l) => JSON.parse(l));
}
async function apiJson(route, options = {}) {
  const res = await fetch(`${baseUrl}${route}`, {
    headers: { 'Content-Type': 'application/json', ...(options.headers || {}) },
    ...options,
  });
  return { status: res.status, body: await res.json().catch(() => ({})) };
}
const month = (iso) => iso.slice(0, 7);

before(async () => {
  tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'nexus-vague1-'));
  dataDir = path.join(tempRoot, 'data');
  await fs.mkdir(dataDir, { recursive: true });
  process.env.NEXUS_DATA_DIR = dataDir;
  process.env.NEXUS_NO_QUOTA = '1';
  process.env.NEXUS_NO_DRIVE_WATCH = '1';
  // Réglage d'avant la vague 1 (180 s) + une demande restée « en cours » + un vieux .tmp : le démarrage doit tout ranger.
  await writeJson('settings.json', { defaultAgent: 'agy', defaultMode: 'plan', defaultEffort: 'medium', timeoutSec: 180, soundEnabled: true });
  await writeJson('runs.json', [
    { id: 'mission-1-aaaaaa', kind: 'mission', title: 'Coupée', createdAt: OLD, status: 'running', entries: [{ slot: 'A', status: 'running', stdout: 'début', stderr: '' }] },
    { id: 'mission-2-bbbbbb', kind: 'mission', title: 'Finie', createdAt: OLD, status: 'success', entries: [{ slot: 'A', status: 'success', stdout: 'ok', stderr: '' }] },
  ]);
  await fs.writeFile(file('threads.json.123.456.tmp'), '[]', 'utf8');
  const twoHoursAgo = new Date(Date.now() - 2 * 3600 * 1000);
  await fs.utimes(file('threads.json.123.456.tmp'), twoHoursAgo, twoHoursAgo);
  await fs.writeFile(file('runs.json.999.111.tmp'), '[]', 'utf8'); // récent : une écriture est peut-être en cours

  store = await import('../server/store.mjs');
  threads = await import('../server/threads.mjs');
  attachments = await import('../server/attachments.mjs');
  runner = await import('../server/runner.mjs');
  quota = await import('../server/quota.mjs');
  limits = await import('../server/limits.mjs');
  const { createNexusServer } = await import('../server/index.mjs');
  server = await createNexusServer();
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  baseUrl = `http://127.0.0.1:${server.address().port}`;
});

after(async () => {
  store?.setRenameForTests(null);
  quota?.setUsageRunnerForTests(null);
  if (server) await new Promise((resolve) => server.close(resolve));
  if (tempRoot) await fs.rm(tempRoot, { recursive: true, force: true });
});

describe('D2a / D4 : démarrage', () => {
  it('demande restée « en cours » → error/restart ; les autres ne changent pas', async () => {
    const runs = await readJson('runs.json');
    const cut = runs.find((r) => r.id === 'mission-1-aaaaaa');
    assert.equal(cut.status, 'error');
    assert.equal(cut.reason, 'restart');
    assert.equal(cut.entries[0].status, 'error');
    assert.match(cut.entries[0].stderr, /Interrompue par un redémarrage/);
    assert.equal(cut.entries[0].stdout, 'début', 'ce qui était écrit est gardé');
    const done = runs.find((r) => r.id === 'mission-2-bbbbbb');
    assert.equal(done.status, 'success');
    assert.equal(done.reason, undefined);
  });

  it('vieux .tmp supprimé, .tmp récent gardé', async () => {
    const names = await fs.readdir(dataDir);
    assert.ok(!names.includes('threads.json.123.456.tmp'));
    assert.ok(names.includes('runs.json.999.111.tmp'));
    await fs.rm(file('runs.json.999.111.tmp'));
  });

  it('délai par défaut de 180 s (jamais changé) → automatique, une seule fois', async () => {
    let s = await readJson('settings.json');
    assert.equal(s.timeoutSec, 0);
    assert.equal(s.timeoutMigrated, true);
    // L'utilisateur remet 180 exprès : on n'y touche plus.
    await store.saveSettings({ timeoutSec: 180 });
    assert.equal(await store.migrateSettings(), false);
    s = await readJson('settings.json');
    assert.equal(s.timeoutSec, 180);
    await store.saveSettings({ timeoutSec: 0 });
  });
});

describe('D2a : rien n’est effacé, écritures sûres', () => {
  it('130 demandes → 120 dans runs.json, 10 aux archives, aucune perdue', async () => {
    await writeJson('runs.json', []);
    for (let i = 0; i < 130; i++) {
      await store.appendOrUpdateRun({ id: `mission-${1000 + i}-aaaaaa`, kind: 'mission', title: `n${i}`, createdAt: i < 5 ? '2026-11-30T10:00:00.000Z' : '2026-12-05T10:00:00.000Z', status: 'success', entries: [] });
    }
    const kept = await readJson('runs.json');
    assert.equal(kept.length, 120);
    const nov = await readLines('archives/runs-2026-11.jsonl');
    const dec = await readLines('archives/runs-2026-12.jsonl');
    assert.equal(nov.length, 5, 'rangées dans le mois de leur création');
    assert.equal(dec.length, 5);
    const all = new Set([...kept, ...nov, ...dec].map((r) => r.id));
    assert.equal(all.size, 130);
    assert.ok(nov[0].archivedAt);
    // Lecture par l'API
    const months = await apiJson('/api/archives?type=runs');
    assert.deepEqual(months.body.months, ['2026-12', '2026-11']);
    const read = await apiJson('/api/archives?type=runs&mois=2026-11');
    assert.equal(read.body.items.length, 5);
    assert.equal((await apiJson('/api/archives?type=runs&mois=../x')).status, 400);
    assert.deepEqual((await apiJson('/api/archives?type=runs&mois=2020-01')).body.items, []);
  });

  it('une demande encore en cours n’est jamais archivée', async () => {
    const list = Array.from({ length: 125 }, (_, i) => ({ id: `mission-${2000 + i}-bbbbbb`, createdAt: '2026-09-01T10:00:00.000Z', status: i === 124 ? 'running' : 'success', entries: [] }));
    const kept = await store.saveRuns(list);
    assert.equal(kept.length, 121);
    assert.ok(kept.some((r) => r.id === 'mission-2124-bbbbbb'));
    assert.equal((await readLines('archives/runs-2026-09.jsonl')).length, 4);
  });

  it('20 fins de demande en même temps → 20 présentes', async () => {
    await writeJson('runs.json', []);
    await Promise.all(Array.from({ length: 20 }, (_, i) => store.appendOrUpdateRun({ id: `duel-${3000 + i}-cccccc`, createdAt: OLD, status: 'success', entries: [] })));
    assert.equal((await readJson('runs.json')).length, 20);
  });

  it('fichier verrouillé deux fois (EPERM) → écriture réussie, aucun .tmp ; verrouillé pour de bon → erreur, aucun .tmp', async () => {
    let calls = 0;
    store.setRenameForTests(async (from, to) => {
      calls++;
      if (calls <= 2) throw Object.assign(new Error('verrou'), { code: 'EPERM' });
      return fs.rename(from, to);
    });
    await store.writeJsonAtomic(file('essai.json'), { ok: 1 });
    assert.equal(calls, 3);
    assert.deepEqual(await readJson('essai.json'), { ok: 1 });
    store.setRenameForTests(async () => { throw Object.assign(new Error('verrou'), { code: 'EBUSY' }); });
    await assert.rejects(store.writeJsonAtomic(file('essai.json'), { ok: 2 }), /verrou/);
    store.setRenameForTests(null);
    assert.deepEqual(await readJson('essai.json'), { ok: 1 }, 'l’ancien contenu est intact');
    assert.deepEqual((await fs.readdir(dataDir)).filter((n) => n.endsWith('.tmp')), []);
  });

  it('fils : au-delà de 60, seuls les fils finis et anciens vont aux archives', async () => {
    const recent = new Date().toISOString();
    const list = [];
    for (let i = 0; i < 63; i++) {
      list.push(seedThread({
        id: `thread-${100 + i}-dddddd`,
        // Les 3 plus anciens par la date : un en attente, un en cours, un fini → seul le fini part.
        updatedAt: i === 0 ? '2026-08-01T10:00:00.000Z' : i === 1 ? '2026-08-02T10:00:00.000Z' : i === 2 ? '2026-08-03T10:00:00.000Z' : i < 6 ? OLD : recent,
        status: i === 0 ? 'waiting_human' : i === 1 ? 'running' : 'done',
        drive: i === 1 ? { slot: 'a', tag: 'x', answerName: 'y', folder: 'z', startedAt: recent } : null,
      }));
    }
    const picked = threads.pickThreadsToArchive(list).map((t) => t.id);
    assert.deepEqual(picked, ['thread-102-dddddd', 'thread-103-dddddd', 'thread-104-dddddd']);
    await writeJson('threads.json', list);
    await threads.recoverThreads(); // n'importe quelle écriture des fils déclenche le rangement
    const kept = await readJson('threads.json');
    assert.equal(kept.length, 60);
    assert.ok(kept.some((t) => t.id === 'thread-100-dddddd'), 'fil en attente de ta réponse gardé, même ancien');
    assert.ok(kept.some((t) => t.id === 'thread-101-dddddd'), 'fil en cours gardé');
    const archived = await readLines(`archives/threads-${month(OLD)}.jsonl`);
    assert.deepEqual(archived.map((t) => t.id).sort(), picked);
    // Tous récents : la liste dépasse plutôt que de perdre un fil.
    const allRecent = Array.from({ length: 62 }, (_, i) => seedThread({ id: `thread-${300 + i}-eeeeee`, updatedAt: recent, status: 'done' }));
    assert.deepEqual(threads.pickThreadsToArchive(allRecent), []);
  });

  it('fil de plus de 120 messages : les plus anciens vont aux archives', async () => {
    const messages = Array.from({ length: 120 }, (_, i) => ({ id: `msg-${String(i).padStart(8, '0')}`, author: i % 2 ? 'a' : 'user', text: `m${i}`, at: OLD }));
    await writeJson('threads.json', [seedThread({ status: 'running', messages })]);
    await threads.recordTurnResult('thread-1-aaaaaa', 'a', 'plan', { id: 'run-1', entries: [{ status: 'success', exitCode: 0, stdout: 'Réponse', conversationId: UUID }] });
    const t = (await readJson('threads.json'))[0];
    assert.equal(t.messages.length, 120);
    assert.equal(t.messages[0].text, 'm1');
    const archived = (await readLines(`archives/threads-${month(OLD)}.jsonl`)).filter((x) => x.kind === 'thread-messages');
    assert.equal(archived.length, 1);
    assert.equal(archived[0].threadId, 'thread-1-aaaaaa');
    assert.equal(archived[0].messages[0].text, 'm0');
  });

  it('fichiers joints : ceux d’un fil existant ne sont jamais supprimés, même anciens', async () => {
    const root = file('attachments');
    const old = new Date(Date.now() - 30 * 24 * 3600 * 1000);
    for (const id of ['att-aaaaaaaaaaaa', 'att-bbbbbbbbbbbb']) {
      await fs.mkdir(path.join(root, id), { recursive: true });
      await fs.writeFile(path.join(root, id, 'doc.txt'), 'x', 'utf8');
      await fs.utimes(path.join(root, id), old, old);
    }
    await writeJson('threads.json', [seedThread({ attachments: { id: 'att-aaaaaaaaaaaa', dir: path.join(root, 'att-aaaaaaaaaaaa'), files: [{ name: 'doc.txt', size: 1 }] } })]);
    assert.equal(await attachments.cleanupOldAttachments(), 1);
    assert.deepEqual(await fs.readdir(root), ['att-aaaaaaaaaaaa']);
    // Supprimer une demande du fil dans la Bibliothèque ne supprime pas les fichiers du fil.
    await writeJson('runs.json', [{ id: 'thread-9-ffffff', kind: 'thread', createdAt: OLD, status: 'success', attachments: { id: 'att-aaaaaaaaaaaa', files: [] }, entries: [] }]);
    assert.equal((await apiJson('/api/runs/thread-9-ffffff', { method: 'DELETE' })).status, 200);
    assert.deepEqual(await fs.readdir(root), ['att-aaaaaaaaaaaa']);
    await writeJson('threads.json', []);
  });
});

describe('D3 : demande longue par fichier', () => {
  it('demande courte : rien ne change', async () => {
    const r = await attachments.offloadLongPrompt({ prompt: 'Bonjour', context: 'Contexte court', attachments: null });
    assert.deepEqual(r, { prompt: 'Bonjour', context: 'Contexte court', attachments: null, offloaded: [] });
    const before = runner.buildCommandSpec({ agent: 'claude', prompt: 'Bonjour', context: 'Contexte court' }).args;
    assert.equal(before.at(-1), '=== CONTEXTE FOURNI ===\nContexte court\n\n=== QUESTION ===\nBonjour');
  });

  it('contexte de 60 000 caractères : écrit dans un fichier, la question reste dans la demande', async () => {
    const context = 'c'.repeat(60000);
    const r = await attachments.offloadLongPrompt({ prompt: 'Ma question précise', context });
    assert.equal(r.prompt, 'Ma question précise');
    assert.deepEqual(r.offloaded, ['contexte-nexus.md']);
    assert.match(r.context, /fichier joint « contexte-nexus\.md »/);
    assert.match(r.attachments.id, /^att-[0-9a-f]{12}$/);
    assert.equal(await fs.readFile(path.join(r.attachments.dir, 'contexte-nexus.md'), 'utf8'), context);
    const spec = runner.buildCommandSpec({ agent: 'agy', prompt: r.prompt, context: r.context, attachments: r.attachments });
    assert.ok(spec.args.join(' ').length < 2000);
    assert.ok(spec.args.includes(r.attachments.dir), 'le dossier est donné à l’IA par --add-dir');
    assert.match(spec.args[0], /=== FICHIERS JOINTS ===[\s\S]*contexte-nexus\.md[\s\S]*=== QUESTION ===\nMa question précise/);
  });

  it('question de 40 000 caractères : elle aussi passe par fichier, avec son début pour repère', async () => {
    const prompt = `Début reconnaissable. ${'q'.repeat(40000)}`;
    const existing = { id: 'att-cccccccccccc', dir: path.join(dataDir, 'attachments', 'att-cccccccccccc'), files: [{ name: 'photo.png', size: 10 }] };
    const r = await attachments.offloadLongPrompt({ prompt, context: 'court', attachments: existing });
    assert.equal(r.context, 'court');
    assert.equal(r.offloaded.length, 1);
    assert.match(r.offloaded[0], /^demande-nexus-[0-9a-f]{4}\.md$/, 'nom unique dans un dossier qui existe déjà');
    assert.equal(r.attachments.id, 'att-cccccccccccc');
    assert.deepEqual(r.attachments.files.map((f) => f.name), ['photo.png', r.offloaded[0]]);
    assert.equal(existing.files.length, 1, 'la liste d’origine n’est pas modifiée');
    assert.equal(await fs.readFile(path.join(existing.dir, r.offloaded[0]), 'utf8'), prompt);
    assert.match(r.prompt, /Lis ce fichier en entier/);
    assert.match(r.prompt, /Début reconnaissable\./);
    assert.ok(r.prompt.length < 2500);
  });

  it('simulation par l’API : acceptée, rien n’est écrit, ligne de commande courte', async () => {
    const beforeDirs = await fs.readdir(file('attachments')).catch(() => []);
    const r = await apiJson('/api/run/mission', { method: 'POST', body: JSON.stringify({ dryRun: true, agent: 'claude', prompt: 'z'.repeat(40000), context: 'k'.repeat(30000) }) });
    assert.equal(r.status, 202);
    assert.equal(r.body.status, 'dry-run');
    assert.match(r.body.entries[0].stdout, /Texte long passé par fichier joint : contexte-nexus\.md, demande-nexus\.md/);
    assert.deepEqual(r.body.attachments.files.map((f) => f.name), ['contexte-nexus.md', 'demande-nexus.md']);
    assert.equal(r.body.prompt.length, 40000, 'l’historique garde la demande complète');
    assert.deepEqual(await fs.readdir(file('attachments')).catch(() => []), beforeDirs);
  });

  it('dernier filet : une ligne de commande trop longue est refusée en français, en simulation aussi', async () => {
    assert.throws(() => runner.buildCommandSpec({ agent: 'claude', prompt: 'x'.repeat(31000) }), /Demande trop longue pour être lancée/);
    assert.throws(() => runner.buildCommandSpec({ agent: 'agy', prompt: 'x'.repeat(31000) }), /Demande trop longue pour être lancée/);
    assert.doesNotThrow(() => runner.buildCommandSpec({ agent: 'agy', prompt: 'x'.repeat(20000) }));
    // PC distant sans fichiers joints possibles (Linux) : pas de fichier, donc refus clair.
    await writeJson('nodes.json', [
      { id: 'local', name: 'Ce PC', type: 'local', remoteOs: 'windows', defaultCwd: '', agents: ['agy', 'claude'], lastCheck: null },
      { id: 'node-linux', name: 'Serveur', type: 'ssh', sshAlias: 'srv', remoteOs: 'linux', defaultCwd: '', agents: ['agy', 'claude'], lastCheck: null },
    ]);
    const r = await apiJson('/api/run/mission', { method: 'POST', body: JSON.stringify({ dryRun: true, agent: 'agy', nodeId: 'node-linux', prompt: 'z'.repeat(40000) }) });
    assert.equal(r.status, 400);
    assert.match(r.body.error, /Demande trop longue/);
  });

  it('fils : une réponse de 100 000 caractères passe en entier par fichier, la demande reste courte', async () => {
    const big = `Titre de la réponse. ${'r'.repeat(100000)}`;
    const t = seedThread({
      sessions: { a: { id: UUID, started: true }, b: { id: UUID, started: true } },
      messages: [
        { id: 'msg-00000001', author: 'user', target: 'a', text: 'Question' },
        { id: 'msg-0000abcd', author: 'a', text: big },
      ],
    });
    // Sans fichiers (Gemini Drive) : comportement d'avant, réponse tronquée.
    assert.match(threads.buildTurnPrompt(t, 'b'), /réponse tronquée par NEXUS/);
    const longFiles = [];
    const prompt = threads.buildTurnPrompt(t, 'b', { longFiles });
    assert.deepEqual(longFiles.map((f) => f.name), ['reponse-a-0000abcd.md']);
    assert.equal(longFiles[0].text, big);
    assert.match(prompt, /Titre de la réponse\./);
    assert.match(prompt, /en entier dans le fichier joint « reponse-a-0000abcd\.md »/);
    assert.ok(prompt.length < 3500);
    const r = await attachments.offloadLongPrompt({ prompt, extraFiles: longFiles });
    assert.deepEqual(r.offloaded, ['reponse-a-0000abcd.md'], 'le nom cité dans la demande est celui du fichier');
    assert.equal(await fs.readFile(path.join(r.attachments.dir, 'reponse-a-0000abcd.md'), 'utf8'), big);
  });
});

describe('D4 / A7 : statuts justes', () => {
  const node = (code) => ({ agent: 'agy', nodeId: 'local', bin: process.execPath, args: ['-e', code], displayCommand: 'essai', limitSecForTests: 1 });

  it('quota : les messages réels de l’historique, heure locale de remise à zéro', () => {
    const now = new Date(2026, 11, 6, 21, 0, 21).getTime();
    const real = (wait) => `error: Individual quota reached. Please upgrade your subscription to increase your limits. Resets in ${wait}.\nAGY_ERROR: {"short_error":"RESOURCE_EXHAUSTED (code 429): Individual quota reached. Resets in ${wait}.","status":"RESOURCE_EXHAUSTED","error_code":429}`;
    let q = quota.explainQuotaError('', real('4h44m39s'), now);
    assert.equal(q.resetAt, new Date(now + (4 * 3600 + 44 * 60 + 39) * 1000).toISOString());
    assert.match(q.message, /Quota Gemini \(Antigravity\) épuisé\. Remise à zéro vers le 07\/12 à 01 h 45 \(dans 4 h 45\)\./);
    assert.match(q.message, /Rien n’a été répondu/);
    q = quota.explainQuotaError('texte déjà écrit', real('14m31s'), now);
    assert.match(q.message, /vers 21 h 14 \(dans 15 min\)/);
    assert.match(q.message, /incomplète/);
    q = quota.explainQuotaError('', real('17m6s'), now);
    assert.match(q.message, /vers 21 h 17 \(dans 17 min\)/);
    q = quota.explainQuotaError('', 'RESOURCE_EXHAUSTED (code 429)', now);
    assert.equal(q.resetAt, null);
    assert.match(q.message, /^\[NEXUS\] Quota Gemini \(Antigravity\) épuisé\. Rien/);
    assert.equal(quota.explainQuotaError('La page parle du code 429 et de quota', 'avertissement sans rapport', now), null);
    assert.equal(quota.explainQuotaError('', '', now), null);
  });

  it('délai atteint avec du texte → error/partial, texte gardé', async () => {
    const res = await runner.executeSpecForTests('mission-9001-aaaaaa', node("process.stdout.write('Début de réponse. '.repeat(30)); setTimeout(() => {}, 60000);"));
    assert.equal(res.status, 'error');
    assert.equal(res.reason, 'partial');
    assert.match(res.stdout, /^Début de réponse\./);
    assert.match(res.stderr, /la réponse est coupée/);
  });

  it('délai atteint sans texte → error/timeout', async () => {
    const res = await runner.executeSpecForTests('mission-9002-aaaaaa', node('setTimeout(() => {}, 60000);'));
    assert.equal(res.status, 'error');
    assert.equal(res.reason, 'timeout');
    assert.match(res.stderr, /avant toute réponse/);
  });

  it('agy qui s’arrête lui-même à son délai (code 3, « print timeout ») → error/partial', async () => {
    const code = "process.stdout.write('x'.repeat(500)); process.stderr.write('error: print timeout after 15m0s with the turn still in progress; the response is partial\\n'); process.exitCode = 3;";
    const res = await runner.executeSpecForTests('mission-9003-aaaaaa', { ...node(code), limitSecForTests: 20 });
    assert.equal(res.status, 'error');
    assert.equal(res.reason, 'partial');
    assert.equal(res.exitCode, 3);
  });

  it('quota épuisé (code 3) → error/quota, heure de remise à zéro, jauge prévenue', async () => {
    const code = "process.stderr.write('error: Individual quota reached. Resets in 1h13m36s.\\nAGY_ERROR: {\"short_error\":\"RESOURCE_EXHAUSTED (code 429)\"}\\n'); process.exitCode = 3;";
    const res = await runner.executeSpecForTests('mission-9004-aaaaaa', { ...node(code), limitSecForTests: 20 });
    assert.equal(res.status, 'error');
    assert.equal(res.reason, 'quota');
    assert.ok(Math.abs(new Date(res.quotaResetAt).getTime() - (Date.now() + 4416 * 1000)) < 20000);
    assert.match(res.stderr, /Quota Gemini \(Antigravity\) épuisé/);
    const q = (await apiJson('/api/quota')).body.agy;
    assert.equal(q.exhaustedUntil, res.quotaResetAt);
    // Vague 4 : la file de Gemini se met en pause jusqu'à la remise à zéro, plus une minute.
    const queue = await import('../server/queue.mjs');
    const pausedUntil = new Date(queue.queueState().lanes.agy.pausedUntil).getTime();
    assert.equal(pausedUntil, new Date(res.quotaResetAt).getTime() + queue.PAUSE_MARGIN_MS);
    queue.resetQueueForTests();
  });

  it('une réussite et un échec ordinaire ne changent pas', async () => {
    let res = await runner.executeSpecForTests('mission-9005-aaaaaa', { ...node("process.stdout.write('ok')"), limitSecForTests: 20 });
    assert.equal(res.status, 'success');
    assert.equal(res.reason, undefined);
    res = await runner.executeSpecForTests('mission-9006-aaaaaa', { ...node("process.stderr.write('panne'); process.exitCode = 1;"), limitSecForTests: 20 });
    assert.equal(res.status, 'error');
    assert.equal(res.reason, undefined);
  });

  it('fil : réponse coupée gardée comme message partiel, session gardée, « Continuer » proposé', async () => {
    const partialText = `Début de la réponse. ${'p'.repeat(400)}`;
    await writeJson('threads.json', [seedThread({ status: 'running', auto: { active: true, remaining: 3, used: 0 }, messages: [{ id: 'msg-00000001', author: 'user', target: 'a', text: 'Question de départ' }] })]);
    await threads.recordTurnResult('thread-1-aaaaaa', 'a', 'plan', { id: 'run-1', entries: [{ status: 'error', reason: 'partial', exitCode: 3, stdout: partialText, stderr: '[NEXUS] Délai atteint', conversationId: UUID }] });
    let t = (await readJson('threads.json'))[0];
    const msg = t.messages.at(-1);
    assert.equal(msg.partial, true);
    assert.equal(msg.reason, 'partial');
    assert.equal(msg.text, partialText, 'le journal d’erreur ne pollue pas la réponse');
    assert.deepEqual(t.sessions.a, { id: UUID, started: true });
    assert.equal(t.status, 'waiting_human');
    assert.equal(t.auto.active, false);
    assert.deepEqual(t.partial, { slot: 'a', messageId: msg.id });
    assert.match(t.lastNote, /Réponse coupée par le délai/);

    // La reprise échoue (conversation introuvable) → la prochaine tentative repart d'une conversation neuve.
    t.status = 'running';
    await writeJson('threads.json', [t]);
    await threads.recordTurnResult('thread-1-aaaaaa', 'a', 'plan', { id: 'run-2', entries: [{ status: 'error', exitCode: 1, stdout: '', stderr: 'conversation not found' }] }, { continuation: true });
    t = (await readJson('threads.json'))[0];
    assert.deepEqual(t.sessions.a, { id: '', started: false });
    assert.equal(t.partial.slot, 'a');
    assert.match(t.lastNote, /conversation neuve/);
    const restart = threads.buildRestartPrompt(t, 'a', { longFiles: [] });
    assert.match(restart, /Question de départ/);
    assert.match(restart, /--- Ta réponse coupée ---\nDébut de la réponse\./);
    assert.match(restart, /Reprends exactement où tu t’es arrêté/);
    assert.doesNotMatch(restart, /conversation not found/);

    // Une réponse complète de cette IA efface la marque.
    t.status = 'running';
    await writeJson('threads.json', [t]);
    await threads.recordTurnResult('thread-1-aaaaaa', 'a', 'plan', { id: 'run-3', entries: [{ status: 'success', exitCode: 0, stdout: 'Suite et fin.', conversationId: UUID }] });
    t = (await readJson('threads.json'))[0];
    assert.equal(t.partial, null);
    assert.equal(t.status, 'idle');
  });

  it('fil : quota épuisé en route = partiel ; quota sans réponse = message clair ; « Continuer » refusé sans réponse coupée', async () => {
    const resetAt = new Date(Date.now() + 3600 * 1000).toISOString();
    await writeJson('threads.json', [seedThread({ status: 'running' })]);
    await threads.recordTurnResult('thread-1-aaaaaa', 'a', 'plan', { id: 'run-1', entries: [{ status: 'error', reason: 'quota', quotaResetAt: resetAt, exitCode: 3, stdout: 'x'.repeat(300), stderr: 'quota' }] });
    let t = (await readJson('threads.json'))[0];
    assert.equal(t.messages.at(-1).partial, true);
    assert.match(t.lastNote, /Quota Gemini épuisé pendant la réponse \(remise à zéro vers (le \d\d\/\d\d à )?\d\d h \d\d\)/);

    await writeJson('threads.json', [seedThread({ status: 'running' })]);
    await threads.recordTurnResult('thread-1-aaaaaa', 'a', 'plan', { id: 'run-1', entries: [{ status: 'error', reason: 'quota', quotaResetAt: resetAt, exitCode: 3, stdout: '', stderr: '[NEXUS] Quota Gemini (Antigravity) épuisé.' }] });
    t = (await readJson('threads.json'))[0];
    assert.equal(t.messages.at(-1).partial, undefined);
    assert.equal(t.partial, undefined);
    assert.match(t.lastNote, /rien n’a été répondu/);

    const r = await apiJson('/api/threads/thread-1-aaaaaa/turn', { method: 'POST', body: JSON.stringify({ continuePartial: true }) });
    assert.equal(r.status, 400);
    assert.match(r.body.error, /Aucune réponse coupée/);
    await writeJson('threads.json', []);
  });

  it('délai par défaut selon l’effort', () => {
    assert.equal(limits.resolveTimeout(undefined, 'low'), 300);
    assert.equal(limits.resolveTimeout(0, 'medium'), 600);
    assert.equal(limits.resolveTimeout('', 'high'), 1200);
    assert.equal(limits.resolveTimeout(null, 'xhigh'), 2400);
    assert.equal(limits.resolveTimeout(null, 'max'), 3600);
    assert.equal(limits.resolveTimeout(null, 'inconnu'), 600);
    assert.equal(limits.resolveTimeout(null, ['low', 'xhigh']), 2400, 'duel, relais : le plus long');
    assert.equal(limits.resolveTimeout(90, 'xhigh'), 90, 'un délai demandé gagne toujours');
    assert.equal(limits.resolveTimeout(null, 'xhigh', 900), 900, 'puis celui des préférences');
    assert.equal(limits.resolveTimeout(99999, 'low'), 3600);
  });
});

describe('D1 : santé légère', () => {
  it('/api/health : pas de détection d’outils, date du gardien quand il a donné signe de vie', async () => {
    let h = await apiJson('/api/health');
    assert.deepEqual(Object.keys(h.body).sort(), ['app', 'guardianSeenAt', 'notes', 'ok', 'pid', 't3', 'uptime', 'version']);
    assert.equal(h.body.guardianSeenAt, null);
    await fs.mkdir(file('logs'), { recursive: true });
    await fs.writeFile(file('logs/gardien.vivant'), 'x', 'utf8');
    h = await apiJson('/api/health');
    assert.ok(Date.now() - new Date(h.body.guardianSeenAt).getTime() < 5000);
  });

  it('détection des outils gardée en mémoire (même résultat sans relancer), « force » relit', async () => {
    const { detectEnvironment } = await import('../server/config.mjs');
    const a = await detectEnvironment();
    const t0 = Date.now();
    const b = await detectEnvironment();
    assert.ok(Date.now() - t0 < 50, 'réponse immédiate depuis la mémoire');
    assert.deepEqual(b.tools, a.tools);
    assert.ok((await detectEnvironment({ force: true })).tools.node.available);
  });
});

describe('A6a : jauge de quota', () => {
  const SAMPLE = [
    'Gemini Models\tWeekly Limit Remaining\t72%\t2026-12-13T16:40:38Z',
    'Gemini Models\tFive Hour Limit Remaining\t89%\t2026-12-10T00:45:55Z',
    'Claude and GPT models\tWeekly Limit Remaining\t100%\t2026-12-16T10:00:00Z',
    'Claude and GPT models\tFive Hour Limit Remaining\t100%\t2026-12-10T03:00:00Z',
  ].join('\r\n');

  it('analyse la sortie de `agy usage`, tolère le vide et l’inconnu', () => {
    const q = quota.parseAgyUsage(SAMPLE);
    assert.equal(q.known, true);
    assert.deepEqual(q.fiveHour, { remainingPct: 89, resetAt: '2026-12-10T00:45:55.000Z' });
    assert.deepEqual(q.weekly, { remainingPct: 72, resetAt: '2026-12-13T16:40:38.000Z' });
    assert.equal(q.other.fiveHour.remainingPct, 100);
    assert.equal(quota.parseAgyUsage('').known, false);
    assert.equal(quota.parseAgyUsage(null).known, false);
    assert.equal(quota.parseAgyUsage('Usage: agy [options]\nunknown command "usage"').known, false);
    assert.equal(quota.parseAgyUsage('Gemini Models\tFive Hour Limit Remaining\tbeaucoup\tdemain').known, false);
    assert.deepEqual(quota.parseAgyUsage('Gemini Models\tFive Hour Limit Remaining\t7%\tbientôt').fiveHour, { remainingPct: 7, resetAt: null });
  });

  it('/api/quota : lu une fois puis gardé en mémoire ; « force » relit ; agy absent → inconnu, sans erreur', async () => {
    let calls = 0;
    quota.setUsageRunnerForTests(async () => { calls++; return SAMPLE; });
    let r = await apiJson('/api/quota');
    assert.equal(r.status, 200);
    assert.equal(r.body.agy.known, true);
    assert.equal(r.body.agy.fiveHour.remainingPct, 89);
    assert.equal(r.body.agy.exhaustedUntil, null);
    await apiJson('/api/quota');
    assert.equal(calls, 1);
    await apiJson('/api/quota?force=1');
    assert.equal(calls, 2);
    quota.setUsageRunnerForTests(async () => null);
    r = await apiJson('/api/quota');
    assert.equal(r.status, 200);
    assert.equal(r.body.agy.known, false);
    quota.setUsageRunnerForTests(async () => { throw new Error('panne'); });
    assert.equal((await apiJson('/api/quota')).body.agy.known, false);
    quota.setUsageRunnerForTests(null);
  });
});
