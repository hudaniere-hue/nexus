// Exécutions T3 liées à une consigne Dot précise. La base de T3 n'est jamais modifiée.
// Les écritures passent exclusivement par les commandes publiques start et send.
import { createRequire } from 'node:module';
import { join, resolve } from 'node:path';
import { readFileSync } from 'node:fs';
import { assertLocalT3Project, assertSafeT3Id, transmettreDot, modeAccord, lien } from '../t3.mjs';
import { t3Config } from '../t3-config.mjs';
import { fail } from './codex.mjs';
import { verifyAccount } from './providers.mjs';

export const engines = Object.freeze({ codex: 'codex', claude: 'claudeAgent', agy: 'antigravity' });
const norm = (x) => (process.platform === 'win32' ? resolve(x).toLowerCase() : resolve(x));
const refused = (reason = 'Fil T3 indisponible ou modifié. Revois le plan.') => {
  throw fail(reason, 409);
};
const ready = new Set(['idle', 'completed', 'interrupted', 'cancelled', 'failed', 'rolled_back']);
function validateInstance(config, engine) {
  const instance = config?.providerInstances?.[engine];
  if (!instance && engine !== 'antigravity') return;
  if (
    !instance ||
    instance.driver !== engine ||
    instance.enabled === false ||
    (instance.env && Object.keys(instance.env).length)
  )
    refused('Fournisseur T3 non standard ou désactivé.');
  const settings = instance.config || {};
  if (
    Object.keys(settings).some((k) => k !== 'launchArgs' && settings[k] != null && settings[k] !== '') ||
    !['', '--chrome'].includes(String(settings.launchArgs || '').trim())
  )
    refused('Configuration T3 personnalisée. Vérifie le fournisseur et le type de compte.');
}
function ownProject(db, p) {
  assertLocalT3Project(p);
  if (p.editPolicy !== 'full') refused('Ce projet interdit les modifications par T3.');
  const all = db
    .prepare('SELECT project_id,workspace_root FROM projection_projects WHERE deleted_at IS NULL')
    .all();
  const roots = all.filter((x) => x.workspace_root && norm(x.workspace_root) === norm(p.path));
  if (roots.length !== 1) refused('Ouvre d’abord le dossier exact de ce projet dans T3.');
  return roots[0].project_id;
}
const openThreads = `SELECT t.thread_id id,t.payload_json body,r.run_id runId,r.status,r.provider_instance_id engine,
 EXISTS(SELECT 1 FROM orchestration_v2_projection_runtime_requests q WHERE q.thread_id=t.thread_id AND q.status='pending' AND q.resolved_at IS NULL) waiting
 FROM orchestration_v2_projection_threads t
 LEFT JOIN orchestration_v2_projection_runs r ON r.thread_id=t.thread_id AND r.ordinal=(SELECT MAX(a.ordinal) FROM orchestration_v2_projection_runs a WHERE a.thread_id=t.thread_id)
 WHERE t.project_id=? AND t.deleted_at IS NULL AND t.archived_at IS NULL`;
function scoped(db, id) {
  return db
    .prepare(openThreads)
    .all(id)
    .map((row) => {
      const t = JSON.parse(row.body),
        engine = t.providerInstanceId || t.modelSelection?.instanceId;
      const agent = Object.keys(engines).find((k) => engines[k] === engine);
      const idle =
        !row.waiting &&
        !t.pendingApprovalCount &&
        !t.pendingUserInputCount &&
        ready.has(row.status || 'idle');
      const usable =
        agent &&
        t.id === row.id &&
        t.projectId === id &&
        (!row.engine || row.engine === engine) &&
        !t.lineage?.parentThreadId &&
        !t.worktreePath &&
        !t.archivedAt &&
        !t.deletedAt &&
        !t.guestShare &&
        !(t.settledOverride ?? t.settledAt) &&
        !t.snoozedAt &&
        typeof t.runtimeMode === 'string' &&
        typeof t.modelSelection?.model === 'string' &&
        !t.limitRecovery?.pending;
      return {
        id: row.id,
        runId: row.runId || '',
        agent,
        model: t.modelSelection?.model || '',
        title: String(t.title || 'Sans titre').slice(0, 120),
        at: t.updatedAt,
        mode: t.runtimeMode,
        idle,
        usable,
        status: row.status,
        waiting: !!row.waiting,
      };
    })
    .sort((a, b) => String(b.at).localeCompare(String(a.at)));
}

