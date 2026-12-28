import assert from 'node:assert/strict';
import { ecrireFils, lireFils } from './aide-fils.mjs';
import fs from 'node:fs/promises';
import fsSync from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';

/**
 * Vague 2 de l'audit du 09/12/2026 : contexte des projets donné aux IA (A1), état et journal (A2).
 * Aucune IA n'est lancée : simulations (dry-run) et lancement de fil remplacé.
 */

let tempRoot;
let dataDir;
let projDir;
let otherDir;
let server;
let baseUrl;
let threads;
let ctx;

const UUID = '11111111-2222-4333-8444-555555555555';
const PROJECT = 'proj-essai-0001';

function seedThread(overrides = {}) {
  return {
    id: 'thread-2-aaaaaa',
    title: 'Fil du projet',
    status: 'idle',
    createdAt: '2026-12-09T10:00:00.000Z',
    updatedAt: '2026-12-09T10:00:00.000Z',
    projectId: PROJECT,
    timeoutSec: 0,
    context: 'Contexte du fil',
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

const writeJson = (name, data) => (name === 'threads.json' ? ecrireFils(dataDir, data) : fs.writeFile(path.join(dataDir, name), JSON.stringify(data), 'utf8'));
const readJson = async (name) => (name === 'threads.json' ? lireFils(dataDir) : JSON.parse(await fs.readFile(path.join(dataDir, name), 'utf8')));
async function apiJson(route, options = {}) {
  const res = await fetch(`${baseUrl}${route}`, {
    headers: { 'Content-Type': 'application/json', ...(options.headers || {}) },
    ...options,
  });
  return { status: res.status, body: await res.json().catch(() => ({})) };
}
const put = (route, body) => apiJson(route, { method: 'PUT', body: JSON.stringify(body) });
const post = (route, body) => apiJson(route, { method: 'POST', body: JSON.stringify(body) });

before(async () => {
  tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'nexus-vague2-'));
  dataDir = path.join(tempRoot, 'data');
  projDir = path.join(tempRoot, 'projet');
  otherDir = path.join(tempRoot, 'notes');
  await fs.mkdir(dataDir, { recursive: true });
  await fs.mkdir(path.join(projDir, 'docs'), { recursive: true });
  await fs.mkdir(otherDir, { recursive: true });
  await fs.writeFile(path.join(projDir, 'REGLES.md'), '# Règles\n', 'utf8');
  await fs.writeFile(path.join(projDir, 'docs', 'journal-long.md'), 'x'.repeat(70 * 1024), 'utf8');
  await fs.writeFile(path.join(projDir, '.env'), 'SECRET=1\n', 'utf8');
  await fs.writeFile(path.join(projDir, 'controle.mjs'), "import fs from 'node:fs';\nconst s = fs.readFileSync(process.argv[2], 'utf8');\nconsole.log(/Martin/.test(s) ? 'VIVANT cité : Martin' : '0 cités');\n", 'utf8');
  await fs.writeFile(path.join(otherDir, 'reprise.md'), '# Reprise\n', 'utf8');
  process.env.NEXUS_DATA_DIR = dataDir;
  process.env.NEXUS_NO_QUOTA = '1';
  process.env.NEXUS_NO_DRIVE_WATCH = '1';
  await writeJson('projects.json', [
    { id: PROJECT, name: 'Essai', path: projDir, nodeId: 'local', description: '', tag: 'Projet', editPolicy: 'full' },
    { id: 'proj-nu-0002', name: 'Sans contexte', path: projDir, nodeId: 'local', description: '', tag: 'Projet', editPolicy: 'full' },
  ]);
  threads = await import('../server/threads.mjs');
  ctx = await import('../server/project-context.mjs');
  const { createNexusServer } = await import('../server/index.mjs');
  server = await createNexusServer();
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  baseUrl = `http://127.0.0.1:${server.address().port}`;
});

after(async () => {
  threads?.setMissionStarterForTests(null);
  if (server) await new Promise((resolve) => server.close(resolve));
  if (tempRoot) await fs.rm(tempRoot, { recursive: true, force: true });
});

