import { notesGuidance } from './contexte-notes.mjs';
/**
 * Contexte des projets (audit du 09/12/2026, fiches A1 et A2).
 *
 * A1 — chaque projet peut dire quels fichiers une IA doit lire, ses consignes permanentes et son IA préférée.
 *      NEXUS compose un en-tête qui part avec la demande (mission, premier tour de chaque IA d'un fil).
 * A2 — chaque projet a un état court (`etat.md`) et un journal (`journal.md`) rangés DANS NEXUS :
 *      `data/projets/<id>/`. L’en-tête inclut l’état et un extrait du journal récent.
 *
 * Rien ici ne lit le CONTENU des fichiers de contexte : l'IA les lit elle-même, par leur chemin.
 */
import fs from 'node:fs/promises';
import fsSync from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFile, spawn } from 'node:child_process';
import { getDataPaths } from './config.mjs';
import { assertSafeId, isSensitivePath } from './security.mjs';
import { writeTextAtomic } from './store.mjs';

export const MAX_CONTEXT_FILES = 12;
export const MAX_RULES_CHARS = 4000;
export const MAX_STATE_CHARS = 4000;
export const STATE_HEADER_LINES = 40;
export const MAX_STATE_LINES = STATE_HEADER_LINES;
export const ALWAYS_WARN_BYTES = 60 * 1024;
export const MAX_ALLOWED_DIRS = 3;
export const MAX_JOURNAL_ENTRY_CHARS = 4000;
/** Nombre d'entrées récentes du journal résumées dans l'en-tête donné aux IA, et plafond par entrée. */
export const HEADER_JOURNAL_ENTRIES = 3;
export const HEADER_JOURNAL_ENTRY_CHARS = 350;
/** Anciennes versions de l'état gardées par projet (data/projets/<id>/etats). */
export const MAX_STATE_VERSIONS = 20;
/** Source de vérité unique exposée à l'UI et à la CLI. */
export const PROJECT_LIMITS = Object.freeze({
  stateChars: MAX_STATE_CHARS,
  stateLines: STATE_HEADER_LINES,
  journalEntryChars: MAX_JOURNAL_ENTRY_CHARS,
  rulesChars: MAX_RULES_CHARS,
  contextFiles: MAX_CONTEXT_FILES,
  allowedDirs: MAX_ALLOWED_DIRS,
  headerJournalEntries: HEADER_JOURNAL_ENTRIES,
});
const EFFORTS = new Set(['low', 'medium', 'high', 'xhigh', 'max']);

const bad = (message, statusCode = 400) => Object.assign(new Error(message), { statusCode });

/** Fichiers jamais donnés à une IA, quel que soit le dossier (secrets et comptes). */
const FORBIDDEN_PATTERNS = [
  /(^|[\\/])oauth_creds\.json$/i,
  /(^|[\\/])google_accounts\.json$/i,
  /(^|[\\/])\.credentials[^\\/]*$/i,
  /credentials/i,
  /(^|[\\/])\.private([\\/]|$)/i,
  /(^|[\\/])\.ssh([\\/]|$)/i,
  /(^|[\\/])\.env(\.[^\\/]*)?$/i,
];

export function isForbiddenContextPath(p) {
  const text = String(p || '');
  return isSensitivePath(text) || FORBIDDEN_PATTERNS.some((re) => re.test(text));
}

export function isLocalProject(project) {
  return !project?.nodeId || project.nodeId === 'local';
}

/** Dossier de NEXUS où sont rangés l'état et le journal d'un projet. */
export function projectDataDir(projectId) {
  return path.join(getDataPaths().dataDir, 'projets', assertSafeId(projectId));
}

function isInside(root, target) {
  const rel = path.relative(path.resolve(root), path.resolve(target));
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}

/** Dossiers où un fichier de contexte a le droit d'être (projet de ce PC). */
function allowedRoots(project, context) {
  return [project.path, projectDataDir(project.id), ...(context?.allowedDirs || [])];
}

/**
 * Chemin complet d'un fichier de contexte, tel que l'IA le lira.
 * Projet d'un autre PC : chemin de cet autre PC (relatif au dossier du projet), non vérifiable d'ici.
 */
export function resolveContextPath(project, context, rawPath) {
  const text = String(rawPath || '').trim();
  if (!isLocalProject(project)) {
    const sep = project.path.includes('\\') ? '\\' : '/';
    return `${project.path.replace(/[\\/]+$/, '')}${sep}${text.replace(/[\\/]+/g, sep)}`;
  }
  return path.isAbsolute(text) ? path.resolve(text) : path.resolve(project.path, text);
}

