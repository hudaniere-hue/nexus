import crypto from 'node:crypto';
import { EventEmitter } from 'node:events';

/**
 * Autorisations à la demande (piste 1) : Claude lancé par NEXUS (`claude -p`) ne peut pas afficher de
 * question de permission. Avec `--permission-prompt-tool`, il la pose à un petit serveur MCP
 * (server/permission-mcp.mjs) qui la transmet ici. NEXUS l'affiche dans la page et attend ton clic :
 * Autoriser une fois / Refuser. Sans réponse en 10 min : refusé.
 *
 * Chaque exécution reçoit un jeton aléatoire : seules les demandes portant un jeton d'une exécution
 * en cours sont acceptées. La décision ne vient que de la page NEXUS (protégée contre les autres sites).
 */

export const PERMISSION_TOOL = 'mcp__nexusperm__demander';
export const PERMISSION_TIMEOUT_MS = 10 * 60 * 1000;
const WAIT_SLICE_MS = 50 * 1000;
const MAX_PENDING = 20;

/** Sources reconnues pour les téléchargements (simple avertissement sinon : c'est toi qui décides). */
export const OFFICIAL_HOSTS = [
  'modrinth.com', 'cdn.modrinth.com', 'api.modrinth.com',
  'curseforge.com', 'www.curseforge.com', 'api.curseforge.com', 'edge.forgecdn.net', 'mediafilez.forgecdn.net',
  'github.com', 'objects.githubusercontent.com', 'raw.githubusercontent.com', 'codeload.github.com', 'api.github.com',
  'maven.neoforged.net', 'maven.minecraftforge.net', 'maven.fabricmc.net', 'meta.fabricmc.net',
  'registry.npmjs.org', 'nodejs.org', 'pypi.org', 'files.pythonhosted.org',
];

let endpoint = '';
const runs = new Map(); // jeton -> { runId, slot, label }
const requests = new Map(); // id -> demande
const events = new EventEmitter();
events.setMaxListeners(100);

export function setPermissionEndpoint(baseUrl) {
  endpoint = String(baseUrl || '');
}

export function getPermissionEndpoint() {
  return endpoint;
}

export function registerPermissionRun({ runId, slot = 'A', label = '' }) {
  const token = crypto.randomBytes(24).toString('hex');
  runs.set(token, { runId, slot, label: String(label).slice(0, 200) });
  return token;
}

/** Fin de l'exécution : ses demandes encore en attente sont refusées. */
export function unregisterPermissionRun(token) {
  runs.delete(token);
  for (const req of requests.values()) {
    if (req.token === token && req.status === 'pending') settle(req, 'deny', 'Exécution terminée.');
  }
}

function hostOf(url) {
  try {
    return new URL(url).hostname.toLowerCase();
  } catch {
    return '';
  }
}