describe('A1 : contexte d’un projet', () => {
  it('limite les lectures par défaut au seul projet NEXUS de cette installation', async () => {
    const { getSuggestedProjects } = await import('../server/config.mjs');
    const { withProjectDefaults } = await import('../server/store.mjs');
    const nexus = getSuggestedProjects().find((p) => p.id === 'nexus-ia');
    const project = withProjectDefaults(nexus);
    const preview = await ctx.buildProjectContext(project);
    assert.deepEqual(preview.files.filter((f) => f.when === 'always').map((f) => f.path), ['GUIDE-IA.md']);
    assert.deepEqual(preview.files.filter((f) => f.when === 'onDemand').map((f) => f.path),
      ['README.md', 'CHANGEMENTS.md', 'REFERENCE-IA.md']);
    // Une copie de test peut elle-même se trouver sous .local ou un autre dossier sensible.
    if (ctx.isForbiddenContextPath(path.join(nexus.path, 'GUIDE-IA.md'))) {
      assert.ok(preview.files.every((f) => f.refused));
      assert.equal(preview.alwaysBytes, 0);
      assert.equal(preview.header, '');
      assert.equal(preview.warnings.length, 4);
    } else {
      assert.deepEqual(preview.warnings, []);
      assert.ok(preview.alwaysBytes > 0 && preview.alwaysBytes < 5000);
      assert.match(preview.header, /1\. .*GUIDE-IA\.md/);
    }
    assert.deepEqual((await ctx.buildProjectContext(project, { withFiles: false })).files, []);
    for (const change of [{ id: 'autre' }, { nodeId: 'portable' }, { path: otherDir },
      { context: null }, { context: { files: [], rules: 'Conserver' } }]) {
      const custom = { ...nexus, ...change };
      assert.equal(withProjectDefaults(custom), custom);
    }
  });

  it('préserve les fiches existantes, les choix de lecture et le retrait du guide', async () => {
    const { getSuggestedProjects } = await import('../server/config.mjs');
    const original = await readJson('projects.json');
    const route = '/api/projects/nexus-ia';
    const context = async () => (await apiJson(route + '/context')).body;
    try {
      const saved = [...original, ...getSuggestedProjects()];
      await writeJson('projects.json', saved);
      assert.equal((await context()).context.files[0].path, 'GUIDE-IA.md');
      assert.deepEqual(await readJson('projects.json'), saved);
      assert.equal((await put(route, { tag: 'Essai' })).status, 200);
      assert.equal((await readJson('projects.json')).find((p) => p.id === 'nexus-ia').context, undefined);
      const custom = { files: [], rules: 'Choix personnel' };
      const nexus = saved.find((p) => p.id === 'nexus-ia');
      if (!ctx.isForbiddenContextPath(path.join(nexus.path, 'README.md'))) {
        custom.files.push({ path: 'README.md', role: 'Mode d’emploi', when: 'always' });
      }
      assert.equal((await put(route, { context: custom })).status, 200);
      assert.deepEqual((await context()).context, custom);
      assert.equal((await put(route, { context: { files: [] } })).status, 200);
      assert.deepEqual((await context()).files, []);
      assert.deepEqual((await readJson('projects.json')).filter((p) => p.id !== 'nexus-ia'), original);
    } finally {
      await writeJson('projects.json', original);
    }
  });

  it('enregistre les fichiers, les consignes et l’IA préférée', async () => {
    const res = await put(`/api/projects/${PROJECT}`, {
      context: {
        files: [
          { path: 'REGLES.md', role: 'Règles du projet', when: 'always' },
          { path: 'docs/journal-long.md', role: 'Ce qui a déjà été cherché', when: 'onDemand' },
          { path: 'absent.md', role: 'Manquant', when: 'always' },
        ],
        rules: 'Tout reste sur ce PC.\nRéponds en français.',
        preferred: { agent: 'agy', model: 'gemini-4-neon', effort: 'xhigh' },
      },
    });
    assert.equal(res.status, 200);
    assert.equal(res.body.context.files.length, 3);
    assert.deepEqual(res.body.context.preferred, { agent: 'agy', model: 'gemini-4-neon', effort: 'xhigh' });
    const saved = (await readJson('projects.json')).find((p) => p.id === PROJECT);
    assert.equal(saved.context.rules, 'Tout reste sur ce PC.\nRéponds en français.');
  });

  it('refuse un chemin qui sort du projet, un « .. », un secret, et plus de 12 fichiers', async () => {
    const outside = await put(`/api/projects/${PROJECT}`, { context: { files: [{ path: path.join(otherDir, 'reprise.md') }] } });
    assert.equal(outside.status, 400);
    assert.match(outside.body.error, /hors du projet/);
    const dots = await put(`/api/projects/${PROJECT}`, { context: { files: [{ path: '../notes/reprise.md' }] } });
    assert.equal(dots.status, 400);
    for (const secret of ['.env', 'conf/.credentials.json', 'oauth_creds.json', 'google_accounts.json', '.ssh/config', 'monjeu/.private/cle.txt', 'jeton-token.txt']) {
      const res = await put(`/api/projects/${PROJECT}`, { context: { files: [{ path: secret }] } });
      assert.equal(res.status, 400, secret);
      assert.match(res.body.error, /refusé/, secret);
    }
    const many = await put(`/api/projects/${PROJECT}`, { context: { files: Array.from({ length: 13 }, (_, i) => ({ path: `f${i}.md` })) } });
    assert.equal(many.status, 400);
    const longRules = await put(`/api/projects/${PROJECT}`, { context: { rules: 'r'.repeat(4001) } });
    assert.equal(longRules.status, 400);
    // Rien de tout cela n'a remplacé le contexte enregistré.
    assert.equal((await readJson('projects.json')).find((p) => p.id === PROJECT).context.files.length, 3);
  });

  it('accepte un fichier d’un dossier supplémentaire ajouté exprès, refuse un dossier sensible', async () => {
    const res = await put('/api/projects/proj-nu-0002', { context: { allowedDirs: [otherDir], files: [{ path: path.join(otherDir, 'reprise.md'), role: 'Note de reprise' }] } });
    assert.equal(res.status, 200);
    assert.deepEqual(res.body.context.allowedDirs, [path.resolve(otherDir)]);
    const view = await apiJson('/api/projects/proj-nu-0002/context');
    assert.equal(view.body.files[0].exists, true);
    assert.match(view.body.preview, /reprise\.md \(Note de reprise\)/);
    const ssh = await put('/api/projects/proj-nu-0002', { context: { allowedDirs: [path.join(os.homedir(), '.ssh')] } });
    assert.equal(ssh.status, 400);
    // Retour à un projet sans contexte.
    const cleared = await put('/api/projects/proj-nu-0002', { context: null });
    assert.equal(cleared.body.context, undefined);
  });

  it('aperçu : fichiers présents, absent signalé, poids, en-tête exact', async () => {
    const res = await apiJson(`/api/projects/${PROJECT}/context`);
    assert.equal(res.status, 200);
    const byPath = Object.fromEntries(res.body.files.map((f) => [f.path, f]));
    assert.equal(byPath['REGLES.md'].exists, true);
    assert.equal(byPath['absent.md'].exists, false);
    assert.equal(byPath['docs/journal-long.md'].size, 70 * 1024);
    assert.ok(res.body.warnings.some((w) => /introuvable : absent\.md/.test(w)));
    const lines = res.body.preview.split('\n');
    assert.equal(lines[0], '[Projet « Essai » — contexte fourni par NEXUS]');
    assert.ok(lines.includes('Consignes permanentes :'));
    assert.ok(lines.includes('  Tout reste sur ce PC.'));
    assert.ok(lines.includes(` 1. ${path.join(projDir, 'REGLES.md')} (Règles du projet)`));
    assert.ok(lines.includes(` - ${path.join(projDir, 'docs', 'journal-long.md')} (Ce qui a déjà été cherché)`));
    assert.ok(!res.body.preview.includes('absent.md'), 'un fichier absent n’est pas donné à lire');
    assert.ok(!res.body.preview.includes('État du projet'), 'pas d’état tant qu’il est vide');
  });

  it('alerte au-delà de 60 Ko de fichiers « toujours lus »', async () => {
    await put(`/api/projects/${PROJECT}`, { context: { files: [{ path: 'docs/journal-long.md', when: 'always' }] } });
    const res = await apiJson(`/api/projects/${PROJECT}/context`);
    assert.ok(res.body.warnings.some((w) => /pèsent 70 Ko/.test(w)));
    await put(`/api/projects/${PROJECT}`, {
      context: {
        files: [{ path: 'REGLES.md', role: 'Règles du projet', when: 'always' }, { path: 'docs/journal-long.md', role: 'Ce qui a déjà été cherché', when: 'onDemand' }, { path: 'absent.md', when: 'always' }],
        rules: 'Tout reste sur ce PC.',
        preferred: { agent: 'agy', model: 'gemini-4-neon', effort: 'xhigh' },
      },
    });
  });

  it('en-tête : fonction pure, sans contexte → rien', () => {
    assert.equal(ctx.buildProjectHeader({ name: 'Vide' }, {}), '');
    const header = ctx.buildProjectHeader({ name: 'P', context: { rules: 'Une règle' } }, { etat: '## Où on en est\nLigne A\n', objective: 'Première ligne\nDeuxième', files: [] });
    assert.deepEqual(header.split('\n'), ['[Projet « P » — contexte fourni par NEXUS]', 'Objectif de ce tour : Première ligne', 'État du projet :', '  ## Où on en est', '  Ligne A', 'Consignes permanentes :', '  Une règle']);
    const long = ctx.buildProjectHeader({ name: 'P' }, { etat: Array.from({ length: 50 }, (_, i) => `ligne ${i}`).join('\n') });
    assert.ok(long.includes('ligne 39') && !long.includes('ligne 40') && long.endsWith('[…]'));
  });
});

