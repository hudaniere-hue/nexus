/**
 * Projections locales de T3 Code v0.1.16 (64fe9a6) et v0.1.18 (54edf6a), en lecture seule. Mêmes tables et colonnes lues.
 * readThreadsFromSqlite(dbPath?, now?) → { projs, items, occupe, incomplet } ou null.
 * readLastResponseFromSqlite({ threadId, projectId, environmentId, dossier, runId = '' }, dbPath?)
 * → { code: 'ok', texte, runId, titre } ou { code: 'unsupported' | 'none' | 'mismatch' | 'too_large' | 'unavailable' }.
 * Seul 'unsupported' autorise un repli vers une autre source après contrôle du projet.
 */
import path from 'node:path';
import { t3Config } from './t3-config.mjs';
import { tourT3 } from '../public/js/atelier-identifiants.mjs';

const T3_ID_RE = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,119}$/;
const MAX_BYTES = 4 * 1024 * 1024;

function defaultDbPath() {
  const { home } = t3Config();
  return home && path.join(home, 'userdata', 'statev2.sqlite');
}

async function snapshot(dbPath, read, fallback) {
  if (!dbPath) return fallback;
  let db;
  try {
    const { DatabaseSync } = await import('node:sqlite');
    db = new DatabaseSync(dbPath, { readOnly: true, timeout: 1000 });
    db.exec('BEGIN');
    return read(db);
  } catch {
    return fallback;
  } finally {
    try { db?.close(); } catch { /* déjà fermée */ }
  }
}

export async function readThreadsFromSqlite(dbPath = defaultDbPath(), now = Date.now()) {
  return snapshot(dbPath, db => inventory(db, now), null);
}

export async function readLastResponseFromSqlite(identity, dbPath = defaultDbPath()) {
  return snapshot(dbPath, db => lastResponse(db, identity), { code: 'unavailable' });
}

function columns(db, table) {
  return new Set(db.prepare('SELECT name FROM pragma_table_info(?)').all(table).map(c => c.name));
}

const has = (cols, ...names) => names.every(name => cols.has(name));
const validId = id => typeof id === 'string' && T3_ID_RE.test(id);
const approvalKinds = new Set(['command', 'file-read', 'file-change', 'mcp-elicitation', 'permission']);

function pendingRequests(db, requests, turns) {
  const waiting = new Map();
  function add(id, kind, createdAt) {
    const pending = waiting.get(id) || { approval: false, answer: false, createdAt: 0 };
    // Les anciennes projections utilisaient notamment file_change, ou omettaient kind.
    const type = String(kind || '').replaceAll('_', '-');
    pending.approval ||= approvalKinds.has(type);
    pending.answer ||= type === 'user-input';
    pending.createdAt = Math.max(pending.createdAt, Date.parse(createdAt) || 0);
    waiting.set(id, pending);
  }

  if (has(requests, 'thread_id', 'status')) {
    const kind = requests.has('kind') ? 'kind' : 'NULL';
    const date = requests.has('created_at') ? 'created_at' : 'NULL';
    const pending = db.prepare(`SELECT thread_id, ${kind} AS kind, ${date} AS created_at
      FROM orchestration_v2_projection_runtime_requests WHERE status = 'pending'
      ${requests.has('resolved_at') ? 'AND resolved_at IS NULL' : ''}`);
    for (const row of pending.iterate()) add(row.thread_id, row.kind, row.created_at);
  }
  if (has(turns, 'thread_id', 'type', 'status')) {
    // Ces cartes ne produisent pas nécessairement de runtime_request. Ne pas lire leur contenu.
    // Conserver le prédicat de l'index partiel active_run_idx de T3.
    const cards = db.prepare(`SELECT DISTINCT thread_id FROM orchestration_v2_projection_turn_items
      WHERE status IN ('pending', 'running', 'waiting')
        AND type IN ('link_request', 'secret_request') AND status = 'waiting'`);
    for (const row of cards.iterate()) add(row.thread_id, 'user_input');
  }
  return waiting;
}