/** Résumé lisible d'une demande (outil + ce qu'il veut faire). */
export function describeRequest(toolName, input) {
  const i = input && typeof input === 'object' ? input : {};
  const text = (v) => String(v ?? '').slice(0, 4000);
  let action = 'Utiliser un outil';
  let detail = '';
  if (/^(Bash|PowerShell)$/.test(toolName)) {
    action = 'Lancer une commande';
    detail = text(i.command);
  } else if (toolName === 'WebFetch') {
    action = 'Lire une page web';
    detail = text(i.url);
  } else if (toolName === 'WebSearch') {
    action = 'Faire une recherche web';
    detail = text(i.query);
  } else if (/^(Write|Edit|MultiEdit|NotebookEdit)$/.test(toolName)) {
    action = toolName === 'Write' ? 'Créer ou remplacer un fichier' : 'Modifier un fichier';
    detail = text(i.file_path || i.notebook_path);
  } else {
    detail = text(JSON.stringify(i));
  }
  const urls = [...JSON.stringify(i).matchAll(/https?:\/\/[^\s"'`<>\\)]+/g)].map((m) => m[0]);
  const hosts = [...new Set(urls.map(hostOf).filter(Boolean))];
  const unknownHosts = hosts.filter((h) => !OFFICIAL_HOSTS.includes(h));
  return { action, detail, description: text(i.description).slice(0, 500), hosts, unknownHosts };
}

function settle(req, status, message = '') {
  if (req.status !== 'pending') return;
  req.status = status;
  req.message = message;
  req.decidedAt = Date.now();
  clearTimeout(req.timer);
  events.emit(`decided:${req.id}`);
  // Gardée un moment pour la page et pour la dernière attente, puis oubliée.
  setTimeout(() => requests.delete(req.id), 5 * 60 * 1000).unref?.();
}

function httpError(status, message) {
  return Object.assign(new Error(message), { statusCode: status });
}

/** Nouvelle demande venant du serveur MCP d'une exécution en cours. */
export function createPermissionRequest(token, toolName, input) {
  const run = runs.get(String(token || ''));
  if (!run) throw httpError(403, 'Jeton d’autorisation inconnu ou expiré.');
  const pending = [...requests.values()].filter((r) => r.status === 'pending');
  if (pending.length >= MAX_PENDING) throw httpError(429, 'Trop de demandes en attente.');
  const id = `perm-${crypto.randomBytes(6).toString('hex')}`;
  const req = {
    id,
    token,
    runId: run.runId,
    slot: run.slot,
    label: run.label,
    toolName: String(toolName || '').slice(0, 80),
    input: input && typeof input === 'object' ? input : {},
    createdAt: Date.now(),
    status: 'pending',
    message: '',
  };
  req.timer = setTimeout(() => settle(req, 'deny', 'Pas de réponse de l’utilisateur en 10 minutes : refusé.'), PERMISSION_TIMEOUT_MS);
  req.timer.unref?.();
  requests.set(id, req);
  events.emit('created', id);
  return { id };
}

/** Attente de la décision (au plus `maxMs`, le serveur MCP redemande ensuite). */
export function waitPermissionDecision(id, token, maxMs = WAIT_SLICE_MS) {
  const req = requests.get(String(id || ''));
  if (!req || req.token !== token) return Promise.reject(httpError(404, 'Demande introuvable.'));
  if (req.status !== 'pending') return Promise.resolve({ status: req.status, message: req.message });
  return new Promise((resolve) => {
    const done = () => {
      clearTimeout(t);
      resolve({ status: req.status, message: req.message });
    };
    const t = setTimeout(() => {
      events.off(`decided:${id}`, done);
      resolve({ status: req.status, message: req.message });
    }, Math.max(10, Math.min(WAIT_SLICE_MS, maxMs)));
    events.once(`decided:${id}`, done);
  });
}

/** Décision prise dans la page NEXUS. */
export function decidePermission(id, allow, note = '') {
  const req = requests.get(String(id || ''));
  if (!req) throw httpError(404, 'Demande introuvable (déjà traitée ou expirée).');
  if (req.status !== 'pending') throw httpError(409, 'Demande déjà traitée.');
  const cleanNote = String(note || '').trim().slice(0, 500);
  settle(req, allow ? 'allow' : 'deny', allow ? '' : `L’utilisateur a refusé.${cleanNote ? ` Raison : ${cleanNote}` : ''} Ne réessaie pas la même action sans le lui demander.`);
  return { id: req.id, status: req.status };
}

/** Demandes en attente, pour la page. */
export function listPendingPermissions() {
  return [...requests.values()]
    .filter((r) => r.status === 'pending')
    .sort((a, b) => a.createdAt - b.createdAt)
    .map((r) => ({
      id: r.id,
      runId: r.runId,
      slot: r.slot,
      label: r.label,
      toolName: r.toolName,
      createdAt: new Date(r.createdAt).toISOString(),
      expiresAt: new Date(r.createdAt + PERMISSION_TIMEOUT_MS).toISOString(),
      ...describeRequest(r.toolName, r.input),
    }));
}

/** Une demande attend-elle ta réponse pour cette exécution ? (le minuteur de l'exécution est alors en pause) */
export function hasPendingPermission(runId) {
  for (const r of requests.values()) if (r.runId === runId && r.status === 'pending') return true;
  return false;
}

/** Réponse attendue par Claude (format de --permission-prompt-tool). */
export function permissionToolResult(status, input, message) {
  return status === 'allow'
    ? { behavior: 'allow', updatedInput: input && typeof input === 'object' ? input : {} }
    : { behavior: 'deny', message: message || 'Refusé.' };
}
