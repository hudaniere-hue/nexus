// Les fils ouverts depuis NEXUS suivent le réglage de T3, dans un sens comme dans l’autre.
import { simulationAtelier } from './aide-atelier.mjs';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import * as t3 from '../server/t3.mjs';

for (const [reglage, mode, voie] of [[{}, '', 'commande'], [{ defaultRuntimeMode: 'full-access' }, 'full-access', 'commande'], [{ defaultRuntimeMode: 'approval-required' }, 'approval-required', 'mcp']]) {
  test('T3 réglé sur « ' + (mode || 'rien') + ' » : NEXUS fait pareil', async (t) => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'accord-t3-')), home = path.join(root, 'atelier'), user = path.join(home, 'userdata');
    await fs.mkdir(user, { recursive: true });
    const env = { NEXUS_DATA_DIR: path.join(root, 'donnees'), NEXUS_PORT: '53671', T3CODE_HOME: home, NEXUS_T3_CLI: '', NEXUS_T3_PORT: '53672', NEXUS_T3_URL: 'http://127.0.0.1:53673' }, avant = { ...process.env };
    Object.assign(process.env, env);
    t.after(async () => { t3.setT3TestHooks(); for (const k of Object.keys(env)) { if (avant[k] == null) delete process.env[k]; else process.env[k] = avant[k]; } await fs.rm(root, { recursive: true, force: true }); });
    await fs.writeFile(path.join(user, 'environment-id'), 'local-1');
    await fs.writeFile(path.join(user, 'settings.json'), JSON.stringify(reglage));
    const projet = { id: 'a', name: 'Projet A', path: path.join(root, 'a') }, mcp = [], commandes = [];
    const sim = simulationAtelier((d) => { mcp.push(d); return { threadId: 'fil-mcp' }; });
    t3.setT3TestHooks({ projets: [{ id: 't3-a', dossier: projet.path, environmentId: 'local-1' }], ping: async () => true, transport: sim.transport,
      runner: async (args, entree) => {
        if (args[0] === 'auth') return sim.runner(args);
        if (args[0] === 'thread' && args[1] === 'start') { commandes.push({ args, entree }); return JSON.stringify({ threadId: 'fil-commande', projectId: 't3-a', runId: 'tour' }); }
        return '[]';
      } });
    assert.equal(new URL((await t3.ouvrirProjet(projet)).nouveau, 'http://localhost').searchParams.get('mode') || '', mode);
    const r = await t3.discuter(projet, { texte: 'Fais ce travail', avecContexte: false, provider: 'claudeAgent', effort: 'high' });
    assert.equal(r.runtimeMode, mode);
    assert.deepEqual([commandes.length, mcp.length], voie === 'mcp' ? [0, 1] : [1, 0], 'un seul lancement');
    if (voie === 'mcp') return assert.equal(mcp[0].runtimeMode, 'approval-required');
    const { args } = commandes[0];
    assert.equal(r.id, 'fil-commande');
    assert.equal(args[2], projet.path);
    assert.ok(args.includes('effort=high') && args.includes('--generate-title'));
    assert.ok(!args.includes('Fais ce travail') || args[args.indexOf('--title') + 1] === 'Fais ce travail', 'le texte passe par l’entrée, pas par la commande');
    assert.doesNotMatch(args.join(' '), /approval-required/);
  });
}
