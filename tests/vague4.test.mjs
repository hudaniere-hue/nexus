import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { after, before, beforeEach, describe, it } from 'node:test';
import { execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';

/**
 * Vague 4 de l'audit du 09/12/2026 : file d'attente des IA et pause sur quota (fiche A6b), registre des
 * lots pour l'appli Gemini (fiche C1), clé anti-doublon des conversations (fiche D6).
 * Aucune IA n'est lancée : commandes factices (node). Les lots sont de faux dossiers temporaires.
 */

let tempRoot;
let dataDir;
let server;
let baseUrl;
let queue;
let runner;
let lotsDir;
let lots;
let threads;
let opened;
const PROJECT = 'proj-essai-0001';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const file = (name) => path.join(dataDir, name);
const readJson = async (name) => JSON.parse(await fs.readFile(file(name), 'utf8'));
async function api(route, options = {}) {
  const res = await fetch(`${baseUrl}${route}`, { ...options, headers: { 'Content-Type': 'application/json', ...(options.headers || {}) } });
  return { status: res.status, body: await res.json().catch(() => ({})) };
}
/** Fausse IA : un programme node qui écrit l'heure de son départ et de sa fin. */
const fake = (agent, effort, ms = 300, extra = '') => ({
  agent, effort, nodeId: 'local', bin: process.execPath, displayCommand: 'essai', limitSecForTests: 20,
  args: ['-e', `process.stdout.write('debut=' + Date.now() + ';'); ${extra} setTimeout(() => process.stdout.write('fin=' + Date.now()), ${ms});`],
});
const span = (res) => ({ start: Number(/debut=(\d+)/.exec(res.stdout)?.[1]), end: Number(/fin=(\d+)/.exec(res.stdout)?.[1]) });
const waitUntil = async (fn, ms = 5000) => {
  for (let t = 0; t < ms; t += 25) { if (await fn()) return true; await sleep(25); }
  return false;
};

before(async () => {
  tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'nexus-vague4-'));
  dataDir = path.join(tempRoot, 'data');
  await fs.mkdir(dataDir, { recursive: true });
  process.env.NEXUS_DATA_DIR = dataDir;
  process.env.NEXUS_NO_QUOTA = '1';
  process.env.NEXUS_NO_DRIVE_WATCH = '1';
  // Faux dossiers de lots : un lot d'images en deux paquets avec consigne, un lot de texte, un dossier à ignorer.
  lotsDir = path.join(tempRoot, 'lots');
  process.env.NEXUS_LOTS_ROOT = lotsDir;
  for (const [dir, files] of Object.entries({
    'MA1-mars-1737-1746': ['consigne.md'],
    'MA1-mars-1737-1746/lot-01': ['a.jpg', 'b.jpg', 'c.JPG', 'notes.txt'],
    'MA1-mars-1737-1746/lot-02': ['d.jpg', 'e.png'],
    'X3-contexte-valbourg': ['prompt.md', 'sources.md'],
    'M1': [],
    '.cache': ['x.jpg'],
  })) {
    await fs.mkdir(path.join(lotsDir, dir), { recursive: true });
    for (const f of files) await fs.writeFile(path.join(lotsDir, dir, f), f.endsWith('.md') ? `Consigne du dossier ${dir}\n` : 'x', 'utf8');
  }
  await fs.writeFile(file('projects.json'), JSON.stringify([{ id: PROJECT, name: 'Essai', path: tempRoot, nodeId: 'local', description: '', tag: 'Projet', editPolicy: 'full' }]), 'utf8');
  queue = await import('../server/queue.mjs');
  lots = await import('../server/lots.mjs');
  threads = await import('../server/threads.mjs');
  opened = [];
  lots.setLotOpenerForTests((folder) => opened.push(folder));
  runner = await import('../server/runner.mjs');
  const { createNexusServer } = await import('../server/index.mjs');
  server = await createNexusServer();
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  baseUrl = `http://127.0.0.1:${server.address().port}`;
});

after(async () => {
  queue?.resetQueueForTests();
  threads?.setMissionStarterForTests(null);
  if (server) await new Promise((resolve) => server.close(resolve));
  if (tempRoot) await fs.rm(tempRoot, { recursive: true, force: true });
});

beforeEach(() => queue.resetQueueForTests());

