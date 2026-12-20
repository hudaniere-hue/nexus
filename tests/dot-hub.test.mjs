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
import { prepareHub, openBook } from '../dot-hub/integration/nexus/policy.mjs';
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
    for (const sujet of ['raccourcis', 'memoire', 't3', 'connecteurs', 'veille']) {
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
