import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { getDataPaths, getSuggestedProjects, ROOT_DIR } from './config.mjs';
import { assertSafeId } from './security.mjs';

const DEFAULT_MISSIONS = [
  {
    id: 'synthese-pro',
    title: 'Synthèse Pro & Compte-Rendu',
    category: 'Rédaction',
    icon: 'file-text',
    accent: 'cyan',
    recommendedAgent: 'agy',
    recommendedMode: 'plan',
    recommendedEffort: 'medium',
    description: 'Transforme des notes brutes ou un dossier en rapport, compte-rendu ou e-mail structuré sans rien inventer.',
    variables: [
      { key: 'type_livrable', label: 'Type de livrable', placeholder: 'Note de synthèse / Compte-rendu / E-mail pro', defaultValue: 'Note de synthèse structurée' },
      { key: 'destinataire', label: 'Destinataire & ton', placeholder: 'Équipe, partenaire, direction...', defaultValue: 'Clair, professionnel et actionnable' },
      { key: 'notes_brutes', label: 'Notes brutes ou consignes', type: 'textarea', placeholder: 'Colle ici tes points en vrac ou précise les fichiers du dossier à synthétiser...', defaultValue: '' },
    ],
    promptTemplate: [
      'Agis selon une démarche de rédaction professionnelle rigoureuse en français.',
      'Type de livrable attendu : {{type_livrable}}.',
      'Destinataire et ton : {{destinataire}}.',
      'Consignes / notes brutes :',
      '{{notes_brutes}}',
      '',
      'Règles strictes : zéro invention. S’appuyer uniquement sur les informations disponibles ou les fichiers du dossier ciblé. Si une donnée manque, écrire explicitement [À compléter]. Livrer un texte structuré avec titres, puces courtes et prochaines étapes.',
    ].join('\n'),
  },
  {
    id: 'audit-dossier',
    title: 'Audit & Cartographie d’un Dossier',
    category: 'Analyse',
    icon: 'radar',
    accent: 'cyan',
    recommendedAgent: 'agy',
    recommendedMode: 'plan',
    recommendedEffort: 'high',
    description: 'Explore un dossier en lecture seule pour expliquer son architecture, ses points forts, ses risques et un plan d’action.',
    variables: [
      { key: 'objectif', label: 'Angle d’audit', placeholder: 'Architecture, dettes techniques, sécurité, clarté...', defaultValue: 'Vue d’ensemble complète, points de friction et 5 améliorations prioritaires' },
      { key: 'focus', label: 'Sous-dossier ou question précise (optionnel)', placeholder: 'Ex: performances, organisation, documentation...', defaultValue: 'Tout le projet' },
    ],
    promptTemplate: [
      'Réalise un audit complet en lecture seule du dossier de travail.',
      'Angle prioritaire : {{objectif}}.',
      'Focus demandé : {{focus}}.',
      '',
      'Présente ta réponse en français clair, sans jargon inutile :',
      '1. Résumé exécutif (ce que fait ce projet et comment il est structuré).',
      '2. Forces constatées.',
      '3. Points de friction, doublons ou risques détectés (avec fichiers précis).',
      '4. Plan d’action priorisé en 5 étapes concrètes.',
    ].join('\n'),
  },
  {
    id: 'script-powershell',
    title: 'Script PowerShell + agy Sécurisé',
    category: 'Automatisation',
    icon: 'terminal',
    accent: 'violet',
    recommendedAgent: 'agy',
    recommendedMode: 'plan',
    recommendedEffort: 'medium',
    description: 'Conçoit un script PowerShell Windows propre (UTF-8, $ErrorActionPreference = Stop, support -WhatIf) commenté en français.',
    variables: [
      { key: 'besoin', label: 'Tâche à automatiser', type: 'textarea', placeholder: 'Ex: trier un dossier chaque matin, analyser des logs avec agy -p, générer un résumé daté...', defaultValue: '' },
      { key: 'frequence', label: 'Mode d’exécution', placeholder: 'À la demande / Planificateur Windows / Antigravity /schedule', defaultValue: 'À la demande (avec option planification)' },
    ],
    promptTemplate: [
      'Conçois un script PowerShell 5.1 Windows fiable et lisible pour répondre au besoin suivant :',
      '{{besoin}}',
      'Fréquence visée : {{frequence}}.',
      '',
      'Contraintes obligatoires :',
      '- Commentaires en français et explication pédagogique courte des commandes non triviales.',
      '- $ErrorActionPreference = \'Stop\' en tête de script.',
      '- Chemins construits avec Join-Path et lecture/écriture explicite en -Encoding utf8.',
      '- [CmdletBinding(SupportsShouldProcess)] avec support -WhatIf dès qu’il y a écriture/déplacement.',
      '- Si agy est appelé : utiliser `agy -p` et `--output-format json`, jamais `--dangerously-skip-permissions`.',
      'Propose d’abord le script complet prêt à être relu avant toute création sur disque.',
    ].join('\n'),
  },
  {
    id: 'revue-critique',
    title: 'Revue Critique & Chasse aux Bugs',
    category: 'Qualité',
    icon: 'shield',
    accent: 'amber',
    recommendedAgent: 'claude',
    recommendedMode: 'plan',
    recommendedEffort: 'high',
    description: 'Fait passer un crash-report, un script ou une idée au crible d’un relecteur impitoyable mais pédagogue.',
    variables: [
      { key: 'cible', label: 'Fichier, log ou idée à critiquer', type: 'textarea', placeholder: 'Colle une erreur, un extrait de log ou indique le chemin relatif à inspecter...', defaultValue: '' },
    ],
    promptTemplate: [
      'Effectue une revue critique sans complaisance (mode lecture seule) sur l’élément suivant :',
      '{{cible}}',
      '',
      'Identifie :',
      '- La cause racine probable (ou les angles morts de l’idée).',
      '- Les effets de bord cachés.',
      '- La solution la plus simple et robuste à mettre en œuvre.',
    ].join('\n'),
  },
  {
    id: 'mission-libre',
    title: 'Mission Libre (Prompt Studio)',
    category: 'Libre',
    icon: 'zap',
    accent: 'cyan',
    recommendedAgent: 'agy',
    recommendedMode: 'plan',
    recommendedEffort: 'medium',
    description: 'Champ libre sans contrainte pour lancer n’importe quel prompt vers Claude ou Antigravity, en local ou via SSH.',
    variables: [
      { key: 'prompt_libre', label: 'Votre instruction complète', type: 'textarea', placeholder: 'Décris ce que tu veux accomplir...', defaultValue: '' },
    ],
    promptTemplate: '{{prompt_libre}}',
  },
];