describe('A6b : la file d’attente (règles)', () => {
  it('trois demandes Gemini longues : une tourne, deux attendent, dans l’ordre', async () => {
    const order = [];
    const waits = [];
    const ask = (id) => queue.acquire({ runId: id, agent: 'agy', effort: 'xhigh', onWait: (pos) => waits.push([id, pos]) }).then((t) => { order.push(id); return t; });
    const a = await ask('r1');
    const pb = ask('r2');
    const pc = ask('r3');
    await sleep(20);
    assert.deepEqual(order, ['r1']);
    assert.deepEqual(waits, [['r2', 1], ['r3', 2]]);
    assert.equal(a.waited, false);
    const state = queue.queueState().lanes.agy;
    assert.deepEqual(state.running.map((x) => x.runId), ['r1']);
    assert.deepEqual(state.waiting.map((x) => [x.runId, x.position, x.lane]), [['r2', 1, 'long'], ['r3', 2, 'long']]);
    assert.equal(queue.waitingPosition('r3'), 1);
    a.release();
    const b = await pb;
    await sleep(20);
    assert.deepEqual(order, ['r1', 'r2']);
    assert.equal(b.waited, true);
    b.release();
    b.release(); // rendre deux fois la place ne libère pas deux places
    const c = await pc;
    assert.deepEqual(order, ['r1', 'r2', 'r3']);
    assert.equal(queue.queueState().lanes.agy.running.length, 1);
    c.release();
    assert.equal(queue.queueState().lanes.agy.running.length, 0);
  });

  it('une demande courte part pendant qu’une longue tourne ; deux à la fois au plus', async () => {
    const long1 = await queue.acquire({ runId: 'l1', agent: 'agy', effort: 'high' });
    let long2Started = false;
    const pLong2 = queue.acquire({ runId: 'l2', agent: 'agy', effort: 'high' }).then((t) => { long2Started = true; return t; });
    const short1 = await queue.acquire({ runId: 's1', agent: 'agy', effort: 'medium' }); // passe devant la longue qui attend
    assert.equal(short1.waited, false);
    let short2Started = false;
    const pShort2 = queue.acquire({ runId: 's2', agent: 'agy', effort: 'low' }).then((t) => { short2Started = true; return t; });
    await sleep(20);
    assert.equal(long2Started, false);
    assert.equal(short2Started, false, 'deux Gemini tournent déjà');
    // La longue finit : la longue en attente (arrivée la première) prend la place.
    long1.release();
    const long2 = await pLong2;
    await sleep(20);
    assert.equal(short2Started, false);
    short1.release();
    const short2 = await pShort2;
    long2.release();
    short2.release();
  });

  it('un modèle sans effort (Orchestrator) compte comme long ; Claude : deux à la fois ; les autres IA ne sont pas limitées', async () => {
    assert.equal(queue.kindOf('agy', ''), 'long');
    assert.equal(queue.kindOf('agy', 'medium'), 'short');
    assert.equal(queue.kindOf('claude', ''), 'short');
    assert.equal(queue.kindOf('claude', 'max'), 'long');
    const c1 = await queue.acquire({ runId: 'c1', agent: 'claude', effort: 'max' });
    const c2 = await queue.acquire({ runId: 'c2', agent: 'claude', effort: 'max' });
    let third = false;
    const p3 = queue.acquire({ runId: 'c3', agent: 'claude', effort: 'low' }).then((t) => { third = true; return t; });
    await sleep(20);
    assert.equal(third, false);
    // Claude plein n'empêche pas Gemini, et inversement.
    const g = await queue.acquire({ runId: 'g1', agent: 'agy', effort: 'low' });
    c1.release();
    (await p3).release();
    c2.release();
    g.release();
    for (let i = 0; i < 5; i++) assert.equal((await queue.acquire({ runId: `x${i}`, agent: 'gdrive' })).waited, false);
  });

  it('pause sur quota : rien ne part avant l’heure annoncée plus une minute, puis tout repart seul', async () => {
    let now = Date.parse('2026-12-10T10:00:00Z');
    queue.resetQueueForTests({ now: () => now });
    const running = await queue.acquire({ runId: 'encours', agent: 'agy', effort: 'low' });
    assert.equal(queue.pauseAgyForQuota('2026-12-10T11:00:00Z'), true);
    let started = false;
    const p = queue.acquire({ runId: 'attend', agent: 'agy', effort: 'low' }).then((t) => { started = true; return t; });
    await sleep(20);
    assert.equal(started, false, 'la voie est en pause');
    assert.equal(queue.queueState().lanes.agy.pausedUntil, '2026-12-10T11:01:00.000Z');
    assert.equal(queue.queueState().lanes.agy.pauseReason, 'quota');
    assert.deepEqual(queue.wouldWait('agy', 'low'), { wait: true, ahead: 1, pausedUntil: '2026-12-10T11:01:00.000Z' });
    // Claude n'est pas concerné.
    (await queue.acquire({ runId: 'c', agent: 'claude', effort: 'low' })).release();
    running.release(); // ce qui tournait finit : toujours rien de nouveau
    now = Date.parse('2026-12-10T11:00:30Z');
    queue.tickQueue();
    await sleep(20);
    assert.equal(started, false);
    now = Date.parse('2026-12-10T11:01:01Z');
    queue.tickQueue();
    (await p).release();
    assert.equal(started, true);
    assert.equal(queue.queueState().lanes.agy.pausedUntil, null);
    // Sans heure de remise à zéro, pas de pause ; « Réessayer maintenant » lève une pause.
    assert.equal(queue.pauseAgyForQuota(null), false);
    queue.pauseLane('agy', now + 3600000, 'quota');
    queue.resumeLane('agy');
    (await queue.acquire({ runId: 'apres', agent: 'agy', effort: 'low' })).release();
  });

  it('retirer une demande de la file, la faire passer devant', async () => {
    const a = await queue.acquire({ runId: 'r1', agent: 'agy', effort: 'high' });
    const got = [];
    const ask = (id) => queue.acquire({ runId: id, agent: 'agy', effort: 'high' }).then((t) => { got.push([id, t.cancelled]); return t; });
    const p2 = ask('r2');
    const p3 = ask('r3');
    const p4 = ask('r4');
    assert.equal(queue.isWaiting('r3'), true);
    assert.equal(queue.cancelWaiting('r3'), 1);
    assert.equal((await p3).cancelled, true);
    assert.equal(queue.isWaiting('r3'), false);
    assert.equal(queue.moveFirst('r4'), true);
    assert.equal(queue.moveFirst('inconnue'), false);
    assert.deepEqual(queue.queueState().lanes.agy.waiting.map((x) => x.runId), ['r4', 'r2']);
    a.release();
    (await p4).release();
    (await p2).release();
    assert.deepEqual(got, [['r3', true], ['r4', false], ['r2', false]]);
  });

  it('réglage : bornes respectées, et plus de places fait partir ce qui attend', async () => {
    assert.deepEqual(queue.cleanQueueSettings(undefined), { agy: 2, agyLong: 1, claude: 2 });
    assert.deepEqual(queue.cleanQueueSettings({ agy: 99, agyLong: 0, claude: 'x' }), { agy: 2, agyLong: 1, claude: 2 });
    assert.deepEqual(queue.cleanQueueSettings({ agy: 1, agyLong: 3, claude: 4 }), { agy: 1, agyLong: 1, claude: 4 });
    const a = await queue.acquire({ runId: 'r1', agent: 'agy', effort: 'high' });
    let started = false;
    const p = queue.acquire({ runId: 'r2', agent: 'agy', effort: 'high' }).then((t) => { started = true; return t; });
    await sleep(20);
    assert.equal(started, false);
    queue.applyQueueSettings({ agy: 3, agyLong: 2, claude: 2 });
    (await p).release();
    a.release();
  });
});