export function t3Bridge({ home, verify = verifyAccount, send = transmettreDot } = {}) {
  function read(p, fn) {
    let db;
    try {
      const root = home || t3Config().home;
      if (!root) refused();
      // Le pont facultatif ne doit pas imposer SQLite au chargement du serveur.
      const { DatabaseSync } = createRequire(import.meta.url)('node:sqlite');
      db = new DatabaseSync(join(root, 'userdata', 'statev2.sqlite'), { readOnly: true, timeout: 1000 });
      db.exec('BEGIN');
      const project = ownProject(db, p);
      return fn(db, project, scoped(db, project), root);
    } catch (e) {
      if (e.statusCode) throw e;
      refused('T3 indisponible ou format local incompatible. Aucun autre fil ne sera utilisé.');
    } finally {
      db?.close();
    }
  }
  function choices(p) {
    return read(p, (_, id, rows, root) => ({
      mode: modeAccord(root, id) || 'défaut de T3',
      threads: rows.filter((t) => t.idle && t.usable).slice(0, 100),
    }));
  }
  function check(p, step) {
    return read(p, (_, id, rows, root) => {
      const cfg = JSON.parse(readFileSync(join(root, 'userdata', 'settings.json'), 'utf8'));
      validateInstance(cfg, engines[step.agent]);
      if (rows.some((t) => !t.idle))
        refused('Une exécution ou une demande d’accord T3 est déjà active dans ce projet.');
      if (!step.threadId) {
        if ((modeAccord(root, id) || 'défaut de T3') !== step.mode) refused();
        return;
      }
      const t = rows.find((t) => t.id === assertSafeT3Id(step.threadId));
      if (
        !t?.idle ||
        !t.usable ||
        t.runId !== step.anchor ||
        t.agent !== step.agent ||
        t.model !== step.model ||
        t.mode !== step.mode ||
        t.at !== step.at
      )
        refused();
    });
  }
  async function start(p, step, details) {
    check(p, step);
    await verify({ ...details, provider: step.agent, model: step.model });
    await details.idle();
    return send(p, {
      threadId: step.threadId,
      provider: engines[step.agent],
      model: step.model,
      prompt: details.marker + '\n' + details.prompt,
      guard: () => {
        check(p, step);
        details.guard();
      },
    });
  }
  function poll(p, step, marker) {
    return read(p, (db, _, rows) => {
      const t = rows.find((t) => t.id === step.issued);
      if (!t?.usable || t.model !== step.model || t.agent !== step.agent) refused();
      if (t.runId === step.anchor || !t.runId) return { state: 'running' };
      const messages = db
        .prepare(
          `SELECT role,payload_json body,streaming FROM orchestration_v2_projection_messages WHERE thread_id=? AND run_id=? ORDER BY created_at ASC`,
        )
        .all(t.id, t.runId);
      if (!messages.some((m) => m.role === 'user' && JSON.parse(m.body).text?.startsWith(marker + '\n')))
        refused('Le dernier tour T3 ne correspond pas à cette consigne. Aucun texte importé.');
      if (t.waiting) return { state: 'approval' };
      if (!t.idle) return { state: 'running' };
      if (t.status !== 'completed') refused('Le travail T3 a été interrompu ou a échoué. Vérifie le fil.');
      const answer = messages.findLast((m) => m.role === 'assistant' && !m.streaming);
      const text = answer && JSON.parse(answer.body).text;
      if (!text?.trim()) refused('Pas de réponse finale exploitable dans ce tour T3.');
      return { state: 'done', text: text.trim().slice(0, 8000), page: lien(t.id) };
    });
  }
  return { choices, check, start, poll };
}
