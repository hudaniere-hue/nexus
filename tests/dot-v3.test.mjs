import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import fs from 'node:fs/promises';
import { fixture, project, id, projects, quota, root } from './dot-fixture.mjs';
import { t3Bridge } from '../server/dot/t3-bridge.mjs';
import { getApercu } from '../server/apercus.mjs';
import { transmettreDot, setT3TestHooks } from '../server/t3.mjs';
import { commandIntent } from '../public/js/dot/commands.mjs';

const request = {
  op: 'design',
  projectId: id,
  agents: ['local', 'claude'],
  text: 'Prépare une analyse des risques.',
};
const approve = (p, more = {}) => ({ op: 'approve', projectId: id, confirm: true, id: p.id, ...more });
const active = async (t, providers = {}) => {
  const h = await fixture(t, providers);
  await h.d.configure({ autonomy: 4, project: { ...project, t3: true }, remote: true });
  h.plan = (extra = {}) => h.d.coordinate({ ...request, ...extra });
  h.current = () => h.d.coordinator.view(id)[0];
  return h;
};
test('V3 · distribution GPT bornée au choix humain, double validation, revue locale et vrai document Aperçu de test', async (t) => {
  const h = await active(t, {
    answer: async (args) => {
      h.calls.push(args);
      if (h.calls.length === 1)
        return {
          text: JSON.stringify({
            steps: [
              { agent: 'claude', instruction: 'Relis les risques.', threadId: 'interdit', t3: true },
              { agent: 'local', instruction: 'Recoupe les notes.' },
            ],
          }),
        };
      return { text: 'Réponse ' + args.provider + ' numéro ' + h.calls.length, tokens: 60 };
    },
  });
  await h.d.configure({ project: { ...project, id: 'autre' } });
  const draft = await h.plan({
    planner: 'gpt',
    writer: 'local',
    chain: true,
    publish: true,
    targets: ['autre'],
    reportAt: new Date(h.time + 3600000).toISOString(),
  });
  assert.equal(h.calls[0].provider, 'codex');
  assert.equal(draft.steps[0].t3, false);
  assert.equal(draft.steps[0].threadId, '');
  assert.equal(h.current(), undefined);
  const results = await Promise.allSettled([h.d.coordinate(approve(draft)), h.d.coordinate(approve(draft))]);
  assert.equal(results.filter((r) => r.status === 'fulfilled').length, 1);
  await h.run();
  await h.run();
  await h.run();
  assert.deepEqual(
    h.calls.map((x) => x.provider),
    ['codex', 'claude', 'local'],
  );
  assert.match(h.last(), /Réponse claude numéro 2/);
  assert.doesNotMatch(h.last(), /Progression de autre/);
  assert.equal(h.current().status, 'pending');
  h.time += 3600001;
  await h.run();
  assert.equal(h.current().status, 'done');
  assert.equal(h.calls.length, 4);
  const doc = await getApercu(h.current().apercu);
  assert.match(doc.contenu, /Réponse local numéro 4/);
  assert.match(doc.contenu, /Projet autre/);
  assert.equal(doc.format, 'text');
  assert.equal((await h.d.view(id, true)).plans.length, 0);
  await h.restart();
  await h.run();
  assert.equal(h.calls.length, 4);
  await h.d.coordinate({ op: 'erase', id: draft.id, projectId: id });
  assert.equal(h.current(), undefined);
});
test('V3 · droits, budgets, économie et confidentialité priment sur les choix des agents', async (t) => {
  const h = await fixture(t);
  const no = (opts = {}) => assert.rejects(h.d.coordinate({ ...request, ...opts }));
  await no();
  await h.d.configure({ autonomy: 4, project });
  await no({ threads: { claude: 'new' } });
  await no({ agents: ['local', 'local'] });
  await no({ agents: ['__proto__'] });
  await no({ projectId: '' });
  await no({ targets: ['absent'] });
  await h.d.configure({ maxAutoCloud: 0 });
  await no();
  await h.d.configure({ maxAutoCloud: 12, mode: 'eco' });
  await no();
  await no({ agents: ['local'], planner: 'gpt' });
  const p = await h.d.coordinate({ ...request, agents: ['local'] });
  await h.d.coordinate(approve(p));
  await h.run();
  await h.run();
  assert.equal(h.calls.length, 1);
  assert.equal(h.calls[0].provider, 'local');
  await h.d.configure({ mode: 'hybrid', project: { ...project, private: true } });
  await no({ agents: ['local'] });
  assert.equal(h.calls.length, 1);
});
test('V3 · un brouillon expiré, altéré ou interdit après changement de droits est sans effet', async (t) => {
  const h = await active(t);
  const x = await h.plan();
  h.time += 301000;
  await assert.rejects(h.d.coordinate(approve(x)));
  const y = await h.plan();
  await assert.rejects(h.d.coordinate(approve(y, { projectId: 'autre' })));
  await h.d.configure({ project: { ...project, share: false } });
  await assert.rejects(h.d.coordinate(approve(y)));
  assert.equal(h.calls.length, 0);
});
test('V3 · JSON de plan invalide, agent ajouté ou dupliqué, aucune délégation', async (t) => {
  const responses = [
    'un texte',
    JSON.stringify({
      steps: [
        { agent: 'local', instruction: 'a' },
        { agent: 'agy', instruction: 'b' },
      ],
    }),
    JSON.stringify({
      steps: [
        { agent: 'local', instruction: 'a' },
        { agent: 'local', instruction: 'b' },
      ],
    }),
  ];
  const h = await active(t, { answer: async () => ({ text: responses.shift() }) });
  for (let i = 0; i < 3; i++) await assert.rejects(h.plan({ planner: 'gpt' }), /plan proposé/);
  assert.equal(h.current(), undefined);
});
test('V3 · quota revérifié au lancement, aucun appel en dessous de la réserve', async (t) => {
  const h = await active(t);
  const p = await h.plan({ agents: ['codex'] });
  await h.d.coordinate(approve(p));
  h.resources.quota = quota(2);
  await h.run();
  assert.equal(h.current().status, 'blocked');
  assert.equal(h.calls.length, 0);
});
test('V3 · le dossier ne part pas au second agent sans partage explicite des contributions', async (t) => {
  const h = await active(t);
  const draft = await h.plan({ writer: 'local' });
  await h.d.coordinate(approve(draft));
  await h.run();
  await h.run();
  assert.doesNotMatch(h.last(), /Voici la réponse/);
  h.resources.game = true;
  await h.run();
  assert.equal(h.calls.length, 2);
  assert.equal(h.current().status, 'done');
  assert.match(h.current().note, /Synthèse indisponible/);
});
test('V3 · aucune publication rejouée après panne, aucune réponse partielle présentée comme définitive', async (t) => {
  let publications = 0;
  const h = await active(t, {
    preview: async () => {
      publications++;
      throw Error('erreur interne');
    },
  });
  const p = await h.plan({ agents: ['local'], publish: true });
  await h.d.coordinate(approve(p));
  await h.run();
  await h.run();
  assert.equal(h.current().status, 'blocked');
  assert.ok(h.current().report);
  await h.restart();
  await h.run();
  assert.equal(publications, 1);
  for (const status of ['sending', 'publishing']) {
    h.d.store.commit((state) => {
      state.plans[0].status = status;
    });
    await h.restart();
    assert.equal(h.current().status, 'blocked');
  }
});
async function fakeT3(t) {
  const home = path.join(root, randomUUID()),
    folder = path.join(home, 'userdata');
  await fs.mkdir(folder, { recursive: true });
  const settings = path.join(folder, 'settings.json');
  await fs.writeFile(
    settings,
    JSON.stringify({
      defaultRuntimeMode: 'approval-required',
      providerInstances: { claudeAgent: { driver: 'claudeAgent' } },
    }),
  );
  const db = new DatabaseSync(path.join(folder, 'statev2.sqlite'));
  t.after(() => db.close());
  db.exec(`CREATE TABLE projection_projects(project_id,workspace_root,deleted_at);
 CREATE TABLE orchestration_v2_projection_threads(thread_id,project_id,payload_json,deleted_at,archived_at);
 CREATE TABLE orchestration_v2_projection_runs(run_id,thread_id,ordinal,status,provider_instance_id);
 CREATE TABLE orchestration_v2_projection_runtime_requests(thread_id,status,resolved_at);
 CREATE TABLE orchestration_v2_projection_messages(thread_id,run_id,role,streaming,created_at,payload_json)`);
  db.prepare("INSERT INTO projection_projects VALUES('pro',?,null)").run(projects[0].path);
  const row = {
    id: 'fil-A',
    projectId: 'pro',
    runtimeMode: 'approval-required',
    modelSelection: { model: 'claude-sonnet-5-5' },
    providerInstanceId: 'claudeAgent',
    updatedAt: '2026-12-01',
  };
  db.prepare("INSERT INTO orchestration_v2_projection_threads VALUES('fil-A','pro',?,null,null)").run(
    JSON.stringify(row),
  );
  db.exec("INSERT INTO orchestration_v2_projection_runs VALUES('old','fil-A',1,'completed','claudeAgent')");
  const sent = [],
    verified = [];
  const bridge = t3Bridge({
    home,
    verify: async (a) => verified.push(a.provider),
    send: async (p, args) => {
      args.guard();
      sent.push(args);
      db.exec("INSERT INTO orchestration_v2_projection_runs VALUES('r2','fil-A',2,'running','claudeAgent')");
      db.prepare("INSERT INTO orchestration_v2_projection_messages VALUES('fil-A','r2','user',0,1,?)").run(
        JSON.stringify({ text: args.prompt }),
      );
      return { id: 'fil-A', page: 'http://localhost:4771/' };
    },
  });
  const h = await active(t, { t3: bridge });
  const make = () => h.plan({ agents: ['claude'], threads: { claude: 'fil-A' } });
  return { h, db, sent, verified, bridge, row, make, settings };
}
test('V3 · reprise du fil exact, confirmation sur PC, attente humaine, reprise serveur et un seul rapport', async (t) => {
  const { h, db, sent, verified, make } = await fakeT3(t);
  const p = await make();
  await assert.rejects(h.d.coordinate(approve(p)));
  await assert.rejects(h.d.coordinate(approve(p, { voice: true, t3Confirmed: true })));
  await h.d.coordinate(approve(p, { t3Confirmed: true }));
  await h.run();
  assert.equal(h.current().status, 'tracking');
  assert.equal(sent[0].threadId, 'fil-A');
  assert.deepEqual(verified, ['claude']);
  db.exec("INSERT INTO orchestration_v2_projection_runtime_requests VALUES('fil-A','pending',null)");
  await h.run();
  assert.equal(h.current().status, 'approval');
  await h.restart();
  await h.run();
  assert.equal(sent.length, 1);
  db.exec(
    "UPDATE orchestration_v2_projection_runtime_requests SET status='done';UPDATE orchestration_v2_projection_runs SET status='completed'",
  );
  db.prepare("INSERT INTO orchestration_v2_projection_messages VALUES('fil-A','r2','assistant',0,2,?)").run(
    JSON.stringify({ text: 'Vérifications effectuées.' }),
  );
  await h.run();
  await h.run();
  assert.equal(h.current().status, 'done');
  assert.equal(sent.length, 1);
  assert.match(h.current().report, /Vérifications effectuées/);
});
test('V3 · un autre tour ou un marqueur absent arrête le suivi sans importer le texte', async (t) => {
  const { h, db, make } = await fakeT3(t);
  const p = await make();
  await h.d.coordinate(approve(p, { t3Confirmed: true }));
  await h.run();
  db.exec(
    "INSERT INTO orchestration_v2_projection_runs VALUES('étranger','fil-A',3,'completed','claudeAgent')",
  );
  await h.run();
  assert.equal(h.current().status, 'blocked');
  assert.equal(h.current().steps[0].result, undefined);
});
test('V3 · un changement de fil, un branchement de compte ou un dossier non éditable interdit l’envoi', async (t) => {
  const { h, db, sent, verified, bridge, make, settings } = await fakeT3(t);
  assert.throws(() => bridge.choices(projects[1]));
  await assert.rejects(h.plan({ agents: ['codex'], threads: { codex: 'fil-A' } }));
  const p = await make();
  db.exec("UPDATE orchestration_v2_projection_runs SET status='running'");
  await assert.rejects(h.d.coordinate(approve(p, { t3Confirmed: true })));
  db.exec("UPDATE orchestration_v2_projection_runs SET status='completed'");
  await h.d.coordinate(approve(p, { t3Confirmed: true }));
  await fs.writeFile(
    settings,
    JSON.stringify({
      providerInstances: { claudeAgent: { driver: 'claudeAgent', config: { baseURL: 'fictif' } } },
    }),
  );
  await h.run();
  assert.equal(h.current().status, 'blocked');
  assert.equal(sent.length, 0);
  assert.equal(verified.length, 0);
});
test('V3 · transmission T3 simulée par stdin, sans titre généré, aucune option libre', async (t) => {
  const calls = [];
  setT3TestHooks({
    runner: (args, input) => {
      calls.push({ args, input });
      return JSON.stringify({ threadId: 'fil-A' });
    },
  });
  t.after(() => setT3TestHooks());
  const base = {
    provider: 'codex',
    model: 'gpt-6-luna',
    prompt: 'Texte sûr --option non reconnu',
    guard: () => {},
  };
  await transmettreDot(projects[0], base);
  await transmettreDot(projects[0], { ...base, threadId: 'fil-A' });
  assert.deepEqual(calls[1].args, ['thread', 'send', 'fil-A', '-', '--json']);
  assert.equal(calls[0].input, base.prompt);
  assert(!calls[0].args.includes('--generate-title'));
  assert(!calls[0].args.includes('--option'));
  await assert.rejects(transmettreDot(projects[0], { ...base, provider: 'non-autorisé' }));
  await assert.rejects(
    transmettreDot(projects[0], {
      ...base,
      guard: () => {
        throw Error('arrêt');
      },
    }),
  );
  assert.equal(calls.length, 2);
});

