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
import { diagnosticT3, t3Config, t3Env, t3Program, verifierEcritureT3 } from './t3-config.mjs';
import { sonderT3, t3GardienEtat } from './t3-gardien.mjs';
import { nouveauFilPath } from './t3-relais.mjs';
import { lancerDansAtelier } from './t3-lancement.mjs';
import { tourT3 } from '../public/js/atelier-identifiants.mjs';
import { readThreadsFromSqlite, readLastResponseFromSqlite } from './t3-projections.mjs';
export { readThreadsFromSqlite };
import { EFFORT_ORDER, clampEffort, findModel } from '../public/js/models.mjs';

const VALID_PROVIDERS = new Set(['claudeAgent', 'antigravity']);
const ACCORD = 'approval-required';
const MODES_T3 = ['approval-required', 'auto-accept-edits', 'auto', 'full-access'];
const T3_ID_RE = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,119}$/;
const MODEL_SLUG_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,60}$/;
// Lecture directe dans statev2.sqlite (en lecture seule, ~1 ms, aucun sous-processus ni session MCP créée).
// Si un futur T3 change ce format, repli automatique sur `t3 thread list` (gardé 25 s, au plus 2 en parallèle).
const CACHE_TTL_MS = 25000;
const SQLITE_CACHE_TTL_MS = 4000;
const PARALLEL = 2;
const RUNNING = new Set(['queued', 'pending', 'preparing', 'starting', 'running', 'working', 'streaming', 'waiting']);
const FAILED = new Set(['failed', 'error']);

let customRunnerForTests = null;
let customPingForTests = null;
let customTransportForTests = null;
let customProjectsForTests = null;
let threadsCache = { at: 0, key: '', ttl: CACHE_TTL_MS, value: null };
let threadsPending = null;
const derniersReleves = new Map();
let generation = 0;

export function setT3TestHooks({ runner = null, ping = null, projets = null, transport = null } = {}) {
  customTransportForTests = transport || (runner ? async () => { throw Error('Transport T3 non simulé.'); } : null);
  customProjectsForTests = projets;
  customRunnerForTests = runner;
  customPingForTests = ping;
  derniersReleves.clear();
  invalidateT3Cache();
}

export function invalidateT3Cache() {
  threadsCache = { at: 0, key: '', ttl: CACHE_TTL_MS, value: null };
  threadsPending = null;
  generation++;
}

function badRequest(message, statusCode = 400) {
  return Object.assign(new Error(message), { statusCode });
}