const DEFAULT_NODES = [
  {
    id: 'local',
    name: process.platform === 'darwin' ? 'Ce Mac — Local' : 'Ce PC — Local',
    type: 'local',
    sshAlias: '',
    remoteOs: 'windows',
    defaultCwd: os.homedir(),
    agents: ['agy', 'claude'],
    notes: 'Les IA sont lancées directement sur cet ordinateur.',
    lastCheck: null,
  },
];

const DEFAULT_IDEAS = [
  {
    id: 'exemple-idee',
    title: 'Exemple : une idée à garder au chaud',
    badge: 'Exemple',
    pitch: 'Le coffre à idées garde ce que tu veux faire plus tard. Écris l’idée en une phrase, puis envoie-la à une IA quand tu es prêt.',
    stack: 'À décider avec l’IA.',
    brief: 'Aide-moi à préciser cette idée : pose-moi d’abord cinq questions, puis propose un premier plan simple.',
    createdAt: '2026-12-13T12:00:00.000Z',
  },
];

const DEFAULT_SETTINGS = {
  defaultAgent: 'agy',
  defaultMode: 'plan',
  defaultEffort: 'medium',
  defaultClaudeModel: '',
  defaultAgyModel: '',
  // 0 = délai automatique selon l'effort (voir limits.mjs) ; une autre valeur = délai par défaut choisi par l'utilisateur.
  timeoutSec: 0,
  soundEnabled: true,
};

async function ensureDir(dirPath) {
  await fs.mkdir(dirPath, { recursive: true });
}

async function readJsonOrInit(filePath, fallbackFactory) {
  try {
    const raw = await fs.readFile(filePath, 'utf8');
    return JSON.parse(raw);
  } catch (err) {
    if (err && err.code === 'ENOENT') {
      const initial = typeof fallbackFactory === 'function' ? fallbackFactory() : fallbackFactory;
      await writeJsonAtomic(filePath, initial);
      return initial;
    }
    throw err;
  }
}

/**
 * Écriture JSON atomique en UTF-8 pour éviter toute corruption en cas d'arrêt brutal.
 * @param {string} filePath
 * @param {unknown} data
 */