// ProjectionStore.ts, mayBeLiveSql. L'activité concerne toute la base, même un tour
// antérieur, un sous-agent masqué, un fil archivé ou un projet absent de NEXUS.
function hasWork(db, runs, turns) {
  const exists = sql => !!db.prepare(sql + ' LIMIT 1').get();
  if (exists(`SELECT 1 FROM orchestration_v2_projection_runs
      WHERE status IS NULL OR status NOT IN ('completed', 'failed', 'cancelled', 'canceled',
        'interrupted', 'rolled_back', 'stopped', 'error', 'succeeded', 'idle')`)) return true;

  const nodes = columns(db, 'orchestration_v2_projection_nodes');
  const providers = columns(db, 'orchestration_v2_projection_provider_threads');
  // Ancien schéma réduit, sans projections de travail de fond. Si une projection
  // récente existe, il faut toutes les sources d'activité pour conclure au repos.
  if (!runs.has('payload_json') && !turns.size && !nodes.size && !providers.size) return false;
  if (!runs.has('payload_json') || !has(turns, 'thread_id', 'type', 'status')
    || !has(nodes, 'kind', 'run_id', 'status') || !providers.has('payload_json')) return true;

  return exists(`SELECT 1 FROM orchestration_v2_projection_runs
      WHERE CASE WHEN json_valid(payload_json)
        THEN json_type(payload_json, '$.delegatedCompletion.delivery') = 'object'
        ELSE 1 END`)
    || exists(`SELECT 1 FROM orchestration_v2_projection_turn_items
      WHERE type IN ('command_execution', 'dynamic_tool', 'subagent')
        AND status NOT IN ('completed', 'interrupted', 'failed', 'cancelled')
        AND NOT (type = 'subagent' AND status = 'idle')`)
    || exists(`SELECT 1 FROM orchestration_v2_projection_nodes
      WHERE status IN ('pending', 'starting', 'running', 'waiting')
        AND kind = 'root_turn' AND run_id IS NULL`)
    || exists(`SELECT 1 FROM orchestration_v2_projection_provider_threads
      WHERE CASE WHEN json_valid(payload_json)
        THEN json_array_length(payload_json, '$.pendingBackgroundTasks') > 0
        ELSE 1 END`);
}

function isListed(thread) {
  const lineage = thread.lineage || thread;
  // Avant relationshipToParent, le seul indice d'une sous-tâche était son parent.
  const child = lineage.relationshipToParent === 'subagent'
    || (lineage.parentThreadId && !lineage.relationshipToParent && !thread.forkedFrom);
  return !child && !lineage.sideChat && !lineage.workflowStep && !thread.deletedAt && !thread.archivedAt;
}

function isSnoozed(thread, now, pending, needsApproval, run) {
  if (needsApproval || thread.pendingGuestMessageCount > 0) return false;
  const since = Date.parse(thread.snoozedAt);
  if (pending && (!pending.answer || !since || pending.createdAt > since)) return false;
  if (run?.status === 'failed' && (!since || Date.parse(run.completed_at) > since)) return false;
  return thread.snoozedUntil ? Date.parse(thread.snoozedUntil) > now : Boolean(thread.snoozedAt);
}

function inventory(db, now) {
  const runs = columns(db, 'orchestration_v2_projection_runs');
  const turns = columns(db, 'orchestration_v2_projection_turn_items');
  const requests = columns(db, 'orchestration_v2_projection_runtime_requests');
  const waiting = pendingRequests(db, requests, turns);
  const projects = db.prepare(`SELECT project_id AS id, title AS titre, workspace_root AS dossier
    FROM projection_projects WHERE deleted_at IS NULL`).all();
  const projById = new Map(projects.map(p => [p.id, { id: p.id, titre: String(p.titre || ''), dossier: String(p.dossier || '') }]));
  if (projects.length !== projById.size) return null;

  const withRuns = has(runs, 'thread_id', 'run_id', 'status', 'ordinal');
  const latest = new Map();
  if (withRuns) {
    const completed = runs.has('completed_at') ? 'r.completed_at' : 'NULL';
    const rows = db.prepare(`SELECT r.thread_id, r.run_id, r.status, ${completed} AS completed_at
      FROM orchestration_v2_projection_threads t
      JOIN orchestration_v2_projection_runs r ON r.thread_id = t.thread_id AND r.run_id = (
        SELECT run_id FROM orchestration_v2_projection_runs WHERE thread_id = t.thread_id
        ORDER BY ordinal DESC, run_id DESC LIMIT 1
      )
      WHERE t.deleted_at IS NULL AND t.archived_at IS NULL`);
    for (const row of rows.iterate()) latest.set(row.thread_id, row);
  }

  let incomplet = !withRuns || !has(requests, 'thread_id', 'status');
  let occupe = incomplet || waiting.size > 0;
  const items = [];
  const threads = db.prepare(`SELECT thread_id, project_id, payload_json
    FROM orchestration_v2_projection_threads WHERE deleted_at IS NULL AND archived_at IS NULL`);
  for (const row of threads.iterate()) {
    const tp = JSON.parse(row.payload_json);
    const id = row.thread_id;
    const projectId = row.project_id;
    if (!tp || typeof tp !== 'object' || Array.isArray(tp) || typeof id !== 'string' || !id
      || (tp.id != null && tp.id !== id) || (tp.threadId != null && tp.threadId !== id)
      || (tp.projectId != null && tp.projectId !== projectId)) return null;

    const pending = waiting.get(id);
    const needsApproval = tp.pendingApprovalCount > 0 || !!pending?.approval;
    const needsAnswer = tp.pendingUserInputCount > 0 || !!pending?.answer;
    const waitingForInput = !!pending || needsApproval || needsAnswer || tp.pendingRequestCount > 0;
    if (waitingForInput || tp.activeRunId || tp.pendingBackgroundTasks?.length
      || tp.pullRequests?.some(link => link.watch != null)) occupe = true;
    if (!isListed(tp)) continue; // sous-agents : identifiant « …%3A… » jusqu’à 129 caractères, jamais affiché
    if (!validId(id)) { incomplet = true; continue; }

    const dossier = projById.get(projectId)?.dossier || '';
    if (!dossier) incomplet = true; // Garder les attentes même si le rattachement est inconnu.
    const run = latest.get(id);
    const settled = tp.settledOverride == null ? !!tp.settledAt
      : tp.settledOverride === 'settled' || tp.settledOverride === true;
    const snoozed = isSnoozed(tp, now, pending, needsApproval, run);
    items.push({
      threadId: id,
      projectId,
      dossier,
      title: String(tp.title || 'Sans titre'),
      status: run?.status || 'idle',
      latestRunId: run?.run_id || '',
      providerInstanceId: String(tp.providerInstanceId || tp.modelSelection?.instanceId || ''),
      model: String(tp.modelSelection?.model || ''),
      waitingForInput,
      needsApproval,
      needsAnswer,
      settled,
      snoozed,
      snoozedUntil: snoozed && tp.snoozedUntil ? String(tp.snoozedUntil) : null,
      createdAt: String(tp.createdAt || ''),
      updatedAt: String(tp.updatedAt || tp.createdAt || ''),
    });
  }
  return { projs: [...projById.values()], items, occupe: occupe || incomplet || hasWork(db, runs, turns), incomplet };
}

