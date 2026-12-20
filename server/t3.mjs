/**
 * Pont serveur NEXUS <-> T3 Code.
 * Pilote T3 par sa ligne de commande avec validation stricte des entrées,
 * timeout, dégradation gracieuse si T3 est arrêté, et injection du contexte projet NEXUS.
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { getConfiguredPort } from './config.mjs';
import { buildProjectContext, buildProjectToolsBlock } from './project-context.mjs';
import { t3Config, t3Env, t3Program } from './t3-config.mjs';
import { sonderT3, t3GardienEtat } from './t3-gardien.mjs';
import { nouveauFilPath } from './t3-relais.mjs';
import { EFFORT_ORDER, clampEffort, findModel } from '../public/js/models.mjs';

const VALID_PROVIDERS = new Set(['claudeAgent', 'antigravity']);
const T3_ID_RE = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,119}$/;
const MODEL_SLUG_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,60}$/;
// Lecture directe dans statev2.sqlite (en lecture seule, ~1 ms, aucun sous-processus ni session MCP créée).
// Si un futur T3 change ce format, repli automatique sur `t3 thread list` (gardé 25 s, au plus 2 en parallèle).
const CACHE_TTL_MS = 25000;
const SQLITE_CACHE_TTL_MS = 4000;
const EMPTY_TTL_MS = 3 * 60 * 1000;
const PARALLEL = 2;
const RUNNING = new Set(['queued', 'pending', 'preparing', 'starting', 'running', 'working', 'streaming', 'waiting']);
const FAILED = new Set(['failed', 'error']);

let customRunnerForTests = null;
let customPingForTests = null;
let customProjectsForTests = null;
let threadsCache = { at: 0, key: '', ttl: CACHE_TTL_MS, value: null };
let threadsPending = null;
const emptyProjects = new Map(); // projet sans fil T3 -> date de la dernière lecture

export function setT3TestHooks({ runner = null, ping = null, projets = null } = {}) {
  customProjectsForTests = projets;
  customRunnerForTests = runner;
  customPingForTests = ping;
  invalidateT3Cache();
}

export function invalidateT3Cache() {
  threadsCache = { at: 0, key: '', ttl: CACHE_TTL_MS, value: null };
  threadsPending = null;
  emptyProjects.clear();
}

function badRequest(message, statusCode = 400) {
  return Object.assign(new Error(message), { statusCode });
}

export function isT3Configured() {
  if (customRunnerForTests) return true;
  const { actif, home } = t3Config();
  return Boolean(actif && (t3Program() || (home && fs.existsSync(path.join(home, 'userdata', 'statev2.sqlite')))));
}

export function t3PageUrl() {
  return t3Config().page;
}

export function t3ServerUrl() {
  return t3Config().serveur;
}

export function assertSafeT3Id(raw) {
  const id = String(raw || '').trim();
  if (!T3_ID_RE.test(id)) {
    throw badRequest('Identifiant de fil T3 invalide.');
  }
  return id;
}

export function assertSafeProvider(raw) {
  const provider = String(raw || 'claudeAgent').trim();
  if (!VALID_PROVIDERS.has(provider)) {
    throw badRequest(`Fournisseur T3 non autorisé : ${provider}`);
  }
  return provider;
}

export function assertSafeModel(raw) {
  const model = String(raw || '').trim();
  if (!model) return '';
  if (!MODEL_SLUG_RE.test(model)) {
    throw badRequest('Nom de modèle T3 invalide.');
  }
  return model;
}

export function assertSafeEffort(raw) {
  const effort = String(raw || '').trim();
  if (!effort) return '';
  if (!EFFORT_ORDER.includes(effort)) {
    throw badRequest('Niveau d’effort T3 invalide.');
  }
  return effort;
}

export function assertLocalT3Project(projet) {
  if (!projet || typeof projet !== 'object') {
    throw badRequest('Projet introuvable.', 404);
  }
  if (projet.nodeId && projet.nodeId !== 'local') {
    throw badRequest(`« ${projet.name || projet.id} » est sur un autre PC (SSH) : l’Atelier T3 ne travaille que sur les dossiers locaux.`);
  }
  if (!String(projet.path || '').trim()) {
    throw badRequest('Chemin du projet manquant.');
  }
  return projet;
}

/** Projet réglé « édition : aucune » : T3 ne garantit pas la lecture seule, NEXUS n'y lance donc pas de fil. */
function assertEditable(projet) {
  if (projet.editPolicy === 'none') {
    throw badRequest(`Le projet « ${projet.name} » est réglé « édition : aucune » : pas de fil T3 dans ce projet (T3 pourrait modifier ses fichiers). Change ce réglage dans sa fiche si tu le veux.`, 403);
  }
}

