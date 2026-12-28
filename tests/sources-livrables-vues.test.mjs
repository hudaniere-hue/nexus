import { test } from 'node:test';
import assert from 'node:assert/strict';
import { api } from '../public/js/api.mjs';
import { renderLibrary } from '../public/js/views/library.mjs';
import { renderMissions } from '../public/js/views/missions.mjs';
import { renderThreads } from '../public/js/views/threads.mjs';
import { showMessageLivrables, showRunLivrables } from '../public/js/sources-livrables.mjs';
import { artifactOutput } from '../server/artifacts.mjs';

const next = () => new Promise(resolve => setImmediate(resolve));
const entry = { agent: 'agy', slot: 'A', status: 'success', stdout: 'Réponse **brute** <b> & 🖋' };
const run = { id: 'mission-ancienne', projectId: 'exemple', kind: 'mission', title: 'Mission', status: 'success', entries: [entry] };
const file = (name, text) => ({ name, size: Buffer.byteLength(text), text });

// Surface DOM minimale sans dépendance. Les boutons et leurs écouteurs sont ceux des vues.
function element(dataset = {}) {
  return {
    children: [], events: {}, style: {}, dataset, value: '', classList: { toggle() {}, add() {}, remove() {} },
    ownerDocument: { createElement: () => element() },
    replaceChildren() { this.children = []; },
    append(button) { this.children.push(button); },
    setAttribute(key, value) { this[key] = value; },
    addEventListener(key, listener) { this.events[key] = listener; },
    querySelectorAll() { return []; },
    scrollIntoView() { this.scrolled = true; },
    focus() { this.focused = true; },
    click() { return this.events.click({ currentTarget: this }); },
  };
}

function page() {
  const elements = new Map();
  const get = (key, dataset) => {
    if (!elements.has(key)) elements.set(key, element(dataset));
    return elements.get(key);
  };
  return {
    isConnected: true, html: '',
    get innerHTML() { return this.html; },
    set innerHTML(value) { elements.clear(); this.html = value; },
    querySelector(s) {
      const match = s.startsWith('#') ? 'id="' + s.slice(1) + '"' : s.slice(1, -1);
      return this.html.includes(match) ? get(s) : null;
    },
    querySelectorAll(s) {
      const key = { '[data-livrables-entry]': 'livrablesEntry', '[data-livrables-msg]': 'livrablesMsg', '[data-msg-id]': 'msgId' }[s];
      if (!key) return [];
      return [...this.html.matchAll(new RegExp(s.slice(1, -1) + '="([^"]+)"', 'g'))]
        .map(m => get(s + m[1], { [key]: m[1] }));
    },
  };
}

function context() {
  const opened = [], errors = [];
  return {
    opened, errors, ui: { missionDrafts: {}, gdrive: {} },
    state: {
      projects: [], skills: [], settings: { soundEnabled: false }, missions: [{ id: 'm', title: 'Mission' }],
      nodes: [{ id: 'local', type: 'local', agents: ['agy'] }], runs: [],
    },
    openLivrable: async data => { opened.push(data); },
    notify: message => errors.push(message),
    quotaGate: () => true, refreshState: async () => {},
  };
}

test('actions de résultat par slot et fichier, sans analyser le HTML ni les séparateurs dans une ancienne réponse', async () => {
  const host = element(), ctx = context();
  const files = ['plan.md', 'démo.html', 'graphe.svg', 'fiche.txt', 'outil.js'].map(name => file(name, '  <&>\r\n'));
  const b = { ...entry, slot: 'B', ...artifactOutput(entry.stdout, { files }, 'duel', 'B') };
  const old = '=== FICHIERS CRÉÉS PAR GEMINI ===\n--- bidon.md (2 o) ---\nOK';
  const duel = { ...run, id: 'duel', entries: [{ ...entry, stdout: old }, b] };
  showRunLivrables(host, ctx, duel, 1);
  assert.equal(host.children.length, 7);
  for (const btn of host.children) {
    assert.equal(btn.type, 'button');
    assert.ok(btn['aria-label']);
    await btn.click();
  }
  assert.equal(ctx.opened[0].contenu, entry.stdout);
  assert.equal(ctx.opened[1].decision, true);
  assert.ok(ctx.opened.every(o => o.slot === 'B' && o.runId === 'duel' && o.projectId === 'exemple'));
  assert.deepEqual(ctx.opened.slice(2).map(o => o.format), ['markdown', 'html', 'svg', 'text', 'code']);
  assert.ok(ctx.opened.slice(2).every(o => o.contenu === files[0].text && o.attachmentId));
  showRunLivrables(host, ctx, duel, 0);
  assert.equal(host.children.length, 2);
  await host.children[0].click();
  assert.equal(ctx.opened.at(-1).contenu, old);
  for (const status of ['running', 'queued', 'dry-run', 'pending', 'skipped']) {
    showRunLivrables(host, ctx, { ...duel, status });
    assert.equal(host.children.length, 0);
  }
  showRunLivrables(host, ctx, { ...run, entries: [{ ...entry, status: 'error', stdout: '', stderr: 'Diagnostic' }] });
  assert.equal(host.children.length, 0);
});

