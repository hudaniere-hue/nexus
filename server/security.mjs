import path from 'node:path';

/**
 * Dossiers sensibles ou purement techniques ignorés lors des scans et snapshots.
 */
export const SENSITIVE_DIR_NAMES = new Set([
  '.git',
  '.obsidian', // préférences, comptes et extensions du coffre
  '.trash',
  '.trashes',
  '.spotlight-v100',
  '.fseventsd',
  '.ssh',
  'node_modules',
  '__pycache__',
  '.venv',
  'venv',
  '.cache',
  '.local',
]);

/**
 * Motifs de fichiers sensibles à ne jamais lire, exposer ni copier.
 */
export const SENSITIVE_FILE_PATTERNS = [
  /^\.DS_Store$/i,
  /^\._/,
  /^\.env(\.|$)/i,
  /\.(pem|key|p12|pfx|kdbx)$/i,
  /^id_(rsa|ed25519|ecdsa|dsa)(\.pub)?$/i,
  /(secret|token|password|credential|apikey|api_key)/i,
];

const ALLOWED_MODES = new Set(['plan', 'accept-edits', 'auto']);
const ALLOWED_EFFORTS = new Set(['low', 'medium', 'high', 'xhigh', 'max']);

/**
 * Indique si un chemin (relatif ou absolu) contient un segment ou fichier sensible.
 * @param {string} filePath
 * @returns {boolean}
 */
export function isSensitivePath(filePath) {
  if (!filePath || typeof filePath !== 'string') return false;
  const normalized = filePath.replace(/\\/g, '/');
  const segments = normalized.split('/').filter(Boolean);
  for (let i = 0; i < segments.length; i++) {
    const seg = segments[i];
    if (SENSITIVE_DIR_NAMES.has(seg.toLowerCase())) {
      return true;
    }
    const isLast = i === segments.length - 1;
    if (isLast) {
      for (const pattern of SENSITIVE_FILE_PATTERNS) {
        if (pattern.test(seg)) {
          return true;
        }
      }
    }
  }
  return false;
}

/**
 * Valide un alias ou hôte SSH (empêche toute injection d'option `-o` ou métacaractère shell).
 * @param {string} alias
 * @returns {string}
 */
export function validateSshAlias(alias) {
  if (typeof alias !== 'string') {
    throw new Error('Alias SSH manquant.');
  }
  const trimmed = alias.trim();
  if (!trimmed || trimmed.length > 80) {
    throw new Error('Alias SSH invalide (longueur attendue entre 1 et 80 caractères).');
  }
  if (trimmed.startsWith('-')) {
    throw new Error('Alias SSH refusé : ne peut pas commencer par "-".');
  }
  if (trimmed.includes('..')) {
    throw new Error('Alias SSH refusé : séquence ".." interdite.');
  }
  if (!/^[a-zA-Z0-9._@-]{1,80}$/.test(trimmed)) {
    throw new Error('Alias SSH refusé : caractères autorisés a-z, A-Z, 0-9, ., _, @, - uniquement.');
  }
  return trimmed;
}

/**
 * Valide un port réseau sûr (1024 à 65535).
 * @param {number|string} port
 * @returns {number}
 */
export function validateSafePort(port) {
  const num = Number(port);
  if (!Number.isInteger(num) || num < 1024 || num > 65535) {
    throw new Error('Port invalide : entier entre 1024 et 65535 requis.');
  }
  return num;
}

/**
 * Transforme un texte en slug propre en minuscules ASCII avec tirets.
 * @param {string} text
 * @returns {string}
 */
export function sanitizeSlug(text) {
  if (typeof text !== 'string' || !text.trim()) return 'sans-titre';
  const ascii = text
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  return ascii.slice(0, 64) || 'sans-titre';
}

/**
 * Résout un chemin statique dans `publicDir` en bloquant toute traversée de répertoire.
 * @param {string} publicDir
 * @param {string} urlPathname
 * @returns {string|null}
 */
export function resolveStaticPath(publicDir, urlPathname) {
  if (typeof urlPathname !== 'string') return null;
  let decoded;
  try {
    decoded = decodeURIComponent(urlPathname);
  } catch {
    return null;
  }
  if (decoded.includes('\0') || decoded.includes('\\')) {
    return null;
  }
  const cleanRel = decoded === '/' ? 'index.html' : decoded.replace(/^\/+/, '');
  if (!cleanRel || cleanRel.split('/').some((seg) => seg === '..' || seg === '.')) {
    return null;
  }
  const baseResolved = path.resolve(publicDir);
  const fullResolved = path.resolve(baseResolved, cleanRel);
  const baseWithSep = baseResolved.endsWith(path.sep) ? baseResolved : baseResolved + path.sep;
  if (fullResolved !== baseResolved && !fullResolved.startsWith(baseWithSep)) {
    return null;
  }
  return fullResolved;
}

/**
 * Normalise le mode d'exécution pour `agy` ou `claude` (n'autorise jamais le bypass).
 * @param {'agy'|'claude'} agent
 * @param {string} mode
 * @returns {string}
 */
export function normalizeMode(agent, mode) {
  const safe = ALLOWED_MODES.has(mode) ? mode : 'plan';
  if (agent === 'claude') {
    if (safe === 'accept-edits') return 'acceptEdits';
    return safe;
  }
  // agy : « --mode auto is not available for this account » (vérifié le 04/12/2026 sur les deux PC) ;
  // agy retombait alors sur son mode par défaut : on choisit explicitement accept-edits.
  if (safe === 'auto') return 'accept-edits';
  return safe;
}

/**
 * Normalise le niveau d'effort de raisonnement.
 * @param {string} effort
 * @returns {'low'|'medium'|'high'|'xhigh'|'max'}
 */
export function normalizeEffort(effort) {
  return ALLOWED_EFFORTS.has(effort) ? effort : 'medium';
}

/**
 * Normalise un identifiant court (missions, projets, nœuds, runs).
 * @param {string} id
 * @returns {string}
 */
export function assertSafeId(id) {
  if (typeof id !== 'string' || !/^[a-zA-Z0-9_-]{1,80}$/.test(id)) {
    throw Object.assign(new Error('Identifiant invalide.'), { statusCode: 400 });
  }
  return id;
}