function resolveCliCommand(args) {
  const program = t3Program();
  if (!program) throw badRequest('T3 Code n’est pas installé ou pas réglé dans NEXUS.', 503);
  return { bin: program.bin, argv: [...program.prefix, ...args] };
}

/** Ce que T3 reproche, sans la pile d'appels qui suit (elle noyait la cause : « already exists » n'était plus vu). */
export function t3ErrorText(raw) {
  const lines = String(raw || '').split(/\r?\n/).filter((l) => l.trim() && !/^\s+at /.test(l));
  return lines.join(' ').replace(/^\[[\d:.]+\]\s*ERROR\s*(\(#\d+\))?:?\s*/, '').trim().slice(0, 400);
}

function runT3(args, { input = '', timeoutMs = 15000 } = {}) {
  if (customRunnerForTests) {
    return Promise.resolve(customRunnerForTests(args, input));
  }
  const { bin, argv } = resolveCliCommand(args);
  return new Promise((resolve, reject) => {
    const p = spawn(bin, argv, { windowsHide: true, env: t3Env() });
    p.stdout.setEncoding('utf8'); // un accent coupé entre deux morceaux ne doit pas être abîmé
    p.stderr.setEncoding('utf8');
    p.stdin.on('error', () => {}); // T3 a refusé avant d'avoir tout lu : l'erreur utile vient de son code de sortie
    let stdout = '';
    let stderr = '';
    let settled = false;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      try { p.kill(); } catch {}
      reject(Object.assign(new Error(`T3 n’a pas répondu dans le délai imparti (${Math.round(timeoutMs / 1000)} s).`), { statusCode: 504 }));
    }, timeoutMs);

    p.stdout.on('data', (d) => { stdout += d; });
    p.stderr.on('data', (d) => { stderr += d; });
    p.on('error', (err) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      reject(Object.assign(new Error(`Impossible de lancer T3 : ${err.message}`), { statusCode: 503 }));
    });
    p.on('close', (code) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (code === 0) resolve(stdout);
      else reject(Object.assign(new Error(`T3 : ${t3ErrorText(stderr || stdout) || `code ${code}`}`), { statusCode: 502 }));
    });
    p.stdin.end(input);
  });
}

/** T3 est-il vraiment prêt ? Un 503 (il démarre) ou un 502 (relais sans T3) ne compte pas. */
async function serverReady() {
  if (customPingForTests) return Boolean(await customPingForTests(t3ServerUrl()));
  const guard = t3GardienEtat();
  if (guard.actif) return guard.etat === 'pret';
  return (await sonderT3()) === 'pret';
}

function readEnvironmentId() {
  const { home } = t3Config();
  if (!home) return '';
  try {
    return fs.readFileSync(path.join(home, 'userdata', 'environment-id'), 'utf8').trim();
  } catch {
    return '';
  }
}

function readConfiguredProviders() {
  const out = [{ id: 'claudeAgent', label: 'Claude Code', agent: 'claude' }];
  try {
    const { home } = t3Config();
    if (home) {
      const raw = fs.readFileSync(path.join(home, 'userdata', 'settings.json'), 'utf8');
      const cfg = JSON.parse(raw);
      if (cfg?.providerInstances?.antigravity?.enabled !== false && cfg?.providerInstances?.antigravity) {
        out.push({ id: 'antigravity', label: 'Antigravity (Gemini)', agent: 'agy' });
      }
    }
  } catch {
    // Claude Code seul par défaut
  }
  return out;
}

export const lien = (id) => {
  const safeId = assertSafeT3Id(id);
  const envId = readEnvironmentId();
  return envId ? `${t3PageUrl()}/${envId}/${encodeURIComponent(safeId)}` : `${t3PageUrl()}/`;
};

