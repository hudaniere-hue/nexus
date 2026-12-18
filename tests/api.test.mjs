import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';

let tempRoot;
let dataDir;
let sampleProjDir;
let server;
let baseUrl;

let createNexusServer;
let buildCommandSpec;
let AGY_DIRECT_ANSWER;
let validateSshAlias;
let resolveStaticPath;
let PUBLIC_DIR;

before(async () => {
  tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'nexus-test-'));
  dataDir = path.join(tempRoot, 'data');
  sampleProjDir = path.join(tempRoot, 'sample-project');
  await fs.mkdir(sampleProjDir, { recursive: true });

  // Fichiers normaux + fichiers sensibles factices pour tester l'exclusion stricte
  await fs.writeFile(path.join(sampleProjDir, 'app.js'), 'console.log("hello");\n', 'utf8');
  await fs.writeFile(path.join(sampleProjDir, 'notes.md'), '# Notes\nContenu initial.\n', 'utf8');
  await fs.writeFile(path.join(sampleProjDir, '.env'), 'SECRET_TOKEN=ne-pas-lire\n', 'utf8');
  await fs.writeFile(path.join(sampleProjDir, 'id_rsa'), 'PRIVATE KEY DO NOT READ\n', 'utf8');

  process.env.NEXUS_DATA_DIR = dataDir;

  ({ createNexusServer } = await import('../server/index.mjs'));
  ({ buildCommandSpec, AGY_DIRECT_ANSWER } = await import('../server/runner.mjs'));
  ({ validateSshAlias, resolveStaticPath } = await import('../server/security.mjs'));
  ({ PUBLIC_DIR } = await import('../server/config.mjs'));

  server = await createNexusServer();
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address();
  baseUrl = `http://127.0.0.1:${addr.port}`;
});

after(async () => {
  if (server) {
    await new Promise((resolve) => server.close(resolve));
  }
  if (tempRoot) {
    await fs.rm(tempRoot, { recursive: true, force: true });
  }
});

async function apiJson(route, options = {}) {
  const res = await fetch(`${baseUrl}${route}`, {
    headers: { 'Content-Type': 'application/json', ...(options.headers || {}) },
    ...options,
  });
  const body = await res.json().catch(() => ({}));
  return { status: res.status, body, headers: res.headers };
}

