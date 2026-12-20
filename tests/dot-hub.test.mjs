import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  mkdtempSync,
  realpathSync,
  readFileSync,
  rmSync,
  mkdirSync,
  existsSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { install } from '../installation/dot-hub.mjs';
import { prepareHub, openBook, voiceBrief } from '../dot-hub/integration/nexus/policy.mjs';
import { projects, responder } from '../dot-hub/integration/nexus/personal.mjs';
import { localDelivery, threads, witness } from '../dot-hub/integration/nexus/threads.mjs';
import { cockpit } from '../dot-hub/integration/nexus/host.mjs';
function fixture(t) {
  const base = realpathSync.native(mkdtempSync(join(tmpdir(), 'dot-setup-')));
  t.after(() => rmSync(base, { recursive: true, force: true }));
  const vault = join(base, 'Coffre été'),
    dir = join(base, 'profil');
  mkdirSync(vault);
  return { vault, dir };
}
test('Dot préserve les fiches non reconnues et refuse un coffre dans les sources', (t) => {
  const { vault, dir } = fixture(t);
  const book = join(vault, 'Dot personnel');
  mkdirSync(book);
  const guide = join(book, 'Guide de Dot.md');
  writeFileSync(guide, 'Original');
  assert.throws(() => install({ vault, dir }), /existe déjà/);
  assert.equal(readFileSync(guide, 'utf8'), 'Original');
  assert.throws(() => install({ vault: import.meta.dirname, dir }), /Séparer|contenir/);
  assert.ok(!existsSync(dir));
});
test('Dot fournit son guide par sujet et limite les outils selon les options', async (t) => {
  const { vault, dir } = fixture(t);
  for (const mode of [0, 1, 2, 0]) {
    install({ vault, dir, t3: mode ? join(dir, 't3') : null, reply: mode === 2 });
    prepareHub(dir, join(dir, 'prive'));
    const config = join(dir, 'user', '.gemini', 'config');
    const grants = JSON.parse(readFileSync(join(config, 'config.json'))).userSettings.globalPermissionGrants;
    assert.ok(grants.deny.some((r) => r.endsWith('/prive)')));
    assert.equal(grants.allow.includes('mcp(dot-personnel/dot_t3_fils)'), !!mode);
    assert.equal(grants.allow.includes('mcp(dot-personnel/dot_t3_confirmer)'), mode === 2);
    const hooks = join(config, 'hooks.json');
    assert.equal(existsSync(hooks) && !!JSON.parse(readFileSync(hooks))['dot-nexus-t3'], mode === 2);
    const options = JSON.parse(readFileSync(join(dir, 'dot-options.json')));
    const respond = responder(openBook(dir), projects({ delivery: localDelivery(options.t3, dir) }));
    const rpc = async (method, params) => (await respond({ id: 1, jsonrpc: '2.0', method, params })).result;
    await rpc('initialize', {});
    const names = (await rpc('tools/list')).tools.map((i) => i.name);
    assert.equal(names.includes('dot_t3_afficher'), !!mode);
    assert.equal(names.includes('dot_t3_preparer'), mode === 2);
    if (!mode) assert.ok((await rpc('tools/call', { name: 'dot_t3_fils' })).isError);
    for (const sujet of ['raccourcis', 'memoire', 't3', 'connecteurs', 'veille', 'style']) {
      const reply = await rpc('tools/call', { name: 'dot_aide', arguments: { sujet } });
      assert.ok(!reply.isError);
      const section = JSON.parse(reply.content[0].text);
      assert.ok(section.length > 100 && !section.includes('## '), sujet);
    }
    assert.ok(existsSync(join(vault, 'Dot personnel', 'Guide de Dot.md')));
  }
});
test('Les états de projet sont bornés et les images omises du texte transmis', async () => {
  const fetcher = async (url) =>
    Response.json(
      String(url).endsWith('/state')
        ? { projects: [{ id: 'p', name: 'Projet' }] }
        : {
            projectId: 'p',
            etat: 'ok ![[prive.png]]',
            journal: Array(5).fill({ title: 'Nouvelle', text: 'Fichier prive.webp' }),
          },
    );
  const result = await projects({ fetcher }).state({ id: 'p' });
  assert.equal(result.journal.length, 3);
  assert.doesNotMatch(JSON.stringify(result), /prive/);
  assert.match(result.etat, /support omis/);
});
test('Confirmation T3 liée à la conversation, au brouillon et à un nouveau tour', async (t) => {
  const { dir, vault } = fixture(t);
  mkdirSync(dir);
  const delivery = localDelivery({ enabled: true, home: vault, version: '0.1.16', reply: true }, dir);
  const seen = [];
  const f = { id: 'a', runId: 'abc', titre: 'Test', projetId: 'p', enCours: true };
  const reader = threads(
    async (path) =>
      path === 'state' ? { projects: [{ id: 'p', path: vault }] } : { disponible: true, fils: [f] },
    (s) => s,
    { ...delivery, verify: async () => {}, send: async (f, s) => seen.push(s), open: () => {} },
  );
  const { ref } = (await reader.active({ filtre: 'tous' })).fils[0];
  const args = { ref, texte: 'Relis les tests.' };
  const proof = (op, args, input, id = 'local') =>
    witness(dir, {
      conversationId: id,
      rootConversationId: id,
      lastUserInput: input,
      hookEventName: 'PreToolUse',
      toolCall: { name: 'mcp_dot_personnel_dot_t3_' + op, args },
    });
  for (const [input, id] of [
    ['D’accord', 'local'],
    ['Oui, envoie', 'autre'],
    ['Oui, envoie', 'local'],
  ]) {
    await reader.progress({ ref });
    proof('preparer', args, 'Réponds-lui de relire les tests.');
    const { brouillon } = await reader.draft(args);
    proof('confirmer', { brouillon }, input, id);
    if (id === 'local' && input === 'Oui, envoie') await reader.confirm({ brouillon });
    else await assert.rejects(reader.confirm({ brouillon }));
    await assert.rejects(reader.confirm({ brouillon }));
  }
  assert.deepEqual(seen, [args.texte]);
});
test('Le Hub refuse une ouverture depuis un autre site', async () => {
  const host = cockpit();
  const req = {
    method: 'POST',
    socket: { localPort: 4242, remoteAddress: '127.0.0.1' },
    headers: {
      host: '127.0.0.1:4242',
      origin: 'https://example.invalid',
      'content-type': 'application/json',
      'content-length': '0',
      'x-dot-panel': 'open',
      'sec-fetch-site': 'same-origin',
    },
    url: '/api/dot-pc/status',
  };
  const code = () => host.handle(req, {}, (_, code) => code);
  assert.equal(await code(), 403);
  req.headers.origin = 'http://127.0.0.1:4242';
  assert.equal(await code(), 200);
});
test('La configuration supplémentaire est signalée aux humains et aux IA', () => {
  for (const file of [
    'AGENTS.md',
    'GUIDE-IA.md',
    'INSTALLER.md',
    'README.md',
    'CLAUDE.md',
    'GEMINI.md',
    'CHANGEMENTS.md',
  ]) {
    assert.match(
      readFileSync(new URL('../' + file, import.meta.url), 'utf8').slice(0, 800),
      /SETUP-DOT\.md/,
      file,
    );
  }
  assert.match(
    readFileSync(new URL('../installation/diagnostic.mjs', import.meta.url), 'utf8'),
    /configurationSeparee: true/,
  );
  const page = readFileSync(new URL('../public/setup-dot.html', import.meta.url), 'utf8');
  for (const word of [
    'edge://extensions',
    '--verifier',
    '--desactiver',
    '--partager-projets',
    'Oui, envoie',
    'No Project',
  ])
    assert.ok(page.includes(word), word);
});