export async function etat() {
  const configure = isT3Configured();
  const garde = t3GardienEtat();
  if (!configure) {
    return { configure: false, disponible: false, serveurOk: false, relaisOk: false, url: t3PageUrl(), environmentId: '', providers: readConfiguredProviders(), garde };
  }
  const serveurOk = await serverReady();
  const relaisOk = customPingForTests ? Boolean(await customPingForTests(t3PageUrl())) : garde.actif && Boolean(garde.relais);
  return {
    configure: true,
    disponible: serveurOk && relaisOk,
    serveurOk,
    relaisOk,
    url: t3PageUrl(),
    environmentId: readEnvironmentId(),
    providers: readConfiguredProviders(),
    garde,
  };
}

/* ---------- Quel projet NEXUS est affiché dans T3 ? ---------- */

const normPath = (p) => {
  const full = path.resolve(String(p || '')).replace(/[\\/]+$/, '');
  return process.platform === 'win32' ? full.toLowerCase() : full;
};

/** Projet NEXUS local le plus précis contenant ce dossier, ou null. */
export function projetPourDossier(projects, dossier) {
  if (!dossier) return null;
  const target = normPath(dossier);
  return (projects || [])
    .filter((p) => (!p.nodeId || p.nodeId === 'local') && p.path)
    .filter((p) => { const root = normPath(p.path); return target === root || target.startsWith(root + path.sep); })
    .sort((a, b) => normPath(b.path).length - normPath(a.path).length)[0] || null;
}

/**
 * Projets connus de T3 : [{ id, titre, dossier }]. T3 n'a pas de commande pour les lister : sa base est lue en LECTURE
 * SEULE. Si une version de T3 change cette table, la liste est vide et la page le dit (rien d'autre ne casse).
 */
async function t3Projects() {
  if (customProjectsForTests) return customProjectsForTests;
  let db;
  try {
    const { DatabaseSync } = await import('node:sqlite');
    db = new DatabaseSync(path.join(t3Config().home, 'userdata', 'statev2.sqlite'), { readOnly: true, timeout: 1000 });
    return db.prepare('SELECT project_id AS id, title AS titre, workspace_root AS dossier FROM projection_projects WHERE deleted_at IS NULL').all().map((r) => ({ ...r }));
  } catch {
    return [];
  } finally {
    try { db?.close(); } catch { /* déjà fermée */ }
  }
}

/**
 * Lit tous les fils de T3 directement dans statev2.sqlite en LECTURE SEULE (~1 ms), sans lancer t3.exe ni créer
 * de session MCP dans auth_sessions. Renvoie null si la base est absente ou si son schéma a changé (repli CLI).
 */