export async function writeJsonAtomic(filePath, data) {
  await ensureDir(path.dirname(filePath));
  const tmpPath = `${filePath}.${process.pid}.${Date.now()}.${tmpCounter++}.tmp`;
  await fs.writeFile(tmpPath, JSON.stringify(data, null, 2), 'utf8');
  try {
    await renameWithRetry(tmpPath, filePath);
  } catch (err) {
    // Jamais de fichier .tmp oublié (vu le 06/12/2026 : deux threads.json.*.tmp restés dans data).
    await fs.rm(tmpPath, { force: true }).catch(() => {});
    throw err;
  }
}

/** Même écriture sûre pour un fichier texte (état et journal des projets). */
export async function writeTextAtomic(filePath, text) {
  await ensureDir(path.dirname(filePath));
  const tmpPath = `${filePath}.${process.pid}.${Date.now()}.${tmpCounter++}.tmp`;
  await fs.writeFile(tmpPath, String(text), 'utf8');
  try {
    await renameWithRetry(tmpPath, filePath);
  } catch (err) {
    await fs.rm(tmpPath, { force: true }).catch(() => {});
    throw err;
  }
}

let tmpCounter = 0;
let renameImpl = (from, to) => fs.rename(from, to);
/** Tests seulement : remplace le renommage (pour simuler un fichier verrouillé). */
export function setRenameForTests(fn) {
  renameImpl = fn || ((from, to) => fs.rename(from, to));
}

/** Windows : un antivirus ou un lecteur peut verrouiller le fichier un court instant (EPERM, EBUSY, EACCES). */
export async function renameWithRetry(from, to) {
  const waits = [50, 100, 200, 400, 400];
  for (let attempt = 0; ; attempt++) {
    try {
      return await renameImpl(from, to);
    } catch (err) {
      if (!['EPERM', 'EBUSY', 'EACCES'].includes(err?.code) || attempt >= waits.length) throw err;
      await new Promise((resolve) => setTimeout(resolve, waits[attempt]));
    }
  }
}

/* ---------- Archives : rien n'est effacé, ce qui dépasse est rangé par mois ---------- */

const ARCHIVE_TYPES = ['runs', 'threads'];

function archiveDir() {
  return path.join(getDataPaths().dataDir, 'archives');
}

function monthOf(iso) {
  const d = new Date(iso || Date.now());
  const ok = Number.isFinite(d.getTime()) ? d : new Date();
  return `${ok.getFullYear()}-${String(ok.getMonth() + 1).padStart(2, '0')}`;
}

/**
 * Ajoute des éléments à l'archive du mois de leur création : data/archives/<type>-AAAA-MM.jsonl,
 * un élément JSON par ligne (ajout en fin de fichier : rien n'est réécrit, même pour un gros mois).
 */
export async function appendArchive(type, items) {
  if (!ARCHIVE_TYPES.includes(type)) throw new Error('Type d’archive inconnu.');
  if (!items?.length) return 0;
  await ensureDir(archiveDir());
  const byMonth = new Map();
  for (const item of items) {
    const month = monthOf(item.createdAt);
    byMonth.set(month, `${byMonth.get(month) || ''}${JSON.stringify({ ...item, archivedAt: new Date().toISOString() })}\n`);
  }
  for (const [month, text] of byMonth) {
    await fs.appendFile(path.join(archiveDir(), `${type}-${month}.jsonl`), text, 'utf8');
  }
  return items.length;
}

/** Mois disponibles pour un type d'archive, du plus récent au plus ancien. */
export async function listArchiveMonths(type) {
  if (!ARCHIVE_TYPES.includes(type)) throw new Error('Type d’archive inconnu.');
  const entries = await fs.readdir(archiveDir(), { withFileTypes: true }).catch(err => {
    if (err.code === 'ENOENT') return [];
    throw err;
  });
  const re = new RegExp(`^${type}-(\\d{4}-\\d{2})\\.jsonl$`);
  return entries.filter(e => e.isFile()).map(e => e.name.match(re)?.[1]).filter(Boolean).sort().reverse();
}

/** Lit une archive. Un élément archivé deux fois (même id) n'est rendu qu'une fois : la dernière version. */
export async function readArchive(type, month) {
  if (!ARCHIVE_TYPES.includes(type)) throw new Error('Type d’archive inconnu.');
  if (!/^\d{4}-\d{2}$/.test(String(month))) throw new Error('Mois invalide (attendu : AAAA-MM).');
  const raw = await fs.readFile(path.join(archiveDir(), `${type}-${month}.jsonl`), 'utf8').catch((err) => {
    if (err?.code === 'ENOENT') return '';
    throw err;
  });
  const byId = new Map();
  let n = 0;
  for (const line of raw.split('\n')) {
    if (!line.trim()) continue;
    try {
      const item = JSON.parse(line);
      byId.set(item.id || `ligne-${n++}`, item);
    } catch {
      // ligne abîmée (arrêt brutal pendant l'écriture) : ignorée, les autres restent lisibles
    }
  }
  return [...byId.values()];
}