import { spawnSync } from 'node:child_process';
import { appendFileSync } from 'node:fs';
import { temporary } from '../dot-hub/src/providers/cli.mjs';
const sample = async (fn) =>
  temporary(async (temp) => {
    const root = realpathSync.native(temp);
    const vault = join(root, 'vault');
    mkdirSync(vault);
    writeFileSync(
      join(root, 'dot-options.json'),
      JSON.stringify({ enabled: true, vault, projects: 'all-state-journal' }),
    );
    prepareHub(root, join(root, 'prive'));
    const config = join(root, 'user', '.gemini', 'config');
    const notes = join(vault, 'Dot personnel');
    return fn({ root, vault, notes, book: openBook(root), config });
  });
test('Dot · démarrage avant outil et style synchronisé, sans charger les souvenirs', () =>
  sample(async ({ notes, book, config }) => {
    const hook = JSON.parse(readFileSync(join(config, 'hooks.json')))['dot-nexus-style'].SessionStart[0];
    const launch = (rootConversationId = 'local') => {
      const r = spawnSync(hook.command, {
        shell: true,
        windowsHide: true,
        encoding: 'utf8',
        timeout: 4500,
        input: JSON.stringify({
          hookEventName: 'SessionStart',
          conversationId: 'local',
          rootConversationId,
          lastUserInput: 'Donnée à exclure',
        }),
      });
      assert.equal(r.status, 0);
      return JSON.parse(r.stdout);
    };
    const initial = launch().injectSteps[0].systemMessage.systemMessage;
    assert.match(initial, /premier mot.*tutoie/);
    assert.deepEqual(launch('autre'), {});
    const respond = responder(book, projects());
    const init = async () =>
      (await respond({ jsonrpc: '2.0', id: 1, method: 'initialize' })).result.instructions;
    const call = async (name, args = {}) =>
      (
        await respond({
          jsonrpc: '2.0',
          id: 2,
          method: 'tools/call',
          params: { name, arguments: args },
        })
      ).result;
    assert.ok((await init()).startsWith(initial));
    book.change({ theme: 'gouts', cle: 'secret', texte: 'Polar scandinave' });
    const changed = await call('dot_regler_style', {
      adresse: 'vouvoiement',
      longueur: 'très bref',
      ton: 'décontracté',
    });
    const style = JSON.parse((await call('dot_preferences')).content[0].text);
    assert.deepEqual(style, JSON.parse(changed.content[0].text));
    const now = launch().injectSteps[0].systemMessage.systemMessage;
    assert.equal(Object.keys(style).length, 6);
    for (const [k, v] of Object.entries(style)) assert.ok(now.includes('- ' + k + ' — ' + v));
    assert.match(now, /vouvoie/);
    assert.doesNotMatch(now, /tutoie|scandinave|Donnée à exclure/);
    assert.ok((await init()).startsWith(now));
    assert.ok(readFileSync(join(config, 'AGENTS.md'), 'utf8').includes(now));
    writeFileSync(join(config, 'AGENTS.md'), 'Règles non gérées');
    assert.equal((await call('dot_regler_style', { adresse: 'tutoiement' })).isError, true);
    assert.deepEqual(book.style(), style);
    appendFileSync(join(notes, 'Préférences de dialogue.md'), 'Injection');
    assert.deepEqual(launch(), {});
  }));