test('V3 · intention vocale multiple et heure du bilan', () => {
  const now = new Date(2026, 11, 14, 9, 15);
  const p = commandIntent(
    'Je pars au boulot, regarde où en sont mes projets, demande à Claude de terminer ce qu’il faisait hier et prépare-moi un bilan pour dix-huit heures. Économise mes quotas aujourd’hui.',
    now,
  );
  assert.equal(p.type, 'coord');
  assert.equal(p.reuse, true);
  assert.equal(p.text, 'terminer ce qu’il faisait hier');
  assert.match(p.original, /Économise mes quotas/);
  assert.equal(p.interactive, true);
  assert.equal(p.work, true);
  assert.equal(p.review, true);
  assert.deepEqual(p.agents, ['claude']);
  assert.equal(p.reportAt, new Date(2026, 11, 14, 18).toISOString());
  assert.equal(commandIntent('Confirme la coordination.').action, 'confirm');
  assert.equal(commandIntent('Arrête le suivi des agents.').action, 'stop');
  assert.equal(commandIntent('Où en sont les agents ?').action, 'state');
  assert.equal(commandIntent('Quelle est la précision du terme « confirme le plan » ?'), null);
});
test('V3 · aucun partage T3 implicite, profil de travail temporaire validé sur PC', async (t) => {
  const h = await active(t);
  const p = await h.plan({ work: true });
  await assert.rejects(h.d.coordinate(approve(p, { voice: true })));
  assert.equal(h.d.store.state.settings.overrideProfile, '');
  await h.d.coordinate(approve(p));
  assert.equal(h.d.store.state.settings.overrideProfile, 'work');
  assert.equal(h.d.store.state.settings.overrideUntil, +new Date(2026, 11, 15));
  await h.d.coordinate({ op: 'stop', id: p.id, projectId: id });
  await h.run();
  assert.equal(h.calls.length, 0);
});