/** Au démarrage : fichiers .tmp oubliés dans data depuis plus d'une heure (écriture interrompue). */
export async function cleanupStaleTmp() {
  const { dataDir } = getDataPaths();
  const names = await fs.readdir(dataDir).catch(() => []);
  let n = 0;
  for (const name of names) {
    if (!name.endsWith('.tmp')) continue;
    const full = path.join(dataDir, name);
    const st = await fs.stat(full).catch(() => null);
    if (st?.isFile() && Date.now() - st.mtimeMs > 3600 * 1000) {
      await fs.rm(full, { force: true }).catch(() => {});
      n++;
    }
  }
  return n;
}

/**
 * Initialise l'espace de persistance `DATA_DIR` s'il n'existe pas encore.
 */
export async function ensureStoreInitialized() {
  const { dataDir, snapshotsDir, exportsDir } = getDataPaths();
  await Promise.all([ensureDir(dataDir), ensureDir(snapshotsDir), ensureDir(exportsDir)]);

  await Promise.all([
    readJsonOrInit(path.join(dataDir, 'missions.json'), () => DEFAULT_MISSIONS),
    readJsonOrInit(path.join(dataDir, 'nodes.json'), () => DEFAULT_NODES),
    readJsonOrInit(path.join(dataDir, 'projects.json'), () => getSuggestedProjects()),
    readJsonOrInit(path.join(dataDir, 'runs.json'), () => []),
    readJsonOrInit(path.join(dataDir, 'ideas.json'), () => DEFAULT_IDEAS),
    readJsonOrInit(path.join(dataDir, 'settings.json'), () => DEFAULT_SETTINGS),
  ]);
}

function fileFor(collection) {
  const { dataDir } = getDataPaths();
  return path.join(dataDir, `${collection}.json`);
}

export async function getMissions() {
  return readJsonOrInit(fileFor('missions'), () => DEFAULT_MISSIONS);
}

export async function saveMissions(list) {
  await writeJsonAtomic(fileFor('missions'), list);
  return list;
}

export async function getNodes() {
  return readJsonOrInit(fileFor('nodes'), () => DEFAULT_NODES);
}

export async function saveNodes(list) {
  await writeJsonAtomic(fileFor('nodes'), list);
  return list;
}

// Les écritures partent des réglages enregistrés, sans figer les valeurs par défaut.
export async function getStoredProjects() {
  return readJsonOrInit(fileFor('projects'), () => getSuggestedProjects());
}

export function withProjectDefaults(project) {
  // Un contexte personnalisé, même vide (null), reste prioritaire après une mise à jour.
  if (project.context !== undefined || project.id !== 'nexus-ia' ||
      (project.nodeId || 'local') !== 'local' || !project.path ||
      path.relative(ROOT_DIR, project.path) !== '') return project;
  return { ...project, context: {
    rules: '',
    files: [
      { path: 'GUIDE-IA.md', when: 'always', role: 'Guide court de reprise' },
      { path: 'README.md', when: 'onDemand', role: 'Utilisation de NEXUS' },
      { path: 'CHANGEMENTS.md', when: 'onDemand', role: 'Historique des versions' },
      { path: 'REFERENCE-IA.md', when: 'onDemand', role: 'Commandes, délégation, quotas et API' },
    ],
  } };
}

export async function getProjects() {
  return (await getStoredProjects()).map(withProjectDefaults);
}

export async function saveProjects(list) {
  await writeJsonAtomic(fileFor('projects'), list);
  return list;
}

export async function getRuns() {
  return readJsonOrInit(fileFor('runs'), () => []);
}