export async function readThreadsFromSqlite(dbPath = path.join(t3Config().home, 'userdata', 'statev2.sqlite'), now = Date.now()) {
  if (!dbPath || !fs.existsSync(dbPath)) return null;
  let db;
  try {
    const { DatabaseSync } = await import('node:sqlite');
    db = new DatabaseSync(dbPath, { readOnly: true, timeout: 1000 });
    const projs = db.prepare('SELECT project_id AS id, title AS titre, workspace_root AS dossier FROM projection_projects WHERE deleted_at IS NULL').all();
    const tRows = db.prepare('SELECT thread_id, project_id, payload_json FROM orchestration_v2_projection_threads WHERE deleted_at IS NULL AND archived_at IS NULL').all();
    const rRows = db.prepare(`
      SELECT r.thread_id, r.run_id, r.status
      FROM orchestration_v2_projection_runs r
      INNER JOIN (
        SELECT thread_id, MAX(ordinal) AS max_ord
        FROM orchestration_v2_projection_runs
        GROUP BY thread_id
      ) m ON r.thread_id = m.thread_id AND r.ordinal = m.max_ord
    `).all();
    // Selon la version de T3, le type d'attente peut exister seulement dans
    // les demandes en cours. Ne lire ni leur contenu ni les réponses.
    const waiting = new Map();
    try {
      const typed = db.prepare('PRAGMA table_info(orchestration_v2_projection_runtime_requests)').all()
        .some((column) => column.name === 'kind');
      const sql = typed
        ? "SELECT DISTINCT thread_id, kind FROM orchestration_v2_projection_runtime_requests WHERE status = 'pending' AND resolved_at IS NULL"
        : "SELECT DISTINCT thread_id, NULL AS kind FROM orchestration_v2_projection_runtime_requests WHERE status = 'pending' AND resolved_at IS NULL";
      for (const r of db.prepare(sql).all()) {
        const id = String(r.thread_id || '');
        const kinds = waiting.get(id) || new Set();
        kinds.add(r.kind);
        waiting.set(id, kinds);
      }
    } catch { /* table facultative */ }

    const projById = new Map(projs.map((p) => [String(p.id), { id: String(p.id), titre: String(p.titre || ''), dossier: String(p.dossier || '') }]));
    const latestRun = new Map(rRows.map((r) => [String(r.thread_id), { runId: String(r.run_id || ''), status: String(r.status || 'idle') }]));

    const items = [];
    for (const row of tRows) {
      const tp = JSON.parse(row.payload_json || '{}');
      if (tp.deletedAt || tp.archivedAt) continue;
      // Les sous-tâches déléguées ont un parentThreadId : comme `t3 thread list`, seuls les fils principaux comptent.
      if (tp.lineage?.parentThreadId) continue;
      const id = String(tp.id || row.thread_id || '');
      const projectId = String(tp.projectId || row.project_id || '');
      const pInfo = projById.get(projectId);
      const run = latestRun.get(id);
      const settled = tp.settledOverride !== null && tp.settledOverride !== undefined
        ? Boolean(tp.settledOverride)
        : Boolean(tp.settledAt);
      const snoozedUntil = tp.snoozedUntil ? String(tp.snoozedUntil) : null;
      const snoozedUntilMs = snoozedUntil ? new Date(snoozedUntil).getTime() : NaN;
      const snoozed = Boolean(tp.snoozedAt) && (!snoozedUntil || (Number.isFinite(snoozedUntilMs) && snoozedUntilMs > now));
      const pending = waiting.get(id);
      const needsApproval = Number(tp.pendingApprovalCount) > 0 || !!pending?.has('command') || !!pending?.has('file_change');
      const needsAnswer = Number(tp.pendingUserInputCount) > 0 || !!pending?.has('user_input');
      const waitingForInput = !!pending || needsApproval || needsAnswer;
      items.push({
        threadId: id,
        projectId,
        dossier: pInfo?.dossier || '',
        title: String(tp.title || 'Sans titre'),
        status: run?.status || 'idle',
        latestRunId: run?.runId || '',
        providerInstanceId: String(tp.providerInstanceId || tp.modelSelection?.instanceId || ''),
        model: String(tp.modelSelection?.model || ''),
        waitingForInput,
        needsApproval,
        needsAnswer,
        settled,
        snoozed,
        snoozedUntil: snoozed ? snoozedUntil : null,
        createdAt: String(tp.createdAt || ''),
        updatedAt: String(tp.updatedAt || tp.createdAt || ''),
      });
    }
    return { projs: [...projById.values()], items };
  } catch {
    return null;
  } finally {
    try { db?.close(); } catch { /* déjà fermée */ }
  }
}

/**
 * Projet NEXUS du fil ou du brouillon affiché dans T3 (dit par le pont du relais).
 * { connu, projetId, nom, titre } ; connu = false : T3 n'affiche aucun projet (réglages, accueil), ou on ne sait pas.
 */
export async function projetAffiche({ fil = '', projetT3 = '' } = {}, projects = []) {
  let t3Id = projetT3 ? assertSafeT3Id(projetT3) : '';
  if (!t3Id && fil) {
    const id = assertSafeT3Id(fil);
    const known = threadsCache.value?.fils.find((f) => f.id === id);
    if (known) return { connu: true, projetId: known.projetId, nom: known.projetNom, titre: known.titre };
    if (!customRunnerForTests) {
      const sql = await readThreadsFromSqlite();
      const hit = sql?.items.find((x) => x.threadId === id);
      if (hit?.projectId) t3Id = hit.projectId;
    }
    if (!t3Id) {
      const shown = JSON.parse(await runT3(['thread', 'show', id, '--messages', '1', '--json']));
      t3Id = String(shown.thread?.projectId || '');
    }
  }
  if (!t3Id) return { connu: false, projetId: '', nom: '', titre: '' };
  const found = (await t3Projects()).find((p) => p.id === t3Id);
  if (!found) return { connu: false, projetId: '', nom: '', titre: '' };
  const projet = projetPourDossier(projects, found.dossier);
  if (projet) emptyProjects.delete(projet.id); // l'utilisateur y est : ses nouveaux fils doivent être vus tout de suite
  return { connu: true, projetId: projet?.id || '', nom: projet?.name || found.titre, titre: '', dossier: found.dossier };
}