describe('A6b : la file dans le lanceur de demandes', () => {
  it('trois Gemini longs lancés ensemble passent l’un après l’autre ; le délai ne court pas pendant l’attente', async () => {
    const results = await Promise.all([1, 2, 3].map((i) => runner.executeSpecForTests(`mission-91${i}-aaaaaa`, fake('agy', 'xhigh', 350))));
    const spans = results.map(span).sort((x, y) => x.start - y.start);
    assert.ok(results.every((r) => r.status === 'success'), JSON.stringify(results.map((r) => r.stderr)));
    assert.ok(spans[1].start >= spans[0].end && spans[2].start >= spans[1].end, `chevauchement : ${JSON.stringify(spans)}`);
    const waited = results.map((r) => r.waitedMs || 0).sort((x, y) => x - y);
    assert.equal(waited[0], 0);
    assert.ok(waited[1] >= 300 && waited[2] >= 600, `attentes : ${waited}`);
    // La durée de chaque demande ne compte pas son attente.
    assert.ok(results.every((r) => r.durationMs < 5000));
    assert.equal(queue.queueState().lanes.agy.running.length, 0);
  });

  it('duel Gemini contre Gemini (deux longs) : les deux passent l’un après l’autre ; une courte passe pendant une longue', async () => {
    const [a, b] = await Promise.all([runner.executeSpecForTests('duel-921-aaaaaa', fake('agy', 'high', 300)), runner.executeSpecForTests('duel-921-aaaaaa', fake('agy', 'high', 300))]);
    const [s1, s2] = [span(a), span(b)].sort((x, y) => x.start - y.start);
    assert.ok(s2.start >= s1.end);
    const [long, short] = await Promise.all([runner.executeSpecForTests('mission-922-aaaaaa', fake('agy', 'high', 500)), runner.executeSpecForTests('mission-923-aaaaaa', fake('agy', 'low', 100))]);
    assert.ok(span(short).end < span(long).end, 'la courte a fini pendant la longue');
    assert.equal(short.waitedMs, undefined);
  });

  it('arrêter une demande qui attend : retirée de la file, aucune IA lancée ; la suivante n’est pas gênée', async () => {
    const first = runner.executeSpecForTests('mission-931-aaaaaa', fake('agy', 'high', 400));
    const second = runner.executeSpecForTests('mission-932-aaaaaa', fake('agy', 'high', 100));
    const third = runner.executeSpecForTests('mission-933-aaaaaa', fake('agy', 'high', 100));
    assert.ok(await waitUntil(() => queue.isWaiting('mission-932-aaaaaa')));
    assert.equal(runner.cancelRun('mission-932-aaaaaa'), true);
    const res = await second;
    assert.equal(res.status, 'cancelled');
    assert.equal(res.stdout, '');
    assert.match(res.stderr, /Retirée de la file d’attente avant son lancement : aucune IA n’a été appelée/);
    assert.equal((await first).status, 'success');
    assert.equal((await third).status, 'success');
  });

  it('quota épuisé (429) : la file se met en pause, la demande en attente n’échoue pas et repart à la reprise', async () => {
    const quotaCode = "process.stderr.write('error: Individual quota reached. Resets in 2h00m00s.\\nAGY_ERROR: {\"short_error\":\"RESOURCE_EXHAUSTED (code 429)\"}\\n'); process.exitCode = 3;";
    const failing = runner.executeSpecForTests('mission-941-aaaaaa', { agent: 'agy', effort: 'high', nodeId: 'local', bin: process.execPath, args: ['-e', `setTimeout(() => { ${quotaCode} }, 200);`], displayCommand: 'essai', limitSecForTests: 20 });
    let done = false;
    const waiting = runner.executeSpecForTests('mission-942-aaaaaa', fake('agy', 'high', 50)).then((r) => { done = true; return r; });
    const res = await failing;
    assert.equal(res.reason, 'quota');
    await sleep(300);
    assert.equal(done, false, 'la demande suivante attend au lieu d’échouer à son tour');
    assert.ok(queue.queueState().lanes.agy.pausedUntil);
    assert.equal(queue.isWaiting('mission-942-aaaaaa'), true);
    queue.resumeLane('agy');
    assert.equal((await waiting).status, 'success');
  });
});