/**
 * Valide le champ `context` d'un projet. Rend la version propre, ou lève une erreur 400 lisible.
 * @param {object} raw
 * @param {{ id: string, path: string, nodeId?: string }} project
 */
export function validateProjectContext(raw, project) {
  if (raw === null) return undefined;
  if (typeof raw !== 'object' || Array.isArray(raw)) throw bad('Contexte du projet invalide.');
  const local = isLocalProject(project);

  const allowedDirs = [];
  for (const d of Array.isArray(raw.allowedDirs) ? raw.allowedDirs : []) {
    const text = String(d || '').trim();
    if (!text) continue;
    if (!local) throw bad('Dossiers supplémentaires : seulement pour un projet de ce PC.');
    if (!path.isAbsolute(text)) throw bad(`Dossier supplémentaire : donne un chemin complet (${text}).`);
    const resolved = path.resolve(text);
    if (isForbiddenContextPath(resolved)) throw bad(`Dossier supplémentaire refusé (dossier sensible) : ${resolved}`);
    if (!fsSync.existsSync(resolved) || !fsSync.statSync(resolved).isDirectory()) throw bad(`Dossier supplémentaire introuvable : ${resolved}`);
    if (!allowedDirs.includes(resolved)) allowedDirs.push(resolved);
  }
  if (allowedDirs.length > MAX_ALLOWED_DIRS) throw bad(`Dossiers supplémentaires : ${MAX_ALLOWED_DIRS} au plus.`);

  const rawFiles = Array.isArray(raw.files) ? raw.files : [];
  if (rawFiles.length > MAX_CONTEXT_FILES) throw bad(`Fichiers de contexte : ${MAX_CONTEXT_FILES} au plus.`);
  const files = [];
  const draft = { allowedDirs };
  for (const f of rawFiles) {
    const p = String(f?.path || '').trim();
    if (!p) continue;
    if (p.length > 400 || /[\u0000-\u001f]/.test(p)) throw bad(`Chemin de fichier invalide : ${p.slice(0, 80)}`);
    if (/(^|[\\/])\.\.([\\/]|$)/.test(p)) throw bad(`Chemin refusé (« .. » interdit) : ${p}`);
    if (isForbiddenContextPath(p)) throw bad(`Fichier refusé (secret ou dossier sensible) : ${p}`);
    if (local) {
      const abs = resolveContextPath(project, draft, p);
      if (isForbiddenContextPath(abs)) throw bad(`Fichier refusé (secret ou dossier sensible) : ${p}`);
      if (!allowedRoots(project, draft).some((root) => isInside(root, abs))) {
        throw bad(`Fichier hors du projet : ${p}. Il doit être dans le dossier du projet, ou dans un « dossier supplémentaire » que tu as ajouté.`);
      }
    } else if (path.win32.isAbsolute(p) || p.startsWith('/')) {
      throw bad(`Projet d’un autre PC : donne un chemin relatif au dossier du projet (${p}).`);
    }
    if (files.some((x) => x.path.toLowerCase() === p.toLowerCase())) continue;
    files.push({
      path: p,
      role: String(f.role || '').replace(/\s+/g, ' ').trim().slice(0, 120),
      when: f.when === 'onDemand' ? 'onDemand' : 'always',
    });
  }

  const rules = String(raw.rules || '').replace(/\r\n/g, '\n').trim();
  if (rules.length > MAX_RULES_CHARS) throw bad(`Consignes permanentes : ${MAX_RULES_CHARS} caractères au plus (${rules.length} ici).`);

  let preferred;
  if (raw.preferred && typeof raw.preferred === 'object') {
    const agent = raw.preferred.agent === 'claude' ? 'claude' : raw.preferred.agent === 'agy' ? 'agy' : '';
    const model = String(raw.preferred.model || '').trim();
    const effort = EFFORTS.has(raw.preferred.effort) ? raw.preferred.effort : '';
    if (model && !/^[A-Za-z0-9._:-]{1,80}$/.test(model)) throw bad('IA préférée : modèle invalide.');
    if (agent || model || effort) preferred = { agent, model, effort };
  }

  const clean = { files, rules };
  if (allowedDirs.length) clean.allowedDirs = allowedDirs;
  if (preferred) clean.preferred = preferred;
  if (!files.length && !rules && !preferred && !allowedDirs.length) return undefined;
  return clean;
}

/* ---------- État et journal (A2) ---------- */

const queues = new Map();
/** Une écriture à la fois par projet. */
function queued(projectId, job) {
  const prev = queues.get(projectId) || Promise.resolve();
  const next = prev.catch(() => {}).then(job);
  queues.set(projectId, next);
  next.finally(() => { if (queues.get(projectId) === next) queues.delete(projectId); }).catch(() => {});
  return next;
}