test('V3 · corriger les consignes invalide le précédent brouillon et ne modifie aucun droit ni modèle', async (t) => {
  const h = await active(t);
  const p = await h.plan({
    text: 'Analyse en profondeur cette architecture complexe et tous les compromis de conception.',
    agents: ['codex', 'local'],
    writer: 'codex',
  });
  const request = {
    op: 'revise',
    projectId: id,
    id: p.id,
    instructions: ['Relis le plan uniquement.', 'Vérifie le calendrier.'],
    agents: ['agy'],
    threads: { codex: 'new' },
    publish: true,
  };
  await assert.rejects(h.d.coordinate({ ...request, instructions: ['une seule'] }));
  await assert.rejects(h.d.coordinate({ ...request, instructions: [{}, 'valide'] }));
  await assert.rejects(h.d.coordinate({ ...request, projectId: 'autre' }));
  const q = await h.d.coordinate(request);
  assert.notEqual(q.id, p.id);
  assert.deepEqual(
    q.steps.map((t) => t.agent),
    ['codex', 'local'],
  );
  assert.deepEqual(
    q.steps.map((t) => t.instruction),
    request.instructions,
  );
  assert.equal(q.steps[0].t3, false);
  assert.equal(q.publish, false);
  assert.equal(q.writerModel, 'gpt-6-luna');
  assert.equal(h.calls.length, 0);
  await assert.rejects(h.d.coordinate(approve(p)));
  await assert.rejects(h.d.coordinate(request));
  await h.d.coordinate(approve(q));
  await h.run();
  assert.match(h.last(), /Relis le plan uniquement/);
  assert.equal(h.calls[0].model, q.steps[0].model);
  await h.run();
  await h.run();
  assert.equal(h.calls[2].model, q.writerModel);
  assert.equal(h.current().status, 'done');
});
test('V3 · un seul point provisoire à l’échéance pendant un accord, puis le bilan complet', async (t) => {
  const { h, db, sent } = await fakeT3(t);
  await h.d.configure({ project: { ...project, id: 'autre' } });
  const p = await h.plan({
    agents: ['local', 'claude'],
    threads: { claude: 'fil-A' },
    reportAt: new Date(h.time + 3600000).toISOString(),
    publish: true,
    targets: ['autre'],
  });
  await h.d.coordinate(approve(p, { t3Confirmed: true }));
  await h.run();
  await h.run();
  db.exec("INSERT INTO orchestration_v2_projection_runtime_requests VALUES('fil-A','pending',null)");
  await h.run();
  assert.equal(h.current().interim, undefined);
  h.time += 3600001;
  await h.run();
  const first = h.current().interimApercu;
  const interim = await getApercu(first);
  assert.match(interim.contenu, /Bilan provisoire/);
  assert.match(interim.contenu, /accord est attendu dans T3/);
  assert.match(interim.contenu, /Projet autre/);
  assert.match(interim.contenu, /Voici la réponse de test/);
  assert.equal(h.current().status, 'approval');
  assert.equal(h.current().report, undefined);
  await h.restart();
  await h.run();
  assert.equal(h.current().interimApercu, first);
  assert.equal(h.calls.length, 1);
  db.exec(
    "UPDATE orchestration_v2_projection_runtime_requests SET status='done';UPDATE orchestration_v2_projection_runs SET status='completed'",
  );
  db.prepare("INSERT INTO orchestration_v2_projection_messages VALUES('fil-A','r2','assistant',0,2,?)").run(
    JSON.stringify({ text: 'État final.' }),
  );
  await h.run();
  await h.run();
  assert.equal(h.current().status, 'done');
  assert.notEqual(h.current().apercu, first);
  assert.equal(h.current().interimApercu, first);
  assert.match((await getApercu(h.current().apercu)).contenu, /État final/);
  assert.equal(sent.length, 1);
});
test('V3 · aucun extrait d’une revue dont le partage a été révoqué à l’échéance', async (t) => {
  const h = await active(t);
  await h.d.configure({ project: { ...project, id: 'autre' } });
  const p = await h.plan({
    publish: true,
    targets: ['autre'],
    reportAt: new Date(h.time + 3600000).toISOString(),
  });
  await h.d.coordinate(approve(p));
  await h.run();
  await h.d.configure({ project: { ...project, id: 'autre', share: false } });
  h.time += 3600001;
  await h.run();
  assert.equal(h.current().status, 'blocked');
  assert.equal(h.current().interim, undefined);
  assert.equal(h.current().report, undefined);
  assert.equal(h.calls.length, 1);
});