describe('A6b : la file dans l’historique et par l’API', () => {
  const start = (id, title, spec, extra = {}) => runner.startFakeRunForTests({ id, title, ...extra }, spec);
  const runById = async (id) => (await readJson('runs.json')).find((r) => r.id === id);

  it('accueil : si la file avance pendant la lecture de T3, le statut et la position restent cohérents', async () => {
    const { setT3TestHooks } = await import('../server/t3.mjs');
    const ticket = await queue.acquire({ runId: 'bloqueur', agent: 'agy', effort: 'high' });
    const id = 'mission-953-aaaaaa';
    const id2 = 'mission-954-aaaaaa';
    const b = await start(id, 'Première', fake('agy', 'high', 10));
    const c = await start(id2, 'Deuxième', fake('agy', 'high', 10));
    let transition = false;
    try {
      assert.ok(await waitUntil(async () => (await runById(id2))?.status === 'queued'));
      assert.equal(queue.waitingPosition(id2), 1);
      setT3TestHooks({
        runner: async () => '[]',
        ping: async () => {
          ticket.release();
          await Promise.all([b.finished, c.finished]);
          transition = true;
          return false;
        },
      });
      const home = (await api('/api/home')).body;
      assert.ok(transition, 'la lecture de T3 a laissé la file avancer');
      assert.equal(queue.waitingPosition(id2), -1);
      const second = home.enCours.find((x) => x.runId === id2);
      assert.equal(second.status, 'queued');
      assert.equal(second.queued, true);
      assert.equal(second.ahead, 1);
      const next = (await api('/api/home')).body;
      assert.ok(!next.enCours.some((x) => x.runId === id || x.runId === id2));
    } finally {
      ticket.release();
      setT3TestHooks();
      await Promise.all([b.finished, c.finished]);
      const { deleteRunById } = await import('../server/store.mjs');
      await deleteRunById(id);
      await deleteRunById(id2);
    }
  });

  it('une demande qui attend est « en attente » dans l’historique, puis « en cours », puis finie', async (t) => {
    // Chaque programme factice attend le signal du test, même si le disque ou T3 est lent.
    let now = Date.now();
    queue.resetQueueForTests({ now: () => now });
    const held = (effort, marker) => ({
      ...fake('agy', effort),
      args: ['-e', `const fs = require('node:fs'); const poll = setInterval(() => {
        if (fs.existsSync(${JSON.stringify(file(marker))})) clearInterval(poll);
      }, 20);`],
    });
    const release = (marker) => fs.writeFile(file(marker), 'ok');
    const a = await start('mission-951-aaaaaa', 'La longue', held('xhigh', 'fin-951'));
    const b = await start('mission-952-aaaaaa', 'Celle qui attend', held('high', 'fin-952'));
    t.after(async () => {
      await Promise.all([release('fin-951'), release('fin-952')]);
      await Promise.all([a.finished, b.finished]);
    });
    assert.ok(await waitUntil(async () => (await runById('mission-952-aaaaaa'))?.status === 'queued'));
    let rec = await runById('mission-952-aaaaaa');
    assert.equal(rec.entries[0].status, 'queued');
    assert.equal((await runById('mission-951-aaaaaa')).status, 'running');

    const view = (await api('/api/queue')).body;
    assert.deepEqual(view.limits, { agy: 2, agyLong: 1, claude: 2 });
    assert.deepEqual(view.lanes.agy.running.map((x) => [x.runId, x.title, x.effort, x.lane]), [['mission-951-aaaaaa', 'La longue', 'xhigh', 'long']]);
    assert.deepEqual(view.lanes.agy.waiting.map((x) => [x.runId, x.title, x.position]), [['mission-952-aaaaaa', 'Celle qui attend', 1]]);
    assert.equal(view.lanes.agy.pausedUntil, null);

    const home = (await api('/api/home')).body;
    const live = home.enCours.find((x) => x.runId === 'mission-952-aaaaaa');
    assert.equal(live.status, 'queued');
    assert.equal(live.queued, true);
    assert.equal(live.ahead, 0);
    assert.equal(home.enCours.find((x) => x.runId === 'mission-951-aaaaaa').queued, false);

    now += 500;
    await release('fin-951');
    assert.equal((await a.finished).status, 'success');
    assert.ok(await waitUntil(async () => (await runById('mission-952-aaaaaa'))?.status === 'running'));
    await release('fin-952');
    rec = await b.finished;
    assert.equal(rec.status, 'success');
    assert.equal(rec.entries[0].waitedMs, 500);
    assert.equal((await runById('mission-952-aaaaaa')).status, 'success');
    const after = (await api('/api/queue')).body;
    assert.equal(after.lanes.agy.running.length + after.lanes.agy.waiting.length, 0);
    assert.deepEqual(after.today.map((x) => x.runId).sort(), ['mission-951-aaaaaa', 'mission-952-aaaaaa']);
    assert.equal(after.today.find((x) => x.runId === 'mission-952-aaaaaa').effort, 'high');
  });

  it('« Passer devant » et « Retirer » par l’API ; refus pour une demande qui n’attend pas', async () => {
    const a = await start('mission-961-aaaaaa', 'En cours', fake('agy', 'high', 500));
    const b = await start('mission-962-aaaaaa', 'Deuxième', fake('agy', 'high', 50));
    const c = await start('mission-963-aaaaaa', 'Troisième', fake('agy', 'high', 50));
    assert.ok(await waitUntil(() => queue.isWaiting('mission-963-aaaaaa')));
    const moved = await api('/api/queue/mission-963-aaaaaa/devant', { method: 'POST', body: '{}' });
    assert.equal(moved.status, 200);
    assert.deepEqual(moved.body.lanes.agy.waiting.map((x) => x.runId), ['mission-963-aaaaaa', 'mission-962-aaaaaa']);
    const removed = await api('/api/queue/mission-962-aaaaaa', { method: 'DELETE' });
    assert.equal(removed.status, 200);
    assert.deepEqual(removed.body.lanes.agy.waiting.map((x) => x.runId), ['mission-963-aaaaaa']);
    const recB = await b.finished;
    assert.equal(recB.status, 'cancelled');
    assert.match(recB.entries[0].stderr, /Retirée de la file/);
    assert.equal((await api('/api/queue/mission-961-aaaaaa', { method: 'DELETE' })).status, 404);
    assert.equal((await api('/api/queue/mission-999-aaaaaa/devant', { method: 'POST', body: '{}' })).status, 404);
    assert.equal((await a.finished).status, 'success');
    assert.equal((await c.finished).status, 'success');
  });

  it('« Arrêter » (route d’arrêt habituelle) retire aussi une demande en attente', async () => {
    const a = await start('mission-971-aaaaaa', 'En cours', fake('agy', 'high', 400));
    const b = await start('mission-972-aaaaaa', 'En attente', fake('agy', 'high', 50));
    assert.ok(await waitUntil(() => queue.isWaiting('mission-972-aaaaaa')));
    const res = await api('/api/run/mission-972-aaaaaa/cancel', { method: 'POST', body: '{}' });
    assert.equal(res.body.cancelled, true);
    assert.equal((await b.finished).status, 'cancelled');
    assert.equal((await a.finished).status, 'success');
  });

  it('pause sur quota par l’API : visible, puis « Réessayer maintenant »', async () => {
    queue.pauseLane('agy', Date.now() + 3600000, 'quota');
    const b = await start('mission-981-aaaaaa', 'Attend la reprise', fake('agy', 'low', 50));
    assert.ok(await waitUntil(() => queue.isWaiting('mission-981-aaaaaa')));
    const view = (await api('/api/queue')).body;
    assert.ok(view.lanes.agy.pausedUntil);
    assert.equal(view.lanes.agy.pauseReason, 'quota');
    assert.equal(view.lanes.agy.waiting.length, 1);
    const resumed = await api('/api/queue/reprendre', { method: 'POST', body: '{}' });
    assert.equal(resumed.body.lanes.agy.pausedUntil, null);
    assert.equal((await b.finished).status, 'success');
  });

  it('réglage du nombre de demandes à la fois (PUT /api/settings), gardé et appliqué', async () => {
    const res = await api('/api/settings', { method: 'PUT', body: JSON.stringify({ queue: { agy: 3, agyLong: 2, claude: 9 } }) });
    assert.deepEqual(res.body.queue, { agy: 3, agyLong: 2, claude: 2 });
    assert.deepEqual((await api('/api/queue')).body.limits, { agy: 3, agyLong: 2, claude: 2 });
    assert.deepEqual((await readJson('settings.json')).queue, { agy: 3, agyLong: 2, claude: 2 });
    const back = await api('/api/settings', { method: 'PUT', body: JSON.stringify({ queue: {} }) });
    assert.deepEqual(back.body.queue, { agy: 2, agyLong: 1, claude: 2 });
  });

  it('une demande lancée par un outil de Claude Code est notée « claude-code » ; la page ne note rien', async () => {
    const body = JSON.stringify({ title: 'Essai', prompt: 'Bonjour', agent: 'agy', nodeId: 'local', dryRun: true });
    const tool = await api('/api/run/mission', { method: 'POST', body, headers: { 'X-Nexus-Client': 'claude-code' } });
    assert.equal(tool.status, 202);
    assert.equal(tool.body.by, 'claude-code');
    const page = await api('/api/run/mission', { method: 'POST', body });
    assert.equal(page.body.by, undefined);
    const other = await api('/api/run/mission', { method: 'POST', body, headers: { 'X-Nexus-Client': 'autre-outil' } });
    assert.equal(other.body.by, undefined);
  });

  it('au redémarrage, une demande restée « en attente » est marquée interrompue', async () => {
    const store = await import('../server/store.mjs');
    await store.appendOrUpdateRun({ id: 'mission-991-aaaaaa', kind: 'mission', title: 'Attendait', createdAt: new Date().toISOString(), status: 'queued', entries: [{ slot: 'A', agent: 'agy', status: 'queued', stdout: '', stderr: '' }] });
    await store.recoverRuns();
    const rec = await runById('mission-991-aaaaaa');
    assert.equal(rec.status, 'error');
    assert.equal(rec.reason, 'restart');
    assert.equal(rec.entries[0].status, 'error');
  });
});