export function isT3Configured() {
  if (customRunnerForTests) return true;
  const { actif, home, cli } = t3Config();
  return Boolean(actif && (t3Program() || (home && (cli || fs.existsSync(path.join(home, 'userdata', 'statev2.sqlite')) || fs.existsSync(path.join(home, 'runtime', 'versions'))))));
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
  const lines = String(raw || '').replace(/\x1b\[[0-9;]*m/g, '')
    .replace(/(bearer\s+|["']?(?:credential|token|password|api[-_]?key)["']?\s*[:=]\s*["']?)[^"'\s&,]+/gi, '$1[masqué]')
    .split(/\r?\n/).filter((l) => l.trim() && !/^\s+at /.test(l));
  return lines.join(' ').replace(/^\[[\d:.]+\]\s*ERROR\s*(\(#\d+\))?:?\s*/, '').trim().slice(0, 400);
}

function jsonT3(raw) {
  try { return JSON.parse(raw); }
  catch { throw badRequest('Réponse JSON de T3 illisible. Réessaie dans un instant.', 502); }
}

async function runT3(args, { input = '', timeoutMs = 15000 } = {}) {
  const lecture = args[0] === 'thread' && ['list', 'show'].includes(args[1]);
  if (!lecture) await verifierEcritureT3();
  if (customRunnerForTests) {
    const r = await customRunnerForTests(args, input);
    if (r?.code === 0 && typeof r.stdout === 'string') return r.stdout;
    return r;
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

    p.stdout.on('data', (d) => {
      if (settled) return;
      stdout += d;
      if (stdout.length > 16 * 1024 * 1024) {
        settled = true;
        clearTimeout(timer);
        try { p.kill(); } catch { /* déjà arrêté */ }
        reject(badRequest('Réponse de T3 trop volumineuse. Lecture interrompue sans utiliser de données partielles.', 502));
      }
    });
    p.stderr.on('data', (d) => { if (stderr.length < 65536) stderr += d; });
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
      else {
        const cause = args[0] === 'auth' ? 'Connexion refusée.' : t3ErrorText(stderr || (args[1] === 'show' ? '' : stdout));
        reject(badRequest(`T3 : ${cause || `code ${code}`}`, 502));
      }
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

function readEnvironmentId(home = t3Config().home) {
  if (!home) return '';
  try {
    const id = fs.readFileSync(path.join(home, 'userdata', 'environment-id'), 'utf8').trim();
    return T3_ID_RE.test(id) ? id : '';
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
  return envId ? `${t3PageUrl()}/${encodeURIComponent(envId)}/${encodeURIComponent(safeId)}` : `${t3PageUrl()}/`;
};

export async function etat() {
  const configure = isT3Configured();
  const garde = t3GardienEtat();
  const version = await diagnosticT3();
  if (!configure) {
    return { configure: false, disponible: false, serveurOk: false, relaisOk: false, url: t3PageUrl(), environmentId: '', providers: readConfiguredProviders(), garde, ...version };
  }
  const serveurOk = await serverReady().catch(() => false);
  let relaisOk = garde.actif && Boolean(garde.relais);
  if (customPingForTests) {
    try { relaisOk = Boolean(await customPingForTests(t3PageUrl())); }
    catch { relaisOk = false; }
  }
  return {
    configure: true,
    disponible: serveurOk && relaisOk && !version.lectureSeule,
    ...version,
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
async function t3Projects(fil = '') {
  if (customProjectsForTests) return customProjectsForTests;
  if (!t3Config().home) return [];
  let db;
  try {
    const { DatabaseSync } = await import('node:sqlite');
    db = new DatabaseSync(path.join(t3Config().home, 'userdata', 'statev2.sqlite'), { readOnly: true, timeout: 1000 });
    if (fil) {
      // Lire d’abord uniquement l’association du fil, avant de demander ses messages à la CLI.
      return db.prepare(`
        SELECT p.project_id AS id, p.workspace_root AS dossier
        FROM projection_projects p JOIN orchestration_v2_projection_threads f ON f.project_id = p.project_id
        WHERE f.thread_id = ? AND f.deleted_at IS NULL AND p.deleted_at IS NULL
      `).all(fil);
    }
    return db.prepare('SELECT project_id AS id, title AS titre, workspace_root AS dossier FROM projection_projects WHERE deleted_at IS NULL').all().map((r) => ({ ...r }));
  } catch {
    return [];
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
  const environnement = readEnvironmentId();
  if (fil) {
    const id = assertSafeT3Id(fil);
    const known = threadsCache.value?.fils.find((f) => f.id === id && !f.perime);
    if (known?.projetT3 && threadsCache.key === cleInventaire(projects) && Date.now() - threadsCache.at < threadsCache.ttl) {
      if (t3Id && t3Id !== known.projetT3) throw badRequest('Le fil et le projet T3 ne correspondent pas.', 409);
      return { connu: true, projetId: known.projetId, projetT3: known.projetT3, nom: known.projetNom, titre: known.titre };
    }
    let rattachement = '';
    if (!customRunnerForTests) {
      const correspondances = await t3Projects(id);
      if (correspondances.length === 1) rattachement = correspondances[0].id;
    }
    if (!rattachement) {
      const shown = jsonT3(await runT3(['thread', 'show', id, '--messages', '1', '--json']));
      const thread = shown?.thread;
      if ((thread?.threadId ?? thread?.id) !== id || (thread.environmentId && thread.environmentId !== environnement)) {
        throw badRequest('T3 n’a pas confirmé le fil demandé.', 409);
      }
      rattachement = String(thread.projectId || '');
    }
    if (t3Id && t3Id !== rattachement) throw badRequest('Le fil et le projet T3 ne correspondent pas.', 409);
    t3Id = rattachement;
  }
  if (!t3Id) return { connu: false, projetId: '', nom: '', titre: '' };
  const found = (await t3Projects()).find((p) => p.id === t3Id && (!p.environmentId || p.environmentId === environnement));
  if (!found) return { connu: false, projetId: '', nom: '', titre: '' };
  const projet = projetPourDossier(projects, found.dossier);
  if (projet) threadsCache.at = 0;
  return { connu: true, projetId: projet?.id || '', projetT3: t3Id, nom: projet?.name || found.titre, titre: '', dossier: found.dossier };
}

export async function connexion() {
  // T3 éteint, cette commande ouvrirait elle-même la base. Une version plus récente la transformerait sans sauvegarde.
  if (!await serverReady()) throw badRequest('T3 n’est pas encore prêt. Réessaie dans un instant.', 503);
  const raw = await runT3(['auth', 'pairing', 'create', '--ttl', '2m', '--label', 'NEXUS', '--json']);
  const r = jsonT3(raw);
  const token = r?.credential || r?.token || r?.code;
  if (typeof token !== 'string' || !token.trim()) throw badRequest('T3 n’a renvoyé aucun jeton de connexion.', 502);
  return { url: `${t3PageUrl()}/pair#token=${encodeURIComponent(token)}`, cles: Object.keys(r) };
}

function normalizeThread(f, projet) {
  const id = String(f.threadId || f.id || '');
  const statut = String(f.status || 'idle');
  const attend = Boolean(f.waitingForInput || f.needsApproval || f.needsAnswer);
  return {
    id,
    titre: String(f.title || 'Sans titre'),
    statut,
    modele: String(f.model || ''),
    provider: String(f.providerInstanceId || f.provider || f.providerId || ''),
    runId: String(f.latestRunId || ''),
    attend,
    accord: !!f.needsApproval,
    question: !!f.needsAnswer,
    enCours: RUNNING.has(statut) && !attend,
    echec: FAILED.has(statut),
    range: Boolean(f.settled || f.snoozed),
    // 1.21.0 : « Clos » (settled) caché de l'accueil ; « Reportés » (snoozed) dans leur propre sous-section.
    clos: Boolean(f.settled),
    reporte: Boolean(f.snoozed) && !f.settled,
    reveil: f.snoozed && f.snoozedUntil ? String(f.snoozedUntil) : '',
    maj: String(f.updatedAt || f.lastActivityAt || f.createdAt || ''),
    projetId: projet?.id || '',
    projetT3: String(f.projectId || ''),
    projetNom: projet?.name || '',
    page: id && T3_ID_RE.test(id) ? lien(id) : t3PageUrl(),
  };
}

async function filsCli(projet, environmentId, timeoutMs = 15000, projections = null) {
  let raw;
  try {
    raw = await runT3(['thread', 'list', '--project', projet.path, '--json'], { timeoutMs });
  } catch (err) {
    // Seule l’absence explicite du projet fait foi. Une panne n’est pas une liste vide.
    if (/No T3 Code project matches/i.test(err.message)) return [];
    throw err;
  }
  const list = jsonT3(raw);
  if (!Array.isArray(list)) throw badRequest('Inventaire de T3 illisible.', 502);
  const connus = projections || (list.length ? await t3Projects() : []);
  const seen = new Set();
  for (const f of list) {
    const id = f?.threadId || f?.id;
    if (typeof id !== 'string' || !T3_ID_RE.test(id) || seen.has(id)
      || (f.environmentId && f.environmentId !== environmentId)
      || (f.projectId && connus.length && !connus.some((p) => p.id === f.projectId && p.dossier
        && (!p.environmentId || p.environmentId === environmentId) && normPath(p.dossier) === normPath(projet.path)))
      || (f.workspaceRoot && normPath(f.workspaceRoot) !== normPath(projet.path))) {
      throw badRequest('Inventaire de T3 incohérent pour ce projet.', 502);
    }
    seen.add(id);
  }
  return list.map((f) => normalizeThread(f, projet));
}

export async function fils(projet) {
  assertLocalT3Project(projet);
  const sql = !customRunnerForTests && await readThreadsFromSqlite();
  if (!sql || sql.incomplet) return filsCli(projet, readEnvironmentId());
  const root = normPath(projet.path);
  return sql.items
    .filter((item) => item.dossier && normPath(item.dossier) === root)
    .sort((a, b) => String(b.updatedAt).localeCompare(String(a.updatedAt)))
    .map((f) => normalizeThread(f, projet));
}

const locaux = (projects) => (Array.isArray(projects) ? projects : [])
  .filter((p) => (!p.nodeId || p.nodeId === 'local') && p.path);
function cleSource() {
  const { home, cli, serveur, page } = t3Config();
  return JSON.stringify([home, cli, serveur, page, readEnvironmentId()]);
}
function cleInventaire(projects) {
  return JSON.stringify([cleSource(), locaux(projects).map((p) => [p.id, p.name, normPath(p.path)])]);
}

/**
 * `disponible` signifie que tout l’inventaire est fiable, y compris pour le veilleur.
 * Quand T3 ne répond plus, les derniers fils connus portent `perime`. Seuls les écrans qui affichent cette mention les
 * demandent (`perimes: true`). Les autres lecteurs, dont Dot, ne reçoivent que des fils vérifiés : un accord ou une
 * question d’avant l’arrêt ne doit jamais être annoncé comme actuel.
 */
export async function tousLesFils(projects = [], { force = false, perimes = false } = {}) {
  const r = await inventaire(projects, force);
  if (perimes || !r.fils.some((f) => f.perime)) return r;
  const fils = r.fils.filter((f) => !f.perime);
  const inconnus = !r.complet && !fils.length;
  return { ...r, fils, enAttente: inconnus ? null : fils.filter((f) => f.attend).length, enCours: inconnus ? null : fils.filter((f) => f.enCours).length };
}

async function inventaire(projects, force) {
  if (!isT3Configured()) {
    return { configure: false, disponible: false, complet: false, incomplet: false, partiel: false, perime: false, source: '', fils: [], enAttente: 0, enCours: 0, projets: [], erreurs: [] };
  }
  const key = cleInventaire(projects);
  if (!force && threadsCache.value && threadsCache.key === key && Date.now() - threadsCache.at < threadsCache.ttl) {
    return threadsCache.value;
  }
  if (threadsPending?.key === key) return threadsPending.promise;
  const pending = { key, promise: readAllThreads(locaux(projects), generation) };
  threadsPending = pending;
  try {
    const value = await pending.promise;
    if (threadsPending === pending) {
      const ttl = value.complet && value.source === 'cli' ? CACHE_TTL_MS : SQLITE_CACHE_TTL_MS;
      threadsCache = { at: Date.now(), key, ttl, value };
    }
    return value;
  } finally { if (threadsPending === pending) threadsPending = null; }
}

function erreurInventaire(err) {
  if (err?.statusCode === 504) return 'T3 a dépassé le délai de lecture.';
  if (err?.statusCode === 503) return 'La commande T3 est indisponible.';
  if (err?.statusCode === 502 && /illisible|incohérent/.test(err.message)) return 'La liste de T3 est illisible ou incohérente.';
  return 'Impossible de lire les fils de ce projet dans T3.';
}

async function readAllThreads(projets, epoch) {
  const origine = cleSource();
  const environnement = readEnvironmentId();
  const pret = await serverReady().catch(() => false);
  const sql = !customRunnerForTests && await readThreadsFromSqlite();
  const source = sql && !sql.incomplet ? 'sqlite' : pret ? 'cli' : '';
  const groupes = projets.map((p) => ({
    p, cle: JSON.stringify([origine, p.id, normPath(p.path)]), fils: [],
    erreur: pret ? '' : 'T3 ne répond pas. Les travaux en cours ne peuvent pas être vérifiés.',
  }));
  if (sql && !sql.incomplet) {
    const parProjet = new Map(groupes.map((g) => [g.p.id, g]));
    const parDossier = new Map(projets.map((p) => [normPath(p.path), p]));
    for (const item of sql.items) {
      const p = item.dossier && (parDossier.get(normPath(item.dossier)) || projetPourDossier(projets, item.dossier));
      if (p) parProjet.get(p.id).fils.push(normalizeThread(item, p));
    }
  } else if (pret) {
    const projections = await t3Projects();
    const limite = Date.now() + 10000;
    for (let i = 0; i < groupes.length; i += PARALLEL) {
      await Promise.all(groupes.slice(i, i + PARALLEL).map(async (g) => {
        const reste = limite - Date.now();
        if (reste <= 0) { g.erreur = 'Délai de lecture de l’inventaire T3 dépassé.'; return; }
        try { g.fils = await filsCli(g.p, environnement, Math.min(5000, reste), projections); }
        catch (err) { g.erreur = erreurInventaire(err); }
      }));
    }
    const vus = new Map();
    for (const g of groupes) for (const f of g.fils) {
      const autre = vus.get(f.id);
      if (autre) autre.erreur = g.erreur = 'T3 associe le même fil à plusieurs projets.';
      vus.set(f.id, g);
    }
  }

  const releveLe = new Date().toISOString();
  const erreurs = [];
  const lignes = [];
  const change = origine !== cleSource() || generation !== epoch;
  const etats = groupes.map((g) => {
    const projetId = g.p.id;
    if (change) g.erreur = 'L’environnement T3 a changé pendant la lecture. Actualise les fils.';
    let dernier = change ? null : derniersReleves.get(g.cle);
    if (g.erreur) {
      erreurs.push({ projetId, message: g.erreur });
    } else {
      dernier = { fils: g.fils, source, releveLe };
      derniersReleves.set(g.cle, dernier);
    }
    // Une base hors ligne reste consultable, sans la qualifier de relevé à jour.
    const perime = !!g.erreur;
    const groupe = dernier || (sql && !change ? { fils: g.fils, source } : null);
    for (const f of groupe?.fils || []) {
      lignes.push({ ...f, projetNom: g.p.name || '', perime, releveLe: groupe.releveLe || '' });
    }
    return { projetId, complet: !perime, perime, source: groupe?.source || '', releveLe: groupe?.releveLe || '' };
  });
  const complet = pret && !change && !erreurs.length;
  const vus = new Set();
  // En cas de déplacement, une ancienne association ne doit jamais masquer le relevé courant.
  const fils = lignes.sort((a, b) => Number(a.perime) - Number(b.perime))
    .filter((f) => !vus.has(f.id) && vus.add(f.id))
    .sort((a, b) => Number(b.attend) - Number(a.attend) || Number(b.enCours) - Number(a.enCours) || String(b.maj).localeCompare(String(a.maj)));
  const inconnus = !complet && !fils.length;
  const enAttente = inconnus ? null : fils.filter((x) => x.attend).length;
  const enCours = inconnus ? null : fils.filter((x) => x.enCours).length;
  return {
    configure: true, disponible: complet, complet, incomplet: !complet, partiel: !complet && etats.some((e) => e.complet), perime: !complet, source, releveLe,
    projets: etats, erreurs, erreur: erreurs[0]?.message || (!complet ? 'Inventaire T3 indisponible.' : ''),
    fils, enAttente, enCours, risqueRelance: !complet || !!sql?.incomplet || !!sql?.occupe || !!enAttente || !!enCours,
  };
}

export async function lire(id) {
  const safeId = assertSafeT3Id(id);
  const r = jsonT3(await runT3(['thread', 'show', safeId, '--json']));
  if (!r?.thread || !Array.isArray(r.messages)) throw badRequest('Fil T3 illisible.', 502);
  return { statut: r.thread.status || 'unknown', messages: r.messages, page: lien(safeId) };
}

function reponseComplete(r, runId, identite) {
  const { thread } = r;
  const tours = [...(r.recentRuns || []), ...(r.runs || [])];
  const final = (s) => ['completed', 'complete', 'final', 'succeeded'].includes(s);
  const candidats = r.messages.filter((m) => {
    if (m?.role !== 'assistant' || !tourT3(m.runId, identite.threadId)
      || (runId && m.runId !== runId) || typeof m.text !== 'string' || !m.text.trim()
      || m.partial || m.truncated || m.textTruncated || m.streaming || m.isStreaming || m.isFinal === false
      || m.visibility === 'inherited' || m.visibility === 'synthetic' || m.phase === 'commentary'
      || m.phase === 'partial_answer' || m.delivery === 'async'
      || (m.sourceThreadId && m.sourceThreadId !== identite.threadId)
      || Object.entries(identite).some(([k, v]) => m[k] != null && m[k] !== v)) return false;
    if (thread.activeRunId === m.runId || (m.status && !final(m.status))) return false;
    const historiques = tours.filter((tour) => tour?.runId === m.runId || tour?.id === m.runId);
    if (historiques.some((tour) => !final(tour.status))) return false;
    const dernier = thread.latestRunId === m.runId;
    if (dernier && thread.status && thread.status !== 'idle' && !final(thread.status)) return false;
    return final(m.status) || historiques.length > 0 || ((dernier || !thread.latestRunId) && final(thread.status));
  });
  if (candidats.every((m) => Number.isInteger(m.position))) candidats.sort((a, b) => a.position - b.position);
  return candidats.at(-1);
}

/**
 * Lecture ponctuelle pour la mémoire du projet. Les titres, le cache d’accueil et les dossiers parents
 * ne suffisent jamais à autoriser cette lecture. Aucun message n’est mémorisé par le pont T3.
 */
export async function lireReponseT3(projet, id, { runId = '', environmentId = '' } = {}) {
  assertLocalT3Project(projet);
  if (![id, environmentId].every((v) => typeof v === 'string' && (!v || T3_ID_RE.test(v)))
      || (runId !== '' && !tourT3(runId, id))) {
    throw badRequest('Identifiant de fil, de tour ou d’environnement T3 invalide.');
  }
  const threadId = assertSafeT3Id(id);
  const environnement = readEnvironmentId();
  if (!environnement || (environmentId && environmentId !== environnement)) {
    throw badRequest('L’environnement du fil ne correspond pas à celui de cet Atelier ou ne peut pas être vérifié.', 409);
  }
  const origine = cleSource();
  const projets = (await t3Projects(threadId)).filter((p) => !p.environmentId || p.environmentId === environnement);
  const cibles = projets.filter((p) => p.dossier && normPath(p.dossier) === normPath(projet.path));
  const projectId = cibles[0]?.id;
  if (cibles.length !== 1 || typeof projectId !== 'string' || !T3_ID_RE.test(projectId)
    || projets.filter((p) => p.id === projectId).length !== 1) {
    throw badRequest('Impossible de vérifier le dossier exact de ce projet dans T3.', 409);
  }
  const identite = { threadId, environmentId: environnement, projectId };
  const page = `${t3PageUrl()}/${encodeURIComponent(environnement)}/${encodeURIComponent(threadId)}`;
  const absent = () => badRequest(`Aucune réponse complète de l’assistant vérifiable pour ce ${runId ? 'tour' : 'fil'} T3.`, 409);
  const local = customProjectsForTests ? { code: 'unsupported' } :
    await readLastResponseFromSqlite({ ...identite, dossier: projet.path, runId });
  if (origine !== cleSource() || local.code === 'mismatch') {
    throw badRequest('Le projet ou l’environnement T3 a changé pendant la lecture.', 409);
  }
  if (local.code === 'ok') return { ...identite, page, texte: local.texte, runId: local.runId, titre: local.titre };
  if (local.code === 'none') throw absent();
  if (local.code === 'too_large') throw badRequest('Cette réponse dépasse la limite de 4 Mio.', 413);
  if (local.code !== 'unsupported') throw badRequest('Lecture de l’historique T3 temporairement indisponible.', 503);

  // Un ancien schéma peut fournir le rattachement, sans les éléments d’un tour.
  const r = jsonT3(await runT3(['thread', 'show', threadId, '--json']));
  const t = r?.thread;
  const relecture = await t3Projects(threadId);
  if (!relecture.some(p => p.id === projectId && p.dossier && normPath(p.dossier) === normPath(projet.path))) {
    throw badRequest('Le projet T3 a changé pendant la lecture.', 409);
  }
  if (origine !== cleSource() || (t?.threadId ?? t?.id) !== threadId || (t.id != null && t.id !== threadId)
    || t.projectId !== projectId || (r.project?.id != null && r.project.id !== projectId)
    || [t, r, r.project].filter(Boolean).some((s) => (s.workspaceRoot != null && normPath(s.workspaceRoot) !== normPath(projet.path))
      || Object.entries(identite).some(([k, v]) => s[k] != null && s[k] !== v))) {
    throw badRequest('Ce fil T3 n’est pas rattaché au projet et à l’environnement demandés.', 403);
  }
  if (!Array.isArray(r.messages) || (r.runs != null && !Array.isArray(r.runs)) || (r.recentRuns != null && !Array.isArray(r.recentRuns))) {
    throw badRequest('Historique du fil T3 illisible.', 502);
  }
  const m = reponseComplete(r, runId, identite);
  if (!m) throw absent();
  if (Buffer.byteLength(m.text) > 4 * 1024 * 1024) throw badRequest('Cette réponse dépasse la limite de 4 Mio.', 413);
  return {
    texte: m.text, runId: m.runId, ...identite, titre: String(t.title || 'Sans titre'),
    page,
  };
}

/** Ajoute le projet à T3 s'il n'y est pas. Une autre erreur que « il existe déjà » est rendue telle quelle. */
async function ajouterProjet(projet) {
  try {
    await runT3(['project', 'add', projet.path, '--title', projet.name]);
  } catch (err) {
    if (!/already exists/i.test(err.message)) throw err;
  }
}

/** Réglage de T3 pour ce projet, puis le réglage général. Lève une erreur si T3 ne l'a pas écrit lisiblement. */
function reglageMode(home, projetT3, environnement) {
  const s = JSON.parse(fs.readFileSync(path.join(home, 'userdata', 'settings.json'), 'utf8'));
  // T3 (0.1.16 et 0.1.18) indexe les exceptions par projectId. Tolérer les anciens exports qualifiés.
  const overrides = s.projectSettingsOverrides;
  const propre = (overrides?.[projetT3] ?? overrides?.[environnement + ':' + projetT3])?.defaultRuntimeMode;
  return { propre, mode: propre || s.defaultRuntimeMode || '' };
}

/** Mode d’un nouveau fil ouvert depuis NEXUS : celui de T3 ('' : son défaut). Réglage illisible : demande d’accord. */
export function accordProjet(home, projetT3, environnement) {
  try {
    if (!home || !T3_ID_RE.test(projetT3 || '') || !T3_ID_RE.test(environnement || '')) throw new Error();
    const { propre, mode } = reglageMode(home, projetT3, environnement);
    // Suivre le réglage de T3. À l’installation, NEXUS le pose sur « demande d’accord » ; la personne peut le changer dans T3.
    const lisible = !mode || MODES_T3.includes(mode);
    return { mode: lisible ? mode : ACCORD, origine: propre ? 'projet' : 'global', ajuste: !lisible };
  } catch { return { mode: ACCORD, origine: 'inconnu', ajuste: true }; }
}

/**
 * Mode que T3 appliquera à un fil ouvert SANS mode explicite : c'est le cas de Dot, qui l'annonce avant de lancer.
 * Rendre le vrai réglage, même permissif. Annoncer « demande d'accord » pour un fil en accès complet serait dangereux.
 * '' : rien de réglé, T3 applique son défaut. Réglages illisibles : « approval-required », comme en 1.26.
 */
export function modeAccord(home, projetT3, environnement = readEnvironmentId(home)) {
  try {
    const { mode } = reglageMode(home, projetT3, environnement);
    return !mode || MODES_T3.includes(mode) ? mode : ACCORD;
  } catch { return ACCORD; }
}

/** Prépare l'ouverture d'un projet dans T3 : son dernier fil encore ouvert, et de quoi y commencer un nouveau fil. */
export async function ouvrirProjet(projet) {
  assertLocalT3Project(projet);
  assertEditable(projet);
  await verifierEcritureT3();
  const environnement = readEnvironmentId();
  const own = (list) => list.find((p) => p.dossier && (!p.environmentId || p.environmentId === environnement) && normPath(p.dossier) === normPath(projet.path));
  let found = own(await t3Projects());
  if (!found) {
    await ajouterProjet(projet);
    found = own(await t3Projects());
  }
  const list = await fils(projet);
  const last = list.filter((f) => !f.range)[0] || null;
  invalidateT3Cache();
  const accord = accordProjet(t3Config().home, found?.id, environnement);
  // Projet sans fil ouvert : page du relais qui prépare un nouveau fil dans CE projet (l'accueil de T3 en choisirait un autre).
  const nouveau = found && environnement ? nouveauFilPath({ projetT3: found.id, environnement, dossier: found.dossier, mode: accord.mode }) : '';
  return {
    projetId: projet.id,
    projetT3: found?.id || '',
    environnement,
    accord,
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
  await verifierEcritureT3();

  // Résout modèle + effort proprement pour Claude et Antigravity.
  let modelArg = rawModel;
  const options = [];
  if (provider === 'claudeAgent') {
    if (!modelArg) modelArg = 'claude-sonnet-5-5';
    if (effort) options.push({ id:'effort', value:effort });
  } else if (provider === 'antigravity') {
    if (!modelArg) modelArg = 'gemini-4-neon';
    // T3 attend le modèle seul et l’effort à part. Les noms propres à T3 restent inchangés.
    const model = findModel('agy', modelArg);
    if (model) {
      modelArg = model.id;
      if (!model.noEffort) options.push({ id:'thought_level', value:clampEffort(model, effort || 'medium') });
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

  const source = cleSource(), environnement = readEnvironmentId();
  if (!environnement || !await serverReady()) throw badRequest('Atelier indisponible. Le brouillon est conservé.', 503);
  const local = async () => (await t3Projects()).filter(p => p.dossier && normPath(p.dossier) === normPath(projet.path)
    && (!p.environmentId || p.environmentId === environnement));
  const autorise = async () => source === cleSource() && (!opts.verifierProjet || await opts.verifierProjet());
  let matches = await local();
  if (!matches.length && await autorise()) {
    await ajouterProjet(projet);
    matches = await local();
  }
  if (matches.length !== 1 || !T3_ID_RE.test(matches[0].id) || !await autorise()) {
    throw badRequest('Le projet ou ses droits ont changé. Vérifie le dossier exact dans l’Atelier.', 409);
  }
  const projectId = matches[0].id;
  const {serveur, port} = t3Config();
  const title = Array.from(texte.split(/\r?\n/)[0].trim()).slice(0,64).join('') || projet.name;
  const { mode } = accordProjet(t3Config().home, projectId, environnement);
  if (mode !== ACCORD) {
    // La commande de T3 applique son propre réglage. Une session MCP serait plafonnée à « demande d’accord ».
    try {
      await verifierEcritureT3();
      const cibles = await local();
      if (cibles.length !== 1 || cibles[0].id !== projectId || !await autorise()) throw badRequest('Le projet ou ses droits ont changé. Vérifie le dossier exact dans l’Atelier.', 409);
      const args = ['thread', 'start', projet.path, '-', '--title', title, '--generate-title', '--provider', provider, '--model', modelArg];
      for (const o of options) args.push('--option', `${o.id}=${o.value}`);
      const r = JSON.parse(await runT3([...args, '--json'], { input: prompt, timeoutMs: 30000 }));
      const id = assertSafeT3Id(r.threadId || r.id);
      return { id, runId: typeof r.runId === 'string' ? r.runId : '', page: t3PageUrl() + '/' + encodeURIComponent(environnement) + '/' + encodeURIComponent(id), provider, modele: modelArg, runtimeMode: mode };
    } finally { invalidateT3Cache(); }
  }
  try {
    const {threadId:id,runId,avertissement} = await lancerDansAtelier({
      ...(customTransportForTests ? {identite:()=>source} : {}),
      projectId, serveur, port, commande:runT3, transport:customTransportForTests || undefined, prompt, title,
      modelSelection:{ instanceId:provider, model:modelArg, ...(options.length ? {options} : {}) },
      verifier:async () => {
        await verifierEcritureT3();
        const cibles = await local();
        return cibles.length === 1 && cibles[0].id === projectId && await autorise();
      },
    });
    return { id, runId, page:t3PageUrl() + '/' + encodeURIComponent(environnement) + '/' + encodeURIComponent(id),
      provider, modele:modelArg, runtimeMode:ACCORD, ...(avertissement ? {avertissement} : {}) };
  } finally { invalidateT3Cache(); }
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