describe('A2 : état et journal', () => {
  it('état : écrit, relu, ancienne version gardée, limites de 4 000 caractères et 40 lignes', async () => {
    const empty = await apiJson(`/api/projects/${PROJECT}/state`);
    assert.equal(empty.body.etat, '');
    assert.equal(empty.body.etatVide, true);
    assert.equal(empty.body.journal.length, 0);
    assert.equal(empty.body.limits.stateChars, 4000);
    assert.equal(empty.body.limits.stateLines, 40);
    const first = await put(`/api/projects/${PROJECT}/state`, { etat: '## Où on en est\nPremière version.\n\n## Prochaines étapes\nSuite.' });
    assert.equal(first.status, 200);
    assert.equal(first.body.etatVide, false);
    await put(`/api/projects/${PROJECT}/state`, { etat: '## Où on en est\nDeuxième version.' });
    const dir = path.join(dataDir, 'projets', PROJECT);
    assert.match(await fs.readFile(path.join(dir, 'etat.md'), 'utf8'), /Deuxième version/);
    assert.match(await fs.readFile(path.join(dir, 'etat.avant.md'), 'utf8'), /Première version/);
    const tooLong = await put(`/api/projects/${PROJECT}/state`, { etat: 'e'.repeat(4001) });
    assert.equal(tooLong.status, 400);
    const tooManyLines = await put(`/api/projects/${PROJECT}/state`, { etat: Array.from({ length: 41 }, (_, i) => `ligne ${i}`).join('\n') });
    assert.equal(tooManyLines.status, 400);
    assert.match((await apiJson(`/api/projects/${PROJECT}/state`)).body.etat, /Deuxième version/);
  });

  it('journal : la dernière entrée est en tête, avec auteur et fil', async () => {
    await writeJson('threads.json', [seedThread()]);
    const a = await post(`/api/projects/${PROJECT}/journal`, { text: 'Fait : A\nTrouvé : rien', author: 'Claude Code' });
    assert.equal(a.status, 201);
    const b = await post(`/api/projects/${PROJECT}/journal`, { text: 'Fait : B\n## faux titre', author: 'Toi', threadId: 'thread-2-aaaaaa' });
    assert.equal(b.body.journal.length, 2);
    assert.match(b.body.journal[0].title, /^\d{4}-\d\d-\d\d \d\d:\d\d — Toi — fil « Fil du projet » \(thread-2-aaaaaa\)$/);
    assert.equal(b.body.journal[0].threadId, 'thread-2-aaaaaa');
    assert.match(b.body.journal[0].text, /### faux titre/, 'un « ## » du texte ne crée pas une fausse entrée');
    assert.match(b.body.journal[1].title, /— Claude Code$/);
    // Le fil est marqué « consigné ».
    const list = await apiJson('/api/threads');
    assert.ok(list.body.find((t) => t.id === 'thread-2-aaaaaa').loggedAt);
    const empty = await post(`/api/projects/${PROJECT}/journal`, { text: '   ' });
    assert.equal(empty.status, 400);
    const unknown = await post('/api/projects/proj-inconnu/journal', { text: 'x' });
    assert.equal(unknown.status, 404);
  });

  it('dix entrées écrites en même temps : aucune perdue', async () => {
    await Promise.all(Array.from({ length: 10 }, (_, i) => post('/api/projects/proj-nu-0002/journal', { text: `Entrée ${i}`, author: 'Essai' })));
    const state = await apiJson('/api/projects/proj-nu-0002/state');
    assert.equal(state.body.journalTotal, 10);
    assert.equal(new Set(state.body.journal.map((e) => e.text)).size, 10);
  });

  it('contrôle de confidentialité : script du projet, prévient sans bloquer', async () => {
    const none = await post(`/api/projects/${PROJECT}/controle`, { text: 'Martin' });
    assert.equal(none.body.controle, null, 'pas de contrôle déclaré');
    const badScript = await put(`/api/projects/${PROJECT}`, { privacyCheck: { script: '../ailleurs.mjs' } });
    assert.equal(badScript.status, 400);
    const ok = await put(`/api/projects/${PROJECT}`, { privacyCheck: { script: 'controle.mjs', label: 'Personnes vivantes' } });
    assert.equal(ok.status, 200);
    const hit = await post(`/api/projects/${PROJECT}/controle`, { text: 'Fait : acte de Martin' });
    assert.equal(hit.body.controle.label, 'Personnes vivantes');
    assert.match(hit.body.controle.output, /VIVANT cité : Martin/);
    const clean = await post(`/api/projects/${PROJECT}/controle`, { text: 'Rien' });
    assert.match(clean.body.controle.output, /0 cités/);
  });
});

describe('A1 + A2 : ce qui part vers l’IA', () => {
  it('mission (simulation) : en-tête avec l’état, dossier du projet ouvert, historique inchangé', async () => {
    const res = await post('/api/run/mission', { title: 'Essai', prompt: 'Cherche le mariage.\nDétails…', agent: 'agy', nodeId: 'local', projectId: PROJECT, context: 'Mon contexte', dryRun: true });
    assert.equal(res.status, 202);
    const out = res.body.entries[0].stdout;
    assert.match(out, /Contexte du projet envoyé avec la demande :\n```\n\[Projet « Essai » — contexte fourni par NEXUS\]\nObjectif de ce tour : Cherche le mariage\.\nÉtat du projet \(mis à jour le \d\d\/\d\d\/\d{4} \d\d:\d\d\) :\n {2}## Où on en est\n {2}Deuxième version\./);
    assert.match(out, /Journal récent \(2 sur 2 entrées\) :/);
    assert.ok(res.body.entries[0].displayCommand.includes(`--add-dir "${projDir}"`) || res.body.entries[0].displayCommand.includes(`--add-dir ${projDir}`), res.body.entries[0].displayCommand);
    assert.equal(res.body.projectId, PROJECT);
    assert.equal(res.body.projectContext, true);
    assert.equal(res.body.context, 'Mon contexte', 'l’historique garde le contexte tapé, pas l’en-tête');
    assert.ok(res.body.entries[0].warnings.some((w) => /introuvable : absent\.md/.test(w)));
  });

  it('mission : « sans le contexte du projet », projet sans contexte, projet inconnu', async () => {
    const off = await post('/api/run/mission', { prompt: 'Question', agent: 'agy', nodeId: 'local', projectId: PROJECT, noProjectContext: true, dryRun: true });
    assert.ok(!off.body.entries[0].stdout.includes('contexte fourni par NEXUS'));
    assert.equal(off.body.projectContext, false);
    // Supprime le journal écrit par le test de concurrence sur proj-nu-0002 pour vérifier un projet totalement vierge.
    await fs.rm(path.join(dataDir, 'projets', 'proj-nu-0002', 'journal.md'), { force: true });
    const bare = await post('/api/run/mission', { prompt: 'Question', agent: 'agy', nodeId: 'local', projectId: 'proj-nu-0002', dryRun: true });
    assert.ok(!bare.body.entries[0].stdout.includes('Contexte du projet envoyé'), 'aucun en-tête pour un projet sans contexte ni état ni journal');
    const unknown = await post('/api/run/mission', { prompt: 'Question', agent: 'agy', nodeId: 'local', projectId: 'proj-inconnu', dryRun: true });
    assert.equal(unknown.status, 400);
    const none = await post('/api/run/mission', { prompt: 'Question', agent: 'agy', nodeId: 'local', dryRun: true });
    assert.equal(none.body.projectId, undefined);
  });

  it('fil : en-tête au premier tour de chaque IA seulement, dossiers redonnés ensuite', async () => {
    const calls = [];
    threads.setMissionStarterForTests(async (args) => {
      calls.push(args);
      return { id: `thread-run-${calls.length}` };
    });
    await writeJson('threads.json', [seedThread()]);
    await threads.runTurn('thread-2-aaaaaa', { target: 'a', text: 'Première question du fil' });
    assert.match(calls[0].projectHeader, /^\[Projet « Essai » — contexte fourni par NEXUS\]\nObjectif de ce tour : Première question du fil/);
    assert.equal(calls[0].projectId, PROJECT);
    assert.deepEqual(calls[0].extraAddDirs, [path.resolve(projDir)]);
    assert.equal(calls[0].context, 'Contexte du fil');
    // La réponse arrive : la session de A est ouverte ; au tour suivant, plus d'en-tête.
    await threads.recordTurnResult('thread-2-aaaaaa', 'a', 'plan', { id: 'thread-run-1', status: 'success', entries: [{ status: 'success', stdout: 'Réponse de A', stderr: '', exitCode: 0, conversationId: 'conv-essai-1' }] });
    await threads.runTurn('thread-2-aaaaaa', { target: 'a', text: 'Deuxième question' });
    assert.equal(calls[1].projectHeader, '');
    assert.deepEqual(calls[1].extraAddDirs, [path.resolve(projDir)]);
    await threads.recordTurnResult('thread-2-aaaaaa', 'a', 'plan', { id: 'thread-run-2', status: 'success', entries: [{ status: 'success', stdout: 'Autre réponse', stderr: '', exitCode: 0, conversationId: 'conv-essai-1' }] });
    // Premier tour de B : elle reçoit l'en-tête à son tour.
    await threads.runTurn('thread-2-aaaaaa', { target: 'b', text: 'Et toi ?' });
    assert.match(calls[2].projectHeader, /contexte fourni par NEXUS/);
    await threads.recordTurnResult('thread-2-aaaaaa', 'b', 'plan', { id: 'thread-run-3', status: 'success', entries: [{ status: 'success', stdout: 'Réponse de B', stderr: '', exitCode: 0 }] });
  });

  it('fil créé « sans le contexte du projet » : jamais d’en-tête', async () => {
    const calls = [];
    threads.setMissionStarterForTests(async (args) => { calls.push(args); return { id: 'thread-run-9' }; });
    await writeJson('threads.json', [seedThread({ id: 'thread-3-bbbbbb', noProjectContext: true })]);
    await threads.runTurn('thread-3-bbbbbb', { target: 'a', text: 'Question' });
    assert.equal(calls[0].projectHeader, '');
    assert.deepEqual(calls[0].extraAddDirs, []);
  });

  it('« Consigner » : demande à part, brouillon seulement, rien d’écrit dans le journal', async () => {
    const calls = [];
    threads.setMissionStarterForTests(async (args) => { calls.push(args); return { id: 'mission-brouillon' }; });
    await writeJson('threads.json', [seedThread({
      messages: [
        { id: 'msg-1', author: 'user', target: 'a', text: 'Cherche le mariage', at: '2026-12-09T10:00:00.000Z' },
        { id: 'msg-2', author: 'a', text: 'Trouvé à Valbourg en 1701', at: '2026-12-09T10:05:00.000Z' },
        { id: 'msg-3', author: 'nexus', text: 'note interne', at: '2026-12-09T10:05:01.000Z' },
      ],
      sessions: { a: { id: 'conv-1', started: true }, b: { id: UUID, started: false } },
    })]);
    const before = (await apiJson(`/api/projects/${PROJECT}/state`)).body.journalTotal;
    const res = await post('/api/threads/thread-2-aaaaaa/consigner', {});
    assert.equal(res.status, 202);
    assert.equal(res.body.slot, 'a', 'la dernière IA qui a parlé');
    assert.equal(res.body.effort, 'medium');
    assert.equal(calls[0].prompt, threads.LOG_PROMPT);
    assert.equal(calls[0].mode, 'plan');
    assert.match(calls[0].context, /Message de l’utilisateur ---\nCherche le mariage/);
    assert.match(calls[0].context, /Trouvé à Valbourg en 1701/);
    assert.ok(!calls[0].context.includes('note interne'));
    assert.equal(calls[0].threadSession, undefined, 'la conversation de l’IA n’est pas touchée');
    assert.equal((await apiJson(`/api/projects/${PROJECT}/state`)).body.journalTotal, before);
    const t = (await readJson('threads.json'))[0];
    assert.equal(t.messages.length, 3, 'le fil ne reçoit aucun message');
    assert.equal(t.status, 'idle');
    // Fil sans projet : refus clair.
    await writeJson('threads.json', [seedThread({ projectId: '' })]);
    const noProject = await post('/api/threads/thread-2-aaaaaa/consigner', {});
    assert.equal(noProject.status, 400);
    assert.match(noProject.body.error, /aucun projet/);
  });

  it('fil long : prévient l’IA si etat.md change entre deux tours, une seule fois', async () => {
    const calls = [];
    threads.setMissionStarterForTests(async (args) => { calls.push(args); return { id: `thread-fresh-${calls.length}` }; });
    await writeJson('threads.json', [seedThread({ id: 'thread-4-cccccc' })]);
    await threads.runTurn('thread-4-cccccc', { target: 'a', text: 'Tour 1' });
    assert.match(calls[0].projectHeader, /contexte fourni par NEXUS/);
    await threads.recordTurnResult('thread-4-cccccc', 'a', 'plan', { id: 'thread-fresh-1', status: 'success', entries: [{ status: 'success', stdout: 'OK 1', stderr: '', exitCode: 0, conversationId: 'conv-fresh-1' }] });
    const upd = await put(`/api/projects/${PROJECT}/state`, { etat: '## Où on en est\nTroisième version (mise à jour ailleurs).' });
    assert.equal(upd.status, 200);
    await threads.runTurn('thread-4-cccccc', { target: 'a', text: 'Tour 2' });
    assert.match(calls[1].projectHeader, /l’état du projet a évolué depuis le début de ce fil/);
    assert.ok(calls[1].projectHeader.includes(upd.body.version));
    await threads.recordTurnResult('thread-4-cccccc', 'a', 'plan', { id: 'thread-fresh-2', status: 'success', entries: [{ status: 'success', stdout: 'OK 2', stderr: '', exitCode: 0, conversationId: 'conv-fresh-1' }] });
    await threads.runTurn('thread-4-cccccc', { target: 'a', text: 'Tour 3' });
    assert.equal(calls[2].projectHeader, '');
    await threads.recordTurnResult('thread-4-cccccc', 'a', 'plan', { id: 'thread-fresh-3', status: 'success', entries: [{ status: 'success', stdout: 'OK 3', stderr: '', exitCode: 0, conversationId: 'conv-fresh-1' }] });
  });

  it('journal : filtrage (?q=) insensible aux accents et pagination (?limit=)', async () => {
    await post(`/api/projects/${PROJECT}/journal`, { text: 'Vérifié la météo à Lyon.', author: 'Gemini' });
    await post(`/api/projects/${PROJECT}/journal`, { text: 'Réglé le quota Antigravity.', author: 'Claude' });
    const filtered = await apiJson(`/api/projects/${PROJECT}/state?q=meteo`);
    assert.equal(filtered.status, 200);
    assert.equal(filtered.body.journalMatched, 1);
    assert.equal(filtered.body.journal.length, 1);
    assert.match(filtered.body.journal[0].text, /météo/);
    const paged = await apiJson(`/api/projects/${PROJECT}/state?limit=2`);
    assert.equal(paged.body.journal.length, 2);
    assert.ok(paged.body.journalTotal >= 4);
    const all = await apiJson(`/api/projects/${PROJECT}/state?limit=all`);
    assert.equal(all.body.journal.length, all.body.journalTotal);
  });

  it('contexte : mentionne les réponses gardées et expose limits + tools unifiés', async () => {
    await ctx.saveProjectAnswer(PROJECT, { title: 'Analyse quota', text: 'Détails conservés.', author: 'Gemini' });
    const res = await apiJson(`/api/projects/${PROJECT}/context`);
    assert.equal(res.status, 200);
    assert.equal(res.body.answersCount, 1);
    assert.match(res.body.preview, /Réponses gardées : 1 fichier/);
    assert.match(res.body.preview, /projet reponses/);
    assert.equal(res.body.limits.stateChars, 4000);
    assert.equal(res.body.limits.stateLines, 40);
    assert.match(res.body.tools, /projet journal/);
    assert.match(res.body.tools, /projet reponses/);
    assert.match(res.body.tools, /presenter/);
  });
});

describe('Images : moteur du Studio piloté par NEXUS (faux moteur, aucune carte graphique utilisée)', () => {
  let images;
  let fakeScript;
  let outDir;
  let editProj;
  const opened = [];
  // PNG 1 × 1 valide.
  const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==';

  before(async () => {
    images = await import('../server/images.mjs');
    outDir = path.join(dataDir, 'images');
    editProj = path.join(tempRoot, 'projet-images');
    await fs.mkdir(editProj, { recursive: true });
    fakeScript = path.join(tempRoot, 'faux-moteur.mjs');
    // Même contrat que studio-generer.py : un fichier de tâche JSON en argument, des lignes « @@EVENT {json} » en sortie,
    // une image PNG et sa fiche .json par image dans output_dir.
    await fs.writeFile(fakeScript, [
      "import fs from 'node:fs';",
      "import path from 'node:path';",
      "const job = JSON.parse(fs.readFileSync(process.argv[2], 'utf8'));",
      "const emit = (type, data = {}) => console.log('@@EVENT ' + JSON.stringify({ type, ...data }));",
      "const sleep = (ms) => new Promise((r) => setTimeout(r, ms));",
      "fs.writeFileSync(path.join(job.output_dir, '_recu.json'), JSON.stringify(job));",
      "if (job.prompts.some((p) => p.includes('PLANTE'))) { console.error('torch.OutOfMemoryError: HIP out of memory'); emit('error', { message: 'OutOfMemoryError: HIP out of memory' }); process.exit(1); }",
      "emit('phase', { phase: 'text_encoder', message: \"Chargement de l'encodeur de texte (Qwen3) sur la carte graphique...\" });",
      "console.log(job.prompts.length + ' consigne(s) encodée(s) en 0.1 s');",
      "if (job.prompts.some((p) => p.includes('LENT'))) await sleep(3000);",
      "const total = job.prompts.length * job.count_per_prompt;",
      "let n = 0;",
      "for (const prompt of job.prompts) for (let k = 0; k < job.count_per_prompt; k++) {",
      "  n += 1;",
      "  const seed = job.seed + n - 1;",
      "  emit('image_start', { index: n, total, prompt, seed });",
      "  for (let st = 1; st <= job.steps; st++) emit('step', { index: n, total, step: st, steps: job.steps });",
      "  await sleep(30);",
      "  const filename = '2026-12-10_00-00-0' + n + '_essai_s' + seed + '.png';",
      `  fs.writeFileSync(path.join(job.output_dir, filename), Buffer.from('${PNG}', 'base64'));`,
      "  const meta = { filename, prompt, seed, width: job.width, height: job.height, steps: job.steps, duration_s: 17.5, vram_gb: 12.9, created_at: new Date().toISOString().slice(0, 19), model: 'Faux moteur' };",
      "  fs.writeFileSync(path.join(job.output_dir, filename.replace('.png', '.json')), JSON.stringify(meta));",
      "  emit('image_done', meta);",
      "}",
      "emit('done', { total_duration_s: 1 });",
    ].join('\n'), 'utf8');
    images.setGpuProbeForTests(async () => ({ procs: [], dedicatedBytes: 1024 ** 3 }));
    images.setImagesOpenerForTests((dir) => opened.push(dir));
  });

  after(() => {
    images.setImageCommandForTests(null);
    images.setGpuProbeForTests(null);
  });

  const clearGallery = async () => {
    for (const f of await fs.readdir(outDir).catch(() => [])) if (/\.(png|json)$/.test(f)) await fs.rm(path.join(outDir, f));
  };

  it('générateur non réglé : la page le dit, « Créer » refusé', async () => {
    const state = await apiJson('/api/images');
    assert.equal(state.body.config.ready, false);
    assert.match(state.body.config.reason, /pas branchées/);
    const res = await post('/api/images', { prompt: 'Un chat' });
    assert.equal(res.status, 400);
  });

  it('réglages : python.exe et script .py seulement ; l’ancien generer.py est signalé', async () => {
    assert.equal((await put('/api/settings', { images: { python: 'C:\\Windows\\System32\\cmd.exe', script: 'C:\\x\\generer.py' } })).status, 400);
    assert.equal((await put('/api/settings', { images: { python: 'C:\\x\\python.exe', script: 'C:\\x\\generer.ps1' } })).status, 400);
    assert.equal((await put('/api/settings', { images: { python: 'python.exe', script: 'generer.py' } })).status, 400);
    const ok = await put('/api/settings', { images: { python: path.join(tempRoot, 'absent', process.platform === 'win32' ? 'python.exe' : 'python3'), script: path.join(tempRoot, 'absent', 'generer.py') } });
    assert.equal(ok.status, 200);
    assert.match((await apiJson('/api/images')).body.config.reason, /Python introuvable/);
    const fakePython = path.join(tempRoot, 'python.exe');
    const oldScript = path.join(tempRoot, 'generer.py');
    await fs.writeFile(fakePython, '');
    await fs.writeFile(oldScript, '');
    assert.equal((await put('/api/settings', { images: { python: fakePython, script: oldScript } })).status, 200);
    assert.match((await apiJson('/api/images')).body.config.reason, /ancien script generer\.py.*studio-generer\.py/);
  });

  it('un lot de deux descriptions, deux images chacune : un seul lancement du moteur, graines qui se suivent', async () => {
    images.setImageCommandForTests({ python: process.execPath, script: fakeScript, prefixArgs: [] });
    const res = await post('/api/images', { prompt: 'Un village || de montagne\nau matin', format: 'portrait', nombre: 2, graine: 4211, etapes: 12 });
    assert.equal(res.status, 202);
    assert.equal(res.body.job.total, 4);
    assert.deepEqual(res.body.job.prompts, ['Un village', 'de montagne au matin'], '« || » sépare les descriptions ; retours à la ligne retirés');
    // Pendant ce lot : un autre est refusé, et le témoin pour le Studio est posé.
    const second = await post('/api/images', { prompt: 'Autre' });
    assert.equal(second.status, 409);
    assert.equal(JSON.parse(await fs.readFile(path.join(outDir, '_nexus_en_cours.json'), 'utf8')).par, 'NEXUS');
    const done = await images.waitImageJobForTests();
    assert.equal(done.done, 4);
    assert.equal(done.step, 'terminé');
    assert.equal(done.stepNow, 12);
    assert.deepEqual(done.logs, ['2 consigne(s) encodée(s) en 0.1 s'], 'les lignes ordinaires du moteur sont gardées');
    const recu = JSON.parse(await fs.readFile(path.join(outDir, '_recu.json'), 'utf8'));
    assert.deepEqual({ ...recu, job_id: '' }, { job_id: '', prompts: ['Un village', 'de montagne au matin'], count_per_prompt: 2, seed: 4211, width: 768, height: 1280, steps: 12, output_dir: outDir });
    await assert.rejects(fs.access(path.join(outDir, '_nexus_en_cours.json')), 'le témoin est retiré à la fin');
    const state = await apiJson('/api/images');
    assert.equal(state.body.job, null);
    assert.equal(state.body.total, 4);
    assert.deepEqual(state.body.images.map((x) => x.graine), [4214, 4213, 4212, 4211], 'la plus récente en tête');
    assert.deepEqual(state.body.images.map((x) => x.prompt), ['de montagne au matin', 'de montagne au matin', 'Un village', 'Un village']);
    const item = state.body.images[0];
    assert.deepEqual([item.largeur, item.hauteur, item.etapes, item.format, item.dureeSec, item.modele], [768, 1280, 12, 'portrait', 17.5, 'Faux moteur']);
    assert.equal(item.id, '2026-12-10_00-00-04_s4214', 'nom neutre (1.10.1) : sans la description');
    assert.deepEqual(done.images, ['2026-12-10_00-00-01_s4211', '2026-12-10_00-00-02_s4212', '2026-12-10_00-00-03_s4213', '2026-12-10_00-00-04_s4214']);
    assert.ok(!(await fs.readdir(outDir)).some((f) => f.includes('essai')), 'plus aucun fichier au nom tiré de la description');
    assert.equal(JSON.parse(await fs.readFile(path.join(outDir, `${item.id}.json`), 'utf8')).filename, `${item.id}.png`);
    assert.equal(state.body.config.secondsPerImage, 18, 'durée moyenne des dernières images');
    const file = await fetch(`${baseUrl}/api/images/${item.id}/fichier`);
    assert.equal(file.status, 200);
    assert.equal(file.headers.get('content-type'), 'image/png');
    assert.equal(Buffer.from(await file.arrayBuffer()).toString('base64'), PNG);
    assert.equal((await fetch(`${baseUrl}/api/images/img-inconnue/fichier`)).status, 404);
  });

  it('galerie commune : une image posée par le Studio apparaît ; un PNG sans fiche aussi ; les autres fichiers sont ignorés', async () => {
    await fs.writeFile(path.join(outDir, '2026-12-10_09-00-00_studio_s77.png'), Buffer.from(PNG, 'base64'));
    await fs.writeFile(path.join(outDir, '2026-12-10_09-00-00_studio_s77.json'), JSON.stringify({ prompt: 'Faite dans le Studio', seed: 77, width: 1152, height: 896, steps: 9, duration_s: 16.4, created_at: '2026-12-10T09:00:00', model: 'Z-Image-Turbo (bf16)' }));
    await fs.writeFile(path.join(outDir, 'sans-fiche.png'), Buffer.from(PNG, 'base64'));
    await fs.writeFile(path.join(outDir, 'nom avec espace.png'), Buffer.from(PNG, 'base64'));
    const list = (await apiJson('/api/images')).body;
    assert.equal(list.total, 6);
    const studio = list.images.find((x) => x.graine === 77);
    assert.deepEqual([studio.prompt, studio.format, studio.largeur, studio.modele], ['Faite dans le Studio', 'quatre-tiers', 1152, 'Z-Image-Turbo (bf16)']);
    const bare = list.images.find((x) => x.id === 'sans-fiche');
    assert.deepEqual([bare.prompt, bare.largeur, bare.graine], ['sans-fiche', 1024, null]);
    await fs.rm(path.join(outDir, 'nom avec espace.png'));
  });

  it('refuse une description vide, trop longue, ou trop de descriptions ; bornes sur le nombre, les étapes et la taille', async () => {
    assert.equal((await post('/api/images', { prompt: '  ' })).status, 400);
    assert.equal((await post('/api/images', { prompt: ' || ' })).status, 400);
    assert.equal((await post('/api/images', { prompt: 'x'.repeat(2001) })).status, 400);
    const many = await post('/api/images', { prompt: Array.from({ length: 21 }, (_, i) => `image ${i}`).join(' || ') });
    assert.equal(many.status, 400);
    assert.match(many.body.error, /21, 20 au plus/);
    const res = await post('/api/images', { prompt: 'LENT bornes', nombre: 99, etapes: 500, format: 'inconnu' });
    assert.deepEqual([res.body.job.total, res.body.job.etapes, res.body.job.largeur, res.body.job.format], [4, 25, 1024, 'carre']);
    images.cancelImageJob();
    await images.waitImageJobForTests();
    const custom = await post('/api/images', { prompt: 'LENT sur mesure', largeur: 1000, hauteur: 5000 });
    assert.deepEqual([custom.body.job.largeur, custom.body.job.hauteur, custom.body.job.format], [1008, 1536, 'libre'], 'multiples de 16, bornés');
    images.cancelImageJob();
    await images.waitImageJobForTests();
  });

  it('progression et arrêt : la phase du moteur est montrée ; à l’arrêt, rien n’est perdu et le témoin est retiré', async () => {
    const before = (await apiJson('/api/images')).body.total;
    await post('/api/images', { prompt: 'LENT paysage', nombre: 4 });
    const phase = "Chargement de l'encodeur de texte (Qwen3) sur la carte graphique";
    let done, arretDemande = false;
    try {
      // Sous charge, le processus factice peut mettre plus de 400 ms à démarrer.
      // Attendre son signal, en gardant les mêmes exigences sur la phase et la progression.
      const limite = Date.now() + 10000;
      let running;
      do {
        running = (await apiJson('/api/images')).body.job;
        if (!running || running.step === phase) break;
        await new Promise(resolve => setTimeout(resolve, 50));
      } while (Date.now() < limite);
      assert.equal(running?.step, phase);
      assert.deepEqual([running.done, running.total], [0, 4]);
      const cancel = await post('/api/images/annuler', {});
      assert.equal(cancel.body.cancelled, true);
      arretDemande = true;
    } finally {
      if (!arretDemande && images.imageJobRunning()) images.cancelImageJob();
      done = await images.waitImageJobForTests();
    }
    assert.equal(done.step, 'arrêté');
    assert.equal(done.done, 0);
    assert.equal((await apiJson('/api/images')).body.total, before);
    assert.equal((await post('/api/images/annuler', {})).body.cancelled, false);
    await assert.rejects(fs.access(path.join(outDir, '_nexus_en_cours.json')));
  });

  it('erreur de mémoire du moteur : message clair, lot terminé en erreur', async () => {
    await post('/api/images', { prompt: 'PLANTE', nombre: 2 });
    const done = await images.waitImageJobForTests();
    assert.equal(done.step, 'erreur');
    assert.match(done.error, /plus assez de mémoire/);
    assert.equal((await apiJson('/api/images')).body.last.error, done.error);
  });

  it('carte graphique prise : refus avec les raisons (dont le Studio en train de créer), « lancer quand même » possible', async () => {
    images.setGpuProbeForTests(async () => ({ procs: [{ pid: 4242, cmd: 'python.exe C:\\ia\\entrainer-lora.py --lot 3' }], dedicatedBytes: 14 * 1024 ** 3 }));
    const status = await apiJson('/api/images/carte?force=1');
    assert.equal(status.body.reasons.length, 2);
    const res = await post('/api/images', { prompt: 'Refusée' });
    assert.equal(res.status, 409);
    assert.equal(res.body.code, 'gpu-busy');
    assert.match(res.body.error, /entrainer-lora\.py/);
    assert.match(res.body.reasons[1], /14,0 Go/);
    assert.equal((await apiJson('/api/images')).body.job, null, 'rien n’a été réservé');
    images.setGpuProbeForTests(async () => ({ procs: [{ pid: 777, cmd: '"C:\\ia\\venv-gpu\\Scripts\\python.exe" -I C:\\ia\\images\\studio-generer.py C:\\ia\\images\\creations\\_job_current.json' }], dedicatedBytes: 2 * 1024 ** 3 }));
    const studio = await post('/api/images', { prompt: 'Pendant le Studio' });
    assert.equal(studio.status, 409);
    assert.deepEqual(studio.body.reasons, ['Le Studio Images Local est en train de créer une image : attends qu’il ait fini.']);
    await clearGallery();
    const forced = await post('/api/images', { prompt: 'Forcée', force: true });
    assert.equal(forced.status, 202);
    assert.equal((await images.waitImageJobForTests()).done, 1);
    images.setGpuProbeForTests(async () => ({ procs: [], dedicatedBytes: 1024 ** 3 }));
  });

  it('copie dans un projet : dossier images-nexus, jamais un projet en lecture seule', async () => {
    const projects = await readJson('projects.json');
    projects.push({ id: 'proj-img-0003', name: 'Avec images', path: editProj, nodeId: 'local', editPolicy: 'full' }, { id: 'proj-ro-0004', name: 'Lecture seule', path: editProj, nodeId: 'local', editPolicy: 'none' });
    await writeJson('projects.json', projects);
    const item = (await apiJson('/api/images')).body.images[0];
    const ro = await post(`/api/images/${item.id}/copier`, { projectId: 'proj-ro-0004' });
    assert.equal(ro.status, 403);
    const ok = await post(`/api/images/${item.id}/copier`, { projectId: 'proj-img-0003' });
    assert.equal(ok.status, 200);
    assert.equal(ok.body.path, path.join(editProj, 'images-nexus', `${item.id}.png`));
    assert.match(await fs.readFile(path.join(editProj, 'images-nexus', `${item.id}.txt`), 'utf8'), /^graine \d+ · 1024 × 1024 · 9 étapes/);
    assert.ok(!(await fs.readFile(path.join(editProj, 'images-nexus', `${item.id}.txt`), 'utf8')).includes('Forcée'), 'la description n’est pas recopiée dans le projet');
  });

  it('supprimer = déplacer l’image et sa fiche dans la corbeille', async () => {
    const before = (await apiJson('/api/images')).body;
    const item = before.images[0];
    const res = await apiJson(`/api/images/${item.id}`, { method: 'DELETE' });
    assert.equal(res.body.deleted, true);
    const after = (await apiJson('/api/images')).body;
    assert.equal(after.total, before.total - 1);
    assert.ok(!after.images.some((x) => x.id === item.id));
    const bin = await fs.readdir(path.join(outDir, 'corbeille'));
    assert.ok(bin.includes(`${item.id}.png`) && bin.includes(`${item.id}.json`) && bin.includes('corbeille.jsonl'));
    assert.equal((await fetch(`${baseUrl}/api/images/${item.id}/fichier`)).status, 404);
    assert.equal((await apiJson('/api/images/..%2Fsettings', { method: 'DELETE' })).status >= 400, true, 'un identifiant trafiqué est refusé');
  });

  it('« Ouvrir le dossier » : l’Explorateur de ce PC seulement', async () => {
    const res = await post('/api/images/dossier', {});
    assert.equal(res.status, 200);
    assert.deepEqual(opened, [outDir]);
    await assert.rejects(images.openImagesFolder({ local: false }), /ne marche que sur ce PC/);
    assert.equal(opened.length, 1);
  });

  it('1.10.2 : case décochée = lot dans le dossier partagé ; par défaut = dossier privé', async () => {
    const sharedDir = path.join(dataDir, 'partage-ia');
    const state0 = (await apiJson('/api/images')).body;
    assert.equal(state0.config.sharedDir, sharedDir, 'dossier partagé à côté du dossier privé');
    const res = await post('/api/images', { prompt: 'Phare partagé', prive: false, nombre: 1, force: true });
    assert.equal(res.status, 202);
    assert.equal(res.body.job.partage, true);
    const done = await images.waitImageJobForTests();
    assert.equal(done.done, 1);
    const recu = JSON.parse(await fs.readFile(path.join(sharedDir, '_recu.json'), 'utf8'));
    assert.equal(recu.output_dir, sharedDir);
    const shared = (await fs.readdir(sharedDir)).filter((f) => f.endsWith('.png'));
    assert.equal(shared.length, 1);
    assert.match(shared[0], /^\d{4}-\d{2}-\d{2}_\d{2}-\d{2}-\d{2}_s\d+\.png$/, 'nom neutre là aussi');
    const state = (await apiJson('/api/images')).body;
    const item = state.images.find((x) => x.prompt === 'Phare partagé');
    assert.equal(item.partagee, true);
    assert.ok(state.images.filter((x) => x.prompt !== 'Phare partagé').every((x) => x.partagee === false), 'les autres restent privées');
    assert.equal(state.total, state0.total + 1, 'la galerie montre les deux dossiers');
    assert.equal((await fetch(`${baseUrl}/api/images/${item.id}/fichier`)).status, 200);
    // Sans « prive » : privé.
    const priv = await post('/api/images', { prompt: 'Phare privé', nombre: 1, force: true });
    assert.equal(priv.body.job.partage, false);
    await images.waitImageJobForTests();
    assert.equal((await fs.readdir(sharedDir)).filter((f) => f.endsWith('.png')).length, 1, 'rien de plus dans le dossier partagé');
  });

  it('1.10.2 : « Partager avec mes IA » / « Rendre privée » déplacent l’image et sa fiche ; copie dans un projet', async () => {
    const sharedDir = path.join(dataDir, 'partage-ia');
    const item = (await apiJson('/api/images')).body.images.find((x) => x.prompt === 'Phare privé');
    assert.equal(item.partagee, false);
    const share = await post(`/api/images/${item.id}/partager`, { partage: true });
    assert.equal(share.status, 200);
    assert.equal(share.body.partagee, true);
    assert.ok(fsSync.existsSync(path.join(sharedDir, `${share.body.id}.png`)) && fsSync.existsSync(path.join(sharedDir, `${share.body.id}.json`)));
    assert.ok(!fsSync.existsSync(path.join(outDir, `${item.id}.png`)) && !fsSync.existsSync(path.join(outDir, `${item.id}.json`)));
    const moved = (await apiJson('/api/images')).body.images.find((x) => x.id === share.body.id);
    assert.equal(moved.partagee, true);
    assert.equal(moved.prompt, 'Phare privé', 'la fiche a suivi');
    // Image partagée copiée dans un projet : la description est recopiée.
    const projects = await readJson('projects.json');
    const target = projects.find((p) => p.id === 'proj-img-0003');
    const copy = await post(`/api/images/${share.body.id}/copier`, { projectId: 'proj-img-0003' });
    assert.equal(copy.status, 200);
    assert.match(await fs.readFile(path.join(target.path, 'images-nexus', `${share.body.id}.txt`), 'utf8'), /^Phare privé\n\ngraine/);
    // Déjà partagée : rien ne bouge.
    assert.equal((await post(`/api/images/${share.body.id}/partager`, { partage: true })).body.deja, true);
    // Rendre privée.
    const back = await post(`/api/images/${share.body.id}/partager`, { partage: false });
    assert.equal(back.body.partagee, false);
    assert.ok(fsSync.existsSync(path.join(outDir, `${back.body.id}.png`)));
    assert.equal((await apiJson('/api/images')).body.images.find((x) => x.id === back.body.id).partagee, false);
    assert.equal((await post('/api/images/img-inconnue/partager', { partage: true })).status, 404);
    // Supprimer une image partagée : elle va dans la corbeille du dossier PRIVÉ.
    const sharedItem = (await apiJson('/api/images')).body.images.find((x) => x.partagee);
    await apiJson(`/api/images/${sharedItem.id}`, { method: 'DELETE' });
    assert.ok((await fs.readdir(path.join(outDir, 'corbeille'))).includes(`${sharedItem.id}.png`));
    assert.ok(!(await fs.readdir(sharedDir)).some((f) => f.startsWith(sharedItem.id)));
  });
});