describe('C1 : registre des lots', () => {
  const lot = async (id) => (await api('/api/lots')).body.lots.find((l) => l.id === id);

  it('premier affichage : les dossiers existants sont inscrits « à classer », images et paquets comptés, rien n’est écrit dans les dossiers', async () => {
    const before = await fs.readdir(path.join(lotsDir, 'MA1-mars-1737-1746'));
    const res = await api('/api/lots');
    assert.equal(res.status, 200);
    assert.equal(res.body.available, true);
    assert.deepEqual(res.body.lots.map((l) => [l.id, l.status, l.kind, l.images, l.packets, l.consigne]), [
      ['M1', 'a-classer', 'texte', 0, 0, ''],
      ['MA1', 'a-classer', 'images', 5, 2, 'consigne.md'],
      ['X3', 'a-classer', 'texte', 0, 0, 'prompt.md'],
    ]);
    assert.equal(res.body.lots[1].title, 'Mars 1737 1746');
    assert.deepEqual(res.body.lots[1].packetImages, [3, 2]);
    assert.deepEqual(res.body.counts, { tous: 3, 'a-classer': 3, prepare: 0, envoye: 0, recu: 0, verifie: 0, integre: 0 });
    assert.deepEqual(await fs.readdir(path.join(lotsDir, 'MA1-mars-1737-1746')), before);
    assert.equal((await readJson('lots.json')).length, 3);
  });

  it('nouveau scan : un dossier apparu est inscrit, les autres gardent leur état ; un dossier disparu est signalé', async () => {
    await api('/api/lots/MA1', { method: 'PUT', body: JSON.stringify({ status: 'prepare', projectId: PROJECT }) });
    await fs.mkdir(path.join(lotsDir, 'B2-clairval-1695-1722', 'lot-01'), { recursive: true });
    await fs.writeFile(path.join(lotsDir, 'B2-clairval-1695-1722', 'lot-01', 'p.jpg'), 'x');
    await fs.rm(path.join(lotsDir, 'M1'), { recursive: true });
    const res = await api('/api/lots/scan', { method: 'POST', body: '{}' });
    assert.equal(res.body.added, 1);
    assert.deepEqual(res.body.lots.map((l) => [l.id, l.status, Boolean(l.missing)]), [['M1', 'a-classer', true], ['MA1', 'prepare', false], ['X3', 'a-classer', false], ['B2', 'a-classer', false]]);
    assert.equal((await lot('B2')).images, 1);
  });

  it('état, paquets envoyés et notes ; chaque changement d’état est tracé avec son auteur', async () => {
    let res = await api('/api/lots/MA1', { method: 'PUT', body: JSON.stringify({ packetsSent: [2, 1, 2, 9, 'x'], notes: 'Quota coupé après le paquet 2.' }) });
    assert.deepEqual(res.body.lot.packetsSent, [1, 2]);
    assert.equal(res.body.lot.status, 'prepare');
    res = await api('/api/lots/MA1', { method: 'PUT', body: JSON.stringify({ status: 'envoye' }), headers: { 'X-Nexus-Client': 'claude-code' } });
    assert.equal(res.body.lot.status, 'envoye');
    assert.deepEqual(res.body.lot.history.map((h) => [h.status, h.by]), [['a-classer', 'nexus'], ['prepare', 'utilisateur'], ['envoye', 'claude-code']]);
    assert.equal(res.body.lot.projectId, PROJECT);
    assert.equal(res.body.lot.notes, 'Quota coupé après le paquet 2.');
    assert.equal((await api('/api/lots/MA1', { method: 'PUT', body: JSON.stringify({ status: 'nimporte' }) })).status, 400);
    assert.equal((await api('/api/lots/MA1', { method: 'PUT', body: JSON.stringify({ projectId: 'proj-inconnu-0009' }) })).status, 400);
    assert.equal((await api('/api/lots/INCONNU', { method: 'PUT', body: JSON.stringify({ status: 'recu' }) })).status, 404);
  });

  it('inscription d’un lot par Claude Code ; doublon et dossier hors racine refusés', async () => {
    await fs.mkdir(path.join(lotsDir, 'R9-valbourg-1700'), { recursive: true });
    await fs.writeFile(path.join(lotsDir, 'R9-valbourg-1700', 'consigne.md'), 'Lis ces actes.', 'utf8');
    const res = await api('/api/lots', { method: 'POST', body: JSON.stringify({ folder: 'R9-valbourg-1700', projectId: PROJECT, title: 'Valbourg, 1700', leadId: 'Durand avant 1700' }), headers: { 'X-Nexus-Client': 'claude-code' } });
    assert.equal(res.status, 201);
    assert.deepEqual([res.body.lot.id, res.body.lot.status, res.body.lot.kind, res.body.lot.title, res.body.lot.history[0].by], ['R9', 'prepare', 'texte', 'Valbourg, 1700', 'claude-code']);
    assert.equal((await api('/api/lots', { method: 'POST', body: JSON.stringify({ folder: 'R9-valbourg-1700' }) })).status, 409);
    for (const folder of ['..', '../ailleurs', 'MA1-mars-1737-1746/lot-01', 'C:\\Windows', 'absent', '']) {
      const bad = await api('/api/lots', { method: 'POST', body: JSON.stringify({ folder }) });
      assert.equal(bad.status, 400, `dossier « ${folder} » : ${bad.status}`);
    }
  });

  it('consigne à copier ; « Ouvrir le dossier » seulement depuis ce PC', async () => {
    const consigne = await api('/api/lots/MA1/consigne');
    assert.deepEqual(consigne.body, { file: 'consigne.md', text: 'Consigne du dossier MA1-mars-1737-1746\n' });
    assert.equal((await api('/api/lots/B2/consigne')).status, 404);
    const open = await api('/api/lots/MA1/ouvrir', { method: 'POST', body: '{}' });
    assert.equal(open.status, 200);
    assert.deepEqual(opened, [path.join(lotsDir, 'MA1-mars-1737-1746')]);
    await assert.rejects(lots.openLotFolder('MA1', { local: false }), /ne marche que sur ce PC/);
    assert.equal(opened.length, 1);
    // Un chemin trafiqué dans le registre n'est jamais ouvert : le dossier est recalculé sous la racine.
    const list = await readJson('lots.json');
    list.find((l) => l.id === 'X3').folder = 'C:\\Windows';
    await fs.writeFile(file('lots.json'), JSON.stringify(list), 'utf8');
    await api('/api/lots/X3/ouvrir', { method: 'POST', body: '{}' });
    assert.equal(opened[1], path.join(lotsDir, 'X3-contexte-valbourg'));
    assert.equal((await api('/api/lots/M1/ouvrir', { method: 'POST', body: '{}' })).status, 409);
  });

  it('réponse de Gemini déposée : rangée dans les données de NEXUS, le lot passe à « réponse reçue » ; un second dépôt ne remplace pas le premier', async () => {
    const first = await api('/api/lots/MA1/rapport', { method: 'POST', body: JSON.stringify({ text: '# Rapport MA1\nActe 1…' }) });
    assert.equal(first.status, 201);
    assert.equal(first.body.lot.status, 'recu');
    const day = new Date().toISOString().slice(0, 10);
    assert.equal(first.body.file, path.join(dataDir, 'lots', 'MA1', `${day}_MA1-rapport.md`));
    assert.equal(await fs.readFile(first.body.file, 'utf8'), '# Rapport MA1\nActe 1…\n');
    const second = await api('/api/lots/MA1/rapport', { method: 'POST', body: JSON.stringify({ text: 'Suite du rapport.' }) });
    assert.equal(second.body.file, path.join(dataDir, 'lots', 'MA1', `${day}_MA1-rapport-2.md`));
    assert.equal(await fs.readFile(first.body.file, 'utf8'), '# Rapport MA1\nActe 1…\n');
    assert.equal(second.body.lot.reports.length, 2);
    assert.equal(second.body.lot.reportPath, second.body.file);
    assert.equal((await api('/api/lots/MA1/rapport', { method: 'POST', body: JSON.stringify({ text: '   ' }) })).status, 400);
    // Rien n'a été écrit dans le dossier du lot.
    assert.deepEqual((await fs.readdir(path.join(lotsDir, 'MA1-mars-1737-1746'))).sort(), ['consigne.md', 'lot-01', 'lot-02']);
    // Un lot déjà vérifié ne revient pas en arrière.
    await api('/api/lots/MA1', { method: 'PUT', body: JSON.stringify({ status: 'verifie' }) });
    assert.equal((await api('/api/lots/MA1/rapport', { method: 'POST', body: JSON.stringify({ text: 'Complément.' }) })).body.lot.status, 'verifie');
  });

  it('Google Drive absent : la page le sait, sans erreur ; le scan le dit', async () => {
    const real = process.env.NEXUS_LOTS_ROOT;
    process.env.NEXUS_LOTS_ROOT = path.join(tempRoot, 'pas-monte');
    const res = await api('/api/lots');
    assert.equal(res.status, 200);
    assert.equal(res.body.available, false);
    assert.equal(res.body.lots.length, 5, 'le registre reste lisible');
    const scan = await api('/api/lots/scan', { method: 'POST', body: '{}' });
    assert.equal(scan.status, 409);
    assert.match(scan.body.error, /Google Drive pour ordinateur est-il lancé/);
    process.env.NEXUS_LOTS_ROOT = real;
  });
});