test('V3 · sur demande, la lecture du bilan distingue provisoire, synthèse et consignes', async () => {
  const { readReport } = await import('../public/js/dot/missions.mjs');
  assert.equal(commandIntent('Lis-moi le bilan des agents.').action, 'read');
  assert.equal(commandIntent('Montre le rapport.').action, 'show');
  assert.equal(commandIntent('Ne lis pas le rapport.'), null);
  const p = {
    note: 'Accord requis.',
    steps: [
      { agent: 'claude', status: 'done', result: 'Premier résultat.' },
      { agent: 'local', status: 'pending', instruction: 'Consigne exclue.' },
    ],
  };
  assert.doesNotMatch(readReport(p), /Premier résultat|Consigne exclue/);
  p.interim = 'Récapitulatif.';
  assert.match(readReport(p), /provisoire.+Premier résultat/);
  assert.doesNotMatch(readReport(p), /Consigne exclue/);
  p.report = 'Compte rendu final.';
  p.summary = 'Aucun blocage.';
  assert.match(readReport(p), /Aucun blocage/);
  assert.doesNotMatch(readReport(p), /provisoire|Premier résultat/);
});

test('V3 · une demande NEXUS en file au dernier moment bloque le départ dans T3', async (t) => {
  const { h, sent, make } = await fakeT3(t);
  const { saveRuns, getRuns } = await import('../server/store.mjs');
  const previous = await getRuns();
  const p = await make();
  await h.d.coordinate(approve(p, { t3Confirmed: true }));
  try {
    await saveRuns([{ id: 'occupé', projectId: id, status: 'queued' }]);
    await h.run();
    assert.equal(h.current().status, 'blocked');
    assert.match(h.current().note, /travaille déjà/);
    assert.equal(sent.length, 0);
  } finally {
    await saveRuns(previous);
  }
});