function sameFolder(actual, expected) {
  if (typeof actual !== 'string' || !path.isAbsolute(actual)) return false;
  function normalize(folder) {
    const full = path.resolve(folder).replace(/[\\/]+$/, '');
    return process.platform === 'win32' ? full.toLowerCase() : full;
  }
  return normalize(actual) === normalize(expected);
}

function matches(value, identity) {
  return value && typeof value === 'object' && !Array.isArray(value)
    && ['threadId', 'projectId', 'environmentId'].every(k => value[k] == null || value[k] === identity[k])
    && (value.sourceThreadId == null || value.sourceThreadId === identity.threadId)
    && (value.workspaceRoot == null || sameFolder(value.workspaceRoot, identity.dossier));
}

// Un tour peut avoir été repris après une interruption. T3 relie la tentative
// au nœud racine de l'item, pas simplement au dernier essai du tour.
function attemptFilter(db, turns) {
  if (!turns.has('node_id')) return '';
  const attempts = columns(db, 'orchestration_v2_projection_run_attempts');
  if (!has(attempts, 'run_id', 'root_node_id', 'attempt_ordinal', 'status')) return '';
  const nodes = columns(db, 'orchestration_v2_projection_nodes');
  const root = has(nodes, 'node_id', 'root_node_id')
    ? 'COALESCE((SELECT root_node_id FROM orchestration_v2_projection_nodes WHERE node_id = i.node_id), i.node_id)'
    : 'i.node_id';
  return `AND COALESCE((
    SELECT a.status FROM orchestration_v2_projection_run_attempts a
    WHERE a.run_id = i.run_id AND a.root_node_id = ${root}
    ORDER BY a.attempt_ordinal DESC LIMIT 1
  ), 'completed') = 'completed'`;
}