describe('D6 : clé anti-doublon à la création d’une conversation', () => {
  it('la même clé rend la conversation déjà créée, sans rien relancer ; elle est notée « lancée par Claude Code »', async () => {
    const calls = [];
    threads.setMissionStarterForTests(async (args) => { calls.push(args); return { id: `thread-run-${calls.length}`, status: 'running' }; });
    const body = JSON.stringify({ text: 'Question', dedupeKey: 'lot-MA1-verification', participants: { a: { agent: 'claude', nodeId: 'local' } } });
    const first = await api('/api/threads', { method: 'POST', body, headers: { 'X-Nexus-Client': 'claude-code' } });
    assert.equal(first.status, 202);
    assert.equal(first.body.duplicate, undefined);
    const again = await api('/api/threads', { method: 'POST', body, headers: { 'X-Nexus-Client': 'claude-code' } });
    assert.equal(again.body.duplicate, true);
    assert.equal(again.body.thread.id, first.body.thread.id);
    assert.equal(calls.length, 1);
    const list = (await api('/api/threads')).body;
    assert.equal(list.length, 1);
    assert.equal(list[0].by, 'claude-code');
    // Sans clé, ou avec une autre clé : une nouvelle conversation.
    const other = await api('/api/threads', { method: 'POST', body: JSON.stringify({ text: 'Question', dedupeKey: 'autre', participants: { a: { agent: 'claude', nodeId: 'local' } } }) });
    assert.notEqual(other.body.thread.id, first.body.thread.id);
    assert.equal((await api('/api/threads')).body.length, 2);
  });
});