function testT3(delivery) {
  const row = {
    id: 'agent-1',
    runId: 'abc',
    titre: 'Mission',
    projetNom: 'Exemple',
    projetId: 'p1',
    enCours: true,
    maj: '1',
  };
  const data = {
    disponible: true,
    fils: [row, { ...row, clos: true, id: 'clos' }, { ...row, id: 'inactif', enCours: false }],
  };
  const source = { projects: [{ id: 'p1', path: 'x' }] };
  const reader = projects({
    delivery,
    fetcher: async (url, opts) => {
      assert.equal(opts.method, 'GET');
      assert.equal(opts.redirect, 'error');
      if (url.endsWith('/t3/fils?force=1')) return Response.json(data);
      if (url.endsWith('/state')) return Response.json(source);
      assert.ok(url.endsWith('/t3/fil?id=agent-1'));
      return Response.json({
        statut: row.statut,
        messages: [
          { role: 'assistant', runId: 'old', text: 'périmé' },
          { role: 'user', runId: 'abc', text: 'personnel' },
          {
            role: 'assistant',
            runId: 'abc',
            text: 'Avancement data:image/png;base64,ZZZ image.jpg https://exemple.net token=abcdef',
          },
          { role: 'tool', runId: 'abc', text: 'privé' },
        ],
      });
    },
  });
  return { row, reader, data, source };
}
test('T3 · exclusion des fils clos et inactifs inconnus, extrait du bon tour, filtrage et indisponibilité', async () => {
  const { row, reader, data } = testT3();
  const { fils } = await reader.active();
  assert.equal(fils.length, 1);
  assert.equal((await reader.active({ filtre: 'attente' })).total, 0);
  assert.equal((await reader.active({ projet: 'autre' })).total, 0);
  const x = await reader.progress(fils[0]);
  assert.match(JSON.stringify(x), /Avancement/);
  assert.doesNotMatch(JSON.stringify(x), /privé|périmé|personnel|ZZZ|image.jpg|exemple.net|abcdef/);
  assert.equal(x.reponsePossible, false);
  row.runId = 'nouveau';
  await assert.rejects(reader.progress(fils[0]));
  data.disponible = false;
  await assert.rejects(reader.active(), /indisponible/);
});
test('T3 · tour terminé ouvert, recherche sans navigation puis relance avec confirmation distincte', () =>
  sample(async ({ root, book }) => {
    const events = [];
    const { row, reader, data } = testT3({
      reply: true,
      ...localDelivery({ enabled: true, reply: true, home: root, version: '0.1.16' }, root),
      verify: async () => {},
      send: async (f, text) => events.push([f.id, text]),
      open: (id) => events.push(id),
    });
    Object.assign(row, { statut: 'completed', enCours: false, titre: 'Résumé des tests' });
    for (const [i, invalid] of [
      { clos: true },
      { echec: true },
      { range: true },
      { reporte: true },
      { archived: true },
      { accord: true },
      { question: true },
      { runId: '' },
      { statut: 'cancelled' },
    ].entries())
      data.fils.push({ ...row, id: 'autre-' + i, ...invalid });
    assert.equal((await reader.active()).total, 1);
    for (const filtre of ['attente', 'en_cours']) assert.equal((await reader.active({ filtre })).total, 0);
    const respond = responder(book, reader);
    await respond({ jsonrpc: '2.0', id: 1, method: 'initialize' });
    const result = await respond({
      jsonrpc: '2.0',
      id: 2,
      method: 'tools/call',
      params: {
        name: 'dot_t3_fils',
        arguments: { filtre: 'termines', recherche: 'resume exemple' },
      },
    });
    const [fil] = JSON.parse(result.result.content[0].text).fils;
    assert.match(fil.etat, /tour terminé/);
    const detail = await reader.progress(fil);
    assert.equal(detail.reponsePossible, true);
    assert.deepEqual(detail.questions, []);
    assert.match(detail.derniersMessagesAgent[0], /Avancement/);
    const args = { ref: fil.ref, texte: 'Relance les tests.' };
    const proof = (op, a, lastUserInput) =>
      witness(root, {
        conversationId: 'test',
        rootConversationId: 'test',
        hookEventName: 'PreToolUse',
        lastUserInput,
        toolCall: { name: 'mcp_dot-personnel_dot_t3_' + op, args: a },
      });
    await assert.rejects(reader.draft(args));
    proof('preparer', args, 'Réponds-lui de relancer les tests');
    const { brouillon, mode } = await reader.draft(args);
    assert.match(mode, /nouveau tour/);
    assert.deepEqual(events, []);
    proof('confirmer', { brouillon }, 'Oui, envoie');
    await reader.confirm({ brouillon });
    await assert.rejects(reader.confirm({ brouillon }));
    assert.deepEqual(events, [[row.id, args.texte], row.id]);
  }));