function lastResponse(db, identity) {
  const { threadId, projectId, environmentId, dossier, runId = '' } = identity || {};
  if (![threadId, projectId, environmentId].every(validId) || (runId !== '' && !tourT3(runId, threadId))
    || typeof dossier !== 'string' || !path.isAbsolute(dossier)) return { code: 'mismatch' };

  const threads = columns(db, 'orchestration_v2_projection_threads');
  const projects = columns(db, 'projection_projects');
  if (!has(threads, 'thread_id', 'project_id', 'deleted_at')
    || !has(projects, 'project_id', 'workspace_root', 'deleted_at')) return { code: 'unsupported' };

  // Le serveur vérifie l'environnement local avant et après la lecture. Revérifier
  // ici le rattachement exact avant d'accéder au moindre élément de conversation.
  const owners = db.prepare(`SELECT t.project_id, p.workspace_root,
      ${threads.has('payload_json') ? 't.payload_json' : 'NULL'} AS payload_json
    FROM orchestration_v2_projection_threads t
    JOIN projection_projects p ON p.project_id = t.project_id
    WHERE t.thread_id = ? AND t.deleted_at IS NULL AND p.deleted_at IS NULL LIMIT 2`).all(threadId);
  if (owners.length !== 1 || owners[0].project_id !== projectId || !sameFolder(owners[0].workspace_root, dossier)) {
    return { code: 'mismatch' };
  }

  if (!threads.has('payload_json')) return { code: 'unsupported' };
  const thread = JSON.parse(owners[0].payload_json);
  if (!matches(thread, identity) || (thread.id != null && thread.id !== threadId) || thread.deletedAt) {
    return { code: 'mismatch' };
  }

  const runs = columns(db, 'orchestration_v2_projection_runs');
  const turns = columns(db, 'orchestration_v2_projection_turn_items');
  if (!has(runs, 'thread_id', 'run_id', 'status')
    || !has(turns, 'thread_id', 'run_id', 'type', 'status', 'ordinal', 'payload_json')) return { code: 'unsupported' };

  // Le tri ne transporte que les identifiants. Lire un seul candidat à la fois,
  // sans faire remonter les pièces jointes ni un texte au-delà de la limite.
  const itemKey = turns.has('turn_item_id') ? 'turn_item_id' : 'rowid';
  const candidates = db.prepare(`SELECT i.${itemKey} AS item_id, i.run_id
    FROM orchestration_v2_projection_turn_items i
    JOIN orchestration_v2_projection_runs r ON r.run_id = i.run_id AND r.thread_id = i.thread_id
    WHERE i.thread_id = ? ${runId ? 'AND i.run_id = ?' : ''}
      AND i.type = 'assistant_message' AND i.status = 'completed' AND r.status = 'completed'
      ${turns.has('parent_item_id') ? 'AND i.parent_item_id IS NULL' : ''}
      ${attemptFilter(db, turns)}
    ORDER BY i.ordinal DESC, i.${itemKey} DESC`);
  const key = `i.thread_id = ? AND i.run_id = ? AND i.${itemKey} = ?`;
  const details = db.prepare(`SELECT
      ${runs.has('payload_json') ? "json_remove(r.payload_json, '$.output', '$.outputSchema')" : "'{}'"} AS run_json,
      json_remove(i.payload_json, '$.text', '$.attachments') AS item_json
    FROM orchestration_v2_projection_turn_items i
    JOIN orchestration_v2_projection_runs r ON r.run_id = i.run_id AND r.thread_id = i.thread_id
    WHERE ${key} LIMIT 2`);
  // Mesurer le texte décodé en octets, même en présence d'un caractère NUL.
  const content = db.prepare(`SELECT CASE WHEN length(body) <= ? THEN body END AS body
    FROM (SELECT CAST(json_extract(i.payload_json, '$.text') AS BLOB) AS body
      FROM orchestration_v2_projection_turn_items i
      WHERE ${key} AND json_type(i.payload_json, '$.text') = 'text')`);

  for (const row of candidates.iterate(...(runId ? [threadId, runId] : [threadId]))) {
    const id = row.run_id;
    if (!tourT3(id, threadId) || id === thread.activeRunId) continue;
    const rows = details.all(threadId, id, row.item_id);
    if (rows.length !== 1) return { code: 'mismatch' };
    const { run_json, item_json } = rows[0];
    const run = JSON.parse(run_json);
    const item = JSON.parse(item_json);
    if (!matches(run, identity) || !matches(item, identity)
      || (run.id != null && run.id !== id) || (run.runId != null && run.runId !== id)
      || (item.runId != null && item.runId !== id)
      || (turns.has('turn_item_id') && item.id != null && item.id !== row.item_id)) return { code: 'mismatch' };

    if ((run.status != null && run.status !== 'completed') || run.delegatedCompletion?.delivery
      || (item.type != null && item.type !== 'assistant_message') || (item.role != null && item.role !== 'assistant')
      || (item.status != null && item.status !== 'completed') || (item.visibility != null && item.visibility !== 'local')
      || (item.phase != null && item.phase !== 'final_answer') || item.delivery === 'async'
      || item.parentItemId || item.streaming || item.isStreaming || item.isFinal === false
      || item.textOmitted || item.partial || item.truncated || item.textTruncated) continue;
    const result = content.get(MAX_BYTES, threadId, id, row.item_id);
    if (!result) continue;
    if (result.body == null) return { code: 'too_large' };
    const texte = Buffer.from(result.body).toString('utf8');
    if (!texte.trim()) continue;
    return { code: 'ok', texte, runId: id, titre: String(thread.title || 'Sans titre') };
  }
  return { code: 'none' };
}