/** Un lien peut viser une demande absente des 40 dernières, ou déjà rangée dans une archive. */
export async function getRunById(id) {
  assertSafeId(id);
  const active = (await getRuns()).find((run) => run.id === id);
  if (active) return active;
  const months = await listArchiveMonths('runs');
  // Les identifiants créés par le lanceur contiennent la date. Les anciens formats restent lisibles.
  const stamp = /^(?:mission|thread|duel|relay)-(\d{13})-[a-f0-9]{6}$/.exec(id)?.[1];
  const index = stamp ? months.indexOf(monthOf(Number(stamp))) : -1;
  if (index > 0) months.unshift(...months.splice(index, 1));
  for (const month of months) {
    // Un mois peut contenir de très gros résultats. Ne garder que la dernière ligne valide de cet id.
    const file = await fs.open(path.join(archiveDir(), `runs-${month}.jsonl`), 'r');
    let found = null;
    try {
      for await (const line of file.readLines()) {
        if (!line.includes(id)) continue;
        try {
          const item = JSON.parse(line);
          if (item?.id === id) found = item;
        } catch { /* Ligne incomplète après un arrêt brutal, comme dans readArchive. */ }
      }
    } finally {
      await file.close();
    }
    if (found) return found;
  }
  return null;
}

export const MAX_RUNS = 120;

/**
 * Garde les MAX_RUNS demandes les plus récentes dans runs.json ; les plus anciennes vont dans
 * l'archive du mois (jamais effacées). Une demande encore en cours reste dans runs.json.
 */
export async function saveRuns(list) {
  const active = (r) => r.status === 'running' || r.status === 'queued';
  const kept = list.slice(0, MAX_RUNS);
  const overflow = [];
  for (const r of list.slice(MAX_RUNS)) (active(r) ? kept : overflow).push(r);
  // L'archive d'abord : en cas d'arrêt entre les deux écritures, la demande est en double, pas perdue.
  await appendArchive('runs', overflow);
  await writeJsonAtomic(fileFor('runs'), kept);
  return kept;
}

// Écritures de runs.json l'une après l'autre : deux demandes qui finissent ensemble ne s'écrasent plus.
let runsQueue = Promise.resolve();
function updateRuns(mutator) {
  const run = runsQueue.then(async () => {
    const runs = await getRuns();
    const result = await mutator(runs);
    await saveRuns(result.list || runs);
    return result.value;
  });
  runsQueue = run.catch(() => {});
  return run;
}

export async function appendOrUpdateRun(runRecord) {
  return updateRuns((runs) => {
    const idx = runs.findIndex((r) => r.id === runRecord.id);
    if (idx >= 0) {
      runs[idx] = runRecord;
    } else {
      runs.unshift(runRecord);
    }
    return { value: runRecord };
  });
}

export async function deleteRunById(id) {
  assertSafeId(id);
  return updateRuns((runs) => {
    const filtered = runs.filter((r) => r.id !== id);
    return { list: filtered, value: filtered.length !== runs.length };
  });
}

/**
 * Au démarrage : une demande restée « en cours » (NEXUS arrêté pendant qu'elle tournait) est marquée
 * interrompue. Le statut reste « error » (les outils existants le comprennent), la nuance est dans reason.
 */
export async function recoverRuns() {
  const message = '[NEXUS] Interrompue par un redémarrage de NEXUS.';
  return updateRuns((runs) => {
    let n = 0;
    const now = new Date().toISOString();
    for (const r of runs) {
      if (r.status !== 'running' && r.status !== 'queued') continue;
      r.status = 'error';
      r.reason = 'restart';
      r.finishedAt = r.finishedAt || now;
      r.entries = (r.entries || []).map((e) => (e.status === 'running' || e.status === 'queued' || e.status === 'pending'
        ? { ...e, status: 'error', reason: 'restart', stderr: `${e.stderr || ''}\n${message}`.trim() }
        : e));
      n++;
    }
    return { value: n };
  });
}

export async function getIdeas() {
  return readJsonOrInit(fileFor('ideas'), () => DEFAULT_IDEAS);
}

export async function saveIdeas(list) {
  await writeJsonAtomic(fileFor('ideas'), list);
  return list;
}

export async function getSettings() {
  return readJsonOrInit(fileFor('settings'), () => DEFAULT_SETTINGS);
}

/**
 * Au démarrage (une fois) : l'ancien délai par défaut de 180 s coupait les réponses longues. S'il n'a
 * jamais été changé, il passe en automatique (selon l'effort). Une valeur choisie par l'utilisateur reste.
 */
export async function migrateSettings() {
  const current = await getSettings();
  if (current.timeoutSec === 180 && !current.timeoutMigrated) {
    await writeJsonAtomic(fileFor('settings'), { ...current, timeoutSec: 0, timeoutMigrated: true });
    return true;
  }
  return false;
}

export async function saveSettings(nextSettings) {
  const current = await getSettings();
  const merged = { ...DEFAULT_SETTINGS, ...current, ...nextSettings };
  await writeJsonAtomic(fileFor('settings'), merged);
  return merged;
}