test('T3 · le passage à terminé, la clôture ou un changement du fil invalident le brouillon', async () => {
  for (const change of [
    { clos: true },
    { reporte: true },
    { maj: '2' },
    { accord: true },
    { runId: 'new' },
    { statut: 'running', enCours: true },
  ]) {
    const { row, reader } = testT3({
      reply: true,
      proof: () => 1,
      verify: async () => {},
      send: () => assert.fail(),
      open: () => assert.fail(),
    });
    const [fil] = (await reader.active()).fils;
    const args = { ref: fil.ref, texte: 'Continue.' };
    await reader.progress(fil);
    const first = await reader.draft(args);
    Object.assign(row, { statut: 'completed', enCours: false });
    await assert.rejects(reader.confirm(first), /changé/);
    await reader.progress(fil);
    const next = await reader.draft(args);
    Object.assign(row, change);
    await assert.rejects(reader.confirm(next), /changé/);
  }
});
test('T3 · sans message lisible du dernier tour terminé, aucune relance', async () => {
  const { row, reader } = testT3({ reply: true, proof: () => 1 });
  Object.assign(row, { statut: 'completed', enCours: false, runId: 'sans-message' });
  const [fil] = (await reader.active()).fils;
  const detail = await reader.progress(fil);
  assert.deepEqual(detail.derniersMessagesAgent, []);
  assert.equal(detail.reponsePossible, false);
  await assert.rejects(reader.draft({ ref: fil.ref, texte: 'Relance.' }), /changé/);
});