describe('D6 : l’outil durable outils/nexus.mjs', () => {
  const TOOL = fileURLToPath(new URL('../outils/nexus.mjs', import.meta.url));
  const tool = (...args) => new Promise((resolve) => {
    execFile(process.execPath, [TOOL, '--port', String(new URL(baseUrl).port), ...args], { encoding: 'utf8' }, (err, stdout, stderr) => resolve({ code: err ? err.code : 0, stdout, stderr }));
  });

  it('aide, quota, file, projets, accueil : lisibles sans lancer d’IA', async () => {
    assert.match((await tool('aide')).stdout, /fil creer --question/);
    assert.match((await tool('quota')).stdout, /Quota Gemini[\s\S]*Quota Codex indisponible/);
    const quotas = JSON.parse((await tool('quota', '--json')).stdout);
    assert.equal(quotas.known, false);
    assert.equal(quotas.codex.known, false);
    const f = await tool('file');
    assert.match(f.stdout, /Limites : Gemini 2 à la fois dont 1 long\(s\) ; Claude 2\./);
    assert.match(f.stdout, /Rien ne tourne et rien n’attend\./);
    assert.match((await tool('projets')).stdout, /proj-essai-0001\tEssai\t\(pas d'état\)/);
    const home = await tool('accueil');
    assert.equal(home.code, 0);
    assert.match(home.stdout, /Ce qui attend l'utilisateur/);
    const bad = await tool('nimporte');
    assert.equal(bad.code, 1);
    assert.match(bad.stderr, /Commande inconnue/);
  });

  it('projet : écrire l’état, le relire, consigner dans le journal', async () => {
    const f = path.join(tempRoot, 'etat.md');
    await fs.writeFile(f, '## Où on en est\nVague 4 à l’essai.\n\n## Prochaines étapes\nLa déployer.\n', 'utf8');
    assert.equal((await tool('projet', 'etat', PROJECT, '--ecrire', f)).code, 0);
    assert.match((await tool('projet', 'etat', PROJECT)).stdout, /Vague 4 à l’essai\./);
    const log = await tool('projet', 'consigner', PROJECT, '--texte', 'Fait : essai de l’outil.');
    assert.equal(log.code, 0, log.stderr);
    const state = (await api(`/api/projects/${PROJECT}/state`)).body;
    // Sans --auteur, l'outil ne signe Claude Code que dans son environnement.
    assert.match(state.journal[0].title, process.env.CLAUDECODE ? /Claude Code/ : /IA sans nom/);
    assert.match(state.journal[0].text, /Fait : essai de l’outil\./);
    assert.match((await tool('projets')).stdout, /Vague 4 à l’essai\./);
  });

  it('fil creer : une seule conversation même lancée deux fois ; fil liste, fil lire, fil tour', async () => {
    const calls = [];
    threads.setMissionStarterForTests(async (args) => { calls.push(args); return { id: `thread-run-outil-${calls.length}`, status: 'running' }; });
    const n = (await api('/api/threads')).body.length;
    const first = await tool('fil', 'creer', '--projet', PROJECT, '--agent', 'claude', '--effort', 'high', '--titre', 'Essai outil', '--question', 'Que manque-t-il ?');
    assert.equal(first.code, 0, first.stderr);
    const id = first.stdout.trim();
    assert.match(id, /^thread-\d+-[0-9a-f]{6}$/);
    const again = await tool('fil', 'creer', '--projet', PROJECT, '--agent', 'claude', '--effort', 'high', '--titre', 'Essai outil', '--question', 'Que manque-t-il ?');
    assert.equal(again.stdout.trim(), id);
    assert.match(again.stderr, /Déjà créée \(même clé anti-doublon\)/);
    assert.equal(calls.length, 1);
    assert.equal((await api('/api/threads')).body.length, n + 1);
    const created = (await api(`/api/threads/${id}`)).body;
    assert.deepEqual([created.participants.a.agent, created.participants.a.effort, created.participants.b, created.projectId, created.by], ['claude', 'high', undefined, PROJECT, 'claude-code']);
    assert.match((await tool('fil', 'liste', '--projet', PROJECT)).stdout, new RegExp(`${id}\\trunning\\tClaude \\(high\\)\\tEssai outil`));
    assert.match((await tool('fil', 'lire', id)).stdout, /--- Utilisateur · .*---\nQue manque-t-il \?/);
    // Un tour pendant qu'un autre est en cours : refusé proprement, code de sortie 1.
    const busy = await tool('fil', 'tour', id, '--texte', 'Suite');
    assert.equal(busy.code, 1);
    assert.match(busy.stderr, /NEXUS a répondu 409/);
  });

  it('lot : liste, inscription, état', async () => {
    const list = await tool('lot', 'liste');
    assert.match(list.stdout, /MA1\tverifie\t5 images, 2 paquets \(envoyés : 1,2\)\tMars 1737 1746/);
    assert.match((await tool('lot', 'liste', '--etat', 'prepare')).stdout, /^R9\tprepare\ttexte\tValbourg, 1700\n$/);
    await fs.mkdir(path.join(lotsDir, 'Z1-essai-outil', 'lot-01'), { recursive: true });
    await fs.writeFile(path.join(lotsDir, 'Z1-essai-outil', 'lot-01', 'p.jpg'), 'x');
    const reg = await tool('lot', 'inscrire', 'Z1-essai-outil', '--projet', PROJECT, '--piste', 'Essai');
    assert.equal(reg.code, 0, reg.stderr);
    assert.match(reg.stdout, /Z1\tprepare\t1 images, 1 paquets\tEssai outil/);
    const upd = await tool('lot', 'etat', 'Z1', '--etat', 'envoye', '--paquets', '1', '--notes', 'Envoyé en entier.');
    assert.match(upd.stdout, /Z1\tenvoye\t1 images, 1 paquets \(envoyés : 1\)/);
    const z1 = (await api('/api/lots')).body.lots.find((l) => l.id === 'Z1');
    assert.deepEqual(z1.history.map((h) => [h.status, h.by]), [['prepare', 'claude-code'], ['envoye', 'claude-code']]);
    assert.equal((await tool('lot', 'etat', 'INCONNU', '--etat', 'recu')).code, 1);
    // L'accueil signale les lots préparés et pas encore envoyés.
    const home = (await api('/api/home')).body;
    assert.deepEqual(home.attend.filter((x) => x.type === 'lot').map((x) => [x.lotId, x.title]), [['R9', 'R9 : Valbourg, 1700']]);
  });
});