describe('NEXUS API & Sécurité', () => {
  it('Mac · la fenêtre de choix exige du JSON puis une origine locale explicite', async () => {
    const route = '/api/mac/choisir-dossier';
    const raw = await fetch(baseUrl + route, {method: 'POST'});
    assert.equal(raw.status, 415);
    const unknown = await apiJson(route, {method: 'POST'});
    assert.equal(unknown.status, 403);
    assert.match(unknown.body.error, /page locale/);
    const remote = await apiJson(route, {method: 'POST', headers: {Origin: 'https://example.invalid', 'Content-Type':'application/json'}});
    assert.equal(remote.status, 403);
  });

  it('GET /api/health et /api/state renvoient les données initiales attendues', async () => {
    const health = await apiJson('/api/health');
    assert.equal(health.status, 200);
    assert.equal(health.body.ok, true);
    assert.equal(health.body.app, 'NEXUS');
    // Santé légère (vague 1, D1) : plus de détection des outils ici, le gardien l'appelle toutes les 30 s.
    assert.equal(health.body.env, undefined);
    assert.equal(health.body.pid, process.pid);
    assert.equal(health.body.guardianSeenAt, null);

    const state = await apiJson('/api/state');
    assert.equal(state.status, 200);
    assert.ok(state.body.env.tools.node.available);
    assert.equal(state.body.missions.length, 5);
    assert.equal(state.body.ideas.length, 1);
    assert.ok(state.body.nodes.some((n) => n.id === 'local'));
    assert.ok(Array.isArray(state.body.skills));
    assert.ok(Array.isArray(state.body.modelesLocaux.models));
  });

  it('sert correctement les fichiers statiques et bloque le path traversal', async () => {
    const htmlRes = await fetch(`${baseUrl}/`);
    assert.equal(htmlRes.status, 200);
    assert.match(await htmlRes.text(), /NEXUS/);

    const cssRes = await fetch(`${baseUrl}/css/nexus.css`);
    assert.equal(cssRes.status, 200);

    const jsRes = await fetch(`${baseUrl}/js/app.mjs`);
    assert.equal(jsRes.status, 200);

    assert.equal(resolveStaticPath(PUBLIC_DIR, '/../../windows/win.ini'), null);
    assert.equal(resolveStaticPath(PUBLIC_DIR, '/%2e%2e/server/index.mjs'), null);

    const travRes = await fetch(`${baseUrl}/%2e%2e/package.json`);
    assert.ok(travRes.status === 403 || travRes.status === 404);
  });

  it('rejette les alias SSH malveillants et interdit --dangerously-skip-permissions', async () => {
    assert.throws(() => validateSshAlias('-oProxyCommand=calc'));
    assert.throws(() => validateSshAlias('host; rm -rf /'));
    assert.throws(() => validateSshAlias('../etc/passwd'));
    assert.throws(() => validateSshAlias('pc avec espace'));

    const badNodeRes = await apiJson('/api/nodes', {
      method: 'POST',
      body: JSON.stringify({ name: 'Malveillant', sshAlias: '-oProxyCommand=calc' }),
    });
    assert.equal(badNodeRes.status, 400);

    for (const agent of ['agy', 'claude']) {
      const specLocal = buildCommandSpec({
        agent,
        node: { id: 'local', type: 'local' },
        prompt: 'Bonjour test',
        mode: 'bypass', // doit être rabattu sur 'plan'
      });
      assert.ok(!specLocal.args.includes('--dangerously-skip-permissions'));
      assert.ok(!specLocal.displayCommand.includes('--dangerously-skip-permissions'));
    }

    const specSshWin = buildCommandSpec({
      agent: 'claude',
      node: { id: 'remote', type: 'ssh', sshAlias: 'pc-claude', remoteOs: 'windows', defaultCwd: 'C:\\Work' },
      prompt: 'Vérifie UTF-8 éàç',
      mode: 'plan',
    });
    assert.equal(specSshWin.bin, 'ssh');
    assert.ok(specSshWin.args.includes('BatchMode=yes'));
    assert.ok(specSshWin.args.some((a) => a.includes('-EncodedCommand')));
    assert.ok(!specSshWin.args.some((a) => a.includes('--dangerously-skip-permissions')));

    const specSshLinux = buildCommandSpec({
      agent: 'agy',
      node: { id: 'remote-lin', type: 'ssh', sshAlias: 'dev@192.168.1.50', remoteOs: 'linux', defaultCwd: '/srv/app' },
      prompt: 'Audit rapide',
      mode: 'plan',
    });
    assert.equal(specSshLinux.bin, 'ssh');
    assert.ok(specSshLinux.args.some((a) => a.includes('base64 -d')));
  });

  it('exécute un dry-run complet de Mission, Duel, Relais et exporte en Markdown', async () => {
    const sshNodeRes = await apiJson('/api/nodes', {
      method: 'POST',
      body: JSON.stringify({
        name: 'PC Claude Test',
        sshAlias: 'pc-claude',
        remoteOs: 'windows',
        defaultCwd: 'C:\\Projets',
      }),
    });
    assert.equal(sshNodeRes.status, 201);
    const sshNodeId = sshNodeRes.body.id;

    // Mission dry-run
    const mRun = await apiJson('/api/run/mission', {
      method: 'POST',
      body: JSON.stringify({
        title: 'Test Mission Dry-Run',
        prompt: 'Analyse ce dossier',
        agent: 'agy',
        nodeId: 'local',
        dryRun: true,
      }),
    });
    assert.equal(mRun.status, 202);
    assert.equal(mRun.body.status, 'dry-run');

    // Duel dry-run Local vs SSH
    const dRun = await apiJson('/api/run/duel', {
      method: 'POST',
      body: JSON.stringify({
        title: 'Test Duel SSH',
        prompt: 'Compare ces deux approches',
        agentA: 'agy',
        nodeAId: 'local',
        agentB: 'claude',
        nodeBId: sshNodeId,
        dryRun: true,
      }),
    });
    assert.equal(dRun.status, 202);
    assert.equal(dRun.body.entries.length, 2);
    assert.match(dRun.body.entries[1].displayCommand, /^ssh -o BatchMode=yes pc-claude/);

    // Relais dry-run
    const rRun = await apiJson('/api/run/relay', {
      method: 'POST',
      body: JSON.stringify({
        title: 'Test Relais',
        prompt: 'Rédige une note',
        agent1: 'agy',
        node1Id: 'local',
        agent2: 'claude',
        node2Id: sshNodeId,
        dryRun: true,
      }),
    });
    assert.equal(rRun.status, 202);
    assert.equal(rRun.body.kind, 'relay');

    // Export Markdown UTF-8
    const exp = await apiJson(`/api/runs/${mRun.body.id}/export`, { method: 'POST' });
    assert.equal(exp.status, 201);
    const exportedContent = await fs.readFile(exp.body.filePath, 'utf8');
    assert.match(exportedContent, /# Test Mission Dry-Run/);

    // Vérifier présence dans /api/runs
    const allRuns = await apiJson('/api/runs');
    assert.equal(allRuns.status, 200);
    assert.ok(allRuns.body.length >= 3);
  });

  it('scanne un projet sans exposer .env ni id_rsa et gère le cycle complet Snapshot -> Restore', async () => {
    const projRes = await apiJson('/api/projects', {
      method: 'POST',
      body: JSON.stringify({
        name: 'Projet Test Sécurité',
        path: sampleProjDir,
        tag: 'Test',
      }),
    });
    assert.equal(projRes.status, 201);
    const projId = projRes.body.id;

    // Scan : ne doit contenir ni .env ni id_rsa
    const scanRes = await apiJson(`/api/projects/${projId}/scan`);
    assert.equal(scanRes.status, 200);
    const relPaths = scanRes.body.recentFiles.map((f) => f.relPath);
    assert.ok(relPaths.includes('app.js'));
    assert.ok(relPaths.includes('notes.md'));
    assert.ok(!relPaths.includes('.env'));
    assert.ok(!relPaths.includes('id_rsa'));

    // Création Snapshot
    const snapRes = await apiJson(`/api/projects/${projId}/snapshots`, {
      method: 'POST',
      body: JSON.stringify({ label: 'Avant modif test' }),
    });
    assert.equal(snapRes.status, 201);
    assert.equal(snapRes.body.fileCount, 2); // uniquement app.js et notes.md
    const snapId = snapRes.body.id;

    // Modification d'un fichier sur disque
    await fs.writeFile(path.join(sampleProjDir, 'notes.md'), '# Modifié\nNouveau texte.\n', 'utf8');

    // Aperçu avant restauration
    const previewRes = await apiJson(`/api/projects/${projId}/snapshots/${snapId}/preview`);
    assert.equal(previewRes.status, 200);
    assert.deepEqual(previewRes.body.willOverwrite, ['notes.md']);
    assert.equal(previewRes.body.unchangedCount, 1);

    // Restauration effective
    const restoreRes = await apiJson(`/api/projects/${projId}/snapshots/${snapId}/restore`, {
      method: 'POST',
    });
    assert.equal(restoreRes.status, 200);
    assert.equal(restoreRes.body.restoredCount, 2);
    assert.equal(restoreRes.body.safetyBackup.autoBackup, true);

    const restoredText = await fs.readFile(path.join(sampleProjDir, 'notes.md'), 'utf8');
    assert.equal(restoredText, '# Notes\nContenu initial.\n');

    // Vérifier que le backup auto apparaît dans la liste des snapshots
    const snapsList = await apiJson(`/api/projects/${projId}/snapshots`);
    assert.equal(snapsList.status, 200);
    assert.ok(snapsList.body.some((s) => s.autoBackup === true));
  });

  it('découvre les appareils Tailscale et marque ceux déjà importés dans la flotte SSH', async () => {
    const mockTailscale = {
      BackendState: 'Running',
      MagicDNSSuffix: 'tail9988.ts.net',
      CurrentTailnet: {
        Name: 'moi-tailnet',
        MagicDNSSuffix: 'tail9988.ts.net',
        MagicDNSEnabled: true,
      },
      Self: {
        ID: 'self-1',
        HostName: 'PC-FIXE',
        DNSName: 'pc-fixe.tail9988.ts.net.',
        OS: 'windows',
        TailscaleIPs: ['100.101.10.1', 'fd7a:115c:a1e0::1'],
        Online: true,
      },
      Peer: {
        'nodekey:phone': {
          ID: 'peer-phone',
          HostName: 'pixel-pro',
          DNSName: 'pixel-pro.tail9988.ts.net.',
          OS: 'android',
          TailscaleIPs: ['100.101.10.99'],
          Online: false,
          LastSeen: '2026-12-04T08:00:00Z',
        },
        'nodekey:laptop': {
          ID: 'peer-laptop',
          HostName: 'portable-moi',
          DNSName: 'portable-moi.tail9988.ts.net.',
          OS: 'windows',
          TailscaleIPs: ['100.101.10.42', 'fd7a:115c:a1e0::42'],
          Online: true,
          Active: true,
          CurAddr: '192.168.1.25:41641',
        },
      },
    };

    process.env.NEXUS_TAILSCALE_MOCK_JSON = JSON.stringify(mockTailscale);
    try {
      const tsRes1 = await apiJson('/api/tailscale/peers');
      assert.equal(tsRes1.status, 200);
      assert.equal(tsRes1.body.available, true);
      assert.equal(tsRes1.body.tailnetName, 'moi-tailnet');
      assert.equal(tsRes1.body.self.ipv4, '100.101.10.1');
      assert.equal(tsRes1.body.peers.length, 2);

      // Le portable en ligne doit arriver en premier avant le mobile hors-ligne
      const laptop = tsRes1.body.peers[0];
      assert.equal(laptop.hostName, 'portable-moi');
      assert.equal(laptop.ipv4, '100.101.10.42');
      assert.equal(laptop.shortDns, 'portable-moi');
      assert.equal(laptop.remoteOs, 'windows');
      assert.equal(laptop.connectionMode, 'Direct');
      assert.equal(laptop.alreadyAdded, false);

      // Import du portable dans la flotte
      const addRes = await apiJson('/api/nodes', {
        method: 'POST',
        body: JSON.stringify({
          name: 'portable-moi (Tailscale)',
          sshAlias: 'moi@100.101.10.42',
          remoteOs: 'windows',
        }),
      });
      assert.equal(addRes.status, 201);

      // Nouveau scan : le portable doit être marqué alreadyAdded = true
      const tsRes2 = await apiJson('/api/tailscale/peers');
      assert.equal(tsRes2.status, 200);
      assert.equal(tsRes2.body.peers[0].alreadyAdded, true);
    } finally {
      delete process.env.NEXUS_TAILSCALE_MOCK_JSON;
    }
  });
  it('verrou anti-sites tiers : refuse autre origine, Host étranger et text/plain (CSRF / DNS rebinding)', async () => {
    const http = await import('node:http');
    const port = new URL(baseUrl).port;
    const raw = (method, route, headers, body) => new Promise((resolve, reject) => {
      const req = http.request({ host: '127.0.0.1', port, method, path: route, headers }, (res) => {
        let data = '';
        res.on('data', (c) => { data += c; });
        res.on('end', () => resolve({ status: res.statusCode, body: data }));
      });
      req.on('error', reject);
      if (body) req.write(body);
      req.end();
    });
    const payload = JSON.stringify({ prompt: 'test', agent: 'claude', mode: 'auto', dryRun: true });

    // 1. Page d'un autre site (Origin étranger), comme une attaque CSRF « simple » en text/plain
    const csrf = await raw('POST', '/api/run/mission', { 'Content-Type': 'text/plain', Origin: 'https://site-piege.example', Host: `127.0.0.1:${port}` }, payload);
    assert.equal(csrf.status, 403);
    // 2. Même en JSON, une origine étrangère est refusée
    const csrfJson = await raw('POST', '/api/run/mission', { 'Content-Type': 'application/json', Origin: 'https://site-piege.example', Host: `127.0.0.1:${port}` }, payload);
    assert.equal(csrfJson.status, 403);
    // 3. Sec-Fetch-Site cross-site refusé même sans Origin
    const crossSite = await raw('POST', '/api/run/mission', { 'Content-Type': 'application/json', 'Sec-Fetch-Site': 'cross-site', Host: `127.0.0.1:${port}` }, payload);
    assert.equal(crossSite.status, 403);
    // 4. DNS rebinding : nom de domaine étranger dans Host, même en lecture
    const rebinding = await raw('GET', '/api/state', { Host: `piege.example:${port}` });
    assert.equal(rebinding.status, 403);
    // 5. text/plain sans Origin refusé (415)
    const plain = await raw('POST', '/api/run/mission', { 'Content-Type': 'text/plain', Host: `127.0.0.1:${port}` }, payload);
    assert.equal(plain.status, 415);
    // 6. La page NEXUS elle-même passe (même origine, JSON, localhost accepté aussi)
    const ok = await raw('POST', '/api/run/mission', { 'Content-Type': 'application/json', Origin: `http://127.0.0.1:${port}`, 'Sec-Fetch-Site': 'same-origin', Host: `127.0.0.1:${port}` }, payload);
    assert.equal(ok.status, 202);
    const okLocalhost = await raw('GET', '/', { Host: `localhost:${port}`, 'Sec-Fetch-Site': 'none' });
    assert.equal(okLocalhost.status, 200);
    // 7. Ouvrir la page depuis un lien d'un autre site reste possible (sans effet), mais pas l'API
    const pageFromLink = await raw('GET', '/', { Host: `127.0.0.1:${port}`, 'Sec-Fetch-Site': 'cross-site' });
    assert.equal(pageFromLink.status, 200);
    const apiFromLink = await raw('GET', '/api/state', { Host: `127.0.0.1:${port}`, 'Sec-Fetch-Site': 'cross-site' });
    assert.equal(apiFromLink.status, 403);
  });

  it('agy sur un PC Windows distant passe par la session ouverte (fichier déposé par scp + amorce courte)', () => {
    const longPrompt = 'Question avec "guillemets", accents éà et \ antislash. '.repeat(200);
    const spec = buildCommandSpec({
      agent: 'agy',
      node: { id: 'node-pc', name: 'PC', type: 'ssh', sshAlias: 'portable', remoteOs: 'windows' },
      prompt: longPrompt,
      mode: 'plan',
      effort: 'low',
      timeoutSec: 120,
    });
    assert.equal(spec.bin, 'ssh');
    assert.ok(spec.args.includes('-n'));
    const remote = spec.args[spec.args.length - 1];
    assert.ok(remote.length < 2000, `commande distante trop longue : ${remote.length}`);
    assert.match(spec.upload.name, /^nexus-in-[0-9a-f]{16}\.txt$/);
    assert.equal(spec.upload.alias, 'portable');
    const bootstrap = Buffer.from(remote.split(' ').pop(), 'base64').toString('utf16le');
    assert.ok(bootstrap.includes(spec.upload.name) && bootstrap.includes('Remove-Item'));
    const [scriptB64, promptB64] = spec.upload.text.trim().split('\n');
    // En mode plan, la consigne « réponds directement » est ajoutée devant la question.
    assert.equal(Buffer.from(promptB64, 'base64').toString('utf8'), `${AGY_DIRECT_ANSWER}

${longPrompt.trim()}`);
    const script = Buffer.from(scriptB64, 'base64').toString('utf8');
    assert.ok(script.includes('Register-ScheduledTask') && script.includes('-LogonType Interactive'));
    assert.ok(script.includes("mode = 'plan'") && script.includes("effort = 'low'"));
    assert.ok(!script.includes('dangerously-skip-permissions'));
    assert.throws(() => buildCommandSpec({
      agent: 'agy',
      node: { id: 'node-pc', name: 'PC', type: 'ssh', sshAlias: 'portable', remoteOs: 'windows' },
      prompt: 'x'.repeat(30001),
    }), /trop long/);
  });
  it('choix du modèle et de l’effort : Claude par --model/--effort, Gemini par nom de modèle', async () => {
    const local = { id: 'local', name: 'Local', type: 'local' };
    const sonnet = buildCommandSpec({ agent: 'claude', node: local, prompt: 'x', model: 'claude-sonnet-5-5', effort: 'high' });
    assert.deepEqual(sonnet.args.slice(sonnet.args.indexOf('--model'), sonnet.args.indexOf('--model') + 4), ['--model', 'claude-sonnet-5-5', '--effort', 'high']);
    assert.match(sonnet.modelLabel, /Sonnet 5\.5 \(high\)/);

    // Gemini : l'effort est dans le nom du modèle, pas de --effort ; xhigh ramené à high pour Carbon
    const carbon = buildCommandSpec({ agent: 'agy', node: local, prompt: 'x', model: 'gemini-4-carbon', effort: 'xhigh' });
    assert.ok(carbon.args.includes('gemini-4-carbon-high'));
    assert.ok(!carbon.args.includes('--effort'));

    // Orchestrator : modèle tel quel, jamais de --effort (agy le refuse), libellé sans effort
    const orch = buildCommandSpec({ agent: 'agy', node: local, prompt: 'x', model: 'gemini-pro-orchestrator-argon', effort: 'high' });
    assert.ok(orch.args.includes('gemini-pro-orchestrator-argon') && !orch.args.includes('--effort') && !orch.args.some((a) => /orchestrator-argon-/.test(a)));
    assert.equal(orch.modelLabel, 'Orchestrator (Argon)');
    const orchRemote = buildCommandSpec({ agent: 'agy', node: { id: 'n', name: 'PC', type: 'ssh', sshAlias: 'portable', remoteOs: 'windows' }, prompt: 'x', model: 'gemini-pro-orchestrator' });
    assert.ok(Buffer.from(orchRemote.upload.text.split('\n')[0], 'base64').toString('utf8').includes("model = 'gemini-pro-orchestrator'"));
    // Modèle par défaut : pas de --model, effort transmis
    const def = buildCommandSpec({ agent: 'claude', node: local, prompt: 'x', effort: 'max' });
    assert.ok(!def.args.includes('--model'));
    assert.ok(def.args.includes('max'));

    // Modèle hors catalogue refusé (pas d'injection d'option)
    assert.throws(() => buildCommandSpec({ agent: 'claude', node: local, prompt: 'x', model: '--dangerously-skip-permissions' }), /catalogue/);
    assert.throws(() => buildCommandSpec({ agent: 'agy', node: local, prompt: 'x', model: 'claude-haiku-5-5' }), /catalogue/);
    // Claude proposé par Antigravity : effort dans le nom, comme Gemini
    const viaAgy = buildCommandSpec({ agent: 'agy', node: local, prompt: 'x', model: 'claude-sonnet-5-5', effort: 'max' });
    assert.ok(viaAgy.args.includes('claude-sonnet-5-5-high') && !viaAgy.args.includes('--effort'));
    assert.match(viaAgy.modelLabel, /^Claude Sonnet 5\.5 \(high\)$/);

    // PC distant Windows : le modèle voyage dans params.json, sans --effort
    const remote = buildCommandSpec({ agent: 'agy', node: { id: 'n', name: 'PC', type: 'ssh', sshAlias: 'portable', remoteOs: 'windows' }, prompt: 'x', model: 'gemini-4-neon', effort: 'low' });
    const script = Buffer.from(remote.upload.text.split('\n')[0], 'base64').toString('utf8');
    assert.ok(script.includes("model = 'gemini-4-neon-low'"));

    // Réglages : modèle inconnu refusé, modèle connu accepté
    const bad = await apiJson('/api/settings', { method: 'PUT', body: JSON.stringify({ defaultClaudeModel: 'gpt-5' }) });
    assert.equal(bad.status, 400);
    const good = await apiJson('/api/settings', { method: 'PUT', body: JSON.stringify({ defaultClaudeModel: 'claude-haiku-5-5', defaultEffort: 'low' }) });
    assert.equal(good.status, 200);
    assert.equal(good.body.defaultClaudeModel, 'claude-haiku-5-5');

    // Le réglage par défaut est appliqué quand la page n'envoie pas de modèle (simulation)
    const dry = await apiJson('/api/run/mission', { method: 'POST', body: JSON.stringify({ prompt: 'x', agent: 'claude', dryRun: true }) });
    assert.equal(dry.status, 202);
    assert.match(dry.body.entries[0].displayCommand, /--model claude-haiku-5-5 --effort low/);
    assert.match(dry.body.entries[0].label, /Haiku 5\.5 \(low\)/);
  });
  it('contexte et fichiers joints : enregistrés, annoncés à l’IA, lisibles par elle, supprimés avec l’exécution', async () => {
    const b64 = (t) => Buffer.from(t, 'utf8').toString('base64');
    const payload = {
      prompt: 'Que contient la note ?',
      context: 'Projet : jeu de test.',
      agent: 'claude',
      model: '',
      attachments: [
        { name: '..\..\évasion.txt', b64: b64('contenu A') },
        { name: 'note.md', b64: b64('contenu B') },
        { name: 'note.md', b64: b64('contenu C') },
      ],
    };
    // Simulation : rien n'est écrit, mais la question annonce les fichiers
    const dry = await apiJson('/api/run/mission', { method: 'POST', body: JSON.stringify({ ...payload, dryRun: true }) });
    assert.equal(dry.status, 202);
    assert.match(dry.body.entries[0].displayCommand, /CONTEXTE FOURNI/);
    let dirs = await fs.readdir(path.join(dataDir, 'attachments')).catch(() => []);
    assert.equal(dirs.length, 0);

    // Les fichiers sont enregistrés dans data/attachments/<id>, noms nettoyés et dédoublés
    const { saveAttachments, composePrompt } = await import('../server/attachments.mjs');
    const att = await saveAttachments(payload.attachments);
    assert.deepEqual(att.files.map((f) => f.name), ['évasion.txt', 'note.md', 'note (2).md']);
    assert.equal(path.dirname(att.dir), path.join(dataDir, 'attachments'));
    assert.equal(await fs.readFile(path.join(att.dir, 'note (2).md'), 'utf8'), 'contenu C');

    // L'IA reçoit le dossier en lecture (--add-dir) et la question annonce contexte + fichiers
    const spec = buildCommandSpec({ agent: 'claude', node: { id: 'local', name: 'Local', type: 'local' }, prompt: 'Q ?', context: 'CTX', attachments: att });
    const i = spec.args.lastIndexOf('--add-dir');
    assert.equal(spec.args[i + 1], att.dir);
    // Claude : la question est le dernier argument, après « -- ».
    assert.equal(spec.args.at(-2), '--');
    const prompt = spec.args.at(-1);
    assert.ok(prompt.startsWith('=== CONTEXTE FOURNI ===\nCTX'));
    assert.ok(prompt.includes(att.dir) && prompt.includes('- note (2).md') && prompt.endsWith('=== QUESTION ===\nQ ?'));

    // Gemini du portable : dossier envoyé par scp, repère remplacé sur place, consigne directe en tête
    const remote = buildCommandSpec({ agent: 'agy', node: { id: 'n', name: 'PC', type: 'ssh', sshAlias: 'portable', remoteOs: 'windows' }, prompt: 'Q ?', mode: 'plan', attachments: att });
    assert.equal(remote.upload.attachDir, att.dir);
    assert.match(remote.upload.attachName, /^nexus-att-[0-9a-f]{16}$/);
    const [scriptB64, promptB64] = remote.upload.text.trim().split('\n');
    const rPrompt = Buffer.from(promptB64, 'base64').toString('utf8');
    assert.ok(rPrompt.startsWith(AGY_DIRECT_ANSWER) && rPrompt.includes('{{NEXUS_DOSSIER_JOINTS}}'));
    assert.ok(Buffer.from(scriptB64, 'base64').toString('utf8').includes(remote.upload.attachName));
    // Claude sur un PC distant : refusé clairement (pas pris en charge)
    assert.throws(() => buildCommandSpec({ agent: 'claude', node: { id: 'n', name: 'PC', type: 'ssh', sshAlias: 'portable', remoteOs: 'windows' }, prompt: 'Q', attachments: att }), /pris en charge/);
    // Gemini hors mode plan : pas de consigne ajoutée
    const auto = buildCommandSpec({ agent: 'agy', node: { id: 'local', name: 'Local', type: 'local' }, prompt: 'Q', mode: 'auto' });
    assert.ok(!auto.args.some((a) => a.includes('[Consigne NEXUS]')));
    assert.equal(composePrompt({ question: 'Q' }), 'Q');

    // Fichier joint invalide / trop de fichiers refusés
    await assert.rejects(saveAttachments([{ name: 'a', b64: 'pas du base64 !' }]), /invalide/);
    await assert.rejects(saveAttachments(Array.from({ length: 11 }, () => ({ name: 'a', b64: '' }))), /Trop de fichiers/);

    // Lancement non simulé, mais sans appeler de vraie IA : PATH vidé le temps du lancement, le programme
    // est donc introuvable. On vérifie que l'exécution garde la liste et que sa suppression efface le dossier.
    const savedPath = process.env.PATH;
    process.env.PATH = path.join(os.tmpdir(), 'nexus-test-path-vide');
    let run;
    try {
      run = await apiJson('/api/run/mission', { method: 'POST', body: JSON.stringify({ ...payload, agent: 'agy', nodeId: 'local' }) });
      await new Promise((r) => setTimeout(r, 800));
    } finally {
      process.env.PATH = savedPath;
    }
    assert.equal(run.status, 202);
    const finished = await apiJson(`/api/runs/${run.body.id}`);
    assert.equal(finished.body.status, 'error');
    assert.equal(run.body.attachments.files.length, 3);
    const runDir = path.join(dataDir, 'attachments', run.body.attachments.id);
    assert.ok((await fs.stat(runDir)).isDirectory());
    const del = await apiJson(`/api/runs/${run.body.id}`, { method: 'DELETE' });
    assert.ok(del.status < 300);
    await assert.rejects(fs.stat(runDir));
  });
  it('Gemini : réponse directe par défaut, ou plan/artefact récupéré (référence unique, ici et sur PC distant)', async () => {
    const local = { id: 'local', name: 'Local', type: 'local' };
    // Gemini : la question est collée à l'option (--print=…).
    const promptOf = (spec) => spec.args.find((a) => a.startsWith('--print=')).slice('--print='.length);
    // Par défaut en mode plan : consigne, pas de référence
    const direct = buildCommandSpec({ agent: 'agy', node: local, prompt: 'Q', mode: 'plan' });
    assert.ok(promptOf(direct).startsWith(AGY_DIRECT_ANSWER));
    assert.equal(direct.artifactRef, '');
    // Case décochée : pas de consigne, référence en fin de question
    const plan = buildCommandSpec({ agent: 'agy', node: local, prompt: 'Q', mode: 'plan', directAnswer: false });
    assert.ok(!promptOf(plan).includes('[Consigne NEXUS]'));
    assert.match(plan.artifactRef, /^[0-9a-f]{16}$/);
    assert.ok(promptOf(plan).endsWith(`[Ref. NEXUS ${plan.artifactRef}]`));
    // Claude : jamais concerné
    assert.equal(buildCommandSpec({ agent: 'claude', node: local, prompt: 'Q', directAnswer: false }).artifactRef, '');

    // Récupération locale : un faux dossier brain avec journal + plan, dans un HOME temporaire
    const { collectLocalArtifacts, formatArtifacts } = await import('../server/artifacts.mjs');
    const fakeHome = await fs.mkdtemp(path.join(os.tmpdir(), 'nexus-home-'));
    const savedHome = process.env.USERPROFILE;
    const savedHome2 = process.env.HOME;
    process.env.USERPROFILE = fakeHome;
    process.env.HOME = fakeHome;
    try {
      const brain = path.join(fakeHome, '.gemini', 'antigravity-cli', 'brain');
      const mk = async (id, marker, files) => {
        const d = path.join(brain, id);
        await fs.mkdir(path.join(d, '.system_generated', 'logs'), { recursive: true });
        await fs.writeFile(path.join(d, '.system_generated', 'logs', 'transcript.jsonl'), JSON.stringify({ content: `Q\n\n${marker}` }));
        for (const [n, c] of Object.entries(files)) await fs.writeFile(path.join(d, n), c);
      };
      const ref = plan.artifactRef;
      await mk('autre-appel', '[Ref. NEXUS 0000000000000000]', { 'implementation_plan.md': 'PAS CELUI-LA' });
      await mk('cet-appel', `[Ref. NEXUS ${ref}]`, { 'implementation_plan.md': '# Plan\nÉtape 1', 'image.png': 'x' });
      const found = await collectLocalArtifacts(ref, Date.now() - 60000);
      assert.ok(found && found.dir.endsWith('cet-appel'));
      assert.deepEqual(found.files.map((f) => f.name).sort(), ['image.png', 'implementation_plan.md']);
      const text = formatArtifacts(found);
      assert.ok(text.includes('=== FICHIERS CRÉÉS PAR GEMINI ===') && text.includes('# Plan\nÉtape 1') && !text.includes('PAS CELUI-LA'));
      assert.ok(text.includes('--- image.png') && text.includes('non affiché'));
      assert.ok(!text.includes('transcript'));
      assert.equal(await collectLocalArtifacts('ffffffffffffffff', 0), null);
      assert.equal(formatArtifacts(null), '');
    } finally {
      process.env.USERPROFILE = savedHome;
      process.env.HOME = savedHome2;
      await fs.rm(fakeHome, { recursive: true, force: true });
    }

    // PC distant : la référence part dans le script de session, qui renvoie les fichiers en NXA:
    const remote = buildCommandSpec({ agent: 'agy', node: { id: 'n', name: 'PC', type: 'ssh', sshAlias: 'portable', remoteOs: 'windows' }, prompt: 'Q', mode: 'plan', directAnswer: false });
    const script = Buffer.from(remote.upload.text.split('\n')[0], 'base64').toString('utf8');
    assert.ok(script.includes(`[Ref. NEXUS ${remote.artifactRef}]`) && script.includes("'NXA:'"));
    const rPrompt = Buffer.from(remote.upload.text.split('\n')[1], 'base64').toString('utf8');
    assert.ok(rPrompt.endsWith(`[Ref. NEXUS ${remote.artifactRef}]`) && !rPrompt.includes('[Consigne NEXUS]'));

    // La route transmet la case : simulation avec directAnswer false → pas de consigne
    const dry = await apiJson('/api/run/mission', { method: 'POST', body: JSON.stringify({ prompt: 'Q', agent: 'agy', nodeId: 'local', mode: 'plan', directAnswer: false, dryRun: true }) });
    assert.equal(dry.status, 202);
    assert.ok(!dry.body.entries[0].displayCommand.includes('[Consigne NEXUS]'));
  });
  it('accès Tailscale : nom HTTPS du PC + compte propriétaire seulement, verrou anti-sites tiers conservé', async () => {
    const { checkRequestOrigin } = await import('../server/index.mjs');
    const { parseTailscaleStatus } = await import('../server/remote-access.mjs');
    const status = {
      Self: { DNSName: 'Monpc.tail0.ts.net.', UserID: 42 },
      User: { 42: { LoginName: 'Moi@Example.com' } },
      CertDomains: ['monpc.tail0.ts.net'],
    };
    const remote = parseTailscaleStatus(status);
    assert.deepEqual(remote, { host: 'monpc.tail0.ts.net', login: 'moi@example.com', certOk: true });
    assert.equal(parseTailscaleStatus({}), null);

    const fakeServer = (r) => ({ address: () => ({ port: 4242 }), nexusRemote: r });
    const req = (headers, method = 'GET', url = '/api/state') => ({ method, url, headers });
    const ts = { host: 'monpc.tail0.ts.net', 'tailscale-user-login': 'moi@example.com' };
    // Désactivé : le nom Tailscale est refusé comme n'importe quel Host étranger
    assert.equal(checkRequestOrigin(req(ts), fakeServer(null)).status, 403);
    // Activé : le bon compte passe (page et API), avec ou sans Origin https du PC
    assert.equal(checkRequestOrigin(req(ts, 'GET', '/'), fakeServer(remote)), null);
    assert.equal(checkRequestOrigin(req({ ...ts, origin: 'https://monpc.tail0.ts.net', 'sec-fetch-site': 'same-origin' }), fakeServer(remote)), null);
    assert.equal(checkRequestOrigin(req({ ...ts, origin: 'https://monpc.tail0.ts.net', 'content-type': 'application/json' }, 'POST', '/api/run/mission'), fakeServer(remote)), null);
    // Autre compte, ou pas d'identité : refusé
    assert.equal(checkRequestOrigin(req({ ...ts, 'tailscale-user-login': 'autre@example.com' }), fakeServer(remote)).status, 403);
    assert.equal(checkRequestOrigin(req({ host: 'monpc.tail0.ts.net' }), fakeServer(remote)).status, 403);
    // Bon compte mais requête venant d'un autre site : refusée
    assert.equal(checkRequestOrigin(req({ ...ts, origin: 'https://evil.example' }), fakeServer(remote)).status, 403);
    assert.equal(checkRequestOrigin(req({ ...ts, 'sec-fetch-site': 'cross-site' }), fakeServer(remote)).status, 403);
    assert.equal(checkRequestOrigin(req({ ...ts, 'content-type': 'text/plain' }, 'POST', '/api/run/mission'), fakeServer(remote)).status, 415);
    // Autre nom ts.net : refusé ; accès local inchangé
    assert.equal(checkRequestOrigin(req({ ...ts, host: 'autre.tail0.ts.net' }), fakeServer(remote)).status, 403);
    assert.equal(checkRequestOrigin(req({ host: '127.0.0.1:4242', origin: 'http://127.0.0.1:4242' }), fakeServer(remote)), null);
    // Port de publication non standard (ex. 8443) : même règle, origine avec le port
    const ts8443 = { ...ts, host: 'monpc.tail0.ts.net:8443' };
    assert.equal(checkRequestOrigin(req({ ...ts8443, origin: 'https://monpc.tail0.ts.net:8443' }), fakeServer(remote)), null);
    assert.equal(checkRequestOrigin(req({ ...ts8443, origin: 'https://monpc.tail0.ts.net' }), fakeServer(remote)).status, 403);
    assert.equal(checkRequestOrigin(req({ ...ts8443, 'tailscale-user-login': 'autre@example.com' }), fakeServer(remote)).status, 403);
    // L'origine Tailscale n'est pas admise sur l'adresse locale
    assert.equal(checkRequestOrigin(req({ host: '127.0.0.1:4242', origin: 'https://monpc.tail0.ts.net' }), fakeServer(remote)).status, 403);
    // Une page servie en http://monpc… (sans HTTPS) n'est pas une origine admise
    assert.equal(checkRequestOrigin(req({ ...ts, origin: 'http://monpc.tail0.ts.net' }), fakeServer(remote)).status, 403);
  });
  it('verrou : un chemin détourné (/x/../api/…) ne contourne pas les contrôles', async () => {
    const { checkRequestOrigin } = await import('../server/index.mjs');
    const fakeServer = { address: () => ({ port: 4242 }), nexusRemote: null };
    const req = (url, headers, method = 'POST') => ({ method, url, headers: { host: '127.0.0.1:4242', ...headers } });
    for (const url of ['/x/../api/run/mission', '/x/%2e%2e/api/run/mission', '/./api/run/mission', '/api/../api/state']) {
      assert.equal(checkRequestOrigin(req(url, { 'content-type': 'text/plain' }), fakeServer).status, 415, url);
      assert.equal(checkRequestOrigin(req(url, { 'content-type': 'application/json', origin: 'https://evil.example' }), fakeServer).status, 403, url);
      assert.equal(checkRequestOrigin(req(url, { 'sec-fetch-site': 'cross-site' }, 'GET'), fakeServer).status, 403, url);
    }
    // Une écriture hors /api/ exige aussi du JSON ; lire la page reste libre
    assert.equal(checkRequestOrigin(req('/autre', { 'content-type': 'text/plain' }), fakeServer).status, 415);
    assert.equal(checkRequestOrigin(req('/', { 'sec-fetch-site': 'cross-site' }, 'GET'), fakeServer), null);
  });
  it('annulation sur PC distant : commande courte, ne vise que les fichiers de cette exécution', async () => {
    const { buildCancelCommand } = await import('../server/remote-agy.mjs');
    const remote = buildCommandSpec({ agent: 'agy', node: { id: 'n', name: 'PC', type: 'ssh', sshAlias: 'portable', remoteOs: 'windows' }, prompt: 'Q', mode: 'plan' });
    assert.equal(remote.remoteCancel.alias, 'portable');
    assert.ok(remote.remoteCancel.command.length < 2000, `commande trop longue : ${remote.remoteCancel.command.length}`);
    const decode = (c) => Buffer.from(c.split(' ').pop(), 'base64').toString('utf16le');
    const script = decode(remote.remoteCancel.command);
    // Le même identifiant de tâche est utilisé par le script de session et par l'annulation
    const sessionScript = Buffer.from(remote.upload.text.split('\n')[0], 'base64').toString('utf8');
    const id = script.match(/NexusAgy-[0-9a-f]{12}/)[0];
    assert.ok(sessionScript.includes(`$id = '${id}'`));
    assert.ok(script.includes(remote.upload.name));
    // Sans fichier joint ni question : seul le dossier de la tâche est supprimé
    const bare = decode(buildCancelCommand({ taskId: 'NexusAgy-0123456789ab' }));
    assert.match(bare, /Remove-Item -LiteralPath \$d -Recurse/);
    assert.ok(!bare.includes("Join-Path $HOME"));
    assert.throws(() => buildCancelCommand({ taskId: 'NexusAgy-0123456789ab', attachName: '..' }), /invalide/);
    assert.throws(() => buildCancelCommand({ taskId: 'x; rm' }), /invalide/);
    // Claude local : pas d'annulation distante
    assert.equal(buildCommandSpec({ agent: 'claude', node: { id: 'local', name: 'L', type: 'local' }, prompt: 'Q' }).remoteCancel, undefined);
  });
  it('dossier cible : vérifié sur ce PC avant lancement, et sur le PC distant par le script de session', () => {
    const local = { id: 'local', name: 'Local', type: 'local' };
    assert.throws(() => buildCommandSpec({ agent: 'claude', node: local, prompt: 'x', cwd: 'Q:\\dossier-qui-n-existe-pas' }), /Dossier cible introuvable sur ce PC/);
    assert.doesNotThrow(() => buildCommandSpec({ agent: 'claude', node: local, prompt: 'x', cwd: os.tmpdir() }));
    const remote = buildCommandSpec({ agent: 'agy', node: { id: 'n', name: 'PC', type: 'ssh', sshAlias: 'portable', remoteOs: 'windows' }, prompt: 'x', cwd: 'C:\\nexus' });
    const script = Buffer.from(remote.upload.text.split('\n')[0], 'base64').toString('utf8');
    assert.ok(script.includes('Dossier cible introuvable sur ce PC'));
  });
  it('Gemini lancé par NEXUS : refus de permission signalé, fichiers joints gardés, mode auto remplacé', async () => {
    const { explainAgyPermissionDenial } = await import('../server/runner.mjs');
    const { normalizeMode } = await import('../server/security.mjs');
    const local = buildCommandSpec({ agent: 'agy', node: { id: 'local', name: 'L', type: 'local' }, prompt: 'Q', mode: 'plan' });
    assert.ok(!local.args.includes('--settings'));
    const remote = buildCommandSpec({ agent: 'agy', node: { id: 'n', name: 'PC', type: 'ssh', sshAlias: 'portable', remoteOs: 'windows' }, prompt: 'Q', mode: 'plan' });
    const script = Buffer.from(remote.upload.text.split('\n')[0], 'base64').toString('utf8');
    assert.ok(!script.includes('--settings'));
    assert.ok(!/if \(\$att\) \{ Remove-Item/.test(script));
    // Refus d'office : expliqué ; réponse présente ou autre erreur : rien
    const jetski = 'jetski: no output produced — a tool required the "command" permission that headless mode cannot prompt for, so it was auto-denied.';
    assert.match(explainAgyPermissionDenial('', jetski), /Gemini a voulu utiliser un outil.*« command ».*Google Drive, Gmail, Agenda/);
    const mcpDenied = 'jetski: no output produced — a tool required the "mcp" permission that headless mode cannot prompt for, so it was auto-denied.';
    assert.match(explainAgyPermissionDenial('', mcpDenied), /« mcp ».*déjà autorisés « toujours » dans Antigravity/);
    assert.equal(explainAgyPermissionDenial('Voici la réponse', jetski), '');
    assert.equal(explainAgyPermissionDenial('', 'autre erreur'), '');
    // Mode auto : Gemini → accept-edits, Claude inchangé
    assert.equal(normalizeMode('agy', 'auto'), 'accept-edits');
    assert.equal(normalizeMode('claude', 'auto'), 'auto');
  });

  it('vague 1 : IA absente refusée, marge du délai, dossier de sortie, jeton expiré, délai par mission', async () => {
    const { explainConnectorAuthError } = await import('../server/runner.mjs');
    const { nodeHasAgent, pickAvailableAgent } = await import('../public/js/node-agents.mjs');
    const portable = { id: 'p', name: 'Portable', type: 'ssh', sshAlias: 'portable', remoteOs: 'windows', agents: ['agy'], defaultCwd: 'C:\\Users\\moi\\NEXUS' };
    // IA absente : refus clair (fiche de la machine ou dernier test réussi), test en échec n'exclut rien
    assert.throws(() => buildCommandSpec({ agent: 'claude', node: portable, prompt: 'Q' }), /Claude Code n’est pas installé sur « Portable »/);
    const testedWithout = { id: 't', name: 'T', type: 'ssh', sshAlias: 'pc', agents: ['agy', 'claude'], lastCheck: { ok: true, tools: { agy: true, claude: false } } };
    assert.equal(nodeHasAgent(testedWithout, 'claude'), false);
    assert.equal(nodeHasAgent({ ...testedWithout, lastCheck: { ok: false, tools: { claude: false } } }, 'claude'), true);
    assert.equal(pickAvailableAgent(portable, 'claude'), 'agy');
    assert.equal(pickAvailableAgent(portable, 'agy'), 'agy');
    assert.equal(nodeHasAgent({ id: 'local', type: 'local' }, 'claude'), true);
    // Marge du minuteur : agy s'arrête lui-même avant que NEXUS ne coupe
    const remote = buildCommandSpec({ agent: 'agy', node: portable, prompt: 'Q', timeoutSec: 120 });
    assert.equal(remote.timerMarginSec, 75);
    assert.equal(buildCommandSpec({ agent: 'agy', node: { id: 'local', type: 'local' }, prompt: 'Q' }).timerMarginSec, 15);
    assert.equal(buildCommandSpec({ agent: 'claude', node: { id: 'local', type: 'local' }, prompt: 'Q' }).timerMarginSec, 0);
    // Dossier de sortie : créé seulement si c'est le dossier par défaut de la machine
    const script = (spec) => Buffer.from(spec.upload.text.split('\n')[0], 'base64').toString('utf8');
    assert.match(script(remote), /-and '1'\) \{ New-Item -ItemType Directory -Force -Path \$cwd/);
    const chosen = buildCommandSpec({ agent: 'agy', node: portable, prompt: 'Q', cwd: 'C:\\Users\\moi\\Desktop\\MES COURS' });
    assert.match(script(chosen), /-and ''\) \{ New-Item/);
    assert.match(script(chosen), /Dossier cible introuvable sur ce PC/);
    // Jeton expiré : expliqué, sinon rien
    assert.match(explainConnectorAuthError('', 'oauth2: "invalid_grant" "Token has been expired or revoked."'), /reconnecte ce connecteur/);
    assert.match(explainConnectorAuthError('Erreur : invalid_grant', ''), /jeton de connexion expiré/);
    assert.equal(explainConnectorAuthError('Voici la réponse', 'autre erreur'), '');
    // Délai propre à la mission : borné 15–3600, absent si non fourni
    const withTimeout = await apiJson('/api/missions', { method: 'POST', body: JSON.stringify({ title: 'Longue', promptTemplate: 'X', recommendedTimeoutSec: 5000 }) });
    assert.equal(withTimeout.status, 201);
    assert.equal(withTimeout.body.recommendedTimeoutSec, 3600);
    const without = await apiJson('/api/missions', { method: 'POST', body: JSON.stringify({ title: 'Courte', promptTemplate: 'X' }) });
    assert.equal(without.body.recommendedTimeoutSec, undefined);
  });

  it('vague 2 : projets rattachés à une machine, modification, scan/snapshots refusés hors de ce PC', async () => {
    const node = await apiJson('/api/nodes', { method: 'POST', body: JSON.stringify({ name: 'Portable test', sshAlias: 'portable-test', remoteOs: 'windows' }) });
    assert.equal(node.status, 201);
    const nodeId = node.body.id;
    // Projet d'un autre PC : chemin absolu accepté sans être vérifié ici
    const remote = await apiJson('/api/projects', { method: 'POST', body: JSON.stringify({ name: 'COURS', nodeId, path: 'C:\\Users\\moi\\Desktop\\MES COURS', tag: 'Cours' }) });
    assert.equal(remote.status, 201);
    assert.equal(remote.body.nodeId, nodeId);
    assert.equal(remote.body.path, 'C:\\Users\\moi\\Desktop\\MES COURS');
    // Chemins invalides pour un autre PC : relatif, remontée « .. », caractère de contrôle ; machine inconnue
    for (const bad of ['Desktop\\COURS', 'C:\\Users\\..\\Windows', 'C:\\a\u0007b', '/home/linux']) {
      const res = await apiJson('/api/projects', { method: 'POST', body: JSON.stringify({ name: 'X', nodeId, path: bad }) });
      assert.equal(res.status, 400, bad);
    }
    assert.equal((await apiJson('/api/projects', { method: 'POST', body: JSON.stringify({ name: 'X', nodeId: 'node-inexistant', path: 'C:\\x' }) })).status, 404);
    // Dossier de CE PC : toujours vérifié sur le disque, machine « local » par défaut
    const local = await apiJson('/api/projects', { method: 'POST', body: JSON.stringify({ name: 'Local', path: sampleProjDir }) });
    assert.equal(local.status, 201);
    assert.equal(local.body.nodeId, 'local');
    assert.equal((await apiJson('/api/projects', { method: 'POST', body: JSON.stringify({ name: 'Absent', path: path.join(tempRoot, 'absent') }) })).status, 400);
    // Scan et snapshots : refusés pour le projet distant (lisent le disque de ce PC), permis en local
    for (const route of [`/api/projects/${remote.body.id}/scan`, `/api/projects/${remote.body.id}/snapshots`]) {
      const res = await apiJson(route);
      assert.equal(res.status, 400, route);
      assert.match(res.body.error, /autre PC/);
    }
    assert.equal((await apiJson(`/api/projects/${local.body.id}/scan`)).status, 200);
    // Modification : étiquette seule, puis déplacement vers ce PC (chemin revérifié)
    const retag = await apiJson(`/api/projects/${remote.body.id}`, { method: 'PUT', body: JSON.stringify({ tag: 'Travail & Stage', name: 'MES COURS 2' }) });
    assert.equal(retag.status, 200);
    assert.equal(retag.body.tag, 'Travail & Stage');
    assert.equal(retag.body.nodeId, nodeId);
    assert.equal((await apiJson(`/api/projects/${remote.body.id}`, { method: 'PUT', body: JSON.stringify({ nodeId: 'local' }) })).status, 400);
    const moved = await apiJson(`/api/projects/${remote.body.id}`, { method: 'PUT', body: JSON.stringify({ nodeId: 'local', path: sampleProjDir }) });
    assert.equal(moved.status, 200);
    assert.equal(moved.body.nodeId, 'local');
    assert.equal((await apiJson('/api/projects/proj-inexistant', { method: 'PUT', body: JSON.stringify({ tag: 'x' }) })).status, 404);
    // Groupement des projets par machine dans les listes
    const { projectOptionsHtml, projectNodeId, distinctLabels } = await import('../public/js/tag-filter.mjs');
    assert.equal(projectNodeId({}), 'local');
    const html = projectOptionsHtml([{ id: 'a', name: 'A' }, { id: 'b', name: 'B', nodeId }], [{ id: nodeId, name: 'Portable test' }], 'b');
    assert.match(html, /<optgroup label="Ce PC">[\s\S]*value="a"[\s\S]*<optgroup label="Portable test">[\s\S]*value="b" selected/);
    assert.deepEqual(distinctLabels([{ tag: 'Jeu' }, { tag: 'Cours' }, { tag: 'Jeu' }, {}], 'tag'), ['Cours', 'Jeu']);
    // Préréglage de relais : Gemini du portable → Claude de ce PC ; machine absente → ce PC
    const { ARENA_PRESETS, presetUiValues } = await import('../public/js/arena-presets.mjs');
    const preset = ARENA_PRESETS.find((p) => p.id === 'relais-relecture');
    const withPortable = presetUiValues(preset, [{ id: 'local' }, { id: 'node-portable-2908' }]);
    assert.equal(withPortable.arenaKind, 'relay');
    assert.deepEqual([withPortable.arenaAgentA, withPortable.arenaNodeAId, withPortable.arenaAgentB, withPortable.arenaNodeBId], ['agy', 'local', 'claude', 'local']);
    assert.equal(withPortable.arenaMode, 'plan');
    assert.match(withPortable.arenaReviewInst, /n’invente rien/);
    assert.equal(presetUiValues(preset, [{ id: 'local' }]).arenaNodeAId, 'local');
  });
});