async function readTextOrEmpty(file) {
  try {
    return (await fs.readFile(file, 'utf8')).replace(/\r\n/g, '\n');
  } catch (err) {
    if (err.code === 'ENOENT') return '';
    throw err;
  }
}

export const STATE_TEMPLATE = '## Où on en est\n\n\n## Prochaines étapes\n\n';

/** Empreinte courte de l'état : celui qui écrit dit quelle version il a lue, pour ne pas effacer celle d'un autre. */
function stateVersion(text) {
  const clean = String(text || '').replace(/\r\n/g, '\n').trimEnd();
  return clean ? crypto.createHash('sha256').update(clean).digest('hex').slice(0, 8) : 'vide';
}

function stateIsEmpty(text) {
  return !String(text || '').replace(/^##.*$/gm, '').trim();
}

function parseJournal(text) {
  const entries = [];
  for (const block of String(text || '').split(/^(?=## )/m)) {
    const m = block.match(/^## ([^\n]*)\n?([\s\S]*)$/);
    if (!m) continue;
    const idMatch = m[1].match(/\((thread-[A-Za-z0-9-]+)\)\s*$/);
    entries.push({ title: m[1].trim(), text: m[2].trim(), threadId: idMatch ? idMatch[1] : '' });
  }
  return entries;
}

function normalizeSearchText(text) {
  return String(text || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
}

/** État et dernières entrées du journal d'un projet (avec filtrage et pagination optionnels). */
export async function readProjectState(projectId, { journalLimit = 20, journalQuery = '' } = {}) {
  const dir = projectDataDir(projectId);
  const [etat, journalText] = await Promise.all([readTextOrEmpty(path.join(dir, 'etat.md')), readTextOrEmpty(path.join(dir, 'journal.md'))]);
  let updatedAt = null;
  try {
    updatedAt = (await fs.stat(path.join(dir, 'etat.md'))).mtime.toISOString();
  } catch { /* pas encore d'état */ }
  const entries = parseJournal(journalText);
  const cleanQuery = String(journalQuery || '').trim();
  const needle = cleanQuery ? normalizeSearchText(cleanQuery) : '';
  const filtered = needle
    ? entries.filter((e) => normalizeSearchText(`${e.title}\n${e.text}`).includes(needle))
    : entries;
  const sliced = journalLimit === 'all' || journalLimit < 0
    ? filtered
    : journalLimit === 0
      ? []
      : filtered.slice(0, Number(journalLimit) || 20);
  return {
    etat,
    etatVide: stateIsEmpty(etat),
    version: stateVersion(etat),
    modele: STATE_TEMPLATE,
    updatedAt,
    journal: sliced,
    journalTotal: entries.length,
    journalMatched: filtered.length,
    journalQuery: cleanQuery,
    limits: PROJECT_LIMITS,
    dossier: dir,
  };
}

const STATE_FILE_RE = /^\d{4}-\d{2}-\d{2}_\d{6}-\d{3}_[a-z0-9]{4,8}\.md$/;

/** Garde une copie datée de l'état remplacé, et seulement les MAX_STATE_VERSIONS dernières. */
async function keepStateVersion(dir, previous) {
  const folder = path.join(dir, 'etats');
  await fs.mkdir(folder, { recursive: true });
  const stamp = new Date().toLocaleString('sv-SE').replace(' ', '_').replace(/:/g, '');
  const ms = String(Date.now() % 1000).padStart(3, '0');
  await writeTextAtomic(path.join(folder, `${stamp}-${ms}_${stateVersion(previous)}.md`), previous);
  const all = (await fs.readdir(folder)).filter((n) => STATE_FILE_RE.test(n)).sort();
  for (const old of all.slice(0, -MAX_STATE_VERSIONS)) await fs.rm(path.join(folder, old), { force: true });
}

/** Anciennes versions de l'état, la plus récente d'abord (avec leur texte : 2 000 caractères au plus chacune). */
export async function listStateVersions(projectId) {
  const folder = path.join(projectDataDir(projectId), 'etats');
  const names = (await fs.readdir(folder).catch(() => [])).filter((n) => STATE_FILE_RE.test(n)).sort().reverse();
  return Promise.all(names.map(async (name) => ({
    nom: name.replace(/\.md$/, ''),
    le: `${name.slice(0, 10)} ${name.slice(11, 13)}:${name.slice(13, 15)}`,
    texte: await readTextOrEmpty(path.join(folder, name)),
  })));
}

/**
 * Remplace l'état ; l'ancienne version est gardée (`etat.avant.md` et le dossier `etats`).
 * `base` : version lue avant d'écrire. Si l'état a changé entre-temps, refus 409 « etat-change » : rien n'est écrit.
 */
export function writeProjectState(projectId, text, { base } = {}) {
  const clean = String(text ?? '').replace(/\r\n/g, '\n').trimEnd();
  if (clean.length > MAX_STATE_CHARS) throw bad(`État du projet : ${MAX_STATE_CHARS} caractères au plus (${clean.length} ici). C’est un résumé : le détail va dans le journal.`);
  const lineCount = clean ? clean.split('\n').length : 0;
  if (lineCount > MAX_STATE_LINES) throw bad(`État du projet : ${MAX_STATE_LINES} lignes au plus (${lineCount} ici). C’est un résumé : le détail va dans le journal.`);
  const dir = projectDataDir(projectId);
  return queued(projectId, async () => {
    const file = path.join(dir, 'etat.md');
    const previous = await readTextOrEmpty(file);
    const current = stateVersion(previous);
    if (base !== undefined && base !== current) {
      throw Object.assign(bad(`L’état du projet a changé depuis que tu l’as lu (version ${current}, la tienne : ${String(base).slice(0, 12)}). Rien n’a été écrit : relis-le, puis reporte ton changement.`, 409), { code: 'etat-change' });
    }
    if (previous.trim() && previous.trimEnd() !== clean) {
      await writeTextAtomic(path.join(dir, 'etat.avant.md'), previous);
      await keepStateVersion(dir, previous);
    }
    await writeTextAtomic(file, clean ? `${clean}\n` : '');
    return readProjectState(projectId);
  });
}

function localStamp(d = new Date()) {
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

/** Ajoute une entrée en tête du journal. */
export function appendProjectJournal(projectId, { text, author = '', threadId = '', threadTitle = '' } = {}) {
  const body = String(text || '').replace(/\r\n/g, '\n').trim();
  if (!body) throw bad('Entrée de journal vide.');
  if (body.length > MAX_JOURNAL_ENTRY_CHARS) throw bad(`Entrée de journal : ${MAX_JOURNAL_ENTRY_CHARS} caractères au plus (${body.length} ici).`);
  const oneLine = (s, max) => String(s || '').replace(/\s+/g, ' ').replace(/[()«»]/g, '').trim().slice(0, max);
  const who = oneLine(author, 60) || 'Toi';
  const tid = threadId ? assertSafeId(threadId) : '';
  const origin = tid ? ` — fil « ${oneLine(threadTitle, 80) || 'sans titre'} » (${tid})` : '';
  // Une ligne « ## » dans le texte ouvrirait une fausse entrée : on la descend d'un niveau.
  const safeBody = body.replace(/^## /gm, '### ');
  const entry = `## ${localStamp()} — ${who}${origin}\n${safeBody}\n`;
  const dir = projectDataDir(projectId);
  return queued(projectId, async () => {
    const file = path.join(dir, 'journal.md');
    const previous = await readTextOrEmpty(file);
    await writeTextAtomic(file, previous.trim() ? `${entry}\n${previous.trimStart()}` : entry);
    return readProjectState(projectId);
  });
}

/* ---------- En-tête donné aux IA (A1) ---------- */

function firstLine(text, max = 200) {
  const line = String(text || '').split('\n').map((l) => l.trim()).find(Boolean) || '';
  return line.length > max ? `${line.slice(0, max)}…` : line;
}

/** Liste les fichiers de contexte avec leur chemin complet, leur présence et leur poids. */
export async function describeContextFiles(project) {
  const context = project.context || {};
  const local = isLocalProject(project);
  const out = [];
  for (const f of context.files || []) {
    const absPath = resolveContextPath(project, context, f.path);
    const item = { path: f.path, role: f.role || '', when: f.when === 'onDemand' ? 'onDemand' : 'always', absPath, exists: null, size: null, refused: false };
    if (local) {
      // Revérifié à chaque lecture : le fichier a pu être remplacé par un lien ou le projet déplacé.
      if (isForbiddenContextPath(absPath) || !allowedRoots(project, context).some((root) => isInside(root, absPath))) {
        item.refused = true;
        item.exists = false;
      } else {
        try {
          const st = await fs.stat(absPath);
          item.exists = st.isFile();
          item.size = st.isFile() ? st.size : null;
        } catch {
          item.exists = false;
        }
      }
    }
    out.push(item);
  }
  return out;
}

function formatShortStamp(iso) {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  const p = (n) => String(n).padStart(2, '0');
  return `${p(d.getDate())}/${p(d.getMonth() + 1)}/${d.getFullYear()} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

function summarizeJournalEntry(text, max = HEADER_JOURNAL_ENTRY_CHARS) {
  const compact = String(text || '')
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean)
    .join(' | ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!compact) return '(vide)';
  return compact.length > max ? `${compact.slice(0, max - 1).trimEnd()}…` : compact;
}

/**
 * Compose l'en-tête. Fonction pure : tout ce qu'elle écrit lui est donné.
 * @param {{ id?: string, name: string, context?: object }} project
 * @param {{ etat?: string, etatUpdatedAt?: string|null, objective?: string, files?: Array, journal?: Array, journalTotal?: number, journalPath?: string, answersCount?: number, answersDir?: string }} state
 */
export function buildProjectHeader(project, {
  etat = '',
  etatUpdatedAt = null,
  objective = '',
  files = [],
  journal = [],
  journalTotal = 0,
  journalPath = '',
  answersCount = 0,
  answersDir = '',
} = {}) {
  const lines = [`[Projet « ${project.name} » — contexte fourni par NEXUS]`];
  const goal = firstLine(objective);
  if (goal) lines.push(`Objectif de ce tour : ${goal}`);
  if (!stateIsEmpty(etat)) {
    const stateLines = String(etat).trim().split('\n');
    const stamp = formatShortStamp(etatUpdatedAt);
    lines.push(stamp ? `État du projet (mis à jour le ${stamp}) :` : 'État du projet :', ...stateLines.slice(0, STATE_HEADER_LINES).map((l) => `  ${l}`));
    if (stateLines.length > STATE_HEADER_LINES) lines.push('  […]');
  }
  const rules = String(project.context?.rules || '').trim();
  if (rules) lines.push('Consignes permanentes :', ...rules.split('\n').map((l) => `  ${l}`));
  const recentJournal = Array.isArray(journal) ? journal.slice(0, HEADER_JOURNAL_ENTRIES) : [];
  const totalJournal = Math.max(Number(journalTotal) || 0, recentJournal.length);
  if (recentJournal.length) {
    lines.push(`Journal récent (${recentJournal.length} sur ${totalJournal} entrée${totalJournal > 1 ? 's' : ''}) :`);
    for (const e of recentJournal) {
      lines.push(`  - ${e.title} : ${summarizeJournalEntry(e.text)}`);
    }
    const hintParts = [];
    if (project.id) hintParts.push(`commande « projet journal ${project.id} --chercher "…" »`);
    if (journalPath) hintParts.push(journalPath);
    if (hintParts.length) {
      lines.push(`  (Historique complet du journal : ${hintParts.join(' ou ')})`);
    }
  }
  if (answersCount > 0) {
    const dirNote = answersDir ? ` dans ${answersDir}` : '';
    const cmdNote = project.id ? ` (commande « projet reponses ${project.id} »)` : '';
    lines.push(`Réponses gardées : ${answersCount} fichier${answersCount > 1 ? 's' : ''}${dirNote}${cmdNote}.`);
  }
  const usable = files.filter((f) => !f.refused && f.exists !== false);
  const always = usable.filter((f) => f.when !== 'onDemand');
  const onDemand = usable.filter((f) => f.when === 'onDemand');
  const label = (f) => `${f.absPath}${f.role ? ` (${f.role})` : ''}`;
  if (always.length) lines.push('Avant de répondre, lis en entier, dans cet ordre :', ...always.map((f, i) => ` ${i + 1}. ${label(f)}`));
  if (onDemand.length) lines.push('À lire seulement si la demande le demande :', ...onDemand.map((f) => ` - ${label(f)}`));
  // Rien à dire sur ce projet (ni état, ni consignes, ni journal, ni réponses gardées, ni fichiers) : pas d'en-tête.
  const hasContent = !stateIsEmpty(etat) || Boolean(rules) || recentJournal.length > 0 || answersCount > 0 || always.length > 0 || onDemand.length > 0;
  return hasContent ? lines.join('\n') : '';
}

/**
 * Bloc unifié des commandes NEXUS pour les IA (Atelier T3 et `nexus ici`).
 */
export function buildProjectToolsBlock(projectId, { port = 4242, outilPath = '', author = '<ton nom>', heading = '' } = {}) {
  const safeId = assertSafeId(projectId);
  const resolvedOutil = outilPath || process.env.NEXUS_OUTIL || path.resolve(import.meta.dirname, '..', 'outils', 'nexus.mjs');
  const portFlag = port ? `--port ${Number(port)} ` : '';
  const cmd = `node "${resolvedOutil}" ${portFlag}`.trim();
  const title = heading || `Outils NEXUS disponibles (port ${Number(port) || 4242}) :`;
  const lines = [
    title,
    `- Relire l’état actuel et sa version : ${cmd} projet etat ${safeId}`,
    `- Mettre à jour l’état en fin de tâche significative (chirurgical, conserver les autres chantiers ; ${MAX_STATE_LINES} lignes et ${MAX_STATE_CHARS} caractères au plus ; format « ## Où on en est » + « ## Prochaines étapes ») : ${cmd} projet etat ${safeId} --ecrire - --version <version lue>`,
    `- Consigner une avancée au journal : ${cmd} projet consigner ${safeId} --auteur "${author}" --texte "Fait : … | Reste : …"`,
    `- Fouiller le journal (pagination et recherche) : ${cmd} projet journal ${safeId} --n 20 --chercher "<mot>"`,
    `- Lister ou lire les réponses gardées : ${cmd} projet reponses ${safeId}`,
    `- Consulter Gemini (second avis / relecture) : ${cmd} fil creer --projet ${safeId} --agent agy --question "…" --attendre`,
    `- Présenter un rapport dans Livrables (F10) avec ${cmd} presenter --projet ${safeId} --titre "…" --fichier <f>. Pour une révision, ajouter --parent <id de la dernière version>.`,
  ];
  const guide = path.join(path.dirname(path.dirname(resolvedOutil)), 'REFERENCE-IA.md');
  if (fsSync.existsSync(guide)) {
    lines.push(`- Avant de déléguer (Gemini, écriture de fichiers, quota, API) : lire le mode d’emploi ${guide}`);
  }
  return lines.join('\n');
}

/**
 * Tout ce qu'il faut pour lancer une demande dans un projet : l'en-tête et les dossiers à ouvrir à l'IA.
 * Ne fait jamais échouer un lancement : un fichier absent est seulement signalé.
 */
export async function buildProjectContext(project, { objective = '', withFiles = true } = {}) {
  // withFiles = false : l'IA tourne sur une autre machine que le projet, ses chemins n'y existent pas.
  const [files, state, kept] = await Promise.all([
    withFiles ? describeContextFiles(project) : [],
    readProjectState(project.id, { journalLimit: HEADER_JOURNAL_ENTRIES }),
    listProjectAnswers(project.id).catch(() => ({ dir: projectAnswersDir(project.id), answers: [] })),
  ]);
  const journalPath = withFiles && isLocalProject(project) ? path.join(state.dossier, 'journal.md') : '';
  const answersDir = withFiles && isLocalProject(project) ? kept.dir : '';
  let header = buildProjectHeader(project, {
    etat: state.etat,
    etatUpdatedAt: state.updatedAt,
    objective,
    files,
    journal: state.journal,
    journalTotal: state.journalTotal,
    journalPath,
    answersCount: kept.answers.length,
    answersDir,
  });
  const guidance = await notesGuidance(project, withFiles);
  if (guidance) header = [header, guidance].filter(Boolean).join('\n\n');
  const warnings = [];
  for (const f of files) {
    if (f.refused) warnings.push(`Fichier de contexte refusé (hors des dossiers autorisés ou sensible) : ${f.path}`);
    else if (f.exists === false) warnings.push(`Fichier de contexte introuvable : ${f.path}`);
  }
  const alwaysBytes = files.filter((f) => f.when !== 'onDemand' && f.exists).reduce((n, f) => n + (f.size || 0), 0);
  if (alwaysBytes > ALWAYS_WARN_BYTES) warnings.push(`Les fichiers « toujours lus » pèsent ${Math.round(alwaysBytes / 1024)} Ko : au-delà de ${ALWAYS_WARN_BYTES / 1024} Ko, passe les plus longs en « sur demande ».`);
  const addDirs = [];
  if (isLocalProject(project) && header) {
    const add = (d) => { if (d && !addDirs.includes(d)) addDirs.push(d); };
    for (const f of files) {
      if (f.refused || !f.exists) continue;
      add(isInside(project.path, f.absPath) ? path.resolve(project.path) : path.dirname(f.absPath));
    }
  }
  return {
    header,
    addDirs,
    warnings,
    files,
    alwaysBytes,
    etat: state.etat,
    etatVide: state.etatVide,
    etatVersion: state.version,
    etatUpdatedAt: state.updatedAt,
    journalTotal: state.journalTotal,
    answersCount: kept.answers.length,
    limits: PROJECT_LIMITS,
  };
}

/* ---------- Contrôle de confidentialité déclaré par le projet ---------- */

/** Valide `privacyCheck` : un script .mjs/.js du projet (de ce PC), lancé par node sur le texte à vérifier. */
export function validatePrivacyCheck(raw, project) {
  const script = String(raw?.script || '').trim();
  if (!script) return undefined;
  if (!isLocalProject(project)) throw bad('Contrôle de confidentialité : seulement pour un projet de ce PC.');
  if (path.isAbsolute(script) || /(^|[\\/])\.\.([\\/]|$)/.test(script) || !/\.(mjs|js)$/i.test(script) || isForbiddenContextPath(script)) {
    throw bad('Contrôle de confidentialité : donne un script .mjs ou .js par son chemin relatif au dossier du projet.');
  }
  const abs = path.resolve(project.path, script);
  if (!isInside(project.path, abs) || !fsSync.existsSync(abs)) throw bad(`Contrôle de confidentialité : script introuvable dans le projet (${script}).`);
  const clean = { script, label: String(raw.label || '').replace(/\s+/g, ' ').trim().slice(0, 80) || 'Contrôle de confidentialité' };
  // Mot qui, dans la sortie du script, signale un problème (la page demande alors un second clic).
  const alert = String(raw.alert || '').replace(/\s+/g, ' ').trim().slice(0, 40);
  if (alert) clean.alert = alert;
  return clean;
}

/**
 * Lance le contrôle du projet sur un texte (écrit dans un fichier temporaire, passé en argument).
 * Ne bloque jamais : rend ce que le script a écrit, ou l'erreur.
 */
export async function runPrivacyCheck(project, text) {
  const check = project?.privacyCheck;
  if (!check?.script || !isLocalProject(project)) return null;
  const abs = path.resolve(project.path, check.script);
  if (!isInside(project.path, abs) || !fsSync.existsSync(abs)) return { label: check.label, ok: false, output: 'Script de contrôle introuvable.' };
  const tmp = path.join(os.tmpdir(), `nexus-controle-${crypto.randomBytes(6).toString('hex')}.txt`);
  await fs.writeFile(tmp, String(text || ''), 'utf8');
  try {
    const output = await new Promise((resolve) => {
      execFile(process.execPath, [abs, tmp], { cwd: path.dirname(abs), timeout: 15000, windowsHide: true, maxBuffer: 256 * 1024 }, (err, stdout, stderr) => {
        if (err && !stdout) resolve({ ok: false, text: String(stderr || err.message).trim().slice(0, 2000) });
        else resolve({ ok: true, text: String(stdout).trim().slice(0, 4000) });
      });
    });
    return { label: check.label, ok: output.ok, output: output.text };
  } finally {
    await fs.rm(tmp, { force: true }).catch(() => {});
  }
}

/**
 * Contrôle fait par le SERVEUR avant d'écrire un état ou une entrée de journal (1.19.0) : toutes les entrées y passent
 * (fiche, Atelier, outil des IA). Alerte, ou contrôle qui ne marche pas : refus 409 « confidentialite », rien n'est écrit.
 * `force` : l'utilisateur a lu l'alerte et confirme.
 */
export async function assertPrivacy(project, text, { force = false } = {}) {
  if (force || !String(text || '').trim()) return;
  const result = await runPrivacyCheck(project, text);
  if (!result) return;
  const alertWord = project.privacyCheck.alert || 'VIVANT';
  if (result.ok && !String(result.output || '').includes(alertWord)) return;
  throw Object.assign(bad(`${result.label} : rien n’a été écrit.\n${String(result.output || '(aucune sortie)').trim()}`, 409), { code: 'confidentialite' });
}

/* ---------- Vague 5 de l'audit : réponses gardées (A5) et demandes prêtes (B3) ---------- */

export const MAX_TEMPLATES = 12;
export const MAX_TEMPLATE_TITLE = 60;
export const MAX_TEMPLATE_TEXT = 4000;
const ANSWER_NAME_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,150}\.md$/;

/** Valide `templates` : les demandes prêtes d'un projet (titre court + texte). Liste vide : rien n'est gardé. */
export function validateProjectTemplates(raw) {
  if (raw === null || raw === undefined) return undefined;
  if (!Array.isArray(raw)) throw bad('Demandes prêtes : une liste est attendue.');
  if (raw.length > MAX_TEMPLATES) throw bad(`Demandes prêtes : ${MAX_TEMPLATES} au plus par projet.`);
  const seen = new Set();
  const out = raw.map((t, i) => {
    const title = String(t?.title || '').replace(/\s+/g, ' ').trim();
    const text = String(t?.text || '').replace(/\r\n/g, '\n').trim();
    if (!title) throw bad(`Demande prête n° ${i + 1} : il manque le titre.`);
    if (title.length > MAX_TEMPLATE_TITLE) throw bad(`Demande prête « ${title.slice(0, 30)}… » : titre de ${MAX_TEMPLATE_TITLE} caractères au plus.`);
    if (!text) throw bad(`Demande prête « ${title} » : il manque le texte.`);
    if (text.length > MAX_TEMPLATE_TEXT) throw bad(`Demande prête « ${title} » : ${MAX_TEMPLATE_TEXT} caractères au plus (${text.length} ici).`);
    let id = /^[a-zA-Z0-9_-]{1,40}$/.test(String(t?.id || '')) ? String(t.id) : '';
    if (!id || seen.has(id)) id = `t-${crypto.randomBytes(4).toString('hex')}`;
    seen.add(id);
    return { id, title, text };
  });
  return out.length ? out : undefined;
}

/** Dossier de NEXUS où sont rangées les réponses gardées d'un projet. */
export function projectAnswersDir(projectId) {
  return path.join(projectDataDir(projectId), 'reponses');
}

function slugify(s) {
  return String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^A-Za-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60).replace(/-+$/, '').toLowerCase() || 'reponse';
}

/** Range une réponse d'IA sous un nom daté ; un second enregistrement du même titre le même jour prend un suffixe. */
export function saveProjectAnswer(projectId, { title = '', text = '', author = '', at = '', threadId = '' } = {}) {
  const body = String(text || '').replace(/\r\n/g, '\n').trim();
  if (!body) throw bad('Réponse vide : rien à garder.');
  const dir = projectAnswersDir(projectId);
  const oneLine = (s, max) => String(s || '').replace(/\s+/g, ' ').trim().slice(0, max);
  return queued(projectId, async () => {
    await fs.mkdir(dir, { recursive: true });
    const d = new Date();
    const p = (n) => String(n).padStart(2, '0');
    const day = `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
    const base = `${day}_${slugify(title)}`;
    let name = '';
    for (let n = 1; n < 200 && !name; n++) {
      const candidate = `${base}${n > 1 ? `-${n}` : ''}.md`;
      if (!fsSync.existsSync(path.join(dir, candidate))) name = candidate;
    }
    if (!name) throw bad('Trop de réponses gardées sous ce nom aujourd’hui.', 409);
    const when = at ? localStamp(new Date(at)) : localStamp();
    const tid = threadId ? assertSafeId(threadId) : '';
    const head = `# ${oneLine(title, 160) || 'Réponse gardée'}\n\n> Réponse de ${oneLine(author, 80) || 'une IA'}, le ${when}${tid ? `, gardée depuis la conversation ${tid}` : ''}.\n\n`;
    const file = path.join(dir, name);
    await writeTextAtomic(file, `${head}${body}\n`);
    return { name, file, chars: body.length };
  });
}

/** Réponses gardées d'un projet, la plus récente d'abord. */
export async function listProjectAnswers(projectId) {
  const dir = projectAnswersDir(projectId);
  const names = (await fs.readdir(dir).catch(() => [])).filter((n) => ANSWER_NAME_RE.test(n));
  const out = [];
  for (const name of names) {
    const st = await fs.stat(path.join(dir, name)).catch(() => null);
    if (!st?.isFile()) continue;
    const head = (await fs.readFile(path.join(dir, name), 'utf8').catch(() => '')).slice(0, 400);
    out.push({ name, bytes: st.size, at: st.mtime.toISOString(), title: (head.match(/^# (.+)$/m)?.[1] || name).trim() });
  }
  out.sort((x, y) => y.at.localeCompare(x.at) || y.name.localeCompare(x.name));
  return { dir, answers: out };
}

export async function readProjectAnswer(projectId, name) {
  if (!ANSWER_NAME_RE.test(String(name || ''))) throw bad('Nom de réponse invalide.');
  const file = path.join(projectAnswersDir(projectId), name);
  const text = await fs.readFile(file, 'utf8').catch(() => null);
  if (text === null) throw bad('Réponse gardée introuvable.', 404);
  return { name, text };
}

let answersOpener = (folder) => {
  const child = spawn('explorer.exe', [folder], { detached: true, stdio: 'ignore', windowsHide: false });
  child.on('error', () => {});
  child.unref();
};
/** Tests seulement : remplace l'ouverture de l'Explorateur. */
export function setAnswersOpenerForTests(fn) {
  answersOpener = fn || answersOpener;
}

/** Ouvre le dossier des réponses gardées dans l'Explorateur de ce PC. */
export async function openProjectAnswers(projectId, { local }) {
  if (!local) throw bad('Ouvrir le dossier ne marche que sur ce PC (pas depuis le téléphone ni par Tailscale).', 403);
  const dir = projectAnswersDir(projectId);
  await fs.mkdir(dir, { recursive: true });
  answersOpener(dir);
  return { opened: dir };
}