export async function connexion() {
  const raw = await runT3(['auth', 'pairing', 'create', '--ttl', '2m', '--label', 'NEXUS', '--json']);
  const r = JSON.parse(raw);
  const token = r.credential || r.token || r.code;
  if (!token) throw Object.assign(new Error('T3 n’a renvoyé aucun jeton de connexion.'), { statusCode: 502 });
  return { url: `${t3PageUrl()}/pair#token=${encodeURIComponent(token)}`, cles: Object.keys(r) };
}

function normalizeThread(f, projet) {
  const id = String(f.threadId || f.id || '');
  const statut = String(f.status || 'idle');
  return {
    id,
    titre: String(f.title || 'Sans titre'),
    statut,
    modele: String(f.model || ''),
    provider: String(f.providerInstanceId || f.provider || f.providerId || ''),
    runId: String(f.latestRunId || ''),
    attend: Boolean(f.waitingForInput),
    accord: !!f.needsApproval,
    question: !!f.needsAnswer,
    enCours: RUNNING.has(statut) && !f.waitingForInput,
    echec: FAILED.has(statut),
    range: Boolean(f.settled || f.snoozed),
    // 1.21.0 : « Clos » (settled) caché de l'accueil ; « Reportés » (snoozed) dans leur propre sous-section.
    clos: Boolean(f.settled),
    reporte: Boolean(f.snoozed) && !f.settled,
    reveil: f.snoozed && f.snoozedUntil ? String(f.snoozedUntil) : '',
    maj: String(f.updatedAt || f.lastActivityAt || f.createdAt || ''),
    projetId: projet?.id || '',
    projetNom: projet?.name || '',
    page: id && T3_ID_RE.test(id) ? lien(id) : t3PageUrl(),
  };
}

export async function fils(projet) {
  assertLocalT3Project(projet);
  if (!customRunnerForTests) {
    const sql = await readThreadsFromSqlite();
    if (sql) {
      const root = normPath(projet.path);
      return sql.items
        .filter((item) => item.dossier && normPath(item.dossier) === root)
        .sort((a, b) => String(b.updatedAt).localeCompare(String(a.updatedAt)))
        .map((f) => normalizeThread(f, projet));
    }
  }
  let raw;
  try {
    raw = await runT3(['thread', 'list', '--project', projet.path, '--json']);
  } catch (err) {
    // Projet jamais ouvert dans T3 : il n'a simplement pas de fil.
    if (/No T3 Code project matches/i.test(err.message)) return [];
    throw err;
  }
  const list = JSON.parse(raw);
  return (Array.isArray(list) ? list : []).map((f) => normalizeThread(f, projet));
}

/**
 * Agrège les fils T3 de tous les projets locaux de NEXUS (utilisé par l'Accueil et les badges).
 * Ne lève jamais d'erreur si T3 est arrêté ou non configuré.
 */
export async function tousLesFils(projects = [], { force = false } = {}) {
  if (!isT3Configured()) {
    return { disponible: false, fils: [], enAttente: 0, enCours: 0 };
  }
  const locals = (Array.isArray(projects) ? projects : []).filter((p) => (!p.nodeId || p.nodeId === 'local') && p.path);
  const key = locals.map((p) => `${p.id}:${p.path}`).join('|');
  if (!force && threadsCache.value && threadsCache.key === key && Date.now() - threadsCache.at < (threadsCache.ttl || CACHE_TTL_MS)) {
    return threadsCache.value;
  }
  // Plusieurs écrans demandent en même temps (accueil, veille) : une seule lecture pour tous.
  if (threadsPending?.key === key) return threadsPending.promise;
  const promise = readAllThreads(locals, key, force);
  const pending = { key, promise };
  threadsPending = pending;
  try { return await promise; } finally { if (threadsPending === pending) threadsPending = null; }
}