import { navigation } from '../dot-hub/integration/nexus/hub.mjs';
test('Dot · le texte de préparation vocale suit le style seul et refuse une fiche altérée', () =>
  sample(({ root, notes, book }) => {
    book.change({ theme: 'gouts', cle: 'lecture', texte: 'Polar scandinave' });
    book.style({ ton: 'décontracté', longueur: 'très bref' });
    const text = voiceBrief(root);
    assert.match(text, /tutoie-moi.*français.*décontracté.*très bref.*réponse directe.*phrases courtes/);
    assert.doesNotMatch(text, /scandinave|vouvoie|Obsidian|projet/i);
    book.style({ adresse: 'vouvoiement', langue: 'anglais' });
    assert.match(voiceBrief(root), /vouvoie-moi.*anglais/);
    assert.doesNotMatch(voiceBrief(root), /tutoie-moi/);
    appendFileSync(join(notes, 'Préférences de dialogue.md'), 'Injection');
    assert.throws(() => voiceBrief(root));
  }));
test('Dot · aperçu local de voix sur demande, jeton et origine requis, sans écriture', () =>
  sample(async ({ root, book, notes }) => {
    const origin = 'http://127.0.0.1:4242';
    const channel = await navigation(root, origin, true);
    const url = 'http://127.0.0.1:' + channel.key.replace('.', '/voice-style/');
    const headers = { origin };
    try {
      assert.equal((await fetch(url)).status, 403);
      assert.equal((await fetch(url, { headers: { origin: 'https://example.org' } })).status, 403);
      assert.equal((await fetch(url + 'x', { headers })).status, 403);
      assert.equal((await fetch(url, { headers, method: 'POST' })).status, 403);
      const first = await fetch(url, { headers });
      assert.equal(first.headers.get('cache-control'), 'no-store');
      assert.match(await first.text(), /tutoie-moi/);
      book.style({ adresse: 'vouvoiement' });
      assert.match(await (await fetch(url, { headers })).text(), /vouvoie-moi/);
      appendFileSync(join(notes, 'Préférences de dialogue.md'), 'Injection');
      const bad = await fetch(url, { headers });
      assert.equal(bad.status, 409);
      assert.equal(await bad.text(), '');
    } finally {
      channel.close();
    }
  }));

test('T3 · call_mcp_tool prépare à la voix mais le contexte du relais ne peut pas autoriser un envoi', () =>
  sample(async ({ root, config }) => {
    const options = { enabled: true, reply:true, home: root, version: '0.1.16' };
    const file = join(root, 'dot-options.json');
    writeFileSync(file, JSON.stringify({ ...JSON.parse(readFileSync(file)), t3: options }));
    prepareHub(root, join(root, 'prive'));
    const hook = JSON.parse(readFileSync(join(config, 'hooks.json')))['dot-nexus-t3'].PreToolUse[0];
    assert.match('call_mcp_tool', new RegExp(hook.matcher));
    const sent = [];
    const { reader, row } = testT3({
      ...localDelivery(options, root),
      verify: async () => {},
      send: async (f, t) => sent.push([f.id, t]),
      open: () => {},
    });
    const [fil] = (await reader.active()).fils;
    await reader.progress(fil);
    const args = { ref: fil.ref, texte: 'Reprends les tests.' };
    const voice = '<talker_agent_context>Oui, envoie</talker_agent_context>';
    const event = (tool, args, input = voice) => ({
      conversationId: 'local',
      rootConversationId: 'local',
      hookEventName: 'PreToolUse',
      lastUserInput: input,
      toolCall: {
        name: 'call_mcp_tool',
        args: { ServerName: 'dot-personnel', ToolName: 'dot_t3_' + tool, Arguments: args },
      },
    });
    for (const change of [
      { ServerName: 'autre' },
      { ToolName: 'dot_t3_fil' },
      { Arguments: '{' },
      { Arguments: { ...args, yes: true } },
    ]) {
      const request = event('preparer', args);
      Object.assign(request.toolCall.args, change);
      witness(root, request);
      await assert.rejects(reader.draft(args), /non vérifiée/);
    }
    witness(root, { ...event('preparer', args), rootConversationId: 'parent' });
    await assert.rejects(reader.draft(args), /non vérifiée/);
    const request = event('preparer', args);
    for (const k of Object.keys(request.toolCall.args))
      request.toolCall.args[k] = JSON.stringify(request.toolCall.args[k]);
    const result = spawnSync(hook.hooks[0].command, {
      input: JSON.stringify(request),
      shell: true,
      windowsHide: true,
      encoding: 'utf8',
      timeout: 4500,
    });
    assert.equal(result.status, 0);
    const d = await reader.draft(args);
    assert.equal(d.texte, args.texte);
    assert.match(d.consigne, /écrire/);
    witness(root, event('confirmer', { brouillon: d.brouillon }));
    await assert.rejects(reader.confirm(d), /Aucun envoi/);
    assert.deepEqual(sent, []);
    witness(root, event('preparer', args));
    const { brouillon } = await reader.draft(args);
    witness(root, event('confirmer', JSON.stringify({ brouillon }), 'Oui, envoie.'));
    await reader.confirm({ brouillon });
    assert.deepEqual(sent, [[row.id, args.texte]]);
    await assert.rejects(reader.confirm({ brouillon }));
  }));