test('ancien tour sans messageId, identification du participant B et retour historique si le projet a changé', async t => {
  const ctx = context(), host = element();
  const old = { ...run, kind: 'thread', threadId: 'ancien' };
  const thread = { id: 'ancien', projectId: run.projectId, messages: [
    { id: 'm1', runId: 'autre', author: 'a', text: entry.stdout },
    { id: 'm2', runId: run.id, author: 'b', text: entry.stdout },
  ] };
  t.mock.method(api, 'getThread', async () => thread);
  showRunLivrables(host, ctx, old);
  await host.children[0].click();
  assert.equal(ctx.opened[0].messageId, 'm2');
  assert.equal(ctx.opened[0].slot, 'B');
  thread.projectId = 'nouveau';
  await host.children[0].click();
  assert.equal(ctx.opened[1].threadId, '');
  assert.equal(ctx.opened[1].runId, old.id);
});

test('fichier au-delà de l’extrait du fil, lecture au clic et refus si une autre réponse est renvoyée', async t => {
  const ctx = context(), host = element();
  const large = 'écran\n' + 'x'.repeat(200050);
  const output = artifactOutput('Voilà', { files: [file('long.txt', large)] }, 'execution', 'A');
  const complete = { ...run, id: 'execution', kind: 'thread', threadId: 'fil', messageId: 'm2', threadSlot: 'b', entries: [{ ...entry, ...output }] };
  const thread = { id: 'fil', projectId: 'exemple', participants: { b: { agent: 'agy' } } };
  const message = { id: 'm2', author: 'b', status: 'success', runId: complete.id,
    text: output.stdout.slice(0, 200000), artifacts: output.artifacts, answerEnd: output.answerEnd };
  const getRun = t.mock.method(api, 'getRun', async () => complete);
  showMessageLivrables(host, ctx, thread, message);
  assert.equal(getRun.mock.callCount(), 0);
  await host.children[2].click();
  assert.equal(getRun.mock.calls[0].arguments[0], 'execution');
  const opened = ctx.opened.at(-1);
  assert.equal(opened.contenu, large);
  assert.equal(opened.messageId, 'm2');
  assert.equal(opened.slot, 'B');
  showRunLivrables(host, ctx, complete);
  await host.children[2].click();
  assert.deepEqual(ctx.opened[1], opened);
  complete.messageId = 'm3';
  showMessageLivrables(host, ctx, thread, message);
  await host.children[2].click();
  assert.equal(ctx.opened.length, 2);
  assert.match(ctx.errors[0], /ne correspond plus/);
  showMessageLivrables(host, ctx, thread, { ...message, author: 'user' });
  assert.equal(host.children.length, 0);
});