async function readAllThreads(locals, key, force) {
  if (!await serverReady()) {
    const offline = { disponible: false, fils: [], enAttente: 0, enCours: 0 };
    threadsCache = { at: Date.now(), key, ttl: SQLITE_CACHE_TTL_MS, value: offline };
    return offline;
  }

  // Voie rapide : lecture directe de statev2.sqlite en lecture seule (aucun t3.exe lancé, aucune écriture SQLite).
  if (!customRunnerForTests) {
    const sql = await readThreadsFromSqlite();
    if (sql) {
      const byRoot = new Map(locals.map((p) => [normPath(p.path), p]));
      const merged = [];
      const seen = new Set();
      for (const item of sql.items) {
        if (!item.threadId || seen.has(item.threadId)) continue;
        const proj = item.dossier ? (byRoot.get(normPath(item.dossier)) || projetPourDossier(locals, item.dossier)) : null;
        if (!proj) continue;
        seen.add(item.threadId);
        merged.push(normalizeThread(item, proj));
      }
      merged.sort((a, b) => Number(b.attend) - Number(a.attend) || Number(b.enCours) - Number(a.enCours) || String(b.maj).localeCompare(String(a.maj)));
      const summary = {
        disponible: true,
        fils: merged,
        enAttente: merged.filter((x) => x.attend).length,
        enCours: merged.filter((x) => x.enCours).length,
      };
      threadsCache = { at: Date.now(), key, ttl: SQLITE_CACHE_TTL_MS, value: summary };
      return summary;
    }
  }

  const now = Date.now();
  const wanted = locals.filter((p) => force || !(now - (emptyProjects.get(p.id) || 0) < EMPTY_TTL_MS));
  const results = [];
  for (let i = 0; i < wanted.length; i += PARALLEL) {
    results.push(...await Promise.all(wanted.slice(i, i + PARALLEL).map(async (p) => {
      const list = await fils(p).catch(() => null);
      if (list && !list.length) emptyProjects.set(p.id, Date.now());
      else emptyProjects.delete(p.id);
      return list || [];
    })));
  }
  const seen = new Set();
  const merged = [];
  for (const group of results) {
    for (const item of group) {
      if (!item.id || seen.has(item.id)) continue;
      seen.add(item.id);
      merged.push(item);
    }
  }
  merged.sort((a, b) => Number(b.attend) - Number(a.attend) || Number(b.enCours) - Number(a.enCours) || String(b.maj).localeCompare(String(a.maj)));

  const summary = {
    disponible: true,
    fils: merged,
    enAttente: merged.filter((x) => x.attend).length,
    enCours: merged.filter((x) => x.enCours).length,
  };
  threadsCache = { at: Date.now(), key, ttl: CACHE_TTL_MS, value: summary };
  return summary;
}

export async function lire(id) {
  const safeId = assertSafeT3Id(id);
  const r = JSON.parse(await runT3(['thread', 'show', safeId, '--json']));
  return { statut: r.thread?.status || 'unknown', messages: r.messages || [], page: lien(safeId) };
}

/** Ajoute le projet à T3 s'il n'y est pas. Une autre erreur que « il existe déjà » est rendue telle quelle. */
async function ajouterProjet(projet) {
  try {
    await runT3(['project', 'add', projet.path, '--title', projet.name]);
  } catch (err) {
    if (!/already exists/i.test(err.message)) throw err;
  }
}

const RUNTIME_MODES = ['approval-required', 'auto-accept-edits', 'full-access'];

/**
 * Mode d'accord d'un nouveau fil, tel que réglé dans T3 (celui du projet d'abord). '' : T3 applique son défaut.
 * Réglages illisibles : « approval-required », le plus prudent.
 */
export function modeAccord(home, projetT3) {
  try {
    const s = JSON.parse(fs.readFileSync(path.join(home, 'userdata', 'settings.json'), 'utf8'));
    const own = Object.entries(s.projectSettingsOverrides || {}).find(([k]) => projetT3 && k.includes(projetT3));
    const mode = own?.[1]?.defaultRuntimeMode || s.defaultRuntimeMode || '';
    return !mode || RUNTIME_MODES.includes(mode) ? mode : 'approval-required';
  } catch { return 'approval-required'; }
}

/** Prépare l'ouverture d'un projet dans T3 : son dernier fil encore ouvert, et de quoi y commencer un nouveau fil. */
export async function ouvrirProjet(projet) {
  assertLocalT3Project(projet);
  assertEditable(projet);
  const own = (list) => list.find((p) => normPath(p.dossier) === normPath(projet.path));
  let found = own(await t3Projects());
  if (!found) {
    await ajouterProjet(projet);
    found = own(await t3Projects());
  }
  const list = await fils(projet).catch(() => []);
  const last = list.filter((f) => !f.range)[0] || null;
  emptyProjects.delete(projet.id);
  const environnement = readEnvironmentId();
  // Projet sans fil ouvert : page du relais qui prépare un nouveau fil dans CE projet (l'accueil de T3 en choisirait un autre).
  const nouveau = found && environnement ? nouveauFilPath({ projetT3: found.id, environnement, dossier: found.dossier, mode: modeAccord(t3Config().home, found.id) }) : '';
  return {
    projetId: projet.id,
    projetT3: found?.id || '',
    environnement,
    nouveau,
    fils: list,
    dernier: last,
    page: last?.page || t3PageUrl(),
  };
}