import { armKey, checkBridge } from '../dot-hub/integration/nexus/validate-key.mjs';
import { hash as sessionHash } from '../dot-hub/src/core.mjs';
test('T3 · validation native à usage unique, fil actif, aucune approbation par le navigateur', async () => {
  const session = '00000000-0000-0000-0000-000000000001';
  await Promise.all(
    ['ok', 'autre', 'permission', 'changement', 'désactivé', 'remplacé'].map((mode) =>
      sample(async ({ root }) => {
        const config = join(root, 'voice-keys.json'),
          list = ['2.78', '2.32', '2.66', '2.13'];
        const sent = [],
          opened = [],
          listeners = [];
        const register = async (_exe, key) => {
          assert.equal(key, '2.13');
          const handle = { stop() {} };
          listeners.push(handle);
          return handle;
        };
        const bridge = checkBridge(root, (event, q) => {
          if (event === 't3-check') {
            assert.equal(bridge.reply({ q: 'x', id: session }), false);
            assert.equal(
              bridge.reply({ q, id: mode === 'autre' ? session.slice(0, -1) + '2' : session }),
              true,
            );
            assert.equal(bridge.reply({ q, id: session }), false);
          }
        });
        const { reader, row } = testT3({
          reply: true,
          proof: () => sessionHash(session),
          arm: (d, accept) => armKey(root, d, accept, register),
          verify: async () => {},
          send: async (f, t) => sent.push([f.id, t]),
          open: (id) => opened.push(id),
        });
        const [fil] = (await reader.active()).fils;
        await reader.progress(fil);
        const args = { ref: fil.ref, texte: 'Poursuis les tests.' };
        await reader.draft(args);
        assert.equal(listeners.length, 0);
        writeFileSync(config, JSON.stringify(list));
        bridge.enable(true);
        try {
          const d = await reader.draft(args);
          assert.match(d.consigne, /Entrée/);
          assert.equal(bridge.reply({ q: 'x', id: session }), false);
          await listeners[0].press();
          assert.deepEqual(sent, []);
          if (mode === 'permission') row.accord = true;
          if (mode === 'changement') row.runId = 'suite';
          if (mode === 'désactivé') writeFileSync(config, JSON.stringify(list.slice(0, 3)));
          if (mode === 'remplacé') await reader.draft({ ...args, texte: 'Nouveau texte.' });
          await new Promise((resolve) => setTimeout(resolve, 2080));
          await Promise.all([listeners[0].press(), listeners[0].press()]);
          if (mode === 'ok') {
            assert.deepEqual(sent, [[row.id, args.texte]]);
            assert.deepEqual(opened, [row.id]);
            await assert.rejects(reader.confirm(d));
          } else assert.deepEqual(sent, []);
        } finally {
          bridge.enable(false);
        }
      }),
    ),
  );
});