test('Historique respecte le lien hors liste, le dernier choix et le 404 sans repli sur la tête de liste', async t => {
  const view = page(), ctx = context();
  ctx.state.runs = Array.from({ length: 40 }, (_, i) => ({ ...run, id: 'recent-' + i, title: 'Récent ' + i }));
  ctx.state.ui = { livrableRunId: 'absent' };
  let release;
  t.mock.method(api, 'getRun', async id => {
    if (id === 'absent') throw Object.assign(new Error('Absente'), { status: 404 });
    if (id === 'lent') return new Promise(resolve => { release = resolve; });
    assert.equal(id, run.id);
    return { ...run, archivedAt: '2026-07-14' };
  });
  renderLibrary(view, ctx);
  await next();
  assert.match(view.innerHTML, /Exécution introuvable/);
  assert.doesNotMatch(view.innerHTML, /Réponse/);
  ctx.ui.selectedHistoryRunId = 'lent';
  renderLibrary(view, ctx);
  ctx.state.ui.livrableRunId = run.id;
  renderLibrary(view, ctx);
  await next();
  release({ ...run, id: 'lent', title: 'Périmé' });
  await next();
  assert.match(view.innerHTML, /Archive mensuelle/);
  assert.equal(ctx.ui.historyRunDetail.id, run.id);
  assert.ok(view.querySelector('[data-history-detail]').scrolled);
  const host = view.querySelectorAll('[data-livrables-entry]')[0];
  await host.children[0].click();
  assert.equal(ctx.opened[0].runId, run.id);
});

test('fil, retour sur un message long et bouton seulement sur les réponses de l’IA', async t => {
  const ctx = context(), view = page();
  globalThis.document = { documentElement: { scrollTop: 0 } };
  t.after(() => { delete globalThis.document; });
  ctx.ui.threadId = 'fil';
  ctx.state.ui = { livrableMessageId: 'exact' };
  const thread = {
    id: 'fil', title: 'Essai', status: 'idle', participants: { a: { agent: 'claude', nodeId: 'local' } },
    messages: [
      { id: 'u', author: 'user', text: 'Bonjour' },
      { id: 'exact', author: 'a', status: 'success', text: 'réponse '.repeat(2000), runId: 'r' },
      { id: 'autre', author: 'a', status: 'success', text: 'Après' },
    ],
  };
  t.mock.method(api, 'listThreads', async () => []);
  t.mock.method(api, 'getThread', async id => ({ ...thread, id }));
  renderThreads(view, ctx);
  await next();
  assert.deepEqual(ctx.ui.threadOpenMsgs.fil, ['exact']);
  assert.ok(view.querySelectorAll('[data-msg-id]')[1].focused);
  const hosts = view.querySelectorAll('[data-livrables-msg]');
  assert.equal(hosts.length, 2);
  await hosts[0].children[0].click();
  assert.equal(ctx.opened[0].messageId, 'exact');
  assert.equal(ctx.opened[0].contenu, thread.messages[1].text);
  ctx.ui.livrableMessageId = 'perdu';
  renderThreads(view, ctx);
  await next();
  assert.match(ctx.errors.at(-1), /introuvable/);
  ctx.ui.threadReplies.set('fil', 'Remarques confidentielles');
  ctx.ui.livrableReply = 'fil';
  renderThreads(view, ctx);
  await next();
  assert.ok(view.querySelector('#thread-reply').focused);
  assert.match(view.innerHTML, /Remarques confidentielles/);
  ctx.ui.threadId = 'autre-fil';
  renderThreads(view, ctx);
  await next();
  assert.doesNotMatch(view.innerHTML, /Remarques confidentielles/);
  assert.equal(ctx.ui.threadReplies.get('fil'), 'Remarques confidentielles');
});

test('mission, retrait des anciens boutons dès le lancement et apparition après la fin du flux', async t => {
  const ctx = context(), view = page(), stream = {};
  globalThis.EventSource = class {
    addEventListener(name, callback) { stream[name] = callback; }
    close() {}
  };
  t.after(() => { delete globalThis.EventSource; });
  ctx.ui.lastMissionRun = run;
  const fresh = { ...run, id: 'nouvelle' };
  t.mock.method(api, 'runMission', async () => ({ ...fresh, status: 'running' }));
  renderMissions(view, ctx);
  const host = view.querySelector('#mission-livrables');
  assert.equal(host.children.length, 2);
  view.querySelector('#mission-final-prompt').value = 'Test';
  await view.querySelector('#btn-launch-mission').click();
  stream.chunk({ data: JSON.stringify({ text: 'Réponse incomplète' }) });
  assert.equal(host.children.length, 0);
  stream.done({ data: JSON.stringify({ run: fresh }) });
  await next();
  await host.children[0].click();
  assert.equal(ctx.opened[0].runId, fresh.id);
  assert.equal(ctx.opened[0].contenu, entry.stdout);
});