export async function discuter(projet, inputOrText, legacyModel) {
  assertLocalT3Project(projet);
  assertEditable(projet);
  const opts = typeof inputOrText === 'object' && inputOrText !== null
    ? inputOrText
    : { texte: inputOrText, modele: legacyModel };

  const texte = String(opts.texte || '').trim();
  if (!texte) throw badRequest('Écris ta demande avant de lancer le fil.');
  if (texte.length > 60000) throw badRequest('Demande trop longue (60 000 caractères maximum).');

  const provider = assertSafeProvider(opts.provider || 'claudeAgent');
  const rawModel = assertSafeModel(opts.modele || '');
  const effort = assertSafeEffort(opts.effort || '');
  const avecContexte = opts.avecContexte !== false;

  // Résout modèle + effort proprement pour Claude et Antigravity.
  let modelArg = rawModel;
  let optionArgs = [];
  if (provider === 'claudeAgent') {
    if (!modelArg) modelArg = 'claude-sonnet-5-5';
    if (effort) optionArgs = ['--option', `effort=${effort}`];
  } else if (provider === 'antigravity' && modelArg) {
    // T3 attend le modèle seul et l’effort à part. Les noms propres à T3 restent inchangés.
    const model = findModel('agy', modelArg);
    if (model) {
      modelArg = model.id;
      if (!model.noEffort) optionArgs = ['--option', `thought_level=${clampEffort(model, effort || 'medium')}`];
    }
  }

  let prompt = texte;
  if (avecContexte) {
    const ctx = await buildProjectContext(projet, { objective: texte });
    const port = getConfiguredPort();
    const outilPath = process.env.NEXUS_OUTIL || path.resolve(import.meta.dirname, '..', 'outils', 'nexus.mjs');
    const outils = buildProjectToolsBlock(projet.id, {
      port,
      outilPath,
      author: `${provider === 'antigravity' ? 'Gemini' : 'Claude'} (T3)`,
    });
    prompt = [ctx.header, outils, texte].filter(Boolean).join('\n\n');
  }

  await ajouterProjet(projet);

  const title = texte.split(/\r?\n/)[0].trim().slice(0, 64) || projet.name;
  const startArgs = ['thread', 'start', projet.path, '-', '--title', title, '--generate-title', '--provider', provider];
  if (modelArg) startArgs.push('--model', modelArg, ...optionArgs);
  startArgs.push('--json');

  const r = JSON.parse(await runT3(startArgs, { input: prompt, timeoutMs: 30000 }));
  invalidateT3Cache();
  const id = assertSafeT3Id(r.threadId || r.id);
  return { id, page: lien(id), provider, modele: modelArg };
}

// Une seule demande Dot validée sur le PC. Pas de génération de titre, ni réponse
// à une permission T3. Les paramètres du moteur ne proviennent jamais du texte d'une IA.
export async function transmettreDot(projet, {provider, model, threadId, prompt, guard}) {
  assertLocalT3Project(projet);
  assertEditable(projet);
  if (!['claudeAgent', 'antigravity', 'codex'].includes(provider) || !assertSafeModel(model)
    || !prompt?.trim() || prompt.length > 20000 || typeof guard !== 'function') {
    throw badRequest('Demande de coordination invalide.');
  }
  const args = threadId
    ? ['thread', 'send', assertSafeT3Id(threadId), '-', '--json']
    : ['thread', 'start', projet.path, '-', '--title', 'Dot · ' + projet.name.slice(0, 60), '--provider', provider, '--model', model, '--json'];
  guard();
  try {
    const result = JSON.parse(await runT3(args, { input: prompt, timeoutMs: 30000 }));
    const id = assertSafeT3Id(result.threadId || result.thread?.id || result.id || threadId);
    if (threadId && id !== threadId) throw badRequest('Réponse T3 inattendue.');
    return { id, page: lien(id) };
  } finally { invalidateT3Cache(); }
}
